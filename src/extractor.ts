import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { GoogleGenAI, ThinkingLevel, Type, type Schema } from "@google/genai";
import {
  buildFeedPromptConfig,
  DEFAULT_SYSTEM_INSTRUCTION,
  hasSeaAreaForecast,
  preparePromptText,
  wrapUntrustedDocument,
} from "./feeds/prompts.js";
import { extractPdfText } from "./pdf.js";
import {
  canonicalizeSlSpelling,
  CANONICAL_DISTRICTS,
  CANONICAL_PROVINCES,
  distanceToGeometry,
  DS_CAPITAL_ALIASES,
  DS_ONLY_ALIASES,
  expandMarineZoneTargets,
  expandRiverBasinTargets,
  extractIssuedFromText,
  extractParenNorms,
  inferBulletinType,
  isIgnorableNonPlaceLocation,
  MARINE_ZONE_ALIASES,
  normalizeName,
  parseReportTimestamp,
  PLACE_ALIASES,
  pointInGeometry,
  resolvePlacesByName,
  RIVER_BASIN_ALIASES,
  sanitizeLocalizedHeadline,
  validityPeriodFromText,
} from "./places.js";
import {
  computeSitrepSeverity,
  extractSitrepDistrictTotals,
  reconcileSitrepAlerts,
} from "./sitrep.js";
import {
  DEFAULT_ALERT_TTL_HOURS,
  DisasterStore,
  getDefaultTtlHours,
  isDocActive,
  METRIC_FIELDS,
  type ActiveAlertSnapshotEntry,
} from "./store.js";
import {
  extractAllLatLonsFromText,
  parseFloodWithdrawalBulletin,
  parseGsmbEarthquakeBulletin,
  parseNoTsunamiBulletin,
  parseSubBasinFloodNotice,
  parseWaterLevelReport,
  RIVER_STATION_PLACES,
} from "./waterlevel.js";
import {
  ExtractedReportSchema,
  type AdminLevel,
  type AlertEventRecord,
  type ExtractedAlertItem,
  type ExtractedReport,
  type PlaceRecord,
  type Severity,
  type SourceSystem,
} from "./types.js";

const DEFAULT_GEMINI_MODEL = "gemini-3.1-flash-lite";
const FALLBACK_GEMINI_MODEL = "gemini-2.5-flash-lite";
const GROQ_API_URL = "https://api.groq.com/openai/v1/chat/completions";
const GROQ_MODELS = [
  "openai/gpt-oss-120b",
  "openai/gpt-oss-20b",
  "qwen/qwen3-32b",
];
const GROQ_MAX_PROMPT_CHARS = 20_000;
const DEFAULT_OPENROUTER_MODEL = "openrouter/free";
const OPENROUTER_API_URL = "https://openrouter.ai/api/v1/chat/completions";
const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models";
const OPENROUTER_FREE_FALLBACKS = [
  "google/gemma-4-31b-it:free",
  "google/gemma-4-26b-a4b-it:free",
  "openrouter/free",
];

const LLM_MAX_ATTEMPTS = 2;
const LLM_RETRY_BACKOFF_MS = 2000;
const LLM_RETRYABLE_STATUSES = new Set([500, 502, 503, 504]);
const MAX_OPENROUTER_MODELS_PER_CALL = 6;
const DEFAULT_GEMINI_PRIMARY_TIMEOUT_MS = 75_000;
const DEFAULT_GEMINI_FALLBACK_TIMEOUT_MS = 90_000;
const DEFAULT_HTTP_LLM_TIMEOUT_MS = 90_000;
const VERCEL_GEMINI_TIMEOUT_MS = 25_000;
export { DEFAULT_ALERT_TTL_HOURS };

export function getGeminiRequestTimeoutMs(isFallback = false): number {
  const configured = Number((process.env.GEMINI_REQUEST_TIMEOUT_MS || "").trim());
  if (Number.isFinite(configured) && configured >= 5_000) {
    return Math.floor(configured);
  }
  if (process.env.VERCEL === "1") {
    return VERCEL_GEMINI_TIMEOUT_MS;
  }
  return isFallback ? DEFAULT_GEMINI_FALLBACK_TIMEOUT_MS : DEFAULT_GEMINI_PRIMARY_TIMEOUT_MS;
}

export function getHttpLlmRequestTimeoutMs(): number {
  const configured = Number((process.env.LLM_REQUEST_TIMEOUT_MS || "").trim());
  if (Number.isFinite(configured) && configured >= 5_000) {
    return Math.floor(configured);
  }
  if (process.env.VERCEL === "1") {
    return VERCEL_GEMINI_TIMEOUT_MS;
  }
  return DEFAULT_HTTP_LLM_TIMEOUT_MS;
}

