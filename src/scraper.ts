import http from "node:http";
import https from "node:https";
import { load as loadHtml } from "cheerio";
import { ingestReport, type IngestResult } from "./extractor.js";
import {
  detectEarthquakeBulletin,
  detectRiverFloodBulletinInHydrology,
  parseReportTimestamp,
} from "./places.js";
import type { DisasterStore } from "./store.js";
import type { SourceSystem } from "./types.js";

export const BASE_URL = "https://www.dmc.gov.lk";
const ALLOWED_DMC_HOSTS = new Set(["www.dmc.gov.lk", "dmc.gov.lk"]);

export interface FeedDefinition {
  source_system: SourceSystem;
  url: string;
}

export const DMC_FEEDS: FeedDefinition[] = [
  {
    source_system: "dmc_sitrep",
    url: `${BASE_URL}/index.php?option=com_dmcreports&view=reports&report_type_id=1&Itemid=273&limit=10&lang=en`,
  },
  {
    source_system: "meteo_advisory",
    url: `${BASE_URL}/index.php?option=com_dmcreports&view=reports&report_type_id=2&Itemid=274&limit=10&lang=en`,
  },
  {
    source_system: "nbro_landslide",
    url: `${BASE_URL}/index.php?option=com_dmcreports&view=reports&report_type_id=5&Itemid=276&limit=10&lang=en`,
  },
  {
    source_system: "irrigation_hydrology",
    url: `${BASE_URL}/index.php?option=com_dmcreports&view=reports&report_type_id=6&Itemid=277&limit=20&lang=en`,
  },
  {
    source_system: "meteo_tsunami",
    url: `${BASE_URL}/index.php?option=com_dmcreports&view=reports&report_type_id=7&limit=5&lang=en`,
  },
  {
    source_system: "irrigation_flood",
    url: `${BASE_URL}/index.php?option=com_dmcreports&view=reports&report_type_id=8&limit=10&lang=en`,
  },
];

const HEADERS = {
  "User-Agent": "SL-Disaster-OpenAPI-Prototype/2.0 (+https://github.com/janidu-chamod/weather-api; polite-poller)",
  Accept: "text/html,application/pdf,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
  Connection: "close",
};

const REQUEST_DELAY_MS = 1500;
const TIMEOUT_MS = 12_000;
const MAX_ATTEMPTS = 3;
const RETRY_BACKOFF_MS = 2000;
const MAX_NEW_PER_FEED = 5;
const MAX_PAYLOAD_BYTES = 20 * 1024 * 1024;
const MAX_REDIRECTS = 5;

const NON_ENGLISH_MARKERS = [
  "(tamil",
  "tamil language",
  "(sinhala",
  "sinhala language",
  "_si.",
  "_ta.",
  "-si.",
  "-ta.",
];

const NON_ENGLISH_CODE_SUFFIX_RE = /(?:^|[/_-])(?:si|ta)(?:__|[-_.](?:pdf|\d)|$)/i;
const SI_TA_SCRIPT_RE = /[\u0D80-\u0DFF\u0B80-\u0BFF]/g;

export interface FeedItem {
  title: string;
  published_at: string; // ISO string
  url: string;
}

export interface HttpResponsePayload {
  status: number;
  text: string;
  buffer: Buffer;
}

export function shortError(err: unknown): string {
  const raw = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  if (raw.includes("free-models-per-day")) {
    return "OpenRouter daily free-model quota exceeded (429 free-models-per-day).";
  }
  return raw.slice(0, 300);
}

export function isGlobalQuotaOrKeyError(reason: unknown): boolean {
  const lower = (reason instanceof Error ? reason.message : String(reason ?? "")).toLowerCase();
  return (
    lower.includes("free-models-per-day") ||
    lower.includes("resource_exhausted") ||
    lower.includes("insufficient_quota") ||
    lower.includes("quota exceeded") ||
    lower.includes("exceeded your current quota") ||
    lower.includes("no llm api key configured") ||
    lower.includes("api_key_invalid") ||
    lower.includes("api key not valid") ||
    lower.includes("permission_denied") ||
    /\bhttp\s+(?:401|402|403)\b/.test(lower)
  );
}