function addHoursUtc(utcTimestamp: string, hours: number): string | null {
  const ms = Date.parse(utcTimestamp.replace(" ", "T") + (utcTimestamp.endsWith("Z") ? "" : "Z"));
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms + hours * 3600_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ` +
    `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`
  );
}

function nativeLevelRank(nativeLevel: string | null | undefined): number {
  const lower = (nativeLevel || "").toLowerCase();
  if (!lower) return 0;
  if (
    lower.includes("level 3") ||
    /\bred\b/.test(lower) ||
    lower.includes("major flood") ||
    lower.includes("critical") ||
    lower.includes("evacuate")
  ) {
    return 3;
  }
  if (
    lower.includes("level 2") ||
    /\bamber\b/.test(lower) ||
    lower.includes("minor flood") ||
    lower.includes("warning") ||
    lower.includes("watch")
  ) {
    return 2;
  }
  if (
    lower.includes("level 1") ||
    /\byellow\b/.test(lower) ||
    lower.includes("alert") ||
    lower.includes("advisory")
  ) {
    return 1;
  }
  return 0;
}

const SUBBASIN_HEADER_RE =
  /\b([a-z]{3,}(?:\s+[a-z]{2,}){0,2})\s+(ganga|oya|aru|river)\s+sub[\s-]*basin(?:\s+(?:in|of)\s+(?:the\s+)?([a-z]{3,}(?:\s+[a-z]{2,}){0,2})\s+(?:ganga|oya|aru|river)(?:\s+basin)?)?/gi;

const SUBBASIN_NOISE_FIRST_WORDS = new Set([
  "for",
  "the",
  "in",
  "of",
  "to",
  "from",
  "and",
  "warning",
  "message",
  "flood",
  "withdrawal",
  "extended",
  "extension",
  "areas",
  "basin",
]);

function extractExplicitSubBasins(text: string): {
  subBasins: string[];
  parentBasins: Set<string>;
} {
  const cleaned = text.replace(/[_-]+/g, " ");
  const subBasins = new Set<string>();
  const parentBasins = new Set<string>();
  SUBBASIN_HEADER_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SUBBASIN_HEADER_RE.exec(cleaned)) !== null) {
    const rawWords = match[1].trim().split(/\s+/);
    while (rawWords.length > 1 && SUBBASIN_NOISE_FIRST_WORDS.has(rawWords[0].toLowerCase())) {
      rawWords.shift();
    }
    const baseName = rawWords.join(" ").trim();
    if (!baseName || SUBBASIN_NOISE_FIRST_WORDS.has(baseName.toLowerCase())) continue;
    const waterType = match[2].toLowerCase() === "river" ? "ganga" : match[2].toLowerCase();
    const key = normalizeName(`${baseName} ${waterType}`);
    if (key.length >= 5) {
      subBasins.add(key);
    }
    if (match[3]) {
      for (const parent of expandRiverBasinTargets(`${match[3]} river`) || []) {
        parentBasins.add(parent);
      }
    }
  }
  return { subBasins: [...subBasins], parentBasins };
}

export function deriveIrrigationFloodScopeKeys(
  stagedAlerts: Array<{ place: PlaceRecord; item: ExtractedAlertItem }>,
  rawText: string,
  sourceUrl: string | null,
  headline: string
): string[] | null {
  const headerText = `${(sourceUrl || "").replace(/[_-]+/g, " ")} ${headline} ${rawText.slice(0, 600)}`;
  const { subBasins: explicitSubBasins, parentBasins: excludedParents } =
    extractExplicitSubBasins(headerText);

  const basins = new Set<string>(explicitSubBasins);
  const directRiverBasinAlerts = new Set<string>();
  for (const { place } of stagedAlerts) {
    if (place.admin_level === "river_basin") {
      directRiverBasinAlerts.add(place.normalized_name);
      basins.add(place.normalized_name);
    }
  }

  const stripSubBasinParentPhrase = (input: string): string =>
    input
      .replace(/[_-]+/g, " ")
      .replace(
        /\b[a-z]{3,}(?:\s+[a-z]{2,}){0,2}\s+(?:ganga|oya|aru|river)\s+sub[\s-]*basin\s+(?:in|of)\s+(?:the\s+)?[a-z]{3,}(?:\s+[a-z]{2,}){0,2}\s+(?:ganga|oya|aru|river)(?:\s+basin)?\b/gi,
        ""
      );

  const addIfNotExcludedParent = (target: string): void => {
    if (
      explicitSubBasins.length > 0 &&
      excludedParents.has(target) &&
      !directRiverBasinAlerts.has(target)
    ) {
      return;
    }
    basins.add(target);
  };

  for (const { item } of stagedAlerts) {
    const cleanedItem = stripSubBasinParentPhrase(
      `${item.location_name} ${item.reason} ${item.source_snippet}`
    );
    for (const target of expandRiverBasinTargets(cleanedItem) || []) {
      addIfNotExcludedParent(target);
    }
  }

  const cleanedDoc = stripSubBasinParentPhrase(
    `${sourceUrl || ""} ${headline} ${rawText.slice(0, 4000)}`
  );
  for (const target of expandRiverBasinTargets(cleanedDoc) || []) {
    addIfNotExcludedParent(target);
  }
  return basins.size > 0 ? [...basins].sort() : null;
}

export function deriveGeneralForecastScopeKeys(
  stagedAlerts: Array<{ place: PlaceRecord }>,
  rawText: string
): string[] {
  const hasSea =
    hasSeaAreaForecast(rawText) || stagedAlerts.some((s) => s.place.admin_level === "marine_zone");
  return hasSea ? ["land", "marine"] : ["land"];
}

export const REGIONAL_MARINE_PCODES = new Set(["LK-SEA-BOB", "LK-SEA-ARB"]);

export function isGraphicalMarineBulletin(
  rawText: string,
  sourceUrl = "",
  bulletinType?: string | null
): boolean {
  const btype = (bulletinType || "").trim().toLowerCase();
  if (btype && btype !== "marine_advisory" && btype !== "advisory") return false;
  const lower = (rawText || "").toLowerCase();
  const urlLower = (sourceUrl || "").toLowerCase();
  const hasFishermenBulletin =
    /\bfishermen\s+bulletin\b/.test(lower) ||
    /fishermen[_-]?bulletin/.test(urlLower) ||
    /\barea\s+under\s+fishermen\s+warning\b/.test(lower);
  if (!hasFishermenBulletin) return false;
  const hasMapLegendCues =
    /\bfor\s+the\s+bay\s+of\s+bengal\s+and\s+arabian\s+sea\b/.test(lower) ||
    /\bforecast\s+for\s+next\s+three\s+days\b/.test(lower) ||
    /\bno\s+warnings?\s+for\s+this\s+category\b/.test(lower) ||
    /\bthese\s+sea\s+areas\s+will\s+be\b/.test(lower);
  return hasMapLegendCues || urlLower.includes("fishermen_bulletin");
}

export function deriveMarineAdvisoryScopeKeys(
  stagedAlerts: Array<{ place: PlaceRecord }>,
  rawText = "",
  sourceUrl = ""
): string[] {
  if (stagedAlerts.length > 0) {
    const scopes = new Set<string>();
    for (const s of stagedAlerts) {
      scopes.add(REGIONAL_MARINE_PCODES.has(s.place.p_code) ? "regional" : "coastal");
    }
    return [...scopes].sort();
  }
  const lower = (rawText || "").toLowerCase();
  const urlLower = (sourceUrl || "").toLowerCase();
  if (
    isGraphicalMarineBulletin(rawText, sourceUrl, "marine_advisory") ||
    /\/fa\d{6,}/i.test(urlLower) ||
    (/\bbay\s+of\s+bengal\b/.test(lower) &&
      /\barabian\s+sea\b/.test(lower) &&
      !/\b(?:puttalam|colombo|galle|hambantota|pottuvil|batticaloa|trincomalee|kankesanthurai|mannar|sea\s+areas\s+around\s+the\s+island)\b/.test(
        lower
      ))
  ) {
    return ["regional"];
  }
  return ["coastal"];
}

export function isExplicitAllNilSitrep(rawText: string): boolean {
  const lower = (rawText || "").toLowerCase();
  const hasTableFooter =
    lower.includes("district total") ||
    lower.includes("grand total") ||
    (lower.includes("district") && lower.includes("families"));
  if (!hasTableFooter) return false;
  const footerCut = Math.min(
    ...[
      lower.indexOf("grand total"),
      lower.indexOf("disaster management centre"),
      lower.indexOf("hot lines"),
    ].filter((idx) => idx !== -1),
    lower.length
  );
  const tableBody = lower.slice(0, footerCut);
  const hasNilRow = /\bnil(?:\s*\|?\s*nil){3,}\b/i.test(tableBody);
  const hasAnyDistrict = SL_DISTRICT_NAMES.some((dist) =>
    new RegExp(`\\b${dist.replace(/\s+/g, "\\s+")}\\b`, "i").test(tableBody)
  );
  return hasNilRow && !hasAnyDistrict;
}

export const SYSTEM_INSTRUCTION = DEFAULT_SYSTEM_INSTRUCTION;

export function enforceFeedSeverity(
  sourceSystem: SourceSystem | string,
  bulletinType: string,
  item: ExtractedAlertItem
): Severity {
  if (sourceSystem === "dmc_sitrep" || bulletinType === "sitrep" || bulletinType === "drought_sitrep") {
    return computeSitrepSeverity(item);
  }

  const level = (item.native_level || "").toLowerCase();
  const reason = (item.reason || "").toLowerCase();

  if (sourceSystem === "nbro_landslide" || bulletinType === "landslide_ew") {
    if (level.includes("level 3") || /\bred\b/.test(level) || level.includes("evacuate")) return "high";
    if (level.includes("level 2") || /\bamber\b/.test(level)) return "high";
    if (level.includes("level 1") || /\byellow\b/.test(level)) return "low";
    return item.severity;
  }

  if (
    bulletinType === "river_flood_warning" ||
    bulletinType === "river_flood_withdrawal" ||
    sourceSystem === "irrigation_flood"
  ) {
    if (/\bred\b/.test(level) || level.includes("major") || level.includes("critical")) return "high";
    if (/\bamber\b/.test(level) || level.includes("minor") || level.includes("alert") || /\byellow\b/.test(level)) {
      return "low";
    }
    return item.severity;
  }

  if (sourceSystem === "irrigation_hydrology" || bulletinType === "water_level_report") {
    if (level.includes("major flood") || /\bred\b/.test(level)) return "high";
    if (
      level.includes("minor flood") ||
      level.includes("alert") ||
      /\bamber\b/.test(level) ||
      /\byellow\b/.test(level)
    ) {
      return "low";
    }
    return item.severity;
  }

  if (
    sourceSystem === "meteo_tsunami" ||
    bulletinType === "tsunami_advisory" ||
    bulletinType === "earthquake_bulletin"
  ) {
    if (bulletinType === "earthquake_bulletin" || item.hazard === "earthquake") {
      const magText = `${item.native_level || ""} ${item.reason || ""}`;
      const magMatch =
        magText.match(/\bM\s*(\d+(?:\.\d+)?)\b/i) ||
        magText.match(/\bMagnitude\s+(?:Around\s+)?(\d+(?:\.\d+)?)\b/i);
      if (magMatch) {
        const mag = Number.parseFloat(magMatch[1]);
        if (Number.isFinite(mag)) {
          return mag >= 5.0 ? "high" : "low";
        }
      }
    }
    if (/\bred\b/.test(level) || level.includes("warning")) return "high";
    if (/\bamber\b/.test(level) || /\byellow\b/.test(level) || level.includes("watch") || level.includes("advisory")) {
      return "low";
    }
    return item.severity;
  }

  if (sourceSystem === "meteo_advisory") {
    if (bulletinType === "marine_advisory") {
      if (/\bred\b/.test(level)) return "high";
      if (/\bamber\b/.test(level) || /\byellow\b/.test(level)) return "low";
      if (
        /\b(?:very rough|deep depression|cyclone|cyclonic storm|severe)\b/.test(level) ||
        /\b(?:very rough|deep depression|cyclone)\b/.test(reason)
      ) {
        return "high";
      }
      if (/\b(?:advisory|fairly rough|caution)\b/.test(level)) return "low";
      if (/\b(?:warning|rough)\b/.test(level)) return "high";
      return item.severity;
    }
    if (bulletinType === "general_forecast") {
      const combined = `${level} ${reason} ${(item.source_snippet || "").toLowerCase()}`;
      if (
        /\bred\b/.test(level) ||
        /\b(?:100|150)\s*mm\b/.test(combined) ||
        /\b(?:6[5-9]|[7-9]\d|1\d\d)\)?\s*kmph\b/.test(combined) ||
        /\bvery\s+rough\b/.test(combined)
      ) {
        return "high";
      }
      if (
        item.hazard === "strong_wind" &&
        /\b5\d\s*[-–]\s*(?:5\d|60)\)?\s*kmph\b/.test(combined) &&
        !/\b(?:very\s+rough|deep\s+depression|cyclone|above\s+60)\b/.test(combined)
      ) {
        return "low";
      }
      if (/\bamber\b/.test(level) || /\byellow\b/.test(level) || /\b75\s*mm\b/.test(combined)) {
        return "low";
      }
      return item.severity;
    }
    // Meteo thunderstorm / lightning / heavy rain / heat advisories: Red = high, Amber / Yellow = low
    if (/\bred\b/.test(level) || level.includes("extreme")) return "high";
    if (/\bamber\b/.test(level) || /\byellow\b/.test(level) || level.includes("watch") || level.includes("advisory")) {
      return "low";
    }
    return item.severity;
  }

  return item.severity;
}

const GEMINI_RESPONSE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    issued_at: {
      type: Type.STRING,
      description: "ISO-8601 timestamp or YYYY-MM-DD HH:MM from report header.",
    },
    expires_at: {
      type: Type.STRING,
      nullable: true,
      description: "ISO-8601 expiration timestamp if 'Valid Until' is stated, else null.",
    },
    bulletin_type: {
      type: Type.STRING,
      nullable: true,
      description:
        "One of: sitrep, drought_sitrep, landslide_ew, general_forecast, heavy_rain_advisory, thunderstorm_advisory, marine_advisory, water_level_report, river_flood_warning, river_flood_withdrawal, tsunami_advisory, earthquake_bulletin, advisory.",
    },
    report_category: {
      type: Type.STRING,
      nullable: true,
      enum: ["early_warning", "situation_report", "routine_forecast"],
      description:
        "Set 'situation_report' for cumulative DMC Situation Reports (impact summary tables with 'District Total' / affected families / damaged houses), 'early_warning' for active hazard warnings/advisories/watch/alert bulletins, or 'routine_forecast' for routine weather forecasts with no active warning.",
    },
    headline_summary: {
      type: Type.STRING,
      description: "One-sentence English summary of the overall bulletin.",
    },
    headline_summary_si: {
      type: Type.STRING,
      nullable: true,
      description: "Clean, natural Unicode Sinhala translation of headline_summary (never copy garbled PDF glyphs).",
    },
    headline_summary_ta: {
      type: Type.STRING,
      nullable: true,
      description: "Clean, natural Unicode Tamil translation of headline_summary (never copy garbled PDF glyphs).",
    },
    alerts: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          location_name: { type: Type.STRING },
          parent_district: { type: Type.STRING, nullable: true },
          admin_level: {
            type: Type.STRING,
            enum: ["province", "district", "ds_division", "marine_zone", "river_basin"],
          },
          hazard: {
            type: Type.STRING,
            enum: [
              "flood",
              "landslide",
              "heavy_rain",
              "strong_wind",
              "lightning",
              "heat",
              "tsunami",
              "earthquake",
              "general_disaster",
            ],
          },
          severity: { type: Type.STRING, enum: ["high", "low"] },
          native_level: { type: Type.STRING },
          reason: { type: Type.STRING },
          source_snippet: { type: Type.STRING },
          affected_families: { type: Type.INTEGER, nullable: true },
          affected_persons: { type: Type.INTEGER, nullable: true },
          deaths: { type: Type.INTEGER, nullable: true },
          injured: { type: Type.INTEGER, nullable: true },
          missing: { type: Type.INTEGER, nullable: true },
          houses_fully_damaged: { type: Type.INTEGER, nullable: true },
          houses_partially_damaged: { type: Type.INTEGER, nullable: true },
          safety_centers: { type: Type.INTEGER, nullable: true },
          rainfall_mm: { type: Type.NUMBER, nullable: true },
          water_level_m: { type: Type.NUMBER, nullable: true },
        },
        required: [
          "location_name",
          "admin_level",
          "hazard",
          "severity",
          "native_level",
          "reason",
          "source_snippet",
        ],
      },
    },
  },
  required: ["issued_at", "headline_summary", "alerts"],
};

export type LlmProviderName = "gemini" | "groq" | "openrouter";

export function getOpenrouterApiKey(): string {
  return (process.env.OPENROUTER_API_KEY || "").trim();
}

export function getOpenrouterModel(): string {
  return (process.env.OPENROUTER_MODEL || "").trim() || DEFAULT_OPENROUTER_MODEL;
}

export function getGroqApiKey(): string {
  return (process.env.GROQ_API_KEY || "").trim();
}

export function getGroqModels(): string[] {
  return [...GROQ_MODELS];
}

export function getGeminiApiKey(): string {
  return (
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_AI_API_KEY ||
    process.env.GOOGLE_API_KEY ||
    process.env.GEMINI_FREE_KEY ||
    ""
  ).trim();
}

export function getGeminiModel(): string {
  return (process.env.GEMINI_MODEL || "").trim() || DEFAULT_GEMINI_MODEL;
}

export function getThinkingConfigForModel(model: string): { thinkingLevel: ThinkingLevel } | undefined {
  if (model === "gemini-3.1-flash-lite") {
    return { thinkingLevel: ThinkingLevel.MINIMAL };
  }
  if (model.startsWith("gemini-4-") || model.startsWith("gemini-3")) {
    return { thinkingLevel: ThinkingLevel.LOW };
  }
  return undefined;
}

export function getLlmProviderOrder(): LlmProviderName[] {
  const configured = (process.env.LLM_PROVIDER || "auto").trim().toLowerCase();
  const hasKey: Record<LlmProviderName, boolean> = {
    gemini: Boolean(getGeminiApiKey()),
    groq: Boolean(getGroqApiKey()),
    openrouter: Boolean(getOpenrouterApiKey()),
  };
  const baseOrder: LlmProviderName[] = ["gemini", "groq", "openrouter"];
  const ordered: LlmProviderName[] =
    configured === "gemini" || configured === "groq" || configured === "openrouter"
      ? [configured, ...baseOrder.filter((p) => p !== configured)]
      : baseOrder;

  const available = ordered.filter((p) => hasKey[p]);
  if (available.length === 0) {
    throw new Error(
      "No LLM API key configured. Set GEMINI_API_KEY, GOOGLE_AI_API_KEY, GROQ_API_KEY, or OPENROUTER_API_KEY as environment variables."
    );
  }
  return available;
}

export function getLlmProvider(): LlmProviderName {
  return getLlmProviderOrder()[0];
}

function getGenAiClient(): GoogleGenAI {
  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY (or GOOGLE_AI_API_KEY) is not set; set it as an environment variable.");
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

class HttpStatusError extends Error {
  constructor(
    public readonly status: number,
    public readonly bodyText: string
  ) {
    super(`HTTP ${status}: ${bodyText.slice(0, 200)}`);
  }
}

export function isRetryableLlmError(err: unknown): boolean {
  const rawMsg =
    err instanceof HttpStatusError
      ? `${err.message} ${err.bodyText}`
      : err && typeof err === "object"
        ? String((err as { message?: string }).message || "")
        : String(err ?? "");
  const upper = rawMsg.toUpperCase();
  if (
    upper.includes("RESOURCE_EXHAUSTED") ||
    upper.includes("QUOTA") ||
    upper.includes("FREE-MODELS-PER-DAY") ||
    upper.includes("API_KEY_INVALID") ||
    upper.includes("API KEY NOT VALID") ||
    upper.includes("PERMISSION_DENIED") ||
    upper.includes("BILLING")
  ) {
    return false;
  }
  if (err instanceof HttpStatusError) {
    if (err.status === 401 || err.status === 402 || err.status === 403) return false;
    return LLM_RETRYABLE_STATUSES.has(err.status);
  }
  if (err && typeof err === "object") {
    const status = (err as { status?: number; code?: number }).status ?? (err as { code?: number }).code;
    if (status === 401 || status === 402 || status === 403) return false;
    if (typeof status === "number" && LLM_RETRYABLE_STATUSES.has(status)) return true;
    if (/\b(?:500|502|503|504)\b|UNAVAILABLE|ETIMEDOUT|ECONNRESET|FETCH FAILED/.test(upper)) {
      return true;
    }
  }
  return false;
}

async function callWithRetry<T>(
  fn: () => Promise<T>,
  sleepFn: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))
): Promise<T> {
  for (let attempt = 1; attempt <= LLM_MAX_ATTEMPTS; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (!isRetryableLlmError(err) || attempt >= LLM_MAX_ATTEMPTS) {
        throw err;
      }
      const delay = LLM_RETRY_BACKOFF_MS * 2 ** (attempt - 1);
      console.warn(
        `[extractor] LLM request failed (${err instanceof Error ? err.message : String(err)}); retry ${attempt}/${LLM_MAX_ATTEMPTS} in ${delay}ms`
      );
      await sleepFn(delay);
    }
  }
  throw new Error("Unreachable: LLM retry loop exhausted");
}

export function stripJsonFences(text: string): string {
  let cleaned = text.trim();
  if (cleaned.startsWith("```")) {
    cleaned = cleaned.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  }
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start !== -1 && end !== -1 && end > start) {
    cleaned = cleaned.slice(start, end + 1);
  }
  return cleaned.trim();
}

const SL_DISTRICT_NAMES = [
  "colombo",
  "gampaha",
  "kalutara",
  "kandy",
  "matale",
  "nuwara eliya",
  "galle",
  "matara",
  "hambantota",
  "jaffna",
  "kilinochchi",
  "mannar",
  "vavuniya",
  "mullaitivu",
  "batticaloa",
  "ampara",
  "trincomalee",
  "kurunegala",
  "puttalam",
  "anuradhapura",
  "polonnaruwa",
  "badulla",
  "monaragala",
  "ratnapura",
  "kegalle",
];

function partsCoOccurInWindow(haystack: string, parts: string[], windowChars = 350): boolean {
  if (!parts.length) return false;
  const positions = parts.map((part) => {
    const hits: number[] = [];
    let idx = haystack.indexOf(part);
    while (idx !== -1 && hits.length < 40) {
      hits.push(idx);
      idx = haystack.indexOf(part, idx + 1);
    }
    return hits;
  });
  if (positions.some((hits) => hits.length === 0)) return false;
  // Anchor on the rarest token to keep search fast and exact
  let anchorIdx = 0;
  for (let i = 1; i < positions.length; i++) {
    if (positions[i].length < positions[anchorIdx].length) {
      anchorIdx = i;
    }
  }
  for (const anchorPos of positions[anchorIdx]) {
    const winStart = Math.max(0, anchorPos - windowChars);
    const winEnd = anchorPos + windowChars;
    const allNear = positions.every((hits) => hits.some((p) => p >= winStart && p <= winEnd));
    if (allNear) return true;
  }
  return false;
}

function partsCoOccurWithAnchor(
  cleanPdf: string,
  parts: string[],
  anchorNeedles: string[],
  windowChars = 350,
  minRatio = 0.75
): boolean {
  if (parts.length === 0 || anchorNeedles.length === 0) return false;
  const anchorPositions: number[] = [];
  for (const needle of anchorNeedles) {
    if (needle.length < 3) continue;
    let idx = cleanPdf.indexOf(needle);
    while (idx !== -1) {
      anchorPositions.push(idx);
      if (anchorPositions.length >= 40) break;
      idx = cleanPdf.indexOf(needle, idx + 1);
    }
    if (anchorPositions.length >= 40) break;
  }
  if (anchorPositions.length === 0) return false;

  const partPositions = parts.map((part) => {
    const hits: number[] = [];
    if (part.length < 3) return hits;
    let idx = cleanPdf.indexOf(part);
    while (idx !== -1) {
      hits.push(idx);
      if (hits.length >= 40) break;
      idx = cleanPdf.indexOf(part, idx + 1);
    }
    return hits;
  });

  const requiredCount = Math.max(Math.min(2, parts.length), Math.ceil(parts.length * minRatio));
  for (const anchorPos of anchorPositions) {
    const winStart = Math.max(0, anchorPos - windowChars);
    const winEnd = anchorPos + windowChars;
    let matchedCount = 0;
    for (const hits of partPositions) {
      if (hits.some((p) => p >= winStart && p <= winEnd)) {
        matchedCount++;
      }
    }
    if (matchedCount >= requiredCount) return true;
  }
  return false;
}

function snippetContainsNumber(snippet: string, value: number, field: string): boolean {
  const escaped = (raw: string) => raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const candidates = new Set<string>();
  const asInt = Math.round(value);
  if (Number.isInteger(value)) {
    candidates.add(String(value));
    candidates.add(value.toLocaleString("en-US"));
  } else {
    candidates.add(String(value));
    candidates.add(value.toFixed(1));
    candidates.add(value.toFixed(2));
    if (Math.abs(value - asInt) < 1e-6) {
      candidates.add(String(asInt));
    }
  }
  // Hydrology reports in ft (e.g. Nagalagam Street) convert ft -> m for water_level_m
  if (field === "water_level_m") {
    const asFeet = value / 0.3048;
    candidates.add(asFeet.toFixed(1));
    candidates.add(asFeet.toFixed(2));
    candidates.add((Math.round(asFeet * 10) / 10).toFixed(1));
    candidates.add((Math.round(asFeet * 10) / 10).toFixed(2));
    if (Math.abs(asFeet - Math.round(asFeet)) < 0.05) {
      candidates.add(String(Math.round(asFeet)));
      candidates.add(`${Math.round(asFeet)}.00`);
    }
  }

  for (const cand of candidates) {
    const re = new RegExp(`(?<![\\d.])${escaped(cand)}(?!\\d)`);
    if (re.test(snippet)) return true;
  }
  // SitRep tables sometimes render 0 as '-' or '–'
  if (value === 0 && /(?:^|[\s|])[-–—](?:$|[\s|])/.test(snippet)) {
    return true;
  }
  return false;
}