export function resolveBulletinType(sourceSystem: SourceSystem, title: string, url = ""): string | null {
  const lower = `${title} ${url}`.toLowerCase().replace(/[_-]+/g, " ");
  if (sourceSystem === "dmc_sitrep" && lower.includes("drought")) {
    return "drought_sitrep";
  }
  if (sourceSystem === "irrigation_hydrology") {
    return detectRiverFloodBulletinInHydrology(url, title) ?? "water_level_report";
  }
  if (sourceSystem === "meteo_tsunami") {
    return detectEarthquakeBulletin(url, title)
      ? "earthquake_bulletin"
      : "tsunami_advisory";
  }
  if (sourceSystem === "irrigation_flood") {
    return lower.includes("withdraw") ? "river_flood_withdrawal" : "river_flood_warning";
  }
  if (sourceSystem === "meteo_advisory") {
    if (lower.includes("heavy rain") && (lower.includes("advisory") || lower.includes("warning"))) {
      return "heavy_rain_advisory";
    }
    if (lower.includes("thunderstorm") || lower.includes("lightning")) {
      return "thunderstorm_advisory";
    }
    if (
      ["marine", "fishing", "sea area", "multi day boat", "multiday boat", "deep sea", "bay of bengal"].some((w) =>
        lower.includes(w)
      )
    ) {
      return "marine_advisory";
    }
    if (lower.includes("forecast") || lower.includes("weather report")) {
      return "general_forecast";
    }
  }
  return null;
}

export function selectUnseenBatch(
  sourceSystem: SourceSystem,
  unseen: FeedItem[],
  maxNew: number
): FeedItem[] {
  if (maxNew <= 0) {
    return [];
  }

  if (sourceSystem === "irrigation_hydrology") {
    const ordered = [...unseen].sort((a, b) => b.published_at.localeCompare(a.published_at));
    const selected: FeedItem[] = [];
    let waterLevelCount = 0;
    for (const item of ordered) {
      const typeKey = resolveBulletinType(sourceSystem, item.title, item.url) || "water_level_report";
      if (typeKey === "water_level_report") {
        if (waterLevelCount >= 1) continue;
        waterLevelCount += 1;
      }
      selected.push(item);
      if (selected.length >= maxNew) break;
    }
    return selected;
  }

  const effectiveMax = sourceSystem === "meteo_tsunami" ? Math.min(maxNew, 2) : maxNew;

  if (effectiveMax <= 0 || unseen.length <= effectiveMax) {
    return unseen;
  }

  // Prioritize the newest unseen item of each distinct bulletin type so repeated
  // general forecasts never starve active thunderstorm/heavy-rain/marine advisories.
  const selected: FeedItem[] = [];
  const seenTypes = new Set<string>();
  const usedUrls = new Set<string>();

  for (const item of unseen) {
    const typeKey = resolveBulletinType(sourceSystem, item.title, item.url) || "unknown";
    if (!seenTypes.has(typeKey)) {
      seenTypes.add(typeKey);
      selected.push(item);
      usedUrls.add(item.url);
      if (selected.length >= effectiveMax) break;
    }
  }

  if (selected.length < effectiveMax) {
    for (const item of unseen) {
      if (usedUrls.has(item.url)) continue;
      selected.push(item);
      usedUrls.add(item.url);
      if (selected.length >= effectiveMax) break;
    }
  }

  selected.sort((a, b) => b.published_at.localeCompare(a.published_at));
  return selected;
}

const TOTAL_TIMEOUT_MS = Math.max(TIMEOUT_MS * 2, 30_000);

export function assertAllowedDmcUrl(rawUrl: string): URL {
  const parsed = new URL(rawUrl, BASE_URL);
  if (parsed.protocol !== "https:") {
    throw new Error(`Disallowed protocol '${parsed.protocol}' for DMC feed URL; HTTPS is required.`);
  }
  if (parsed.username || parsed.password) {
    throw new Error("Disallowed credentials in DMC feed URL.");
  }
  if (parsed.port && parsed.port !== "443") {
    throw new Error(`Disallowed port '${parsed.port}' for DMC feed URL; standard HTTPS port 443 is required.`);
  }
  if (!ALLOWED_DMC_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error(`Disallowed host '${parsed.hostname}'; expected dmc.gov.lk.`);
  }
  return parsed;
}

class FetchStatusError extends Error {
  constructor(
    public readonly status: number,
    url: string
  ) {
    super(`HTTP ${status} fetching ${url}`);
  }
}