function hasEditDistanceAtMostOne(a: string, b: string): boolean {
  const lenDiff = Math.abs(a.length - b.length);
  if (lenDiff > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i += 1;
      j += 1;
    } else {
      edits += 1;
      if (edits > 1) return false;
      if (a.length > b.length) i += 1;
      else if (b.length > a.length) j += 1;
      else {
        i += 1;
        j += 1;
      }
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

const DIRECTIONAL_SUFFIX_RE = /(?:north|south|east|west|central)$/;

function snippetMatchesLocation(
  cleanSnip: string,
  normSnip: string,
  item: ExtractedAlertItem,
  place?: PlaceRecord
): boolean {
  const candidates = new Set<string>();
  const addCandidate = (name: string | null | undefined) => {
    if (!name) return;
    const lower = name.trim().toLowerCase();
    if (lower.length >= 3) candidates.add(lower);
    const norm = normalizeName(name);
    if (norm.length >= 3) candidates.add(norm);
  };

  addCandidate(item.location_name);
  addCandidate(place?.name_en);
  addCandidate(place?.normalized_name);

  const canonSnip = canonicalizeSlSpelling(normSnip);
  if (place) {
    for (const parenNorm of extractParenNorms(place.name_en)) {
      candidates.add(parenNorm);
    }
    for (const [aliasKey, targets] of Object.entries(PLACE_ALIASES)) {
      if (!targets.includes(place.normalized_name)) continue;
      if (targets.length > 1) {
        // Multi-target umbrella aliases (e.g. kothmale -> [kothmaleeast, kothmalewest]) must not
        // verify a specific directional sibling when the snippet explicitly names another sibling.
        const snippetNamesOtherSibling = targets.some((other) => {
          if (other === place.normalized_name) return false;
          const canonOther = canonicalizeSlSpelling(other);
          return normSnip.includes(other) || (canonOther.length >= 4 && canonSnip.includes(canonOther));
        });
        if (snippetNamesOtherSibling) continue;
      }
      candidates.add(aliasKey);
    }
    if (place.admin_level === "ds_division") {
      for (const [aliasKey, targets] of Object.entries(DS_ONLY_ALIASES)) {
        if (targets.includes(place.normalized_name)) {
          candidates.add(aliasKey);
        }
      }
      for (const [aliasKey, targets] of Object.entries(DS_CAPITAL_ALIASES)) {
        if (targets.includes(place.normalized_name)) {
          candidates.add(aliasKey);
        }
      }
      for (const [stationKey, stationInfo] of Object.entries(RIVER_STATION_PLACES)) {
        if (normalizeName(stationInfo.dsDivision) === place.normalized_name) {
          candidates.add(stationKey);
          addCandidate(stationInfo.stationName);
        }
      }
    }
    if (place.admin_level === "river_basin") {
      for (const [aliasKey, targets] of Object.entries(RIVER_BASIN_ALIASES)) {
        if (targets.includes(place.normalized_name)) {
          candidates.add(aliasKey);
        }
      }
    }
    // Marine zones: check MARINE_ZONE_ALIASES (e.g. "deep-sea" -> srilankadeepsea, "palk bay"),
    // full multi-sector coastal corridor expansion ("Kankasanthurai to Galle via Colombo"),
    // and coastal stretch endpoints ("Puttalam to Colombo" in "Puttalam to Hambantota via Colombo")
    if (place.admin_level === "marine_zone") {
      for (const [aliasKey, targets] of Object.entries(MARINE_ZONE_ALIASES)) {
        if (!targets.includes(place.normalized_name)) continue;
        if (aliasKey.length >= 4) {
          candidates.add(aliasKey);
        } else if (new RegExp(`\\b${aliasKey}\\b`, "i").test(cleanSnip)) {
          return true;
        }
      }
      const expandedTargets = expandMarineZoneTargets(cleanSnip);
      if (expandedTargets?.includes(place.normalized_name)) {
        return true;
      }
      const endpoints = place.name_en
        .split(/\s+to\s+/i)
        .map((p) => normalizeName(p))
        .filter((p) => p.length >= 4);
      if (endpoints.length === 2 && endpoints.some((ep) => normSnip.includes(ep))) {
        return true;
      }
    }
  }

  for (const cand of candidates) {
    if (cleanSnip.includes(cand) || normSnip.includes(cand)) {
      return true;
    }
    if (cand.length >= 4) {
      const canonCand = canonicalizeSlSpelling(normalizeName(cand));
      if (canonCand.length >= 4 && canonSnip.includes(canonCand)) {
        return true;
      }
    }
  }

  // Bounded 1-character spelling tolerance for long single-word Sri Lankan place names
  // (e.g. Kandeketiya vs Kandaketiya, Aranayake vs Aranayaka, Bulathkohipitiya vs Bulathkohupitiya).
  // Require same first letter, length >= 7, and no directional suffix to prevent cross-division collisions.
  const snipTokens = cleanSnip
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .map((t) => canonicalizeSlSpelling(normalizeName(t)))
    .filter((t) => t.length >= 7);
  if (snipTokens.length > 0) {
    for (const cand of candidates) {
      if (/\s/.test(cand)) continue;
      const canonCand = canonicalizeSlSpelling(normalizeName(cand));
      if (canonCand.length < 7 || DIRECTIONAL_SUFFIX_RE.test(canonCand)) continue;
      for (const tok of snipTokens) {
        if (tok[0] === canonCand[0] && hasEditDistanceAtMostOne(canonCand, tok)) {
          return true;
        }
      }
    }
  }
  return false;
}

function hasContradictoryDistrict(cleanSnip: string, place?: PlaceRecord): boolean {
  if (!place?.district_name || place.admin_level !== "ds_division") return false;
  const expected = place.district_name.toLowerCase();
  if (cleanSnip.includes(expected) || normalizeName(cleanSnip).includes(normalizeName(expected))) {
    return false;
  }
  // Multi-DS prose lists (e.g. "Divisional Secretariat divisions of Galgamuwa, Ambanpola, ..., Puttalam, and Vanathavilluwa")
  // routinely span two districts and list a district-capital DS name like "Puttalam" alongside peer DS divisions.
  // In those lists, only reject if another district is explicitly qualified as a district ("Puttalam District").
  const commaCount = (cleanSnip.match(/,/g) || []).length;
  const isMultiDsProseList =
    !cleanSnip.includes("|") &&
    (/\b(?:divisional\s+secretariat|d\/?s\s+divisions?)\b/i.test(cleanSnip) || commaCount >= 2);

  // If snippet explicitly names a different Sri Lankan district (and not the DS division itself), reject mismatch
  const placeLower = place.name_en.toLowerCase();
  for (const dist of SL_DISTRICT_NAMES) {
    if (dist === expected || dist === placeLower) continue;
    const distPattern = dist.replace(/\s+/g, "\\s+");
    if (isMultiDsProseList) {
      if (
        new RegExp(`\\b${distPattern}\\s+district\\b|\\bdistrict(?:\\s+of)?\\s*[:-]?\\s*${distPattern}\\b`, "i").test(
          cleanSnip
        )
      ) {
        return true;
      }
      continue;
    }
    if (new RegExp(`\\b${distPattern}\\b`, "i").test(cleanSnip)) {
      return true;
    }
  }
  return false;
}

function hasContradictoryNativeLevel(cleanSnip: string, nativeLevel: string): boolean {
  const claimed = nativeLevel.toLowerCase();
  const levelMatchers: Array<[RegExp, number]> = [
    [/\b(?:level\s*3|red|major\s+flood)\b/i, 3],
    [/\b(?:level\s*2|amber|minor\s+flood)\b/i, 2],
    [/\b(?:level\s*1|yellow)\b/i, 1],
    [/\bnormal\b/i, 0],
  ];
  const extractTiers = (text: string): Set<number> => {
    const tiers = new Set<number>();
    for (const [re, tier] of levelMatchers) {
      if (re.test(text)) tiers.add(tier);
    }
    return tiers;
  };
  const claimedTiers = extractTiers(claimed);
  if (claimedTiers.size === 0) return false;
  const snipTiers = extractTiers(cleanSnip);
  if (snipTiers.size === 0) return false;
  for (const tier of claimedTiers) {
    if (snipTiers.has(tier)) return false;
  }
  return true;
}

const ANAPHORIC_AREA_RE =
  /\b(?:these|those|above|aforementioned|said)\s+(?:areas?|provinces?|districts?|divisions?|places?|regions?|sea\s+areas?)\b/i;

export function verifySnippet(
  snippet: string,
  rawPdfText: string,
  context?: { item: ExtractedAlertItem; place?: PlaceRecord }
): "verified" | "unverified_snippet" {
  const cleanSnip = snippet.replace(/\s+/g, " ").trim().toLowerCase();
  const cleanPdf = rawPdfText.replace(/\s+/g, " ").trim().toLowerCase();
  if (cleanSnip.length < 4 || !cleanPdf) {
    return "unverified_snippet";
  }

  // For marine advisories, coordinate bounds (degree symbols, en-dashes) and sea-area
  // descriptions can differ slightly in PDF extraction, so allow a scoped fallback
  // when exact placement fails.
  const isMarineZone =
    context?.place?.admin_level === "marine_zone" ||
    context?.item?.admin_level === "marine_zone";

  const verbatimIdx = cleanSnip.length >= 6 ? cleanPdf.indexOf(cleanSnip) : -1;
  let matchedInPdf = verbatimIdx !== -1;

  if (!matchedInPdf && (cleanSnip.includes("|") || cleanSnip.includes(","))) {
    const ignored = new Set(["", "all dss", "all ds", "ds division", "ds divisions"]);
    const substantive = cleanSnip
      .split(/[|,;]+/)
      .map((part) => part.replace(/[^a-z0-9\s.-]/g, "").trim())
      .filter((part) => !ignored.has(part) && part.length >= 3);
    if (
      substantive.length > 0 &&
      substantive.some((t) => t.length >= 4) &&
      partsCoOccurInWindow(cleanPdf, substantive, 350)
    ) {
      matchedInPdf = true;
    }
  }

  if (!matchedInPdf && isMarineZone) {
    // Require the SAME canonical marine region to appear in both PDF and snippet
    // (supporting spaced/hyphenated forms like "deep-sea" / "deep sea"), plus
    // substantive context word co-occurrence in the PDF.
    const marineRegionGroups: string[][] = [
      ["deep sea", "deep-sea", "sri lanka deep sea", "srilankadeepsea"],
      ["bay of bengal"],
      ["arabian sea"],
      ["laccadive sea"],
      ["gulf of mannar"],
      ["palk bay", "palk strait"],
    ];
    const sameRegionMatched = marineRegionGroups.some(
      (group) =>
        group.some((token) => cleanPdf.includes(token)) &&
        group.some((token) => cleanSnip.includes(token))
    );
    if (sameRegionMatched) {
      const contextWords = cleanSnip
        .replace(/[^a-z0-9\s]/g, " ")
        .split(/\s+/)
        .filter(
          (w) =>
            w.length >= 4 &&
            !["deep", "area", "areas", "bengal", "arabian", "laccadive", "mannar", "palk", "lanka"].includes(w)
        );
      if (contextWords.length > 0 && contextWords.some((w) => cleanPdf.includes(w))) {
        matchedInPdf = true;
      }
    }
  }

  if (!matchedInPdf) {
    // Fallback for multi-line wrapped SitRep / NBRO rows: require co-occurrence within a local window
    const words = cleanSnip
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 4);
    if (words.length >= 2 && partsCoOccurInWindow(cleanPdf, words, 350)) {
      matchedInPdf = true;
    } else if (words.length >= 3 && context) {
      // Tolerate minor 1-word LLM paraphrase prefixes (e.g. "Specifically Kuchchaveli, Padavisripura, ...")
      // only when the target location itself literally occurs in the same 350-char PDF window alongside >=75% of snippet words.
      const anchorNeedles = new Set<string>();
      const canonTargets = new Set<string>();
      const addAnchor = (raw: string | null | undefined) => {
        if (!raw) return;
        const lower = raw.trim().toLowerCase();
        if (lower.length >= 4) anchorNeedles.add(lower);
        const norm = normalizeName(raw);
        if (norm.length >= 4) {
          anchorNeedles.add(norm);
          const canon = canonicalizeSlSpelling(norm);
          if (canon.length >= 4) canonTargets.add(canon);
        }
      };
      addAnchor(context.item.location_name);
      addAnchor(context.place?.name_en);
      addAnchor(context.place?.normalized_name);
      if (context.place) {
        for (const [aliasKey, targets] of Object.entries(PLACE_ALIASES)) {
          if (targets.includes(context.place.normalized_name) && aliasKey.length >= 4) {
            anchorNeedles.add(aliasKey);
          }
        }
        if (context.place.admin_level === "river_basin") {
          for (const [aliasKey, targets] of Object.entries(RIVER_BASIN_ALIASES)) {
            if (targets.includes(context.place.normalized_name) && aliasKey.length >= 4) {
              anchorNeedles.add(aliasKey);
            }
          }
        }
        if (context.place.admin_level === "marine_zone") {
          for (const [aliasKey, targets] of Object.entries(MARINE_ZONE_ALIASES)) {
            if (targets.includes(context.place.normalized_name) && aliasKey.length >= 4) {
              anchorNeedles.add(aliasKey);
            }
          }
          const marineSurfaceMap: Record<string, string[]> = {
            srilankadeepsea: ["deep-sea", "deep sea", "sri lanka deep sea"],
            bayofbengal: ["bay of bengal"],
            arabiansea: ["arabian sea"],
            laccadivesea: ["laccadive sea"],
            mannartoputtalam: ["gulf of mannar"],
            kankesanthuraitomannar: ["palk bay", "palk strait"],
          };
          for (const phrase of marineSurfaceMap[context.place.normalized_name] ?? []) {
            anchorNeedles.add(phrase);
          }
        }
      }
      for (const word of words) {
        if (canonTargets.has(canonicalizeSlSpelling(word))) {
          anchorNeedles.add(word);
        }
      }
      if (partsCoOccurWithAnchor(cleanPdf, words, [...anchorNeedles], 350, 0.75)) {
        matchedInPdf = true;
      }
    }
  }

  if (!matchedInPdf) {
    return "unverified_snippet";
  }

  if (context) {
    const { item, place } = context;
    const normSnip = normalizeName(snippet);
    let locationMatched = snippetMatchesLocation(cleanSnip, normSnip, item, place);
    let skipContradictoryDistrict = false;
    if (item.hazard === "earthquake" && place) {
      const coordPairs = extractAllLatLonsFromText(cleanSnip);
      const matchedByCoord = coordPairs.some(
        (coords) =>
          pointInGeometry(coords.lon, coords.lat, place.geometry) ||
          (place.admin_level === "ds_division" &&
            distanceToGeometry(coords.lon, coords.lat, place.geometry) <= 0.05)
      );
      if (matchedByCoord) {
        locationMatched = true;
        skipContradictoryDistrict = true;
      }
    }
    if (!locationMatched && verbatimIdx !== -1 && ANAPHORIC_AREA_RE.test(cleanSnip)) {
      // Allow verbatim back-reference snippets (e.g. "Heavy falls above 100 mm are likely at some places in these areas.")
      // ONLY when the named place literally appears in the immediately preceding sentence on the same PDF page.
      let winStart = Math.max(0, verbatimIdx - 450);
      const pageBreakIdx = cleanPdf.lastIndexOf("--- page break ---", verbatimIdx);
      if (pageBreakIdx !== -1 && pageBreakIdx > winStart) {
        winStart = pageBreakIdx + "--- page break ---".length;
      }
      const prevWindow = cleanPdf.slice(winStart, verbatimIdx);
      if (prevWindow && snippetMatchesLocation(prevWindow, normalizeName(prevWindow), item, place)) {
        locationMatched = true;
      }
    }
    if (!locationMatched) {
      return "unverified_snippet";
    }
    if (!skipContradictoryDistrict && hasContradictoryDistrict(cleanSnip, place)) {
      return "unverified_snippet";
    }
    if (hasContradictoryNativeLevel(cleanSnip, item.native_level)) {
      return "unverified_snippet";
    }
    for (const field of METRIC_FIELDS) {
      const val = item[field];
      if (val !== null && val !== undefined && !snippetContainsNumber(snippet, val, field)) {
        return "unverified_snippet";
      }
    }
  }

  return "verified";
}

const MAX_HEADLINE_LENGTH = 400;
const HEADLINE_CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;
// URLs, HTML/XML tags, markdown links, executable schemes, and email addresses
// have no legitimate place in a one-sentence disaster headline.
const HEADLINE_UNSAFE_RE =
  /<\s*\/?\s*[a-z][^>]*>|```|\[[^\]]*\]\([^)]*\)|\b(?:javascript|data|vbscript):|https?:\/\/|\bwww\.|[\w.+-]+@[\w-]+\.[\w.-]+/i;
// Common prompt-injection openers. Verification below is the real control;
// this only catches the most obvious attempts early.
const HEADLINE_INSTRUCTION_RE =
  /\b(?:ignore|disregard|forget|override|bypass)\b[\s\S]{0,40}\b(?:instructions?|prompts?|system\s+(?:prompt|message|rules?))\b/i;

export interface HeadlineVerification {
  ok: boolean;
  reason?: string;
  headline: string;
}

/**
 * Heuristic grounding check for an LLM-generated headline.
 *
 * A headline is generated text, so it cannot be matched verbatim against the
 * PDF like source_snippet. Instead we reject the categories that are never
 * legitimate (markup, links, injection instructions), then require every
 * multi-digit number and every canonical district/province named in the
 * headline to actually occur in the source document. This stops a
 * prompt-injected document from turning the headline into an attacker channel
 * (for example "Evacuate Colombo immediately, visit http://..." or a
 * hallucinated casualty count) while leaving normal paraphrases untouched.
 */
export function verifyHeadline(headline: string, rawText: string): HeadlineVerification {
  const cleaned = headline.replace(HEADLINE_CONTROL_CHARS_RE, " ").replace(/\s+/g, " ").trim();
  if (!cleaned) {
    return { ok: false, reason: "empty", headline: "" };
  }
  if (cleaned.length > MAX_HEADLINE_LENGTH) {
    return {
      ok: false,
      reason: `too_long:${cleaned.length}`,
      headline: cleaned.slice(0, MAX_HEADLINE_LENGTH).trimEnd(),
    };
  }
  if (HEADLINE_UNSAFE_RE.test(cleaned) || HEADLINE_INSTRUCTION_RE.test(cleaned)) {
    return { ok: false, reason: "unsafe_content", headline: cleaned };
  }

  const normalizedSource = rawText.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!normalizedSource || !rawText.trim()) {
    return { ok: true, headline: cleaned };
  }

  // Every 2+ digit number in the headline must appear in the source document.
  // This catches invented casualty/rainfall counts; dates and years are also
  // present in real bulletins, so they pass naturally.
  for (const token of cleaned.match(/\d[\d,]{1,}/g) ?? []) {
    const digits = token.replace(/,/g, "");
    if (!normalizedSource.includes(digits)) {
      return { ok: false, reason: `number_not_in_source:${token}`, headline: cleaned };
    }
  }

  // Named districts/provinces must occur in the source. Fall back to the
  // longest word to tolerate multi-word names (e.g. "Nuwara Eliya" vs a
  // source that only repeats "Nuwara Eliya" as one token after normalization).
  for (const place of [...CANONICAL_PROVINCES, ...CANONICAL_DISTRICTS]) {
    const escaped = place.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (!new RegExp(`\\b${escaped}\\b`, "i").test(cleaned)) continue;
    if (normalizedSource.includes(normalizeName(place))) continue;
    const longestWord = place.split(/\s+/).sort((a, b) => b.length - a.length)[0] ?? "";
    if (longestWord && normalizedSource.includes(normalizeName(longestWord))) continue;
    return { ok: false, reason: `place_not_in_source:${place}`, headline: cleaned };
  }

  return { ok: true, headline: cleaned };
}

const BULLETIN_FALLBACK_LABELS: Record<string, string> = {
  sitrep: "Disaster situation report",
  drought_sitrep: "Drought situation report",
  landslide_ew: "Landslide early warning",
  general_forecast: "Weather forecast",
  heavy_rain_advisory: "Heavy rain advisory",
  thunderstorm_advisory: "Thunderstorm advisory",
  marine_advisory: "Marine advisory",
  water_level_report: "Water level report",
  river_flood_warning: "River flood warning",
  river_flood_withdrawal: "River flood warning withdrawal",
  tsunami_advisory: "Tsunami advisory",
  earthquake_bulletin: "Earthquake bulletin",
  advisory: "Disaster advisory",
};

/**
 * Deterministic, grounded headline used when an LLM headline fails
 * verification. Prefers a verified source snippet (which is already proven to
 * occur verbatim in the PDF) so the public headline can never carry
 * unverifiable claims.
 */
export function buildFallbackHeadline(
  bulletinType: string,
  stagedAlerts: Array<{ item: { source_snippet: string }; verificationStatus: string }>
): string {
  const label = BULLETIN_FALLBACK_LABELS[bulletinType] ?? "Disaster bulletin";
  const verified = stagedAlerts.find((entry) => entry.verificationStatus === "verified");
  const snippet = verified?.item.source_snippet.replace(/\s+/g, " ").trim() ?? "";
  if (snippet.length >= 12) {
    const clipped = snippet.length > 220 ? `${snippet.slice(0, 217).trimEnd()}...` : snippet;
    return `${label}: ${clipped}`;
  }
  return `${label} issued for Sri Lanka.`;
}

export { buildFeedPromptConfig, preparePromptText };

export function hasStructuredLocationTable(rawText: string, bulletinType: string): boolean {
  const lower = rawText.toLowerCase();
  if (bulletinType === "sitrep" || bulletinType === "drought_sitrep") {
    const hasTableHeaders =
      (lower.includes("district") && lower.includes("families")) ||
      lower.includes("district total");
    if (!hasTableHeaders) return false;
    // All-Nil SitReps (e.g. "Nil Nil Nil ... District Total") with no Sri Lankan district rows
    // in the table body legitimately produce 0 alerts and must not fail the quality guard.
    const footerCut = Math.min(
      ...[
        lower.indexOf("grand total"),
        lower.indexOf("disaster management centre"),
        lower.indexOf("hot lines"),
      ].filter((idx) => idx !== -1),
      lower.length
    );
    const tableBody = lower.slice(0, footerCut);
    const hasNilRow = /\bnil(?:\s*\|?\s*nil){3,}\b/i.test(tableBody);
    const hasAnyDistrict = SL_DISTRICT_NAMES.some((dist) =>
      new RegExp(`\\b${dist.replace(/\s+/g, "\\s+")}\\b`, "i").test(tableBody)
    );
    if (hasNilRow && !hasAnyDistrict) {
      return false;
    }
    return true;
  }
  if (bulletinType === "landslide_ew") {
    return (
      lower.includes("level 1") ||
      lower.includes("level 2") ||
      lower.includes("level 3") ||
      lower.includes("divisional secretariat")
    );
  }
  if (bulletinType === "thunderstorm_advisory" || bulletinType === "heavy_rain_advisory") {
    return lower.includes("areas likely affected") && lower.includes("ds division");
  }
  return false;
}

export function validateMetricBounds(item: ExtractedAlertItem): string | null {
  const intBounds: Record<string, [number, number]> = {
    affected_families: [0, 500_000],
    affected_persons: [0, 2_000_000],
    deaths: [0, 50_000],
    injured: [0, 100_000],
    missing: [0, 50_000],
    houses_fully_damaged: [0, 500_000],
    houses_partially_damaged: [0, 500_000],
    safety_centers: [0, 5_000],
  };

  for (const [field, [low, high]] of Object.entries(intBounds)) {
    const val = item[field as keyof ExtractedAlertItem] as number | null | undefined;
    if (val !== null && val !== undefined && (val < low || val > high)) {
      return `Metric ${field}=${val} outside bounds [${low}, ${high}]`;
    }
  }

  if (item.rainfall_mm !== null && item.rainfall_mm !== undefined) {
    if (item.rainfall_mm < 0 || item.rainfall_mm > 2_000) {
      return `Metric rainfall_mm=${item.rainfall_mm} outside bounds [0, 2000]`;
    }
  }

  if (item.water_level_m !== null && item.water_level_m !== undefined) {
    if (item.water_level_m < -5 || item.water_level_m > 100) {
      return `Metric water_level_m=${item.water_level_m} outside bounds [-5, 100]`;
    }
  }

  return null;
}

export class PlaceResolver {
  constructor(private readonly allPlaces: PlaceRecord[]) {}

  resolveMany(
    rawName: string,
    adminLevel: AdminLevel,
    parentDistrict: string | null = null
  ): PlaceRecord[] {
    return resolvePlacesByName(this.allPlaces, rawName, [adminLevel], parentDistrict, 85);
  }

  resolve(
    rawName: string,
    adminLevel: AdminLevel,
    parentDistrict: string | null = null
  ): PlaceRecord | null {
    const matches = this.resolveMany(rawName, adminLevel, parentDistrict);
    return matches[0] ?? null;
  }
}

let cachedDynamicFreeModels: { fetchedAt: number; models: string[] } | null = null;

async function getOpenrouterCandidateModels(): Promise<string[]> {
  const configured = (process.env.OPENROUTER_MODEL || "").trim();
  if (configured && configured !== DEFAULT_OPENROUTER_MODEL) {
    return [configured];
  }

  const candidates = new Set<string>(OPENROUTER_FREE_FALLBACKS);
  const now = Date.now();
  if (!cachedDynamicFreeModels || now - cachedDynamicFreeModels.fetchedAt > 30 * 60_000) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      try {
        const res = await fetch(OPENROUTER_MODELS_URL, { signal: controller.signal });
        if (res.ok) {
          const json = (await res.json()) as {
            data?: Array<{ id?: string; context_length?: number }>;
          };
          const dynamic = (json.data || [])
            .filter(
              (m) =>
                typeof m.id === "string" &&
                m.id.endsWith(":free") &&
                (m.context_length ?? 0) >= 64_000
            )
            .map((m) => m.id!);
          cachedDynamicFreeModels = { fetchedAt: now, models: dynamic };
        }
      } finally {
        clearTimeout(timer);
      }
    } catch {
      // Ignore catalog fetch error and use static free fallback list
    }
  }

  for (const id of cachedDynamicFreeModels?.models ?? []) {
    candidates.add(id);
  }
  return [...candidates];
}

function buildOpenAiCompatibleJsonSystemPrompt(baseInstruction: string): string {
  return `${baseInstruction}\n\nReturn ONLY a single valid JSON object (no markdown fences, no commentary) with keys:
- issued_at (string), expires_at (string|null)
- bulletin_type: one of "sitrep" | "drought_sitrep" | "landslide_ew" | "general_forecast" | "heavy_rain_advisory" | "thunderstorm_advisory" | "marine_advisory" | "water_level_report" | "river_flood_warning" | "river_flood_withdrawal" | "tsunami_advisory" | "earthquake_bulletin" | "advisory"
- report_category: one of "early_warning" | "situation_report" | "routine_forecast" | null
- headline_summary (string, concise English), headline_summary_si (string|null, clean Unicode Sinhala translation), headline_summary_ta (string|null, clean Unicode Tamil translation)
- alerts: array of {location_name, parent_district, admin_level ("province"|"district"|"ds_division"|"marine_zone"|"river_basin"), hazard ("flood"|"landslide"|"heavy_rain"|"strong_wind"|"lightning"|"heat"|"tsunami"|"earthquake"|"general_disaster"), severity ("high"|"low"), native_level, reason, source_snippet, affected_families, affected_persons, deaths, injured, missing, houses_fully_damaged, houses_partially_damaged, safety_centers, rainfall_mm, water_level_m}.`;
}

export async function extractWithGroq(
  rawText: string,
  sourceSystem: string,
  options: { systemInstruction?: string; userPrompt?: string; fetchFn?: typeof fetch } = {}
): Promise<ExtractedReport> {
  const apiKey = getGroqApiKey();
  if (!apiKey) {
    throw new Error("GROQ_API_KEY is not set; set it as an environment variable.");
  }

  const baseInstruction =
    options.systemInstruction || buildFeedPromptConfig(rawText, sourceSystem).systemInstruction;
  const systemPrompt = buildOpenAiCompatibleJsonSystemPrompt(baseInstruction);
  const userPrompt =
    options.userPrompt ||
    `Extract disaster alert data from this ${sourceSystem} document:\n\n${wrapUntrustedDocument(rawText)}`;
  const fetchImpl = options.fetchFn ?? fetch;
  const headers = {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
  };

  const timeoutMs = getHttpLlmRequestTimeoutMs();
  const post = async (payload: Record<string, unknown>) => {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    try {
      const res = await fetchImpl(GROQ_API_URL, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      const text = await res.text();
      if (!res.ok && !(res.status === 400 && text.toLowerCase().includes("response_format"))) {
        throw new HttpStatusError(res.status, text);
      }
      return { status: res.status, text };
    } catch (err) {
      if (timedOut) {
        throw new Error(`Groq request timed out after ${timeoutMs}ms`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  };

  let lastErr: unknown = new Error("No Groq models succeeded.");

  for (const model of GROQ_MODELS) {
    const basePayload = {
      model,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
      temperature: 0.0,
    };

    try {
      let resp = await post({ ...basePayload, response_format: { type: "json_object" } });
      if (resp.status === 400 && resp.text.toLowerCase().includes("response_format")) {
        resp = await post(basePayload);
      }
      if (resp.status >= 400) {
        throw new HttpStatusError(resp.status, resp.text);
      }

      const data = JSON.parse(resp.text) as {
        choices?: Array<{ message?: { content?: string | Array<{ text?: string }> } }>;
      };
      let content = data.choices?.[0]?.message?.content ?? "";
      if (Array.isArray(content)) {
        content = content.map((part) => part?.text || "").join("");
      }
      const parsed = JSON.parse(stripJsonFences(content));
      const validated = ExtractedReportSchema.parse(parsed);
      console.info(`[extractor] Groq succeeded using model '${model}'.`);
      return validated;
    } catch (err) {
      lastErr = err;
      if (
        err instanceof HttpStatusError &&
        (err.status === 401 || err.status === 402 || err.status === 403)
      ) {
        throw err;
      }
      console.warn(
        `[extractor] Groq model '${model}' failed (${err instanceof Error ? err.message : String(err)}); trying next Groq model.`
      );
    }
  }

  throw lastErr;
}

export async function extractWithOpenRouter(
  rawText: string,
  sourceSystem: string,
  options: { systemInstruction?: string; userPrompt?: string; fetchFn?: typeof fetch } = {}
): Promise<ExtractedReport> {
  const apiKey = getOpenrouterApiKey();
  if (!apiKey) {
    throw new Error("OPENROUTER_API_KEY is not set; set it as an environment variable.");
  }

  const baseInstruction =
    options.systemInstruction || buildFeedPromptConfig(rawText, sourceSystem).systemInstruction;
  const systemPrompt = buildOpenAiCompatibleJsonSystemPrompt(baseInstruction);
  const userPrompt =
    options.userPrompt ||
    `Extract disaster alert data from this ${sourceSystem} document:\n\n${wrapUntrustedDocument(rawText)}`;
  const fetchImpl = options.fetchFn ?? fetch;
  const headers = {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
    "HTTP-Referer": "https://github.com/janidu-chamod/weather-api",
    "X-Title": "Sri Lanka Disaster & Weather Alerts API",
  };

  const timeoutMs = getHttpLlmRequestTimeoutMs();
  const post = async (payload: Record<string, unknown>) => {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    try {
      const res = await fetchImpl(OPENROUTER_API_URL, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      const text = await res.text();
      if (!res.ok && !(res.status === 400 && text.toLowerCase().includes("response_format"))) {
        throw new HttpStatusError(res.status, text);
      }
      return { status: res.status, text };
    } catch (err) {
      if (timedOut) {
        throw new Error(`OpenRouter request timed out after ${timeoutMs}ms`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  };

  const candidateModels = (await getOpenrouterCandidateModels()).slice(0, MAX_OPENROUTER_MODELS_PER_CALL);
  let lastErr: unknown = new Error("No OpenRouter free models succeeded.");

  for (const model of candidateModels) {
    const basePayload = {
      model,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
      temperature: 0.0,
    };

    try {
      let resp = await post({ ...basePayload, response_format: { type: "json_object" } });
      if (resp.status === 400 && resp.text.toLowerCase().includes("response_format")) {
        resp = await post(basePayload);
      }
      if (resp.status >= 400) {
        throw new HttpStatusError(resp.status, resp.text);
      }

      const data = JSON.parse(resp.text) as {
        choices?: Array<{ message?: { content?: string | Array<{ text?: string }> } }>;
      };
      let content = data.choices?.[0]?.message?.content ?? "";
      if (Array.isArray(content)) {
        content = content.map((part) => part?.text || "").join("");
      }
      const parsed = JSON.parse(stripJsonFences(content));
      const validated = ExtractedReportSchema.parse(parsed);
      console.info(`[extractor] OpenRouter succeeded using free model '${model}'.`);
      return validated;
    } catch (err) {
      lastErr = err;
      if (
        err instanceof HttpStatusError &&
        (err.status === 401 ||
          err.status === 402 ||
          err.status === 403 ||
          (err.status === 429 && err.bodyText.includes("free-models-per-day")))
      ) {
        // Account-level auth/billing/quota error; abort immediately instead of hammering remaining models
        throw err;
      }
      console.warn(
        `[extractor] OpenRouter model '${model}' failed (${err instanceof Error ? err.message : String(err)}); trying next free model.`
      );
    }
  }

  throw lastErr;
}

export function isGeminiModelUnavailableError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const status = (err as { status?: number; code?: number }).status ?? (err as { code?: number }).code;
  if (status === 404) return true;
  const msg = String((err as { message?: string }).message || "").toLowerCase();
  return (
    msg.includes("not found for api version") ||
    msg.includes("is not supported for generatecontent") ||
    msg.includes("unknown model") ||
    msg.includes("invalid model") ||
    (msg.includes("model") && msg.includes("not found"))
  );
}

export function isGeminiOverloadedError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const status = (err as { status?: number; code?: number }).status ?? (err as { code?: number }).code;
  if (status === 503 || status === 504) return true;
  const name = String((err as { name?: string }).name || "").toLowerCase();
  if (name === "aborterror") return true;
  const msg = String((err as { message?: string }).message || "").toLowerCase();
  return (
    /\b(?:503|504)\b/.test(msg) ||
    msg.includes("unavailable") ||
    msg.includes("high demand") ||
    msg.includes("overloaded") ||
    msg.includes("timed out") ||
    msg.includes("deadline exceeded") ||
    msg.includes("aborted")
  );
}

export function isGeminiQuotaError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const status = (err as { status?: number; code?: number }).status ?? (err as { code?: number }).code;
  if (status === 429) return true;
  const upper = String((err as { message?: string }).message || "").toUpperCase();
  return (
    /\b429\b/.test(upper) ||
    upper.includes("RESOURCE_EXHAUSTED") ||
    upper.includes("QUOTA") ||
    upper.includes("RATE LIMIT") ||
    upper.includes("TOO MANY REQUESTS")
  );
}

export function getGeminiFallbackModel(primaryModel: string): string {
  return primaryModel === DEFAULT_GEMINI_MODEL ? FALLBACK_GEMINI_MODEL : DEFAULT_GEMINI_MODEL;
}

async function generateGeminiJsonWithFallback(
  ai: GoogleGenAI,
  contents: Parameters<GoogleGenAI["models"]["generateContent"]>[0]["contents"],
  systemInstruction: string
): Promise<ExtractedReport> {
  const primaryModel = getGeminiModel();
  const callModel = async (modelName: string, isFallback: boolean) => {
    const thinkingConfig = getThinkingConfigForModel(modelName);
    const timeoutMs = getGeminiRequestTimeoutMs(isFallback);
    return await callWithRetry(async () => {
      const controller = new AbortController();
      let timedOut = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          ai.models
            .generateContent({
              model: modelName,
              contents,
              config: {
                systemInstruction,
                responseMimeType: "application/json",
                responseSchema: GEMINI_RESPONSE_SCHEMA,
                abortSignal: controller.signal,
                ...(thinkingConfig ? { thinkingConfig } : {}),
              },
            })
            .catch((err) => {
              if (timedOut) {
                throw new Error(`Gemini request timed out after ${timeoutMs}ms`);
              }
              throw err;
            }),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              timedOut = true;
              controller.abort();
              reject(new Error(`Gemini request timed out after ${timeoutMs}ms`));
            }, timeoutMs);
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    });
  };

  let response;
  try {
    response = await callModel(primaryModel, false);
  } catch (err) {
    const fallbackModel = getGeminiFallbackModel(primaryModel);
    const shouldFallback =
      fallbackModel !== primaryModel &&
      (isGeminiQuotaError(err) || isGeminiModelUnavailableError(err) || isGeminiOverloadedError(err));
    if (shouldFallback) {
      console.warn(
        `[extractor] Gemini model '${primaryModel}' failed (${err instanceof Error ? err.message : String(err)}); falling back to '${fallbackModel}'.`
      );
      response = await callModel(fallbackModel, true);
    } else {
      throw err;
    }
  }

  const parsed = JSON.parse(stripJsonFences(response.text ?? "{}"));
  return ExtractedReportSchema.parse(parsed);
}

export async function extractWithGemini(
  rawText: string,
  sourceSystem: string,
  options: { systemInstruction?: string; userPrompt?: string } = {}
): Promise<ExtractedReport> {
  const ai = getGenAiClient();
  const systemInstruction =
    options.systemInstruction || buildFeedPromptConfig(rawText, sourceSystem).systemInstruction;
  const contents =
    options.userPrompt ||
    `Extract disaster alert data from this ${sourceSystem} document:\n\n${wrapUntrustedDocument(rawText)}`;
  return generateGeminiJsonWithFallback(ai, contents, systemInstruction);
}

export interface TextExtractionProviderOverrides {
  gemini?: (rawText: string, sourceSystem: string, opts: { systemInstruction?: string; userPrompt?: string }) => Promise<ExtractedReport>;
  groq?: (rawText: string, sourceSystem: string, opts: { systemInstruction?: string; userPrompt?: string }) => Promise<ExtractedReport>;
  openrouter?: (rawText: string, sourceSystem: string, opts: { systemInstruction?: string; userPrompt?: string }) => Promise<ExtractedReport>;
}

export async function extractTextWithProviderChain(
  preparedText: string,
  sourceSystem: string,
  llmOpts: { systemInstruction?: string; userPrompt?: string },
  overrides: TextExtractionProviderOverrides = {}
): Promise<ExtractedReport> {
  const providers = getLlmProviderOrder();
  let lastErr: unknown = new Error("No LLM provider succeeded.");

  for (let i = 0; i < providers.length; i++) {
    const provider = providers[i];
    const hasMoreProviders = i < providers.length - 1;

    if (provider === "groq" && preparedText.length > GROQ_MAX_PROMPT_CHARS && hasMoreProviders) {
      console.info(
        `[extractor] Skipping Groq (${preparedText.length} chars exceeds ${GROQ_MAX_PROMPT_CHARS}-char free TPM budget); trying next provider.`
      );
      continue;
    }

    try {
      if (provider === "gemini") {
        return await (overrides.gemini ?? extractWithGemini)(preparedText, sourceSystem, llmOpts);
      }
      if (provider === "groq") {
        return await (overrides.groq ?? extractWithGroq)(preparedText, sourceSystem, llmOpts);
      }
      return await (overrides.openrouter ?? extractWithOpenRouter)(preparedText, sourceSystem, llmOpts);
    } catch (err) {
      lastErr = err;
      if (hasMoreProviders) {
        console.warn(
          `[extractor] Provider '${provider}' failed (${err instanceof Error ? err.message : String(err)}); falling back to '${providers[i + 1]}'.`
        );
      }
    }
  }

  throw lastErr;
}

export interface PdfExtractionOverrides extends TextExtractionProviderOverrides {
  geminiPdfVision?: (
    pdfBytes: Uint8Array | Buffer,
    sourceSystem: string,
    feedProfile: string,
    systemInstruction: string,
    userPrompt: string
  ) => Promise<ExtractedReport>;
}

export async function extractReportFromPdf(
  pdfBytes: Uint8Array | Buffer,
  rawText: string,
  sourceSystem: string,
  bulletinType?: string | null,
  sourceUrl = "",
  allPlaces?: PlaceRecord[],
  overrides: PdfExtractionOverrides = {}
): Promise<ExtractedReport> {
  if (rawText.trim().length >= 50) {
    if (
      bulletinType === "water_level_report" ||
      (sourceSystem === "irrigation_hydrology" &&
        bulletinType !== "river_flood_warning" &&
        bulletinType !== "river_flood_withdrawal")
    ) {
      const deterministic = parseWaterLevelReport(rawText);
      if (deterministic) return deterministic;
    }
    if (
      sourceSystem === "meteo_tsunami" ||
      bulletinType === "tsunami_advisory" ||
      bulletinType === "earthquake_bulletin"
    ) {
      const earthquake = parseGsmbEarthquakeBulletin(rawText, allPlaces);
      if (earthquake) return earthquake;
      const deterministic = parseNoTsunamiBulletin(rawText);
      if (deterministic) return deterministic;
    }
    if (
      sourceSystem === "irrigation_flood" ||
      bulletinType === "river_flood_withdrawal" ||
      bulletinType === "river_flood_warning"
    ) {
      const withdrawal = parseFloodWithdrawalBulletin(rawText, sourceUrl);
      if (withdrawal) return withdrawal;
      const subBasin = parseSubBasinFloodNotice(rawText);
      if (subBasin) return subBasin;
    }

    const promptConfig = buildFeedPromptConfig(rawText, sourceSystem, bulletinType);
    if (
      pdfBytes &&
      pdfBytes.length > 0 &&
      isGraphicalMarineBulletin(rawText, sourceUrl, bulletinType)
    ) {
      const visionPrompt =
        `${promptConfig.userPrompt}\n\n` +
        "[CRITICAL VISUAL CHECK: This Fishermen bulletin contains a color/pattern-shaded 3-day map on Page 2. " +
        "Inspect the PDF graphics directly alongside the legend text above. ONLY emit sea areas that actually show shaded " +
        "warning/caution patterns on the map, NEVER emit blank/unshaded sea basins like Arabian Sea when white, and ignore " +
        "any legend category labeled 'No Warnings for this category'.]";
      if (overrides.geminiPdfVision) {
        return overrides.geminiPdfVision(
          pdfBytes,
          sourceSystem,
          promptConfig.feedProfile,
          promptConfig.systemInstruction,
          visionPrompt
        );
      }
      if (getGeminiApiKey()) {
        console.info(`[extractor] Graphical Fishermen marine bulletin detected; routing PDF to Gemini vision`);
        const ai = getGenAiClient();
        const base64Pdf = Buffer.from(pdfBytes).toString("base64");
        return generateGeminiJsonWithFallback(
          ai,
          {
            parts: [
              { text: visionPrompt },
              { inlineData: { mimeType: "application/pdf", data: base64Pdf } },
            ],
          },
          promptConfig.systemInstruction
        );
      }
      console.warn(
        "[extractor] Graphical Fishermen marine bulletin detected without GEMINI_API_KEY; falling back to text extraction."
      );
    }

    const llmOpts = {
      systemInstruction: promptConfig.systemInstruction,
      userPrompt: promptConfig.userPrompt,
    };
    return extractTextWithProviderChain(promptConfig.preparedText, sourceSystem, llmOpts, overrides);
  }

  if (overrides.geminiPdfVision) {
    const feedConfig = buildFeedPromptConfig("", sourceSystem, bulletinType);
    return overrides.geminiPdfVision(
      pdfBytes,
      sourceSystem,
      feedConfig.feedProfile,
      feedConfig.systemInstruction,
      `Extract disaster alert data from this scanned ${sourceSystem} (${feedConfig.feedProfile}) PDF document:`
    );
  }

  if (!getGeminiApiKey()) {
    throw new Error(
      "This PDF has no extractable text; GEMINI_API_KEY is required for the scanned-PDF vision fallback."
    );
  }

  console.info(`[extractor] Low text yield (${rawText.length} chars); using Gemini PDF vision fallback`);
  const ai = getGenAiClient();
  const feedConfig = buildFeedPromptConfig("", sourceSystem, bulletinType);
  const base64Pdf = Buffer.from(pdfBytes).toString("base64");

  return generateGeminiJsonWithFallback(
    ai,
    {
      parts: [
        { text: `Extract disaster alert data from this scanned ${sourceSystem} (${feedConfig.feedProfile}) PDF document:` },
        { inlineData: { mimeType: "application/pdf", data: base64Pdf } },
      ],
    },
    feedConfig.systemInstruction
  );
}

const DEFAULT_CACHE_MAX_ENTRIES = 100;
const DEFAULT_CACHE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export interface CachePruneOptions {
  maxEntries?: number;
  maxAgeMs?: number;
  nowMs?: number;
  protectedHash?: string | null;
}

export function pruneCache(cacheDir: string, options: CachePruneOptions = {}): number {
  const maxEntries =
    options.maxEntries !== undefined && Number.isFinite(options.maxEntries) && options.maxEntries > 0
      ? Math.floor(options.maxEntries)
      : DEFAULT_CACHE_MAX_ENTRIES;
  const maxAgeMs =
    options.maxAgeMs !== undefined && Number.isFinite(options.maxAgeMs) && options.maxAgeMs > 0
      ? options.maxAgeMs
      : DEFAULT_CACHE_MAX_AGE_MS;
  const nowMs = options.nowMs ?? Date.now();
  const protectedHash = options.protectedHash?.toLowerCase() ?? null;

  const resolvedBase = path.resolve(cacheDir);
  if (!fs.existsSync(resolvedBase)) return 0;

  const groups = new Map<string, { mtimeMs: number; files: string[] }>();
  for (const name of fs.readdirSync(resolvedBase)) {
    const match = /^([a-f0-9]{64})\.(pdf|json)$/i.exec(name);
    if (!match) continue;
    const stem = match[1].toLowerCase();
    const target = path.resolve(resolvedBase, name);
    if (!target.startsWith(resolvedBase + path.sep)) continue;
    const stat = fs.statSync(target);
    const existing = groups.get(stem);
    if (existing) {
      existing.mtimeMs = Math.max(existing.mtimeMs, stat.mtimeMs);
      existing.files.push(target);
    } else {
      groups.set(stem, { mtimeMs: stat.mtimeMs, files: [target] });
    }
  }

  let removedFiles = 0;
  const removeGroup = (stem: string) => {
    const group = groups.get(stem);
    if (!group) return;
    for (const filePath of group.files) {
      try {
        fs.unlinkSync(filePath);
        removedFiles += 1;
      } catch {
        // Ignore concurrent unlink
      }
    }
    groups.delete(stem);
  };

  for (const [stem, group] of Array.from(groups.entries())) {
    if (stem === protectedHash) continue;
    if (nowMs - group.mtimeMs > maxAgeMs) {
      removeGroup(stem);
    }
  }

  if (groups.size > maxEntries) {
    const keepOther = Math.max(0, maxEntries - (protectedHash && groups.has(protectedHash) ? 1 : 0));
    const others = Array.from(groups.entries())
      .filter(([stem]) => stem !== protectedHash)
      .sort((a, b) => b[1].mtimeMs - a[1].mtimeMs);
    for (let i = keepOther; i < others.length; i++) {
      removeGroup(others[i][0]);
    }
  }

  return removedFiles;
}

function readCachedReport(cacheDir: string | null | undefined, contentHash: string): ExtractedReport | null {
  if (!cacheDir) return null;
  if (!/^[a-f0-9]{64}$/i.test(contentHash)) return null;
  try {
    const resolvedBase = path.resolve(cacheDir);
    const jsonTarget = path.resolve(resolvedBase, `${contentHash}.json`);
    if (!jsonTarget.startsWith(resolvedBase + path.sep) || !fs.existsSync(jsonTarget)) {
      return null;
    }
    const raw = fs.readFileSync(jsonTarget, "utf-8");
    return ExtractedReportSchema.parse(JSON.parse(raw));
  } catch (err) {
    console.warn("[extractor] Ignoring unreadable cached report:", err instanceof Error ? err.message : err);
    return null;
  }
}

function persistCache(
  cacheDir: string | null,
  contentHash: string,
  pdfBytes: Uint8Array | Buffer | null,
  report: ExtractedReport
): void {
  if (!cacheDir) return;
  if (!/^[a-f0-9]{64}$/i.test(contentHash)) return;
  try {
    const resolvedBase = path.resolve(cacheDir);
    fs.mkdirSync(resolvedBase, { recursive: true });
    if (pdfBytes && pdfBytes.length > 0) {
      const pdfTarget = path.resolve(resolvedBase, `${contentHash}.pdf`);
      if (pdfTarget.startsWith(resolvedBase + path.sep) && !fs.existsSync(pdfTarget)) {
        fs.writeFileSync(pdfTarget, pdfBytes);
      }
    }
    const jsonTarget = path.resolve(resolvedBase, `${contentHash}.json`);
    if (jsonTarget.startsWith(resolvedBase + path.sep)) {
      fs.writeFileSync(jsonTarget, JSON.stringify(report, null, 2), "utf-8");
    }
    const envMaxEntries = Number(process.env.CACHE_MAX_ENTRIES);
    pruneCache(resolvedBase, {
      maxEntries: Number.isFinite(envMaxEntries) && envMaxEntries > 0 ? envMaxEntries : DEFAULT_CACHE_MAX_ENTRIES,
      protectedHash: contentHash,
    });
  } catch (err) {
    console.warn("[extractor] Failed to persist ingestion cache:", err instanceof Error ? err.message : err);
  }
}

export interface IngestOptions {
  sourceSystem: SourceSystem;
  sourceUrl?: string | null;
  report?: ExtractedReport;
  rawText?: string;
  pdfBytes?: Uint8Array | Buffer;
  bulletinType?: string | null;
  cacheDir?: string | null;
  persistSnapshot?: boolean;
}

export function isNonEnglishPdfText(rawText: string): boolean {
  if (!rawText || rawText.trim().length < 200) return false;
  const plain = rawText
    .split(/\n?--- PAGE BREAK ---\n?/)
    .map((p) => p.split("[STRUCTURED TABLES]")[0])
    .join("\n");
  const siTaChars = (plain.match(/[\u0D80-\u0DFF\u0B80-\u0BFF]/g) || []).length;
  const enChars = (plain.match(/[A-Za-z]/g) || []).length;
  return siTaChars >= 200 && enChars < 500 && siTaChars > enChars * 4;
}

export interface IngestResult {
  status: "skipped_duplicate" | "skipped_stale" | "skipped_non_english" | "ingested";
  document_id: number;
  bulletin_type?: string;
  summary?: string;
  alerts_inserted?: number;
  unverified_snippets?: number;
  rejected?: string[];
  events_recorded?: number;
}

export async function ingestReport(
  store: DisasterStore,
  options: IngestOptions
): Promise<IngestResult> {
  const { sourceSystem, sourceUrl = null, pdfBytes, bulletinType: explicitType = null } = options;

  let rawText = options.rawText ?? "";
  if (!rawText && pdfBytes && pdfBytes.length > 0) {
    rawText = await extractPdfText(pdfBytes);
  }

  // Guard against Sinhala-only / Tamil-only PDFs with English filenames (e.g. multi-day boat forecasts)
  // so they never supersede verified English bulletins with unverified non-English snippets.
  if (!options.report && isNonEnglishPdfText(rawText)) {
    console.info(`[extractor] Skipping non-English PDF body (${sourceUrl || sourceSystem})`);
    return { status: "skipped_non_english", document_id: 0 };
  }

  const useBinaryHash = Boolean(
    pdfBytes &&
      pdfBytes.length > 0 &&
      (rawText.trim().length < 50 ||
        isGraphicalMarineBulletin(rawText, sourceUrl ?? "", explicitType))
  );
  const hashInput = useBinaryHash
    ? Buffer.from(pdfBytes!)
    : Buffer.from(rawText || JSON.stringify(options.report ?? {}), "utf-8");
  const contentHash = crypto.createHash("sha256").update(hashInput).digest("hex");

  const existing = await store.findDocumentByHash(contentHash);
  if (existing) {
    if (sourceUrl && sourceUrl !== existing.source_url) {
      await store.withWriteLock(async () => {
        await store.recordSeenUrl(sourceUrl, existing.id);
      });
    }
    return { status: "skipped_duplicate", document_id: existing.id };
  }

  const deterministicBulletinType =
    explicitType || inferBulletinType(sourceSystem, sourceUrl, "", rawText);

  let report = options.report;
  let reportNeedsHeadlineVerification = false;
  if (!report && options.cacheDir) {
    const cached = readCachedReport(options.cacheDir, contentHash);
    if (cached) {
      console.info(`[extractor] Reusing cached extraction for ${contentHash.slice(0, 12)}.`);
      report = cached;
      reportNeedsHeadlineVerification = true;
    }
  }
  if (!report) {
    if (!pdfBytes && rawText.trim().length < 50) {
      throw new Error("Either pdfBytes, rawText, or a pre-extracted report must be provided.");
    }
    report = await extractReportFromPdf(
      pdfBytes ?? Buffer.alloc(0),
      rawText,
      sourceSystem,
      deterministicBulletinType,
      sourceUrl ?? "",
      store.allPlaces
    );
    reportNeedsHeadlineVerification = true;
  }
  report = ExtractedReportSchema.parse(report);

  // Deterministic computer-generated template classification takes priority over LLM guess,
  // while a deterministic flood withdrawal overrides a title-guessed river_flood_warning.
  let resolvedBulletinType =
    (sourceSystem === "irrigation_flood" || sourceSystem === "irrigation_hydrology") &&
    report.bulletin_type === "river_flood_withdrawal"
      ? "river_flood_withdrawal"
      : explicitType ||
        (deterministicBulletinType !== "advisory"
          ? deterministicBulletinType
          : report.bulletin_type ||
            inferBulletinType(sourceSystem, sourceUrl, report.headline_summary, rawText));

  // If the LLM flags a document as situation_report and deterministic SitRep table cues confirm it,
  // classify it cleanly as sitrep / drought_sitrep even when posted via an unexpected feed or filename.
  if (
    !explicitType &&
    resolvedBulletinType !== "sitrep" &&
    resolvedBulletinType !== "drought_sitrep" &&
    report.report_category === "situation_report" &&
    rawText &&
    (hasStructuredLocationTable(rawText, "sitrep") ||
      extractSitrepDistrictTotals(rawText, store.allPlaces).size > 0)
  ) {
    resolvedBulletinType = /drought\s+situation\s+report/i.test(rawText)
      ? "drought_sitrep"
      : "sitrep";
  }

  const [validityIssued, validityExpires] = validityPeriodFromText(rawText);
  const deterministicIssued = extractIssuedFromText(rawText) || validityIssued;
  const parsedReportIssued = parseReportTimestamp(report.issued_at);
  const issuedUtc = deterministicIssued || parsedReportIssued;
  if (!issuedUtc) {
    throw new Error(
      `Extraction timestamp guard: could not parse valid issued_at ('${report.issued_at}'); preserving existing active alerts.`
    );
  }
  let expiresUtc = validityExpires || parseReportTimestamp(report.expires_at);
  if (expiresUtc && issuedUtc) {
    const expMs = Date.parse(expiresUtc.replace(" ", "T") + "Z");
    const issMs = Date.parse(issuedUtc.replace(" ", "T") + "Z");
    if (Number.isFinite(expMs) && Number.isFinite(issMs) && expMs <= issMs) {
      expiresUtc = null;
    }
  }
  if (!expiresUtc) {
    expiresUtc = addHoursUtc(issuedUtc, getDefaultTtlHours(sourceSystem, resolvedBulletinType));
  }

  // Stage and validate all extracted alerts BEFORE acquiring write lock or superseding active data
  const resolver = new PlaceResolver(store.allPlaces);
  interface StagedAlert {
    place: PlaceRecord;
    item: ExtractedAlertItem;
    verificationStatus: "verified" | "unverified_snippet";
  }
  interface StagedRejection {
    rawLocationName: string;
    adminLevel: AdminLevel;
    reason: string;
    sourceSnippet: string;
    label: string;
  }

  const stagedAlerts: StagedAlert[] = [];
  const stagedRejected: StagedRejection[] = [];
  let ignoredNonPlaceCount = 0;

  for (const item of report.alerts) {
    const boundsErr = validateMetricBounds(item);
    if (boundsErr) {
      stagedRejected.push({
        rawLocationName: item.location_name,
        adminLevel: item.admin_level,
        reason: boundsErr,
        sourceSnippet: item.source_snippet,
        label: `${item.location_name}: ${boundsErr}`,
      });
      continue;
    }

    const matchedPlaces = resolver.resolveMany(
      item.location_name,
      item.admin_level,
      item.parent_district ?? null
    );
    if (!matchedPlaces.length) {
      if (isIgnorableNonPlaceLocation(item.location_name)) {
        ignoredNonPlaceCount += 1;
        continue;
      }
      stagedRejected.push({
        rawLocationName: item.location_name,
        adminLevel: item.admin_level,
        reason: "Unmatched place name",
        sourceSnippet: item.source_snippet,
        label: `${item.location_name} (${item.admin_level})`,
      });
      continue;
    }

    for (let idx = 0; idx < matchedPlaces.length; idx++) {
      const place = matchedPlaces[idx];
      // Prevent double-counting additive impact totals when one alias expands to multiple places
      const expandedItem: ExtractedAlertItem =
        idx === 0
          ? item
          : {
              ...item,
              affected_families: null,
              affected_persons: null,
              deaths: null,
              injured: null,
              missing: null,
              houses_fully_damaged: null,
              houses_partially_damaged: null,
              safety_centers: null,
            };
      const vStatus = rawText
        ? verifySnippet(expandedItem.source_snippet, rawText, { item: expandedItem, place })
        : "unverified_snippet";
      stagedAlerts.push({ place, item: expandedItem, verificationStatus: vStatus });
    }
  }

  if ((resolvedBulletinType === "sitrep" || resolvedBulletinType === "drought_sitrep") && rawText) {
    reconcileSitrepAlerts(stagedAlerts, rawText, store.allPlaces);
  }

  // Enforce deterministic per-feed severity rules in code (after SitRep table reconciliation)
  for (const entry of stagedAlerts) {
    entry.item = {
      ...entry.item,
      severity: enforceFeedSeverity(sourceSystem, resolvedBulletinType, entry.item),
    };
  }

  // Collapse duplicate (p_code, admin_level, hazard) entries emitted in the same LLM response
  const dedupedByKey = new Map<string, StagedAlert>();
  for (const entry of stagedAlerts) {
    const key = `${entry.place.p_code}::${entry.item.admin_level}::${entry.item.hazard}`;
    const existing = dedupedByKey.get(key);
    if (!existing) {
      dedupedByKey.set(key, entry);
      continue;
    }
    const incomingSev = entry.item.severity === "high" ? 1 : 0;
    const existingSev = existing.item.severity === "high" ? 1 : 0;
    const incomingNative = nativeLevelRank(entry.item.native_level);
    const existingNative = nativeLevelRank(existing.item.native_level);
    const incomingWater = entry.item.water_level_m ?? -Infinity;
    const existingWater = existing.item.water_level_m ?? -Infinity;
    const incomingVerified = entry.verificationStatus === "verified" ? 1 : 0;
    const existingVerified = existing.verificationStatus === "verified" ? 1 : 0;

    const useIncomingPrimary =
      incomingSev !== existingSev
        ? incomingSev > existingSev
        : incomingNative !== existingNative
          ? incomingNative > existingNative
          : incomingWater !== existingWater
            ? incomingWater > existingWater
            : incomingVerified > existingVerified;

    const primary = useIncomingPrimary ? entry : existing;
    const secondary = useIncomingPrimary ? existing : entry;
    const mergedItem: ExtractedAlertItem = {
      ...primary.item,
      affected_families: primary.item.affected_families ?? secondary.item.affected_families,
      affected_persons: primary.item.affected_persons ?? secondary.item.affected_persons,
      deaths: primary.item.deaths ?? secondary.item.deaths,
      injured: primary.item.injured ?? secondary.item.injured,
      missing: primary.item.missing ?? secondary.item.missing,
      houses_fully_damaged: primary.item.houses_fully_damaged ?? secondary.item.houses_fully_damaged,
      houses_partially_damaged: primary.item.houses_partially_damaged ?? secondary.item.houses_partially_damaged,
      safety_centers: primary.item.safety_centers ?? secondary.item.safety_centers,
      rainfall_mm: primary.item.rainfall_mm ?? secondary.item.rainfall_mm,
      water_level_m: primary.item.water_level_m ?? secondary.item.water_level_m,
    };
    dedupedByKey.set(key, {
      place: primary.place,
      item: mergedItem,
      verificationStatus:
        primary.verificationStatus === "verified" || secondary.verificationStatus === "verified"
          ? "verified"
          : "unverified_snippet",
    });
  }
  stagedAlerts.splice(0, stagedAlerts.length, ...dedupedByKey.values());

  // LLM headlines are generated, so verify them against the source before they
  // are persisted or served. If verification fails, replace the headline with a
  // deterministic one built from a verified snippet.
  if (reportNeedsHeadlineVerification && rawText.trim()) {
    const verdict = verifyHeadline(report.headline_summary, rawText);
    if (!verdict.ok) {
      console.warn(
        `[extractor] Headline verification failed (${verdict.reason}); using grounded fallback for ${sourceUrl || sourceSystem}.`
      );
      report = {
        ...report,
        headline_summary: buildFallbackHeadline(resolvedBulletinType, stagedAlerts),
        headline_summary_si: null,
        headline_summary_ta: null,
      };
    } else if (verdict.headline !== report.headline_summary) {
      report = { ...report, headline_summary: verdict.headline };
    }
  }

  const unverifiedCount = stagedAlerts.filter((s) => s.verificationStatus !== "verified").length;

  // Quality guard: never wipe active alerts if a structured table bulletin produced 0 valid alerts
  // or if a Situation Report produced 0 valid alerts without an explicit All-Nil table.
  const isSitrepBulletin =
    resolvedBulletinType === "sitrep" || resolvedBulletinType === "drought_sitrep";
  const expectsAlerts =
    hasStructuredLocationTable(rawText, resolvedBulletinType) ||
    (isSitrepBulletin && Boolean(rawText) && !isExplicitAllNilSitrep(rawText));
  const nonIgnoredAlertCount = report.alerts.length - ignoredNonPlaceCount;
  if (stagedAlerts.length === 0 && (nonIgnoredAlertCount > 0 || expectsAlerts)) {
    throw new Error(
      `Extraction quality guard: 0 valid alerts staged for ${resolvedBulletinType} (${stagedRejected.length} rejected); preserving existing active alerts.`
    );
  }

  const isRiverFloodBulletin =
    resolvedBulletinType === "river_flood_warning" ||
    resolvedBulletinType === "river_flood_withdrawal";
  const isGeneralForecast =
    sourceSystem === "meteo_advisory" && resolvedBulletinType === "general_forecast";
  const isMarineAdvisory =
    sourceSystem === "meteo_advisory" && resolvedBulletinType === "marine_advisory";
  const scopeKeys = isRiverFloodBulletin
    ? deriveIrrigationFloodScopeKeys(stagedAlerts, rawText, sourceUrl, report.headline_summary)
    : isGeneralForecast
      ? deriveGeneralForecastScopeKeys(stagedAlerts, rawText)
      : isMarineAdvisory
        ? deriveMarineAdvisoryScopeKeys(stagedAlerts, rawText, sourceUrl ?? "")
        : null;
  const isLandOnlyGeneralForecast =
    isGeneralForecast && Boolean(scopeKeys && !scopeKeys.includes("marine"));
  const scopeKeyStr = scopeKeys ? scopeKeys.join(",") : null;

  const { doc, status, insertedCount, rejected, events } = await store.withWriteLock(async () => {
    const dupCheck = await store.findDocumentByHash(contentHash);
    if (dupCheck) {
      if (sourceUrl && sourceUrl !== dupCheck.source_url) {
        await store.recordSeenUrl(sourceUrl, dupCheck.id);
      }
      return {
        doc: dupCheck,
        status: "skipped_duplicate" as const,
        insertedCount: -1,
        rejected: [] as string[],
        events: [] as AlertEventRecord[],
      };
    }

    // Flood warnings and withdrawals share one supersession family scoped independently per river basin,
    // even when DMC staff occasionally post a river flood warning under the hydrology feed.
    const supersessionSources: string | string[] = isRiverFloodBulletin
      ? ["irrigation_flood", "irrigation_hydrology"]
      : sourceSystem;
    const supersessionScope = isRiverFloodBulletin
      ? ["river_flood_warning", "river_flood_withdrawal"]
      : resolvedBulletinType;

    const newIssuedMs = Date.parse(issuedUtc.replace(" ", "T") + (issuedUtc.endsWith("Z") ? "" : "Z"));
    const snapshotAsOfMs = Number.isFinite(newIssuedMs) ? newIssuedMs : Date.now();
    const cleanHeadlineSi = sanitizeLocalizedHeadline(report.headline_summary_si, "si");
    const cleanHeadlineTa = sanitizeLocalizedHeadline(report.headline_summary_ta, "ta");

    let targetGeneralDocIds: number[] = [];
    let carriedMarineAlerts: Awaited<ReturnType<DisasterStore["getAlertsForDocument"]>> = [];
    let effectiveScopeKeyStr = scopeKeyStr;
    const usesCustomTargetDocs = isGeneralForecast || isMarineAdvisory;

    let latestActive: Awaited<ReturnType<DisasterStore["getLatestActiveDocument"]>>;
    if (isGeneralForecast) {
      const unsuperseded = await store.getUnsupersededDocuments(
        supersessionSources,
        supersessionScope
      );
      if (isLandOnlyGeneralForecast) {
        const targetDocs: typeof unsuperseded = [];
        for (const existingDoc of unsuperseded) {
          if (existingDoc.scope_key === "marine") continue;
          const existingAlerts = await store.getAlertsForDocument(existingDoc.id);
          const marineAlerts = existingAlerts.filter((a) => a.admin_level === "marine_zone");
          const nonMarineAlerts = existingAlerts.filter((a) => a.admin_level !== "marine_zone");
          // Pure marine forecast stays untouched by land-only updates.
          if (marineAlerts.length > 0 && nonMarineAlerts.length === 0) {
            continue;
          }
          targetDocs.push(existingDoc);
          if (
            carriedMarineAlerts.length === 0 &&
            marineAlerts.length > 0 &&
            isDocActive(existingDoc, false, snapshotAsOfMs)
          ) {
            carriedMarineAlerts = marineAlerts;
            effectiveScopeKeyStr = "land,marine";
          }
        }
        latestActive = targetDocs[0];
        targetGeneralDocIds = targetDocs.map((d) => d.id);
      } else {
        // Full sea+land forecast supersedes all unsuperseded general_forecast docs (including legacy scope_key=null)
        latestActive = unsuperseded[0];
        targetGeneralDocIds = unsuperseded.map((d) => d.id);
      }
    } else if (isMarineAdvisory) {
      const unsuperseded = await store.getUnsupersededDocuments(
        supersessionSources,
        supersessionScope
      );
      const incomingScopeSet = new Set(scopeKeys ?? ["coastal"]);
      const effectiveScopeSet = new Set(incomingScopeSet);
      const targetDocs: typeof unsuperseded = [];
      const carriedKeys = new Set<string>();

      for (const existingDoc of unsuperseded) {
        let docScopes: Set<string>;
        let existingAlerts: Awaited<ReturnType<DisasterStore["getAlertsForDocument"]>> | null = null;
        if (existingDoc.scope_key) {
          docScopes = new Set(
            existingDoc.scope_key
              .split(",")
              .map((k) => k.trim().toLowerCase())
              .filter(Boolean)
          );
        } else {
          existingAlerts = await store.getAlertsForDocument(existingDoc.id);
          docScopes = new Set<string>();
          for (const a of existingAlerts) {
            docScopes.add(REGIONAL_MARINE_PCODES.has(a.ds_pcode || "") ? "regional" : "coastal");
          }
          if (docScopes.size === 0) {
            const docSourceUrl = existingDoc.source_url || "";
            const isRegionalUrl =
              isGraphicalMarineBulletin("", docSourceUrl, "marine_advisory") ||
              /\/fa\d{6,}/i.test(docSourceUrl);
            docScopes.add(isRegionalUrl ? "regional" : "coastal");
          }
        }

        const hasOverlap = [...docScopes].some((s) => incomingScopeSet.has(s));
        if (!hasOverlap) {
          continue;
        }

        targetDocs.push(existingDoc);
        if (isDocActive(existingDoc, false, snapshotAsOfMs)) {
          if (!existingAlerts) {
            existingAlerts = await store.getAlertsForDocument(existingDoc.id);
          }
          for (const a of existingAlerts) {
            const alertScope = REGIONAL_MARINE_PCODES.has(a.ds_pcode || "") ? "regional" : "coastal";
            if (incomingScopeSet.has(alertScope)) continue;
            const pCode = a.ds_pcode || a.district_pcode || a.province_pcode;
            const key = `${pCode}::${a.hazard}`;
            if (!carriedKeys.has(key)) {
              carriedKeys.add(key);
              carriedMarineAlerts.push(a);
              effectiveScopeSet.add(alertScope);
            }
          }
        }
      }

      effectiveScopeKeyStr = [...effectiveScopeSet].sort().join(",");
      latestActive = targetDocs[0];
      targetGeneralDocIds = targetDocs.map((d) => d.id);
    } else {
      // Chronological guard: never let an older delayed report supersede a newer active bulletin
      latestActive = await store.getLatestActiveDocument(
        supersessionSources,
        supersessionScope,
        scopeKeys
      );
    }

    const activeIssuedMs = latestActive
      ? Date.parse(
          latestActive.issued_at.replace(" ", "T") +
            (latestActive.issued_at.endsWith("Z") ? "" : "Z")
        )
      : NaN;

    if (
      latestActive &&
      Number.isFinite(newIssuedMs) &&
      Number.isFinite(activeIssuedMs) &&
      newIssuedMs < activeIssuedMs
    ) {
      const archivedDoc = await store.insertDocument({
        source_system: sourceSystem,
        bulletin_type: resolvedBulletinType,
        scope_key: effectiveScopeKeyStr,
        source_url: sourceUrl || `local://${contentHash.slice(0, 12)}`,
        content_hash: contentHash,
        issued_at: issuedUtc,
        expires_at: expiresUtc,
        is_superseded: 1,
        headline_summary: report.headline_summary,
        headline_summary_si: cleanHeadlineSi,
        headline_summary_ta: cleanHeadlineTa,
      });
      return {
        doc: archivedDoc,
        status: "skipped_stale" as const,
        insertedCount: 0,
        rejected: stagedRejected.map((r) => r.label),
        events: [] as AlertEventRecord[],
      };
    }

    const previousAlerts = usesCustomTargetDocs
      ? await store.snapshotAlertsForDocuments(targetGeneralDocIds, snapshotAsOfMs)
      : await store.snapshotActiveAlerts(
          supersessionSources,
          supersessionScope,
          scopeKeys,
          snapshotAsOfMs
        );
    if (usesCustomTargetDocs) {
      await store.supersedeDocumentIds(targetGeneralDocIds);
    } else {
      await store.supersedeDocuments(supersessionSources, supersessionScope, scopeKeys);
    }

    const newDoc = await store.insertDocument({
      source_system: sourceSystem,
      bulletin_type: resolvedBulletinType,
      scope_key: effectiveScopeKeyStr,
      source_url: sourceUrl || `local://${contentHash.slice(0, 12)}`,
      content_hash: contentHash,
      issued_at: issuedUtc,
      expires_at: expiresUtc,
      headline_summary: report.headline_summary,
      headline_summary_si: cleanHeadlineSi,
      headline_summary_ta: cleanHeadlineTa,
    });

    for (const rej of stagedRejected) {
      await store.insertAuditRejected({
        document_id: newDoc.id,
        raw_location_name: rej.rawLocationName,
        admin_level: rej.adminLevel,
        rejection_reason: rej.reason,
        source_snippet: rej.sourceSnippet,
      });
    }

    let inserted = 0;
    const currentAlerts = new Map<string, ActiveAlertSnapshotEntry>();

    for (const { place, item, verificationStatus } of stagedAlerts) {
      const dsPcode =
        item.admin_level === "ds_division" ||
        item.admin_level === "marine_zone" ||
        item.admin_level === "river_basin"
          ? place.p_code
          : null;
      const dsName =
        item.admin_level === "ds_division" ||
        item.admin_level === "marine_zone" ||
        item.admin_level === "river_basin"
          ? place.name_en
          : null;

      await store.insertAlert({
        document_id: newDoc.id,
        source_system: sourceSystem,
        admin_level: item.admin_level,
        province_pcode: place.province_pcode,
        province_name: place.province_name,
        district_pcode: place.district_pcode,
        district_name: place.district_name,
        ds_pcode: dsPcode,
        ds_name: dsName,
        hazard: item.hazard,
        severity: item.severity,
        native_level: item.native_level,
        affected_families: item.affected_families ?? null,
        affected_persons: item.affected_persons ?? null,
        deaths: item.deaths ?? null,
        injured: item.injured ?? null,
        missing: item.missing ?? null,
        houses_fully_damaged: item.houses_fully_damaged ?? null,
        houses_partially_damaged: item.houses_partially_damaged ?? null,
        safety_centers: item.safety_centers ?? null,
        rainfall_mm: item.rainfall_mm ?? null,
        water_level_m: item.water_level_m ?? null,
        reason: item.reason,
        source_snippet: item.source_snippet,
        verification_status: verificationStatus,
      });
      inserted += 1;

      const key = `${place.p_code}::${item.hazard}`;
      const existingCur = currentAlerts.get(key);
      if (!existingCur || item.severity === "high") {
        currentAlerts.set(key, {
          admin_level: item.admin_level,
          p_code: place.p_code,
          place_name: place.name_en,
          hazard: item.hazard,
          severity: item.severity,
        });
      }
    }

    for (const carried of carriedMarineAlerts) {
      const pCode = carried.ds_pcode || carried.district_pcode || carried.province_pcode;
      const carriedKey = `${pCode}::${carried.hazard}`;
      if (currentAlerts.has(carriedKey)) continue;
      await store.insertAlert({
        document_id: newDoc.id,
        source_system: carried.source_system,
        admin_level: carried.admin_level,
        province_pcode: carried.province_pcode,
        province_name: carried.province_name,
        district_pcode: carried.district_pcode,
        district_name: carried.district_name,
        ds_pcode: carried.ds_pcode,
        ds_name: carried.ds_name,
        hazard: carried.hazard,
        severity: carried.severity,
        native_level: carried.native_level,
        affected_families: carried.affected_families,
        affected_persons: carried.affected_persons,
        deaths: carried.deaths,
        injured: carried.injured,
        missing: carried.missing,
        houses_fully_damaged: carried.houses_fully_damaged,
        houses_partially_damaged: carried.houses_partially_damaged,
        safety_centers: carried.safety_centers,
        rainfall_mm: carried.rainfall_mm,
        water_level_m: carried.water_level_m,
        reason: carried.reason,
        source_snippet: carried.source_snippet,
        verification_status: carried.verification_status,
      });
      inserted += 1;
      currentAlerts.set(carriedKey, {
        admin_level: carried.admin_level,
        p_code: pCode,
        place_name: carried.ds_name || store.getPlaceByPcode(pCode)?.name_en || carried.province_name,
        hazard: carried.hazard,
        severity: carried.severity,
      });
    }

    const recordedEvents = await store.recordAlertEvents(
      newDoc.id,
      sourceSystem,
      resolvedBulletinType,
      previousAlerts,
      currentAlerts
    );

    return {
      doc: newDoc,
      status: "ingested" as const,
      insertedCount: inserted,
      rejected: stagedRejected.map((r) => r.label),
      events: recordedEvents,
    };
  });

  if (status === "skipped_duplicate") {
    return { status: "skipped_duplicate", document_id: doc.id };
  }
  if (status === "skipped_stale") {
    return {
      status: "skipped_stale",
      document_id: doc.id,
      bulletin_type: resolvedBulletinType,
      summary: report.headline_summary,
      alerts_inserted: 0,
      rejected,
    };
  }

  if (options.cacheDir) {
    persistCache(options.cacheDir, contentHash, pdfBytes ?? null, report);
  }

  return {
    status: "ingested",
    document_id: doc.id,
    bulletin_type: resolvedBulletinType,
    summary: report.headline_summary,
    alerts_inserted: insertedCount,
    unverified_snippets: unverifiedCount,
    rejected,
    events_recorded: events.length,
  };
}