function requestOnce(
  targetUrl: URL,
  verifyTls: boolean,
  redirectsLeft: number
): Promise<HttpResponsePayload> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let req: http.ClientRequest | undefined;
    const deadlineTimer = setTimeout(() => {
      const err = new Error(`Request exceeded total deadline of ${TOTAL_TIMEOUT_MS}ms`);
      if (req) {
        req.destroy(err);
      }
      fail(err);
    }, TOTAL_TIMEOUT_MS);
    deadlineTimer.unref?.();

    const succeed = (payload: HttpResponsePayload) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadlineTimer);
      resolve(payload);
    };

    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadlineTimer);
      reject(err);
    };

    const client = targetUrl.protocol === "https:" ? https : http;
    req = client.request(
      targetUrl,
      {
        method: "GET",
        agent: false,
        headers: HEADERS,
        timeout: TIMEOUT_MS,
        ...(targetUrl.protocol === "https:" ? { rejectUnauthorized: verifyTls } : {}),
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          clearTimeout(deadlineTimer);
          if (redirectsLeft <= 0) {
            return fail(new Error("Too many redirects"));
          }
          try {
            const nextUrl = assertAllowedDmcUrl(new URL(res.headers.location, targetUrl).toString());
            requestOnce(nextUrl, verifyTls, redirectsLeft - 1).then(succeed, fail);
          } catch (err) {
            fail(err);
          }
          return;
        }

        if (status >= 400) {
          res.resume();
          return fail(new FetchStatusError(status, targetUrl.toString()));
        }

        const contentLength = Number(res.headers["content-length"]);
        if (Number.isFinite(contentLength) && contentLength > MAX_PAYLOAD_BYTES) {
          res.resume();
          return fail(new Error(`Payload exceeds ${MAX_PAYLOAD_BYTES} bytes limit`));
        }

        const chunks: Buffer[] = [];
        let totalBytes = 0;
        res.on("data", (chunk: Buffer) => {
          totalBytes += chunk.length;
          if (totalBytes > MAX_PAYLOAD_BYTES) {
            req?.destroy(new Error(`Payload exceeds ${MAX_PAYLOAD_BYTES} bytes limit`));
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          const buffer = Buffer.concat(chunks);
          succeed({
            status,
            buffer,
            text: buffer.toString("utf-8"),
          });
        });
        res.on("error", fail);
      }
    );

    req.on("timeout", () => {
      req?.destroy(new Error(`Request timeout after ${TIMEOUT_MS}ms`));
    });
    req.on("error", fail);
    req.end();
  });
}

export async function fetchDmcUrl(
  rawUrl: string,
  sleepFn: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))
): Promise<HttpResponsePayload> {
  const flag = (process.env.DMC_INSECURE_TLS || "").trim().toLowerCase();
  const verifyTls = !["1", "true", "yes", "on"].includes(flag);
  if (!verifyTls) {
    console.warn("[scraper] DMC_INSECURE_TLS is set: SSL certificate verification is DISABLED");
  }

  const targetUrl = assertAllowedDmcUrl(rawUrl);
  let lastErr: unknown;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      return await requestOnce(targetUrl, verifyTls, MAX_REDIRECTS);
    } catch (err) {
      lastErr = err;
      if (err instanceof FetchStatusError) {
        if (err.status !== 429 && !(err.status >= 500 && err.status < 600)) {
          throw err;
        }
      } else if (
        err instanceof Error &&
        (err.message.startsWith("Disallowed ") ||
          err.message === "Too many redirects" ||
          err.message.startsWith("Payload exceeds "))
      ) {
        throw err;
      }
      if (attempt < MAX_ATTEMPTS) {
        const delay = RETRY_BACKOFF_MS * 2 ** (attempt - 1);
        console.info(
          `[scraper] Transient response (${err instanceof Error ? err.message : String(err)}); retry ${attempt}/${MAX_ATTEMPTS} in ${delay}ms`
        );
        await sleepFn(delay);
      }
    }
  }
  throw lastErr;
}

export function isNonEnglish(title: string, href: string): boolean {
  let decodedHref = href;
  try {
    decodedHref = decodeURIComponent(href);
  } catch {
    // Keep raw href if percent-encoding is malformed
  }
  const haystack = `${title} ${href} ${decodedHref}`.toLowerCase();
  if (NON_ENGLISH_MARKERS.some((marker) => haystack.includes(marker))) {
    return true;
  }
  const filename = (decodedHref.split(/[?#]/)[0].split("/").pop() || "").toLowerCase();
  if (NON_ENGLISH_CODE_SUFFIX_RE.test(filename)) {
    return true;
  }
  // Skip links whose title or filename is Sinhala/Tamil script without an English title/stem
  const checkScriptOnly = (raw: string): boolean => {
    const cleaned = raw.replace(/\.pdf$/i, "").replace(/__\d+$/, "");
    const siTaCount = (cleaned.match(SI_TA_SCRIPT_RE) || []).length;
    if (siTaCount < 4) return false;
    return !/[a-z]{4,}/i.test(cleaned);
  };
  return checkScriptOnly(title) || checkScriptOnly(filename);
}

const NON_PDF_EXTENSIONS = new Set([
  ".jpg",
  ".jpeg",
  ".png",
  ".gif",
  ".webp",
  ".bmp",
  ".svg",
  ".tif",
  ".tiff",
  ".doc",
  ".docx",
  ".xls",
  ".xlsx",
  ".ppt",
  ".pptx",
  ".zip",
  ".rar",
  ".7z",
  ".mp4",
  ".mp3",
  ".csv",
  ".txt",
  ".html",
  ".htm",
]);

export function isNonPdfAssetUrl(href: string): boolean {
  const trimmed = href.trim();
  if (!trimmed) return false;
  try {
    const pathname = new URL(trimmed, BASE_URL).pathname.toLowerCase();
    const lastSegment = pathname.split("/").pop() || "";
    const dotIdx = lastSegment.lastIndexOf(".");
    if (dotIdx === -1) return false;
    const ext = lastSegment.slice(dotIdx);
    return NON_PDF_EXTENSIONS.has(ext);
  } catch {
    const clean = trimmed.split(/[?#]/)[0].toLowerCase();
    for (const ext of NON_PDF_EXTENSIONS) {
      if (clean.endsWith(ext)) return true;
    }
    return false;
  }
}

export function isImagePayload(buffer: Buffer): boolean {
  if (buffer.length < 4) return false;
  // JPEG (FF D8 FF)
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return true;
  // PNG (89 50 4E 47)
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return true;
  // GIF (47 49 46 38)
  if (buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x38) return true;
  // WEBP (RIFF....WEBP)
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return true;
  }
  return false;
}

function isValidDownloadLink(href: string, anchorText: string): boolean {
  if (isNonPdfAssetUrl(href)) return false;
  const lowerHref = href.trim().toLowerCase();
  const lowerText = anchorText.trim().toLowerCase();
  return (
    lowerHref.includes(".pdf") ||
    lowerHref.includes("task=download") ||
    lowerText === "download" ||
    lowerText === "pdf"
  );
}

function parsePublishedAt(dateText: string, timeText: string): string | null {
  const datePart = dateText.trim();
  const dateMatch = datePart.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (!dateMatch) return null;
  const y = dateMatch[1];
  const m = dateMatch[2].padStart(2, "0");
  const d = dateMatch[3].padStart(2, "0");

  const rawTime = (timeText || "").trim();
  if (!rawTime) return `${y}-${m}-${d}T00:00:00`;

  const cleaned = rawTime.replace(/\s*(?:hrs?|hours?)\.?$/i, "").trim();
  const timeMatch = cleaned.match(
    /^(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?(?:\s*(a\.?m\.?|p\.?m\.?))?$/i
  );
  if (!timeMatch) return null;
  let hh = Number(timeMatch[1]);
  const mm = Number(timeMatch[2]);
  const ss = Number(timeMatch[3] || "0");
  const mer = timeMatch[4]?.replace(/\./g, "").toLowerCase();
  if (mer === "pm" && hh < 12) hh += 12;
  if (mer === "am" && hh === 12) hh = 0;
  if (hh > 23 || mm > 59 || ss > 59) return null;
  return `${y}-${m}-${d}T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
}

export function extractPdfLinks(html: string): FeedItem[] {
  const $ = loadHtml(html);

  let table = $("table.mtable").first();
  if (!table.length) {
    $("table").each((_, el) => {
      if (table.length) return;
      const header = $(el).find("tr.mhead").first().length
        ? $(el).find("tr.mhead").first()
        : $(el).find("tr").first();
      const labels = header
        .find("td, th")
        .map((__, cell) => $(cell).text().replace(/\s+/g, " ").trim().toLowerCase())
        .get();
      if (labels.some((l) => l === "title") && labels.some((l) => l.includes("date"))) {
        table = $(el);
      }
    });
  }

  if (!table.length) return [];

  const items: FeedItem[] = [];
  table.find("tr").each((_, row) => {
    const cols = $(row).children("td");
    if (cols.length < 3) return;

    let href = "";
    $(row)
      .find("a[href]")
      .each((__, el) => {
        if (href) return;
        const candidateHref = ($(el).attr("href") || "").trim();
        const anchorText = $(el).text().replace(/\s+/g, " ").trim();
        if (candidateHref && isValidDownloadLink(candidateHref, anchorText)) {
          href = candidateHref;
        }
      });
    if (!href) return;

    const title = $(cols[0]).text().replace(/\s+/g, " ").trim();
    if (!title || isNonEnglish(title, href)) return;

    const publishedAt = parsePublishedAt(
      $(cols[1]).text().replace(/\s+/g, " ").trim(),
      $(cols[2]).text().replace(/\s+/g, " ").trim()
    );
    if (!publishedAt) return;

    try {
      const resolvedUrl = new URL(href, BASE_URL).toString();
      items.push({ title, published_at: publishedAt, url: resolvedUrl });
    } catch {
      // Ignore malformed hrefs
    }
  });

  items.sort((a, b) => b.published_at.localeCompare(a.published_at));
  return items;
}

export interface CheckFeedSummary {
  found: number;
  new: Array<{
    title: string;
    published_at: string;
    url: string;
    bulletin_type: string | null;
  }>;
  error: string | null;
}

export async function checkFeeds(
  store: DisasterStore,
  options: {
    fetcher?: (url: string) => Promise<HttpResponsePayload>;
    sleepFn?: (ms: number) => Promise<void>;
    delayMs?: number;
    sources?: SourceSystem[];
  } = {}
): Promise<Record<string, CheckFeedSummary>> {
  const fetcher = options.fetcher ?? ((url) => fetchDmcUrl(url, options.sleepFn));
  const sleepFn = options.sleepFn ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const delayMs = options.delayMs ?? REQUEST_DELAY_MS;
  const targetFeeds =
    options.sources && options.sources.length > 0
      ? DMC_FEEDS.filter((f) => options.sources!.includes(f.source_system))
      : DMC_FEEDS;

  const summary: Record<string, CheckFeedSummary> = {};
  for (let idx = 0; idx < targetFeeds.length; idx++) {
    if (idx > 0 && delayMs > 0) await sleepFn(delayMs);
    const feed = targetFeeds[idx];
    const info: CheckFeedSummary = { found: 0, new: [], error: null };

    try {
      const pageResp = await fetcher(feed.url);
      const items = extractPdfLinks(pageResp.text);
      info.found = items.length;
      for (const item of items) {
        if (!(await store.hasDocumentUrl(item.url))) {
          info.new.push({
            title: item.title,
            published_at: item.published_at,
            url: item.url,
            bulletin_type: resolveBulletinType(feed.source_system, item.title, item.url),
          });
        }
      }
    } catch (err) {
      info.error = shortError(err);
    }

    summary[feed.source_system] = info;
  }
  return summary;
}

export interface PollSourceReport {
  source_system: SourceSystem;
  status: "live" | "degraded";
  found: number;
  ingested: number;
  skipped: number;
  error: string | null;
  results: IngestResult[];
}

export async function pollOnce(
  store: DisasterStore,
  options: {
    fetcher?: (url: string) => Promise<HttpResponsePayload>;
    ingester?: (
      store: DisasterStore,
      opts: {
        sourceSystem: SourceSystem;
        sourceUrl: string;
        pdfBytes: Buffer;
        bulletinType: string | null;
        cacheDir?: string | null;
      }
    ) => Promise<IngestResult>;
    sleepFn?: (ms: number) => Promise<void>;
    delayMs?: number;
    maxNewPerFeed?: number;
    cacheDir?: string | null;
    sources?: SourceSystem[];
  } = {}
): Promise<PollSourceReport[]> {
  const fetcher = options.fetcher ?? ((url) => fetchDmcUrl(url, options.sleepFn));
  const sleepFn = options.sleepFn ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const delayMs = options.delayMs ?? REQUEST_DELAY_MS;
  const maxNew = options.maxNewPerFeed ?? MAX_NEW_PER_FEED;
  const targetFeeds =
    options.sources && options.sources.length > 0
      ? DMC_FEEDS.filter((f) => options.sources!.includes(f.source_system))
      : DMC_FEEDS;
  const ingester =
    options.ingester ??
    ((s, opts) =>
      ingestReport(s, {
        sourceSystem: opts.sourceSystem,
        sourceUrl: opts.sourceUrl,
        pdfBytes: opts.pdfBytes,
        bulletinType: opts.bulletinType,
        cacheDir: opts.cacheDir,
      }));

  const reports: PollSourceReport[] = [];
  let globalAbortReason: string | null = null;

  for (let idx = 0; idx < targetFeeds.length; idx++) {
    const feed = targetFeeds[idx];
    const sourceSystem = feed.source_system;

    if (globalAbortReason) {
      await store.withWriteLock(async () => {
        await store.updateSystemStatus(sourceSystem, false, globalAbortReason);
      });
      reports.push({
        source_system: sourceSystem,
        status: "degraded",
        found: 0,
        ingested: 0,
        skipped: 0,
        error: globalAbortReason,
        results: [],
      });
      continue;
    }

    if (idx > 0 && delayMs > 0) await sleepFn(delayMs);

    const report: PollSourceReport = {
      source_system: sourceSystem,
      status: "live",
      found: 0,
      ingested: 0,
      skipped: 0,
      error: null,
      results: [],
    };

    try {
      const pageResp = await fetcher(feed.url);
      const items = extractPdfLinks(pageResp.text);
      report.found = items.length;

      if (!items.length) {
        const reason = "No eligible English PDF found in feed";
        report.status = "degraded";
        report.error = reason;
        await store.withWriteLock(async () => {
          await store.updateSystemStatus(sourceSystem, false, reason);
        });
        reports.push(report);
        continue;
      }

      const unseenCandidates: typeof items = [];
      for (const item of items) {
        if (!(await store.hasDocumentUrl(item.url)) && !(await store.isUrlInBackoff(item.url))) {
          unseenCandidates.push(item);
        }
      }
      let unseen = unseenCandidates;
      const toUtcMs = (ts: string | null): number =>
        ts ? Date.parse(ts.replace(" ", "T") + (ts.endsWith("Z") ? "" : "Z")) : NaN;
      const itemPublishedMs = (item: FeedItem): number => {
        const utc = parseReportTimestamp(item.published_at.replace("T", " "));
        return utc ? Date.parse(utc.replace(" ", "T") + "Z") : NaN;
      };

      if (unseen.length > 0 && sourceSystem === "irrigation_hydrology") {
        const [latestWaterIssued, latestFloodIssued] = await Promise.all([
          store.getLatestIssuedAtBySource("irrigation_hydrology", ["water_level_report"]),
          store.getLatestIssuedAtBySource(
            ["irrigation_flood", "irrigation_hydrology"],
            ["river_flood_warning", "river_flood_withdrawal"]
          ),
        ]);
        const latestWaterMs = toUtcMs(latestWaterIssued);
        const latestFloodMs = toUtcMs(latestFloodIssued);
        unseen = unseen.filter((item) => {
          const itemMs = itemPublishedMs(item);
          if (!Number.isFinite(itemMs)) return true;
          const bType = resolveBulletinType(sourceSystem, item.title, item.url);
          if (bType === "river_flood_warning" || bType === "river_flood_withdrawal") {
            return !Number.isFinite(latestFloodMs) || itemMs >= latestFloodMs - 48 * 3600_000;
          }
          return !Number.isFinite(latestWaterMs) || itemMs >= latestWaterMs - 24 * 3600_000;
        });
      } else if (unseen.length > 0 && sourceSystem === "irrigation_flood") {
        const latestFloodIssued = await store.getLatestIssuedAtBySource(
          ["irrigation_flood", "irrigation_hydrology"],
          ["river_flood_warning", "river_flood_withdrawal"]
        );
        const latestFloodMs = toUtcMs(latestFloodIssued);
        if (Number.isFinite(latestFloodMs)) {
          unseen = unseen.filter((item) => {
            const itemMs = itemPublishedMs(item);
            return !Number.isFinite(itemMs) || itemMs >= latestFloodMs - 48 * 3600_000;
          });
        }
      } else if (unseen.length > 0 && sourceSystem === "meteo_tsunami") {
        const [latestTsunamiIssued, latestQuakeIssued] = await Promise.all([
          store.getLatestIssuedAtBySource(sourceSystem, ["tsunami_advisory"]),
          store.getLatestIssuedAtBySource(sourceSystem, ["earthquake_bulletin"]),
        ]);
        const latestTsunamiMs = toUtcMs(latestTsunamiIssued);
        const latestQuakeMs = toUtcMs(latestQuakeIssued);
        unseen = unseen.filter((item) => {
          const itemMs = itemPublishedMs(item);
          if (!Number.isFinite(itemMs)) return true;
          const bType = resolveBulletinType(sourceSystem, item.title, item.url);
          if (bType === "earthquake_bulletin") {
            return !Number.isFinite(latestQuakeMs) || itemMs >= latestQuakeMs - 24 * 3600_000;
          }
          return !Number.isFinite(latestTsunamiMs) || itemMs >= latestTsunamiMs - 24 * 3600_000;
        });
      }
      if (!unseen.length) {
        await store.withWriteLock(async () => {
          await store.updateSystemStatus(sourceSystem, true);
        });
        reports.push(report);
        continue;
      }

      const feedMaxNew =
        options.maxNewPerFeed ?? (sourceSystem === "irrigation_hydrology" ? 12 : maxNew);
      unseen = selectUnseenBatch(sourceSystem, unseen, feedMaxNew);

      // Oldest first so the newest bulletin stays active under granular supersession
      const batch = [...unseen].reverse();
      let ok = true;
      let lastReason: string | null = null;

      for (const item of batch) {
        if (delayMs > 0) await sleepFn(delayMs);
        try {
          const pdfResp = await fetcher(item.url);
          const trimmedHead = pdfResp.buffer.subarray(0, 16).toString("utf-8").trimStart();
          if (!trimmedHead.startsWith("%PDF")) {
            if (isImagePayload(pdfResp.buffer)) {
              console.info(
                `[scraper] [${sourceSystem}] Skipping non-PDF image upload '${item.title}' (${item.url})`
              );
              await store.withWriteLock(async () => {
                await store.recordFailedUrl(item.url, "Skipped non-PDF image upload");
              });
              report.skipped += 1;
              continue;
            }
            throw new Error("Downloaded payload is not a valid PDF");
          }
          const bulletinType = resolveBulletinType(sourceSystem, item.title, item.url);
          const ingestSourceSystem: SourceSystem =
            sourceSystem === "irrigation_hydrology" &&
            (bulletinType === "river_flood_warning" || bulletinType === "river_flood_withdrawal")
              ? "irrigation_flood"
              : sourceSystem;
          const result = await ingester(store, {
            sourceSystem: ingestSourceSystem,
            sourceUrl: item.url,
            pdfBytes: pdfResp.buffer,
            bulletinType,
            cacheDir: options.cacheDir,
          });
          if (result.status === "skipped_non_english") {
            await store.withWriteLock(async () => {
              await store.recordFailedUrl(item.url, "Skipped non-English PDF");
            });
            report.results.push(result);
            report.skipped += 1;
            continue;
          }
          await store.withWriteLock(async () => {
            await store.clearFailedUrl(item.url);
          });
          report.results.push(result);
          if (result.status === "ingested") {
            report.ingested += 1;
          } else {
            report.skipped += 1;
          }
        } catch (err) {
          lastReason = shortError(err);
          ok = false;
          console.warn(`[scraper] [${sourceSystem}] Deferred '${item.title}': ${lastReason}`);
          if (isGlobalQuotaOrKeyError(lastReason)) {
            globalAbortReason = lastReason;
            break;
          }
          await store.withWriteLock(async () => {
            await store.recordFailedUrl(item.url, lastReason!);
          });
        }
      }

      report.status = ok ? "live" : "degraded";
      report.error = lastReason;
      await store.withWriteLock(async () => {
        await store.updateSystemStatus(sourceSystem, ok, lastReason);
      });
    } catch (err) {
      const reason = shortError(err);
      report.status = "degraded";
      report.error = reason;
      console.warn(`[scraper] [${sourceSystem}] Poll degraded: ${reason}`);
      await store.withWriteLock(async () => {
        await store.updateSystemStatus(sourceSystem, false, reason);
      });
    }

    reports.push(report);
  }

  return reports;
}
