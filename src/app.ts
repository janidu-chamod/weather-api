import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import express, { type NextFunction, type Request, type Response } from "express";
import rateLimit from "express-rate-limit";
import { registerApiDocsRoutes, ROUTE_QUERY_PARAMS } from "./api-docs.js";
import { registerCapRoutes, type AlertFilterQuery } from "./cap.js";
import {
  BULLETIN_TYPES,
  distanceToGeometry,
  DS_ONLY_ALIASES,
  extractParenNorms,
  MAX_PLACE_QUERY_LEN,
  normalizeName,
  PLACE_ALIASES,
  pointInGeometry,
  resolvePlacesByName,
  sanitizeLocalizedHeadline,
  SUBBASIN_PARENT_BASINS,
} from "./places.js";
import { parseSitrepDistrictTotalSnippet } from "./sitrep.js";
import { DisasterStore, extractAlertBasinSlugs, getAlertKind, parseUtcTimestampMs, toIsoSlst } from "./store.js";
import {
  SourceSystemSchema,
  type Lang,
  type PlaceRecord,
  type SourceSystem,
} from "./types.js";

export { ROUTE_QUERY_PARAMS };

const LEVEL_RANK: Record<string, number> = {
  ds_division: 0,
  river_basin: 1,
  marine_zone: 2,
  district: 3,
  province: 4,
};

const VALID_HAZARDS = new Set([
  "flood",
  "landslide",
  "heavy_rain",
  "strong_wind",
  "lightning",
  "heat",
  "tsunami",
  "earthquake",
  "general_disaster",
]);
const VALID_SEVERITIES = new Set(["high", "low"]);
const VALID_SOURCES = new Set<SourceSystem>(SourceSystemSchema.options);
const VALID_ADMIN_LEVELS = new Set([
  "province",
  "district",
  "ds_division",
  "marine_zone",
  "river_basin",
]);
const VALID_VERIFICATION_STATUSES = new Set(["verified", "unverified_snippet"]);
const VALID_SITREP_BULLETIN_TYPES = new Set(["sitrep", "drought_sitrep"]);
const VALID_LANGS = new Set<Lang>(["en", "si", "ta"]);

function parseOptionalEnum<T extends string>(
  raw: unknown,
  allowed: Set<T>,
  paramName: string
): { value?: T; error?: string } {
  if (raw === undefined || raw === null || raw === "") {
    return { value: undefined };
  }
  if (typeof raw !== "string") {
    return { error: `Query parameter '${paramName}' must be a string.` };
  }
  const normalized = raw.trim().toLowerCase();
  if (!normalized) {
    return { value: undefined };
  }
  if (!allowed.has(normalized as T)) {
    return {
      error: `Invalid '${paramName}' value '${raw}'. Allowed values: ${[...allowed].join(", ")}.`,
    };
  }
  return { value: normalized as T };
}

function parseOptionalBulletinType(raw: unknown): { value?: string; error?: string } {
  if (typeof raw === "string" && raw.trim().length > MAX_BULLETIN_TYPE_LEN) {
    return {
      error: `Query parameter 'bulletin_type' must be at most ${MAX_BULLETIN_TYPE_LEN} characters.`,
    };
  }
  return parseOptionalEnum(raw, VALID_BULLETIN_TYPES, "bulletin_type");
}

function parseLangStrict(raw: unknown): { value: Lang; error?: string } {
  const res = parseOptionalEnum<Lang>(raw, VALID_LANGS, "lang");
  if (res.error) return { value: "en", error: res.error };
  return { value: res.value ?? "en" };
}

function alertIssuedMs(issuedAt: string): number {
  const ms = parseUtcTimestampMs(issuedAt);
  return Number.isFinite(ms) ? ms : 0;
}

function parseOptionalIntRange(
  raw: unknown,
  paramName: string,
  min: number,
  max: number
): { value?: number; error?: string } {
  if (raw === undefined || raw === null || raw === "") {
    return { value: undefined };
  }
  if (typeof raw !== "string") {
    return { error: `Query parameter '${paramName}' must be an integer between ${min} and ${max}.` };
  }
  const str = raw.trim();
  if (!/^-?\d+$/.test(str)) {
    return { error: `Query parameter '${paramName}' must be an integer between ${min} and ${max}.` };
  }
  const n = Number.parseInt(str, 10);
  if (!Number.isFinite(n) || n < min || n > max) {
    return { error: `Query parameter '${paramName}' must be an integer between ${min} and ${max}.` };
  }
  return { value: n };
}

function parseOptionalSince(raw: unknown): { ms?: number; iso?: string; error?: string } {
  if (raw === undefined || raw === null || raw === "") {
    return {};
  }
  if (typeof raw !== "string") {
    return { error: "Query parameter 'since' must be an ISO-8601 date-time string." };
  }
  const trimmed = raw.trim();
  if (!trimmed) return {};
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) {
    return { error: `Invalid 'since' timestamp '${raw}'; expected an ISO-8601 date-time string.` };
  }
  // Round down to the start of the minute. This keeps the filter useful while
  // preventing millisecond-precision values from minting unbounded distinct
  // CDN cache keys for otherwise identical queries.
  const normalizedMs = Math.floor(ms / 60_000) * 60_000;
  return { ms: normalizedMs, iso: new Date(normalizedMs).toISOString() };
}

function etagMatches(ifNoneMatch: string | undefined, etag: string): boolean {
  if (!ifNoneMatch) return false;
  const bare = etag.replace(/^W\//, "");
  return ifNoneMatch
    .split(",")
    .map((part) => part.trim())
    .some((tag) => tag === "*" || tag === etag || tag.replace(/^W\//, "") === bare);
}

function sendJsonWithEtag(req: Request, res: Response, payload: unknown): Response {
  const body = JSON.stringify(payload);
  const etag = `W/"${crypto.createHash("sha256").update(body, "utf-8").digest("hex").slice(0, 16)}"`;
  res.setHeader("ETag", etag);
  if (etagMatches(req.header("if-none-match"), etag)) {
    return res.sendStatus(304);
  }
  return res.json(payload);
}

function resolveLocalizedHeadline(
  doc: { headline_summary: string | null; headline_summary_si: string | null; headline_summary_ta: string | null },
  lang: Lang
): {
  headline_summary: string | null;
  headline_summary_si: string | null;
  headline_summary_ta: string | null;
} {
  const cleanSi = sanitizeLocalizedHeadline(doc.headline_summary_si, "si");
  const cleanTa = sanitizeLocalizedHeadline(doc.headline_summary_ta, "ta");
  const headline_summary =
    lang === "si"
      ? cleanSi || doc.headline_summary
      : lang === "ta"
        ? cleanTa || doc.headline_summary
        : doc.headline_summary;
  return {
    headline_summary,
    headline_summary_si: cleanSi,
    headline_summary_ta: cleanTa,
  };
}

function parseBool(raw: unknown): boolean {
  if (typeof raw === "boolean") return raw;
  if (typeof raw !== "string") return false;
  return ["1", "true", "yes", "on"].includes(raw.trim().toLowerCase());
}

function parseBoolDefaultTrue(raw: unknown): boolean {
  if (raw === undefined || raw === null || raw === "") return true;
  if (typeof raw === "boolean") return raw;
  if (typeof raw !== "string") return true;
  return !["0", "false", "no", "off"].includes(raw.trim().toLowerCase());
}

function parseAlertFilterQuery(query: Request["query"]): { value?: AlertFilterQuery; error?: string } {
  const hazardRes = parseOptionalEnum(query.hazard, VALID_HAZARDS, "hazard");
  if (hazardRes.error) return { error: hazardRes.error };
  const severityRes = parseOptionalEnum(query.severity, VALID_SEVERITIES, "severity");
  if (severityRes.error) return { error: severityRes.error };
  const sourceRes = parseOptionalEnum(query.source_system, VALID_SOURCES, "source_system");
  if (sourceRes.error) return { error: sourceRes.error };
  const adminRes = parseOptionalEnum(query.admin_level, VALID_ADMIN_LEVELS, "admin_level");
  if (adminRes.error) return { error: adminRes.error };
  const bulletinTypeRes = parseOptionalBulletinType(query.bulletin_type);
  if (bulletinTypeRes.error) return { error: bulletinTypeRes.error };
  const langRes = parseLangStrict(query.lang);
  if (langRes.error) return { error: langRes.error };

  return {
    value: {
      hazard: hazardRes.value,
      severity: severityRes.value,
      source_system: sourceRes.value,
      bulletin_type: bulletinTypeRes.value,
      admin_level: adminRes.value,
      include_expired: parseBool(query.include_expired),
      include_unverified: parseBool(query.include_unverified),
      include_sitrep: parseBoolDefaultTrue(query.include_sitrep),
      lang: langRes.value,
    },
  };
}

function getExteriorRings(place: PlaceRecord): number[][][] {
  if (place.geometry.type === "Polygon") {
    const coords = place.geometry.coordinates as number[][][];
    return coords.length ? [coords[0]] : [];
  }
  return (place.geometry.coordinates as number[][][][])
    .map((poly) => poly[0])
    .filter((ring): ring is number[][] => Boolean(ring && ring.length > 0));
}

function segmentsIntersect(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number
): boolean {
  const ccw = (p1x: number, p1y: number, p2x: number, p2y: number, p3x: number, p3y: number) =>
    (p3y - p1y) * (p2x - p1x) > (p2y - p1y) * (p3x - p1x);
  return (
    ccw(ax, ay, cx, cy, dx, dy) !== ccw(bx, by, cx, cy, dx, dy) &&
    ccw(ax, ay, bx, by, cx, cy) !== ccw(ax, ay, bx, by, dx, dy)
  );
}

function placesOverlap(a: PlaceRecord, b: PlaceRecord): boolean {
  if (
    a.max_lon < b.min_lon ||
    b.max_lon < a.min_lon ||
    a.max_lat < b.min_lat ||
    b.max_lat < a.min_lat
  ) {
    return false;
  }

  const aRings = getExteriorRings(a);
  const bRings = getExteriorRings(b);

  for (const ring of aRings) {
    for (let i = 0; i < ring.length; i++) {
      const [lon, lat] = ring[i];
      if (
        lon >= b.min_lon &&
        lon <= b.max_lon &&
        lat >= b.min_lat &&
        lat <= b.max_lat &&
        pointInGeometry(lon, lat, b.geometry)
      ) {
        return true;
      }
    }
  }
  for (const ring of bRings) {
    for (let i = 0; i < ring.length; i++) {
      const [lon, lat] = ring[i];
      if (
        lon >= a.min_lon &&
        lon <= a.max_lon &&
        lat >= a.min_lat &&
        lat <= a.max_lat &&
        pointInGeometry(lon, lat, a.geometry)
      ) {
        return true;
      }
    }
  }

  for (const rA of aRings) {
    for (let i = 0; i < rA.length - 1; i++) {
      const [ax, ay] = rA[i];
      const [bx, by] = rA[i + 1];
      const segMinX = Math.min(ax, bx);
      const segMaxX = Math.max(ax, bx);
      const segMinY = Math.min(ay, by);
      const segMaxY = Math.max(ay, by);
      if (segMaxX < b.min_lon || segMinX > b.max_lon || segMaxY < b.min_lat || segMinY > b.max_lat) {
        continue;
      }
      for (const rB of bRings) {
        for (let j = 0; j < rB.length - 1; j++) {
          const [cx, cy] = rB[j];
          const [dx, dy] = rB[j + 1];
          if (segmentsIntersect(ax, ay, bx, by, cx, cy, dx, dy)) {
            return true;
          }
        }
      }
    }
  }
  return false;
}

const MAX_FILTER_PARAM_LEN = 64;
// bulletin_type is a closed enum, so its longest member is a hard ceiling on
// meaningful input length. Keeping it tight stops unknown values from creating
// unbounded distinct CDN cache keys.
const MAX_BULLETIN_TYPE_LEN = Math.max(...BULLETIN_TYPES.map((value) => value.length));
const VALID_BULLETIN_TYPES = new Set<string>([...BULLETIN_TYPES, "general"]);
const DEFAULT_ALERTS_LIMIT = 500;
const MAX_ALERTS_OFFSET = 5_000;
const STATIC_ASSET_PATH_RE =
  /\.(?:css|js|mjs|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|eot|map)$/i;

// Strict policy for machine-readable API responses: nothing should ever be rendered.
const API_CSP =
  "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

// The landing page loads no third-party scripts or map tiles, so it gets a
// tighter policy than the Leaflet map below.
const APP_LANDING_CSP =
  "default-src 'self'; " +
  "script-src 'self'; " +
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
  "font-src 'self' https://fonts.gstatic.com; " +
  "img-src 'self' data:; " +
  "connect-src 'self'; " +
  "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

// Policy for the map page. Inline styles are required by Tailwind/Leaflet, and
// Leaflet's CSS, JS, and marker images are loaded from unpkg.
const APP_PAGE_CSP =
  "default-src 'self'; " +
  "script-src 'self' https://unpkg.com; " +
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://unpkg.com; " +
  "font-src 'self' https://fonts.gstatic.com; " +
  "img-src 'self' data: https://server.arcgisonline.com https://unpkg.com; " +
  "connect-src 'self'; " +
  "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

function docsCsp(nonce: string): string {
  return (
    "default-src 'self'; " +
    `script-src 'self' 'nonce-${nonce}' https://cdn.jsdelivr.net; ` +
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
    "font-src 'self' https://fonts.gstatic.com; " +
    "img-src 'self' data: https://cdn.jsdelivr.net; " +
    "connect-src 'self' https://cdn.jsdelivr.net; " +
    "worker-src 'self' blob:; " +
    "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
  );
}

const PREVIEW_FRAME_ANCESTORS =
  "frame-ancestors 'self' https://aistudio.google.com https://*.aistudio.google.com https://*.googleusercontent.com";

function withFrameAncestors(csp: string, allowPreviewFrame: boolean): string {
  return allowPreviewFrame ? csp.replace("frame-ancestors 'none'", PREVIEW_FRAME_ANCESTORS) : csp;
}

function resolveTrustProxy(option?: boolean | number | string): boolean | number | string {
  if (option !== undefined) return option;
  const raw = (process.env.TRUST_PROXY || "").trim().toLowerCase();
  if (raw) {
    if (raw === "false" || raw === "0" || raw === "off" || raw === "no") return false;
    if (raw === "true" || raw === "on" || raw === "yes") return 1;
    if (raw === "loopback" || raw === "linklocal" || raw === "uniquelocal") return raw;
    const hops = Number.parseInt(raw, 10);
    if (Number.isFinite(hops) && hops > 0 && hops <= 10) return hops;
  }
  if (process.env.VERCEL === "1") return 1;
  return false;
}

const ROUTE_QUERY_PATTERNS: ReadonlyArray<{ pattern: RegExp; params: readonly string[] }> = Object.entries(
  ROUTE_QUERY_PARAMS
)
  .filter(([route]) => route.includes("{"))
  .map(([route, params]) => ({
    pattern: new RegExp(`^${route.replace(/\{[^}]+\}/g, "[^/]+")}$`),
    params,
  }));

function allowedQueryParamsForPath(pathname: string): readonly string[] | null {
  const normalized = (
    pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname
  ).toLowerCase();
  const exact = ROUTE_QUERY_PARAMS[normalized];
  if (exact) return exact;
  for (const route of ROUTE_QUERY_PATTERNS) {
    if (route.pattern.test(normalized)) return route.params;
  }
  return null;
}

// Vercel turns the `:path*` capture in `"source": "/v1/:path*"` into a reserved
// `path` query parameter on the function destination (e.g. "/v1/alerts/point"
// arrives as ?path=alerts/point). It is platform plumbing, not part of the API,
// and is ignored rather than validated: tying request acceptance to its format
// broke every production request once, and clients cannot control its value
// anyway (Vercel replaces any `path` they send).
const RESERVED_QUERY_PARAMS = new Set(["path"]);

export interface CreateAppOptions {
  frontendDir?: string;
  rateLimitMax?: number;
  rateLimitWindowMs?: number;
  trustProxy?: boolean | number | string;
  allowPreviewFrame?: boolean;
}

export function createApp(store: DisasterStore, options: CreateAppOptions = {}) {
  const frontendDir = options.frontendDir ?? path.resolve(process.cwd(), "frontend");
  const allowPreviewFrame = Boolean(options.allowPreviewFrame);
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", resolveTrustProxy(options.trustProxy));

  const envRateLimitMax = Number.parseInt(process.env.RATE_LIMIT_MAX || "", 10);
  const rateLimitMax =
    options.rateLimitMax ??
    (Number.isFinite(envRateLimitMax) && envRateLimitMax > 0 ? envRateLimitMax : 300);
  const rateLimitWindowMs = options.rateLimitWindowMs ?? 60_000;

  const publicRateLimiter = rateLimit({
    windowMs: rateLimitWindowMs,
    limit: rateLimitMax,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: (_req, res) => {
      res.setHeader("Cache-Control", "no-store");
      return res.status(429).json({
        detail: "Too many requests. Please slow down and try again shortly.",
      });
    },
  });

  // Security headers and wildcard CORS for public read-only endpoints
  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    if (!allowPreviewFrame) {
      res.setHeader("X-Frame-Options", "DENY");
    }
    res.setHeader("Content-Security-Policy", withFrameAncestors(API_CSP, allowPreviewFrame));
    res.setHeader(
      "Permissions-Policy",
      "camera=(), microphone=(), geolocation=(), payment=(), usb=()"
    );
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, If-None-Match");
    res.setHeader("Access-Control-Expose-Headers", "ETag, RateLimit, RateLimit-Policy");
    res.setHeader("Access-Control-Max-Age", "86400");
    if (req.secure || req.header("x-forwarded-proto") === "https") {
      res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }
    if (req.method === "OPTIONS") {
      // Preflight requests must still consume the per-IP budget; otherwise an
      // attacker can flood OPTIONS without ever touching the limiter.
      return publicRateLimiter(req, res, () => res.sendStatus(204));
    }
    next();
  });

  // Enforce per-IP rate limiting before setting any public Cache-Control headers
  app.use(publicRateLimiter);

  // CDN edge caching for successful public read-only responses (never cache 4xx/5xx errors)
  app.use((req, res, next) => {
    if (req.method === "GET" && req.path === "/health") {
      res.setHeader("Cache-Control", "no-store");
    } else if (
      req.method === "GET" &&
      (req.path === "/openapi.json" || req.path.startsWith("/v1/"))
    ) {
      res.setHeader("Cache-Control", "public, max-age=0, s-maxage=600, stale-while-revalidate=60");
      const origWriteHead = res.writeHead.bind(res);
      res.writeHead = ((statusCode: number, ...args: unknown[]) => {
        if (statusCode >= 400) {
          res.setHeader("Cache-Control", "no-store");
        }
        return (origWriteHead as (...a: unknown[]) => Response)(statusCode, ...args);
      }) as typeof res.writeHead;
    }
    next();
  });

  // Reject undocumented query parameters before any store access: typos fail loudly
  // instead of being silently ignored, and arbitrary parameter names cannot mint new
  // per-URL CDN cache entries (each MISS costs a function invocation) for a resource
  // that does not depend on them.
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    const allowed = allowedQueryParamsForPath(req.path);
    if (!allowed) return next();
    const allowSet = new Set(allowed);
    const unknown = Object.keys(req.query)
      .filter((name) => !allowSet.has(name) && !RESERVED_QUERY_PARAMS.has(name))
      .sort()
      .slice(0, 10)
      .map((name) => name.slice(0, 64));
    if (unknown.length === 0) return next();
    const supported = allowed.length > 0 ? allowed.join(", ") : "none";
    return res.status(400).json({
      detail: `Unknown query parameter(s): ${unknown.join(", ")}. Supported parameters: ${supported}.`,
    });
  });

  const hasFrontendDir = fs.existsSync(frontendDir);
  if (hasFrontendDir) {
    // Serve only known static asset types and never directory indexes or
    // dotfiles. This keeps future files dropped into frontend/ (notes, seeds,
    // backups, .env copies) from becoming publicly downloadable by accident.
    const staticHandler = express.static(frontendDir, {
      dotfiles: "deny",
      index: false,
      redirect: false,
    });
    app.use("/static", (req: Request, res: Response, next: NextFunction) => {
      if (req.method !== "GET" && req.method !== "HEAD") {
        return res.sendStatus(404);
      }
      if (!STATIC_ASSET_PATH_RE.test(req.path)) {
        return res.status(404).json({ detail: "Static asset not found." });
      }
      return staticHandler(req, res, next);
    });
  }

  const indexFilePath = path.join(frontendDir, "index.html");
  const mapFilePath = path.join(frontendDir, "map.html");
  const iconFilePath = path.join(frontendDir, "images", "sri-lanka.png");
  const hasIndexFile = hasFrontendDir && fs.existsSync(indexFilePath);
  const hasMapFile = hasFrontendDir && fs.existsSync(mapFilePath);
  const hasIconFile = hasFrontendDir && fs.existsSync(iconFilePath);

  app.get("/", (_req: Request, res: Response) => {
    if (!hasIndexFile) {
      return res.json({ service: "Sri Lanka Disaster & Weather Alerts API", docs: "/docs" });
    }
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Content-Security-Policy", withFrameAncestors(APP_PAGE_CSP, allowPreviewFrame));
    return res.sendFile(indexFilePath);
  });

  app.get("/map", (_req: Request, res: Response) => {
    if (!hasMapFile) {
      return res.redirect("/");
    }
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Content-Security-Policy", withFrameAncestors(APP_PAGE_CSP, allowPreviewFrame));
    return res.sendFile(mapFilePath);
  });

  app.get("/favicon.ico", (_req: Request, res: Response) => {
    if (!hasIconFile) {
      return res.sendStatus(204);
    }
    return res.type("image/png").sendFile(iconFilePath);
  });

  registerApiDocsRoutes(app, {
    allowPreviewFrame,
    docsCsp,
    withFrameAncestors,
  });

  app.get("/health", async (_req: Request, res: Response) => {
    const [activeAlerts, alertCount, activeRejected] = await Promise.all([
      store.queryFilteredAlerts({ include_expired: false }),
      store.getAlertCount(),
      store.getActiveAuditRejected(false),
    ]);
    res.json({
      status: "ok",
      alerts: alertCount,
      active_alerts: activeAlerts.length,
      audit_rejected: activeRejected.length,
    });
  });

  app.get("/v1/alerts/point", async (req: Request, res: Response) => {
    const lat = Number(req.query.lat);
    const lon = Number(req.query.lon);
    const langRes = parseLangStrict(req.query.lang);
    if (langRes.error) return res.status(400).json({ detail: langRes.error });
    const lang = langRes.value;
    const includeUnverified = parseBool(req.query.include_unverified);
    const includeSitrep = parseBoolDefaultTrue(req.query.include_sitrep);

    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      return res
        .status(400)
        .json({ detail: "Both 'lat' and 'lon' numeric query parameters are required." });
    }
    if (!(lat >= 2.0 && lat <= 16.0 && lon >= 70.0 && lon <= 92.0)) {
      return res.status(400).json({
        detail:
          "Coordinates fall outside the Sri Lanka land and maritime bounding box (lat 2.0–16.0, lon 70.0–92.0).",
      });
    }
    const dsPlaces = store.dsDivisions;
    const marinePlaces = store.marineZones;
    if (!dsPlaces.length && !marinePlaces.length) {
      return res.status(503).json({ detail: "Spatial index not initialized." });
    }

    let matchedDs: PlaceRecord | null = null;
    if (lat >= 5.7 && lat <= 10.0 && lon >= 79.4 && lon <= 82.1) {
      for (const place of dsPlaces) {
        if (
          lon >= place.min_lon &&
          lon <= place.max_lon &&
          lat >= place.min_lat &&
          lat <= place.max_lat &&
          pointInGeometry(lon, lat, place.geometry)
        ) {
          matchedDs = place;
          break;
        }
      }
      // Snap ultra-tight shoreline/lagoon GPS jitter (~220m) to land before falling back to marine zones
      if (!matchedDs) {
        const shorelinePad = 0.002;
        let bestDist = Infinity;
        for (const place of dsPlaces) {
          if (
            lon >= place.min_lon - shorelinePad &&
            lon <= place.max_lon + shorelinePad &&
            lat >= place.min_lat - shorelinePad &&
            lat <= place.max_lat + shorelinePad
          ) {
            const d = distanceToGeometry(lon, lat, place.geometry);
            if (d <= shorelinePad && d < bestDist) {
              bestDist = d;
              matchedDs = place;
            }
          }
        }
      }
    }

    const matchedMarine: PlaceRecord[] = [];
    if (!matchedDs && marinePlaces.length > 0) {
      for (const zone of marinePlaces) {
        if (
          lon >= zone.min_lon &&
          lon <= zone.max_lon &&
          lat >= zone.min_lat &&
          lat <= zone.max_lat &&
          pointInGeometry(lon, lat, zone.geometry)
        ) {
          matchedMarine.push(zone);
        }
      }
      matchedMarine.sort(
        (a, b) =>
          (a.max_lon - a.min_lon) * (a.max_lat - a.min_lat) -
          (b.max_lon - b.min_lon) * (b.max_lat - b.min_lat)
      );
    }

    if (!matchedDs && matchedMarine.length === 0) {
      const pad = 0.02;
      let bestDist = Infinity;
      for (const place of dsPlaces) {
        if (
          lon >= place.min_lon - pad &&
          lon <= place.max_lon + pad &&
          lat >= place.min_lat - pad &&
          lat <= place.max_lat + pad
        ) {
          const d = distanceToGeometry(lon, lat, place.geometry);
          if (d <= pad && d < bestDist) {
            bestDist = d;
            matchedDs = place;
          }
        }
      }
    }

    if (!matchedDs && matchedMarine.length === 0) {
      return res
        .status(404)
        .json({ detail: "Point is outside Sri Lanka land and marine zone boundaries." });
    }

    if (matchedDs) {
      const matchedBasins: PlaceRecord[] = [];
      for (const basin of store.riverBasins) {
        if (
          lon >= basin.min_lon &&
          lon <= basin.max_lon &&
          lat >= basin.min_lat &&
          lat <= basin.max_lat &&
          pointInGeometry(lon, lat, basin.geometry)
        ) {
          matchedBasins.push(basin);
        }
      }
      matchedBasins.sort(
        (a, b) =>
          (a.max_lon - a.min_lon) * (a.max_lat - a.min_lat) -
          (b.max_lon - b.min_lon) * (b.max_lat - b.min_lat)
      );
      const matchedBasinPcodes = new Set(matchedBasins.map((b) => b.p_code));

      const [activeAlerts, meta] = await Promise.all([
        store.queryFilteredAlerts({
          include_expired: false,
          include_unverified: includeUnverified,
          include_sitrep: includeSitrep,
        }),
        store.getMeta(),
      ]);
      const matchedRows = activeAlerts.filter(
        (a) =>
          a.ds_pcode === matchedDs!.p_code ||
          (a.admin_level === "river_basin" && matchedBasinPcodes.has(a.ds_pcode || "")) ||
          (a.admin_level === "district" && a.district_pcode === matchedDs!.district_pcode) ||
          (a.admin_level === "province" && a.province_pcode === matchedDs!.province_pcode)
      );

      const alerts = store.formatAlerts(matchedRows, false, lang);
      const hasLiveWarning = alerts.some((a) => a.alert_kind === "early_warning");
      const hasSituationReport = alerts.some((a) => a.alert_kind === "situation_report");
      const resolvedLocation: Record<string, unknown> = {
        ds_division: matchedDs.name_en,
        ds_pcode: matchedDs.p_code,
        district: matchedDs.district_name,
        district_pcode: matchedDs.district_pcode,
        province: matchedDs.province_name,
        province_pcode: matchedDs.province_pcode,
      };
      if (matchedBasins.length > 0) {
        resolvedLocation.river_basins = matchedBasins.map((b) => ({
          p_code: b.p_code,
          name: b.name_en,
        }));
      }

      return res.json({
        query: { type: "point", lat, lon },
        resolved_location: resolvedLocation,
        has_active_warning: alerts.length > 0,
        has_live_warning: hasLiveWarning,
        has_situation_report: hasSituationReport,
        alert_count: alerts.length,
        alerts,
        meta,
      });
    }

    const primaryMarine = matchedMarine[0];
    const matchedMarinePcodes = new Set(matchedMarine.map((m) => m.p_code));
    const [activeAlerts, meta] = await Promise.all([
      store.queryFilteredAlerts({
        include_expired: false,
        include_unverified: includeUnverified,
        include_sitrep: includeSitrep,
      }),
      store.getMeta(),
    ]);
    const matchedRows = activeAlerts.filter(
      (a) =>
        (a.admin_level === "marine_zone" && matchedMarinePcodes.has(a.ds_pcode || "")) ||
        (a.admin_level === "province" && a.province_pcode === primaryMarine.province_pcode)
    );

    const alerts = store.formatAlerts(matchedRows, false, lang);
    return res.json({
      query: { type: "point", lat, lon },
      resolved_location: {
        admin_level: "marine_zone",
        marine_zone: primaryMarine.name_en,
        marine_pcode: primaryMarine.p_code,
        p_code: primaryMarine.p_code,
        ds_division: null,
        ds_pcode: null,
        district: null,
        district_pcode: null,
        province: primaryMarine.province_name,
        province_pcode: primaryMarine.province_pcode,
        covering_zones: matchedMarine.map((m) => ({
          p_code: m.p_code,
          name: m.name_en,
        })),
      },
      has_active_warning: alerts.length > 0,
      has_live_warning: alerts.some((a) => a.alert_kind === "early_warning"),
      has_situation_report: alerts.some((a) => a.alert_kind === "situation_report"),
      alert_count: alerts.length,
      alerts,
      meta,
    });
  });

  app.get("/v1/alerts/place", async (req: Request, res: Response) => {
    const name = typeof req.query.name === "string" ? req.query.name.trim() : "";
    const langRes = parseLangStrict(req.query.lang);
    if (langRes.error) return res.status(400).json({ detail: langRes.error });
    const lang = langRes.value;
    const includeUnverified = parseBool(req.query.include_unverified);
    const includeSitrep = parseBoolDefaultTrue(req.query.include_sitrep);
    if (name.length < 2) {
      return res.status(400).json({ detail: "Query parameter 'name' must be at least 2 characters." });
    }
    if (name.length > MAX_PLACE_QUERY_LEN) {
      return res.status(400).json({
        detail: `Query parameter 'name' must be at most ${MAX_PLACE_QUERY_LEN} characters.`,
      });
    }

    const places = resolvePlacesByName(store.allPlaces, name, [
      "district",
      "ds_division",
      "river_basin",
      "marine_zone",
    ]);
    if (!places.length) {
      return res.status(404).json({
        detail: `Could not match '${name}' to a Sri Lankan District, DS Division, River Basin, or Marine Zone.`,
      });
    }

    const [activeAlerts, meta] = await Promise.all([
      store.queryFilteredAlerts({
        include_expired: false,
        include_unverified: includeUnverified,
        include_sitrep: includeSitrep,
      }),
      store.getMeta(),
    ]);
    const seenIds = new Set<number>();
    const matchedRows = [];

    for (const place of places) {
      const overlappingBasinPcodes = new Set<string>();
      if (place.admin_level === "district" || place.admin_level === "ds_division") {
        for (const basin of store.riverBasins) {
          if (placesOverlap(place, basin)) {
            overlappingBasinPcodes.add(basin.p_code);
          }
        }
      }

      for (const a of activeAlerts) {
        let matches = false;
        if (place.admin_level === "marine_zone") {
          matches =
            (a.admin_level === "marine_zone" && a.ds_pcode === place.p_code) ||
            (a.admin_level === "province" && a.province_pcode === place.province_pcode);
        } else if (place.admin_level === "river_basin") {
          if (a.admin_level === "river_basin" && a.ds_pcode === place.p_code) {
            matches = true;
          } else if (
            a.bulletin_type === "river_flood_warning" ||
            a.bulletin_type === "river_flood_withdrawal" ||
            a.bulletin_type === "water_level_report"
          ) {
            const alertBasins = extractAlertBasinSlugs(a, (pCode) => store.getPlaceByPcode(pCode));
            if (alertBasins.length > 0) {
              matches = alertBasins.some(
                (slug) =>
                  slug === place.normalized_name ||
                  SUBBASIN_PARENT_BASINS[slug] === place.normalized_name
              );
            } else if (a.hazard === "flood" && a.ds_pcode) {
              const alertPlace = store.getPlaceByPcode(a.ds_pcode);
              matches = Boolean(alertPlace && placesOverlap(alertPlace, place));
            }
          }
        } else if (place.admin_level === "district") {
          matches =
            a.district_pcode === place.p_code ||
            (a.admin_level === "river_basin" && overlappingBasinPcodes.has(a.ds_pcode || "")) ||
            (a.admin_level === "province" && a.province_pcode === place.province_pcode);
        } else {
          matches =
            a.ds_pcode === place.p_code ||
            (a.admin_level === "river_basin" && overlappingBasinPcodes.has(a.ds_pcode || "")) ||
            (a.admin_level === "district" && a.district_pcode === place.district_pcode) ||
            (a.admin_level === "province" && a.province_pcode === place.province_pcode);
        }

        if (matches && !seenIds.has(a.id)) {
          seenIds.add(a.id);
          matchedRows.push(a);
        }
      }
    }

    const alerts = store.formatAlerts(matchedRows, false, lang);
    const primary = places[0];
    const payload: Record<string, unknown> = {
      query: { type: "place", name },
      resolved_location: {
        name: primary.name_en,
        admin_level: primary.admin_level,
        p_code: primary.p_code,
        district: primary.district_name,
        province: primary.province_name,
      },
      has_active_warning: alerts.length > 0,
      has_live_warning: alerts.some((a) => a.alert_kind === "early_warning"),
      has_situation_report: alerts.some((a) => a.alert_kind === "situation_report"),
      alert_count: alerts.length,
      alerts,
      meta,
    };

    if (places.length > 1) {
      payload.resolved_locations = places.map((p) => ({
        name: p.name_en,
        admin_level: p.admin_level,
        p_code: p.p_code,
        district: p.district_name,
        province: p.province_name,
      }));
    }

    return res.json(payload);
  });

  app.get("/v1/alerts/all", async (req: Request, res: Response) => {
    const includeGeo = parseBool(req.query.include_geo);
    const includeUnverified = parseBool(req.query.include_unverified);
    const includeSitrep = parseBoolDefaultTrue(req.query.include_sitrep);
    const langRes = parseLangStrict(req.query.lang);
    if (langRes.error) return res.status(400).json({ detail: langRes.error });
    const lang = langRes.value;
    const [rows, meta] = await Promise.all([
      store.queryFilteredAlerts({
        severity: "high",
        include_expired: false,
        include_unverified: includeUnverified,
        include_sitrep: includeSitrep,
      }),
      store.getMeta(),
    ]);
    const alerts = store.formatAlerts(rows, includeGeo, lang);
    return sendJsonWithEtag(req, res, {
      query: { type: "all", severity_filter: "high" },
      alert_count: alerts.length,
      alerts,
      meta,
    });
  });

  app.get("/v1/alerts/province", async (req: Request, res: Response) => {
    const name = typeof req.query.name === "string" ? req.query.name.trim() : "";
    const includeGeo = parseBool(req.query.include_geo);
    const includeUnverified = parseBool(req.query.include_unverified);
    const includeSitrep = parseBoolDefaultTrue(req.query.include_sitrep);
    const langRes = parseLangStrict(req.query.lang);
    if (langRes.error) return res.status(400).json({ detail: langRes.error });
    const lang = langRes.value;
    if (name.length < 2) {
      return res.status(400).json({ detail: "Query parameter 'name' must be at least 2 characters." });
    }
    if (name.length > MAX_PLACE_QUERY_LEN) {
      return res.status(400).json({
        detail: `Query parameter 'name' must be at most ${MAX_PLACE_QUERY_LEN} characters.`,
      });
    }

    const [province] = resolvePlacesByName(store.allPlaces, name, ["province"]);
    if (!province) {
      return res.status(404).json({ detail: `Could not match '${name}' to a Sri Lankan Province.` });
    }

    const overlappingBasinPcodes = new Set<string>();
    for (const basin of store.riverBasins) {
      if (placesOverlap(province, basin)) {
        overlappingBasinPcodes.add(basin.p_code);
      }
    }
    const [activeAlerts, meta] = await Promise.all([
      store.queryFilteredAlerts({
        include_expired: false,
        include_unverified: includeUnverified,
        include_sitrep: includeSitrep,
      }),
      store.getMeta(),
    ]);
    const rows = activeAlerts.filter(
      (a) =>
        a.province_pcode === province.p_code ||
        (a.admin_level === "river_basin" && overlappingBasinPcodes.has(a.ds_pcode || ""))
    );

    const alerts = store.formatAlerts(rows, includeGeo, lang);
    return res.json({
      query: { type: "province", name },
      resolved_province: {
        name: province.name_en,
        p_code: province.p_code,
      },
      has_active_warning: alerts.length > 0,
      has_live_warning: alerts.some((a) => a.alert_kind === "early_warning"),
      has_situation_report: alerts.some((a) => a.alert_kind === "situation_report"),
      alert_count: alerts.length,
      alerts,
      meta,
    });
  });

  app.get("/v1/alerts/geojson", async (req: Request, res: Response) => {
    const parsed = parseAlertFilterQuery(req.query);
    if (parsed.error || !parsed.value) {
      return res.status(400).json({ detail: parsed.error || "Invalid query parameters." });
    }
    const {
      hazard,
      severity,
      source_system,
      bulletin_type,
      admin_level,
      include_expired,
      include_unverified,
      include_sitrep,
      lang,
    } = parsed.value;

    const [rows, meta] = await Promise.all([
      store.queryFilteredAlerts({
        hazard,
        severity,
        source_system,
        bulletin_type,
        admin_level,
        include_expired,
        include_unverified,
        include_sitrep,
      }),
      store.getMeta(),
    ]);

    const alerts = store.formatAlerts(rows, true, lang);
    const features = [];
    for (const item of alerts) {
      const geom = item.geometry;
      delete item.geometry;
      if (!geom) continue;
      features.push({
        type: "Feature",
        id: item.id,
        geometry: geom,
        properties: item,
      });
    }

    return sendJsonWithEtag(req, res, {
      type: "FeatureCollection",
      features,
      meta,
    });
  });

  registerCapRoutes(app, store, parseAlertFilterQuery);

  app.get("/v1/alerts/:id", async (req: Request, res: Response) => {
    const rawId = String(req.params.id || "").trim();
    if (!/^\d+$/.test(rawId)) {
      return res.status(400).json({ detail: "Alert id must be a positive integer." });
    }
    const alertId = Number.parseInt(rawId, 10);
    if (!Number.isSafeInteger(alertId) || alertId <= 0) {
      return res.status(400).json({ detail: "Alert id must be a positive integer." });
    }
    const langRes = parseLangStrict(req.query.lang);
    if (langRes.error) return res.status(400).json({ detail: langRes.error });
    const includeGeo = parseBool(req.query.include_geo);

    const [row, meta] = await Promise.all([store.getAlertById(alertId), store.getMeta()]);
    if (!row) {
      return res.status(404).json({ detail: `Alert '${alertId}' not found.` });
    }
    const [alert] = store.formatAlerts([row], includeGeo, langRes.value);
    return sendJsonWithEtag(req, res, {
      alert,
      meta,
    });
  });

  app.get("/v1/alerts", async (req: Request, res: Response) => {
    const hazardRes = parseOptionalEnum(req.query.hazard, VALID_HAZARDS, "hazard");
    if (hazardRes.error) return res.status(400).json({ detail: hazardRes.error });
    const severityRes = parseOptionalEnum(req.query.severity, VALID_SEVERITIES, "severity");
    if (severityRes.error) return res.status(400).json({ detail: severityRes.error });
    const sourceRes = parseOptionalEnum(req.query.source_system, VALID_SOURCES, "source_system");
    if (sourceRes.error) return res.status(400).json({ detail: sourceRes.error });
    const adminRes = parseOptionalEnum(req.query.admin_level, VALID_ADMIN_LEVELS, "admin_level");
    if (adminRes.error) return res.status(400).json({ detail: adminRes.error });
    const verRes = parseOptionalEnum(
      req.query.verification_status,
      VALID_VERIFICATION_STATUSES,
      "verification_status"
    );
    if (verRes.error) return res.status(400).json({ detail: verRes.error });
    const langRes = parseLangStrict(req.query.lang);
    if (langRes.error) return res.status(400).json({ detail: langRes.error });
    const limitRes = parseOptionalIntRange(req.query.limit, "limit", 1, 500);
    if (limitRes.error) return res.status(400).json({ detail: limitRes.error });
    const offsetRes = parseOptionalIntRange(req.query.offset, "offset", 0, MAX_ALERTS_OFFSET);
    if (offsetRes.error) return res.status(400).json({ detail: offsetRes.error });
    const sinceRes = parseOptionalSince(req.query.since);
    if (sinceRes.error) return res.status(400).json({ detail: sinceRes.error });

    const bulletinTypeRes = parseOptionalBulletinType(req.query.bulletin_type);
    if (bulletinTypeRes.error) return res.status(400).json({ detail: bulletinTypeRes.error });
    const bulletinType = bulletinTypeRes.value;
    const districtRaw =
      typeof req.query.district === "string" && req.query.district.trim()
        ? req.query.district.trim()
        : undefined;
    const provinceRaw =
      typeof req.query.province === "string" && req.query.province.trim()
        ? req.query.province.trim()
        : undefined;
    const pCodeRaw =
      typeof req.query.p_code === "string" && req.query.p_code.trim()
        ? req.query.p_code.trim().toUpperCase()
        : undefined;

    if (districtRaw && districtRaw.length > MAX_PLACE_QUERY_LEN) {
      return res.status(400).json({
        detail: `Query parameter 'district' must be at most ${MAX_PLACE_QUERY_LEN} characters.`,
      });
    }
    if (provinceRaw && provinceRaw.length > MAX_PLACE_QUERY_LEN) {
      return res.status(400).json({
        detail: `Query parameter 'province' must be at most ${MAX_PLACE_QUERY_LEN} characters.`,
      });
    }
    if (pCodeRaw && pCodeRaw.length > MAX_FILTER_PARAM_LEN) {
      return res.status(400).json({
        detail: `Query parameter 'p_code' must be at most ${MAX_FILTER_PARAM_LEN} characters.`,
      });
    }
    if (pCodeRaw && !store.getPlaceByPcode(pCodeRaw)) {
      return res.status(400).json({
        detail: `Unknown p_code '${pCodeRaw}'. Use /v1/places/search to find a valid place code.`,
      });
    }

    let districtPcode: string | undefined;
    let districtPlace: PlaceRecord | undefined;
    if (districtRaw) {
      const byCode = store.getPlaceByPcode(districtRaw.toUpperCase());
      if (byCode?.admin_level === "district") {
        districtPcode = byCode.p_code;
        districtPlace = byCode;
      } else {
        const [matched] = resolvePlacesByName(store.allPlaces, districtRaw, ["district"]);
        if (!matched) {
          return res.status(400).json({
            detail: `Could not match district '${districtRaw}' to a Sri Lankan District.`,
          });
        }
        districtPcode = matched.p_code;
        districtPlace = matched;
      }
    }

    let provincePcode: string | undefined;
    let provincePlace: PlaceRecord | undefined;
    if (provinceRaw) {
      const byCode = store.getPlaceByPcode(provinceRaw.toUpperCase());
      if (byCode?.admin_level === "province") {
        provincePcode = byCode.p_code;
        provincePlace = byCode;
      } else {
        const [matched] = resolvePlacesByName(store.allPlaces, provinceRaw, ["province"]);
        if (!matched) {
          return res.status(400).json({
            detail: `Could not match province '${provinceRaw}' to a Sri Lankan Province.`,
          });
        }
        provincePcode = matched.p_code;
        provincePlace = matched;
      }
    }

    const canIncludeBasins = !adminRes.value || adminRes.value === "river_basin";
    const districtOverlappingBasins =
      canIncludeBasins && districtPlace
        ? store.riverBasins
            .filter((basin) => placesOverlap(districtPlace!, basin))
            .map((basin) => basin.p_code)
        : undefined;
    const provinceOverlappingBasins =
      canIncludeBasins && provincePlace
        ? store.riverBasins
            .filter((basin) => placesOverlap(provincePlace!, basin))
            .map((basin) => basin.p_code)
        : undefined;

    const includeExpired = parseBool(req.query.include_expired);
    const includeUnverified = parseBool(req.query.include_unverified);
    const includeSitrep = parseBoolDefaultTrue(req.query.include_sitrep);
    const includeGeo = parseBool(req.query.include_geo);

    const [rows, meta] = await Promise.all([
      store.queryFilteredAlerts({
        hazard: hazardRes.value,
        severity: severityRes.value,
        source_system: sourceRes.value,
        bulletin_type: bulletinType,
        admin_level: adminRes.value,
        verification_status: verRes.value,
        district_pcode: districtPcode,
        province_pcode: provincePcode,
        district_overlapping_basin_pcodes: districtOverlappingBasins,
        province_overlapping_basin_pcodes: provinceOverlappingBasins,
        p_code: pCodeRaw,
        sinceMs: sinceRes.ms,
        include_expired: includeExpired,
        include_unverified: includeUnverified,
        include_sitrep: includeSitrep,
      }),
      store.getMeta(),
    ]);

    const formatted = store.formatAlerts(rows, includeGeo, langRes.value);
    const totalCount = formatted.length;
    const offset = offsetRes.value ?? 0;
    const limit = limitRes.value ?? DEFAULT_ALERTS_LIMIT;
    const alerts = formatted.slice(offset, offset + limit);

    return sendJsonWithEtag(req, res, {
      query: {
        type: "filtered",
        hazard: hazardRes.value ?? null,
        severity: severityRes.value ?? null,
        source_system: sourceRes.value ?? null,
        bulletin_type: bulletinType ?? null,
        admin_level: adminRes.value ?? null,
        district: districtRaw ?? null,
        province: provinceRaw ?? null,
        p_code: pCodeRaw ?? null,
        since: sinceRes.iso ?? null,
        verification_status: verRes.value ?? null,
        include_expired: includeExpired,
        include_sitrep: includeSitrep,
        include_unverified: includeUnverified,
        limit,
        offset,
      },
      alert_count: alerts.length,
      total_count: totalCount,
      has_more: offset + alerts.length < totalCount,
      alerts,
      meta,
    });
  });

  app.get("/v1/documents", async (req: Request, res: Response) => {
    const sourceRes = parseOptionalEnum(req.query.source_system, VALID_SOURCES, "source_system");
    if (sourceRes.error) return res.status(400).json({ detail: sourceRes.error });
    const langRes = parseLangStrict(req.query.lang);
    if (langRes.error) return res.status(400).json({ detail: langRes.error });
    const limitRes = parseOptionalIntRange(req.query.limit, "limit", 1, 200);
    if (limitRes.error) return res.status(400).json({ detail: limitRes.error });

    const bulletinTypeRes = parseOptionalBulletinType(req.query.bulletin_type);
    if (bulletinTypeRes.error) return res.status(400).json({ detail: bulletinTypeRes.error });
    const bulletinType = bulletinTypeRes.value;
    const includeExpired = parseBool(req.query.include_expired);
    const includeSuperseded = parseBool(req.query.include_superseded);
    const limit = limitRes.value ?? 50;

    const [rawDocs, meta] = await Promise.all([
      store.queryDocuments({
        source_system: sourceRes.value,
        bulletin_type: bulletinType,
        include_expired: includeExpired,
        include_superseded: includeSuperseded,
        limit,
      }),
      store.getMeta(),
    ]);
    const docs = rawDocs.map((d) => {
      const headlines = resolveLocalizedHeadline(d, langRes.value);
      return {
        id: d.id,
        source_system: d.source_system,
        bulletin_type: d.bulletin_type,
        scope_key: d.scope_key ?? null,
        source_url: d.source_url,
        issued_at: toIsoSlst(d.issued_at) ?? d.issued_at,
        expires_at: toIsoSlst(d.expires_at),
        is_superseded: Boolean(d.is_superseded),
        alert_count: d.alert_count,
        high_severity_count: d.high_severity_count,
        headline_summary: headlines.headline_summary,
        headline_summary_si: headlines.headline_summary_si,
        headline_summary_ta: headlines.headline_summary_ta,
      };
    });

    return sendJsonWithEtag(req, res, {
      document_count: docs.length,
      documents: docs,
      meta,
    });
  });

  app.get("/v1/summary", async (req: Request, res: Response) => {
    const includeUnverified = parseBool(req.query.include_unverified);
    const includeSitrep = parseBoolDefaultTrue(req.query.include_sitrep);
    const langRes = parseLangStrict(req.query.lang);
    if (langRes.error) return res.status(400).json({ detail: langRes.error });
    const lang = langRes.value;
    const [rawActiveDocs, allActiveAlerts, meta] = await Promise.all([
      store.getActiveDocuments(false),
      store.queryFilteredAlerts({
        include_expired: false,
        include_unverified: includeUnverified,
        include_sitrep: true,
      }),
      store.getMeta(),
    ]);

    const filteredDocs = includeSitrep
      ? rawActiveDocs
      : rawActiveDocs.filter((d) => getAlertKind(d.source_system, d.bulletin_type) === "early_warning");
    const activeDocs = filteredDocs.map((d) => {
      const headlines = resolveLocalizedHeadline(d, lang);
      return {
        id: d.id,
        source_system: d.source_system,
        bulletin_type: d.bulletin_type,
        issued_at: toIsoSlst(d.issued_at) ?? d.issued_at,
        expires_at: toIsoSlst(d.expires_at),
        headline_summary: headlines.headline_summary,
        headline_summary_si: headlines.headline_summary_si,
        headline_summary_ta: headlines.headline_summary_ta,
        source_url: d.source_url,
      };
    });

    const activeAlerts = includeSitrep
      ? allActiveAlerts
      : allActiveAlerts.filter((a) => getAlertKind(a.source_system, a.bulletin_type) === "early_warning");

    const sitrepDistrictRows = new Map<string, (typeof allActiveAlerts)[number]>();
    const droughtDistrictRows = new Map<string, (typeof allActiveAlerts)[number]>();
    const putNewestDistrictRow = (
      targetMap: Map<string, (typeof allActiveAlerts)[number]>,
      a: (typeof allActiveAlerts)[number]
    ) => {
      const dKey = a.district_pcode || a.district_name || String(a.id);
      const prev = targetMap.get(dKey);
      if (
        !prev ||
        alertIssuedMs(a.issued_at) > alertIssuedMs(prev.issued_at) ||
        (alertIssuedMs(a.issued_at) === alertIssuedMs(prev.issued_at) &&
          (a.document_id > prev.document_id || (a.document_id === prev.document_id && a.id > prev.id)))
      ) {
        targetMap.set(dKey, a);
      }
    };

    for (const a of allActiveAlerts) {
      if (getAlertKind(a.source_system, a.bulletin_type) !== "situation_report") continue;
      // Regular `sitrep` and `drought_sitrep` are independent cumulative families.
      // Aggregate each family separately so they never mix or double-count.
      if (a.bulletin_type === "drought_sitrep") {
        putNewestDistrictRow(droughtDistrictRows, a);
      } else {
        putNewestDistrictRow(sitrepDistrictRows, a);
      }
    }
    const canonicalSitrepIds = new Set([...sitrepDistrictRows.values()].map((a) => a.id));

    const aggregateSitrepFamilyTotals = (
      rows: Iterable<(typeof allActiveAlerts)[number]>
    ) => {
      const familyTotals = {
        district_count: 0,
        affected_families: 0,
        affected_persons: 0,
        deaths: 0,
        injured: 0,
        missing: 0,
        houses_fully_damaged: 0,
        houses_partially_damaged: 0,
        safety_centers: 0,
        safe_families: 0,
        safe_persons: 0,
      };
      const districtSet = new Set<string>();
      for (const a of rows) {
        if (a.district_pcode) districtSet.add(a.district_pcode);
        familyTotals.affected_families += a.affected_families ?? 0;
        familyTotals.affected_persons += a.affected_persons ?? 0;
        familyTotals.deaths += a.deaths ?? 0;
        familyTotals.injured += a.injured ?? 0;
        familyTotals.missing += a.missing ?? 0;
        familyTotals.houses_fully_damaged += a.houses_fully_damaged ?? 0;
        familyTotals.houses_partially_damaged += a.houses_partially_damaged ?? 0;
        familyTotals.safety_centers += a.safety_centers ?? 0;
        const parsedSafe = parseSitrepDistrictTotalSnippet(a.source_snippet);
        if (parsedSafe && (a.affected_families !== null || a.safety_centers !== null)) {
          familyTotals.safe_families += parsedSafe.safe_families;
          familyTotals.safe_persons += parsedSafe.safe_persons;
        }
      }
      familyTotals.district_count = districtSet.size;
      return familyTotals;
    };

    const sitrepTotals = aggregateSitrepFamilyTotals(sitrepDistrictRows.values());
    const droughtSitrepTotals = aggregateSitrepFamilyTotals(droughtDistrictRows.values());

    const totals = {
      affected_families: 0,
      affected_persons: 0,
      deaths: 0,
      injured: 0,
      missing: 0,
      houses_fully_damaged: 0,
      houses_partially_damaged: 0,
      safety_centers: 0,
    };
    let highSeverityCount = 0;

    const hazardCounts: Record<string, { high: number; low: number; total: number }> = {};
    const sourceMap = new Map<string, { source_system: string; bulletin_type: string; cnt: number }>();
    const districtMap = new Map<
      string,
      {
        district: string;
        province: string;
        alert_count: number;
        high_count: number;
        affected_families: number;
        deaths: number;
      }
    >();

    // Always exclude `drought_sitrep` from `totals` and `by_district` impact metrics
    // (regardless of whether a regular `sitrep` is active) while keeping alert counts aligned
    // with `include_sitrep`. Drought totals live in `drought_sitrep_totals` / `/v1/situation-report`.
    const shouldSkipImpactMetrics = (alert: (typeof activeAlerts)[number]) => {
      if (getAlertKind(alert.source_system, alert.bulletin_type) !== "situation_report") {
        return false;
      }
      if (alert.bulletin_type === "drought_sitrep") {
        return true;
      }
      return !canonicalSitrepIds.has(alert.id);
    };

    const districtPlaces = store.allPlaces.filter((p) => p.admin_level === "district");
    const addDistrictAlert = (
      districtName: string,
      provinceName: string,
      alert: (typeof activeAlerts)[number]
    ) => {
      const dKey = `${districtName}::${provinceName}`;
      const dEntry = districtMap.get(dKey) ?? {
        district: districtName,
        province: provinceName,
        alert_count: 0,
        high_count: 0,
        affected_families: 0,
        deaths: 0,
      };
      dEntry.alert_count += 1;
      if (alert.severity === "high") dEntry.high_count += 1;
      if (!shouldSkipImpactMetrics(alert)) {
        dEntry.affected_families += alert.affected_families ?? 0;
        dEntry.deaths += alert.deaths ?? 0;
      }
      districtMap.set(dKey, dEntry);
    };

    for (const a of activeAlerts) {
      if (a.severity === "high") highSeverityCount += 1;
      if (!shouldSkipImpactMetrics(a)) {
        totals.affected_families += a.affected_families ?? 0;
        totals.affected_persons += a.affected_persons ?? 0;
        totals.deaths += a.deaths ?? 0;
        totals.injured += a.injured ?? 0;
        totals.missing += a.missing ?? 0;
        totals.houses_fully_damaged += a.houses_fully_damaged ?? 0;
        totals.houses_partially_damaged += a.houses_partially_damaged ?? 0;
        totals.safety_centers += a.safety_centers ?? 0;
      }

      const hBucket = (hazardCounts[a.hazard] ??= { high: 0, low: 0, total: 0 });
      hBucket[a.severity] += 1;
      hBucket.total += 1;

      const sKey = `${a.source_system}::${a.bulletin_type}`;
      const sEntry = sourceMap.get(sKey) ?? {
        source_system: a.source_system,
        bulletin_type: a.bulletin_type,
        cnt: 0,
      };
      sEntry.cnt += 1;
      sourceMap.set(sKey, sEntry);

      if (a.district_name) {
        addDistrictAlert(a.district_name, a.province_name, a);
      } else if (a.admin_level === "river_basin" && a.ds_pcode) {
        const basinPlace = store.getPlaceByPcode(a.ds_pcode);
        if (basinPlace) {
          for (const dPlace of districtPlaces) {
            if (placesOverlap(dPlace, basinPlace)) {
              addDistrictAlert(dPlace.name_en, dPlace.province_name, a);
            }
          }
        }
      }
    }

    const byDistrict = [...districtMap.values()].sort(
      (a, b) =>
        b.high_count - a.high_count ||
        b.affected_families - a.affected_families ||
        b.alert_count - a.alert_count
    );

    return sendJsonWithEtag(req, res, {
      total_alerts: activeAlerts.length,
      high_severity_count: highSeverityCount,
      totals,
      sitrep_totals: sitrepTotals,
      drought_sitrep_totals: droughtSitrepTotals,
      by_hazard: hazardCounts,
      by_source: [...sourceMap.values()],
      by_district: byDistrict,
      active_documents: activeDocs,
      meta,
    });
  });

  app.get("/v1/situation-report", async (req: Request, res: Response) => {
    const langRes = parseLangStrict(req.query.lang);
    if (langRes.error) return res.status(400).json({ detail: langRes.error });
    const lang = langRes.value;
    const includeExpired = parseBool(req.query.include_expired);
    const bulletinTypeRes = parseOptionalEnum(
      req.query.bulletin_type,
      VALID_SITREP_BULLETIN_TYPES,
      "bulletin_type"
    );
    if (bulletinTypeRes.error) return res.status(400).json({ detail: bulletinTypeRes.error });
    const sitrepBulletinType = bulletinTypeRes.value ?? "sitrep";

    const districtRaw =
      typeof req.query.district === "string" && req.query.district.trim()
        ? req.query.district.trim()
        : undefined;
    const provinceRaw =
      typeof req.query.province === "string" && req.query.province.trim()
        ? req.query.province.trim()
        : undefined;

    if (districtRaw && districtRaw.length > MAX_PLACE_QUERY_LEN) {
      return res.status(400).json({
        detail: `Query parameter 'district' must be at most ${MAX_PLACE_QUERY_LEN} characters.`,
      });
    }
    if (provinceRaw && provinceRaw.length > MAX_PLACE_QUERY_LEN) {
      return res.status(400).json({
        detail: `Query parameter 'province' must be at most ${MAX_PLACE_QUERY_LEN} characters.`,
      });
    }

    let districtPcode: string | undefined;
    if (districtRaw) {
      const byCode = store.getPlaceByPcode(districtRaw.toUpperCase());
      if (byCode?.admin_level === "district") {
        districtPcode = byCode.p_code;
      } else {
        const [matched] = resolvePlacesByName(store.allPlaces, districtRaw, ["district"]);
        if (!matched) {
          return res.status(404).json({
            detail: `Could not match district '${districtRaw}' to a Sri Lankan District.`,
          });
        }
        districtPcode = matched.p_code;
      }
    }

    let provincePcode: string | undefined;
    if (provinceRaw) {
      const byCode = store.getPlaceByPcode(provinceRaw.toUpperCase());
      if (byCode?.admin_level === "province") {
        provincePcode = byCode.p_code;
      } else {
        const [matched] = resolvePlacesByName(store.allPlaces, provinceRaw, ["province"]);
        if (!matched) {
          return res.status(404).json({
            detail: `Could not match province '${provinceRaw}' to a Sri Lankan Province.`,
          });
        }
        provincePcode = matched.p_code;
      }
    }

    const [rawDocs, rawRows, meta] = await Promise.all([
      store.queryDocuments({
        source_system: "dmc_sitrep",
        bulletin_type: sitrepBulletinType,
        include_expired: includeExpired,
        limit: 20,
      }),
      store.queryFilteredAlerts({
        source_system: "dmc_sitrep",
        bulletin_type: sitrepBulletinType,
        district_pcode: districtPcode,
        province_pcode: provincePcode,
        include_expired: includeExpired,
      }),
      store.getMeta(),
    ]);

    const documents = rawDocs.map((d) => {
      const headlines = resolveLocalizedHeadline(d, lang);
      return {
        id: d.id,
        source_system: d.source_system,
        bulletin_type: d.bulletin_type,
        scope_key: d.scope_key ?? null,
        source_url: d.source_url,
        issued_at: toIsoSlst(d.issued_at) ?? d.issued_at,
        expires_at: toIsoSlst(d.expires_at),
        is_superseded: Boolean(d.is_superseded),
        alert_count: d.alert_count,
        high_severity_count: d.high_severity_count,
        headline_summary: headlines.headline_summary,
        headline_summary_si: headlines.headline_summary_si,
        headline_summary_ta: headlines.headline_summary_ta,
      };
    });

    // Keep at most one row per district (from the newest matching report) so multiple
    // un-superseded reports (e.g. include_expired=true) never double-count cumulative totals.
    const sortedSitrepRows = [...rawRows].sort((a, b) => {
      const msDiff = alertIssuedMs(b.issued_at) - alertIssuedMs(a.issued_at);
      if (msDiff !== 0) return msDiff;
      return b.document_id - a.document_id || b.id - a.id;
    });
    const dedupedSitrepRows: typeof rawRows = [];
    const seenSitrepDistricts = new Set<string>();
    for (const row of sortedSitrepRows) {
      const dKey = row.district_pcode || row.district_name || String(row.id);
      if (seenSitrepDistricts.has(dKey)) continue;
      seenSitrepDistricts.add(dKey);
      dedupedSitrepRows.push(row);
    }

    const formatted = store.formatAlerts(dedupedSitrepRows, false, lang);
    const rawById = new Map(dedupedSitrepRows.map((r) => [r.id, r]));

    const totals = {
      affected_families: 0,
      affected_persons: 0,
      deaths: 0,
      injured: 0,
      missing: 0,
      houses_fully_damaged: 0,
      houses_partially_damaged: 0,
      safety_centers: 0,
      safe_families: 0,
      safe_persons: 0,
    };

    const districts = formatted.map((item) => {
      const raw = rawById.get(Number(item.id));
      const parsedTotals = parseSitrepDistrictTotalSnippet(raw?.source_snippet);
      const metrics: Record<string, number> = {
        ...((item.metrics as Record<string, number>) || {}),
      };
      const hasPrimaryTotals =
        raw && (raw.affected_families !== null || raw.safety_centers !== null);
      if (parsedTotals && hasPrimaryTotals) {
        metrics.safe_families = parsedTotals.safe_families;
        metrics.safe_persons = parsedTotals.safe_persons;
      }

      totals.affected_families += metrics.affected_families ?? 0;
      totals.affected_persons += metrics.affected_persons ?? 0;
      totals.deaths += metrics.deaths ?? 0;
      totals.injured += metrics.injured ?? 0;
      totals.missing += metrics.missing ?? 0;
      totals.houses_fully_damaged += metrics.houses_fully_damaged ?? 0;
      totals.houses_partially_damaged += metrics.houses_partially_damaged ?? 0;
      totals.safety_centers += metrics.safety_centers ?? 0;
      totals.safe_families += metrics.safe_families ?? 0;
      totals.safe_persons += metrics.safe_persons ?? 0;

      const reasonStr = String(item.reason || "");
      const nativeStr = String(item.native_level || "");
      const dsMatch =
        nativeStr.match(/\b(\d+)\s+DS\s+Divisions?\b/i) ||
        reasonStr.match(/\b(\d+)\s+DS\s+Divisions?\b/i);
      const dsDivisionsCount = dsMatch ? Number.parseInt(dsMatch[1], 10) : null;
      const sinceMatch =
        reasonStr.match(/\bsince\s+(20\d{2}-\d{2}-\d{2})\b/i) ||
        String(raw?.source_snippet || "").match(/\b(20\d{2})[./-](\d{1,2})[./-](\d{1,2})\b/);
      const commencedAt = sinceMatch
        ? sinceMatch.length >= 4
          ? `${sinceMatch[1]}-${sinceMatch[2].padStart(2, "0")}-${sinceMatch[3].padStart(2, "0")}`
          : sinceMatch[1]
        : null;
      const remarksMatch = reasonStr.match(/\bRemarks:\s*(.+?)\.?$/i);

      return {
        id: item.id,
        district: item.district,
        district_pcode: raw?.district_pcode ?? null,
        province: item.province,
        hazard: item.hazard,
        hazard_label: item.hazard_label,
        severity: item.severity,
        severity_label: item.severity_label,
        native_level: item.native_level,
        ds_divisions_count: dsDivisionsCount,
        commenced_at: commencedAt,
        reason: reasonStr,
        remarks: remarksMatch ? remarksMatch[1].trim() : null,
        metrics,
        source_url: item.source_url,
        issued_at: item.issued_at,
        expires_at: item.expires_at,
      };
    });

    return sendJsonWithEtag(req, res, {
      query: {
        bulletin_type: sitrepBulletinType,
        district: districtRaw ?? null,
        province: provinceRaw ?? null,
        include_expired: includeExpired,
        lang,
      },
      document: documents[0] ?? null,
      documents,
      district_count: districts.length,
      totals,
      districts,
      meta,
    });
  });

  app.get("/v1/places/search", (req: Request, res: Response) => {
    const q = typeof req.query.q === "string" ? req.query.q : "";
    const levelRes = parseOptionalEnum(req.query.level, VALID_ADMIN_LEVELS, "level");
    if (levelRes.error) return res.status(400).json({ detail: levelRes.error });
    const level = levelRes.value ?? null;
    const limitRaw = Number(req.query.limit ?? 10);
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(50, Math.floor(limitRaw))) : 10;

    if (!q.trim()) {
      return res.status(400).json({ detail: "Query parameter 'q' is required." });
    }
    if (q.trim().length > MAX_PLACE_QUERY_LEN) {
      return res.status(400).json({
        detail: `Query parameter 'q' must be at most ${MAX_PLACE_QUERY_LEN} characters.`,
      });
    }

    const normQ = normalizeName(q);
    if (!normQ) {
      return res.json({ query: q, results: [] });
    }

    const candidates = store.allPlaces.filter((p) => !level || p.admin_level === level);
    const aliasTargets = PLACE_ALIASES[normQ] || [];
    const dsOnlyTargets = DS_ONLY_ALIASES[normQ] || [];

    const exactOrPrefix: Array<[number, PlaceRecord]> = [];
    const substring: PlaceRecord[] = [];

    for (const p of candidates) {
      const pnorm = p.normalized_name;
      const parenNorms = extractParenNorms(p.name_en);
      if (
        pnorm === normQ ||
        parenNorms.includes(normQ) ||
        aliasTargets.includes(pnorm) ||
        (p.admin_level === "ds_division" && dsOnlyTargets.includes(pnorm))
      ) {
        exactOrPrefix.push([0, p]);
      } else if (pnorm.startsWith(normQ) || parenNorms.some((pn) => pn.startsWith(normQ))) {
        exactOrPrefix.push([1, p]);
      } else if (pnorm.includes(normQ) || parenNorms.some((pn) => pn.includes(normQ))) {
        substring.push(p);
      }
    }

    exactOrPrefix.sort(
      (a, b) =>
        a[0] - b[0] ||
        (LEVEL_RANK[a[1].admin_level] ?? 9) - (LEVEL_RANK[b[1].admin_level] ?? 9) ||
        a[1].name_en.localeCompare(b[1].name_en)
    );
    substring.sort(
      (a, b) =>
        (LEVEL_RANK[a.admin_level] ?? 9) - (LEVEL_RANK[b.admin_level] ?? 9) ||
        a.name_en.localeCompare(b.name_en)
    );

    const combined: PlaceRecord[] = [...exactOrPrefix.map((pair) => pair[1]), ...substring];

    if (combined.length < limit) {
      const seen = new Set(combined.map((p) => p.p_code));
      const matchedExtra = resolvePlacesByName(
        candidates.filter((p) => !seen.has(p.p_code)),
        q,
        level
          ? [level as PlaceRecord["admin_level"]]
          : ["ds_division", "river_basin", "marine_zone", "district", "province"],
        null,
        70
      );
      for (const extra of matchedExtra) {
        if (!seen.has(extra.p_code) && combined.length < limit) {
          combined.push(extra);
        }
      }
    }

    const results = combined.slice(0, limit).map((p) => ({
      p_code: p.p_code,
      name: p.name_en,
      admin_level: p.admin_level,
      district: p.district_name,
      province: p.province_name,
    }));

    return res.json({ query: q, results });
  });

  app.get("/v1/places/:p_code/geometry", (req: Request, res: Response) => {
    const pCode = String(req.params.p_code);
    const place = store.getPlaceByPcode(pCode);
    if (!place) {
      return res.status(404).json({ detail: `Unknown place p_code '${pCode}'.` });
    }

    const geomStr = JSON.stringify(place.geometry);
    const etag = `"${crypto.createHash("sha256").update(geomStr, "utf-8").digest("hex").slice(0, 16)}"`;
    if (etagMatches(req.header("if-none-match"), etag)) {
      res.setHeader("ETag", etag);
      res.setHeader("Cache-Control", "public, max-age=86400");
      return res.sendStatus(304);
    }

    const feature = {
      type: "Feature",
      properties: {
        p_code: place.p_code,
        name: place.name_en,
        admin_level: place.admin_level,
        district: place.district_name,
        province: place.province_name,
      },
      geometry: place.geometry,
    };

    res.setHeader("ETag", etag);
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.setHeader("Content-Type", "application/geo+json");
    return res.json(feature);
  });

  app.get("/v1/status", async (req: Request, res: Response) => {
    const langRes = parseLangStrict(req.query.lang);
    if (langRes.error) return res.status(400).json({ detail: langRes.error });
    const lang = langRes.value;
    const [
      rawActiveDocs,
      activeRejected,
      meta,
      auditRejectedTotal,
      activeUnverified,
      unverifiedAlertsTotal,
      failedUrls,
    ] = await Promise.all([
      store.getActiveDocuments(false),
      store.getActiveAuditRejected(false),
      store.getMeta(),
      store.getAuditRejectedCount(),
      store.getActiveUnverifiedAlerts(false),
      store.getUnverifiedAlertCount(),
      store.getFailedUrlsStatus(),
    ]);
    const activeDocs = rawActiveDocs.map((d) => {
      const headlines = resolveLocalizedHeadline(d, lang);
      return {
        id: d.id,
        source_system: d.source_system,
        bulletin_type: d.bulletin_type,
        source_url: d.source_url,
        issued_at: toIsoSlst(d.issued_at) ?? d.issued_at,
        expires_at: toIsoSlst(d.expires_at),
        headline_summary: headlines.headline_summary,
        headline_summary_si: headlines.headline_summary_si,
        headline_summary_ta: headlines.headline_summary_ta,
      };
    });

    const rejectedRecent = activeRejected.slice(0, 20).map((r) => ({
      id: r.id,
      document_id: r.document_id,
      source_system: r.source_system,
      raw_location_name: r.raw_location_name,
      admin_level: r.admin_level,
      rejection_reason: r.rejection_reason,
    }));

    const unverifiedRecent = activeUnverified.slice(0, 20).map((u) => ({
      id: u.id,
      document_id: u.document_id,
      source_system: u.source_system,
      bulletin_type: u.bulletin_type,
      place: u.place,
      admin_level: u.admin_level,
      hazard: u.hazard,
      severity: u.severity,
      verification_status: u.verification_status,
      source_snippet: u.source_snippet ? u.source_snippet.slice(0, 240) : null,
      issued_at: toIsoSlst(u.issued_at) ?? u.issued_at,
    }));

    const failedInBackoffCount = failedUrls.filter((f) => f.in_backoff).length;
    const failedRecent = failedUrls.slice(0, 20).map((f) => ({
      url: f.url,
      attempts: f.attempts,
      has_error: Boolean(f.last_error),
      next_retry_at: toIsoSlst(f.next_retry_at) ?? f.next_retry_at,
      in_backoff: f.in_backoff,
    }));

    return sendJsonWithEtag(req, res, {
      meta: {
        ...meta,
        db_backend: store.dbBackend,
      },
      active_documents: activeDocs,
      audit_rejected_count: activeRejected.length,
      audit_rejected_total: auditRejectedTotal,
      audit_rejected_recent: rejectedRecent,
      unverified_alerts_count: activeUnverified.length,
      unverified_alerts_total: unverifiedAlertsTotal,
      unverified_alerts_recent: unverifiedRecent,
      failed_urls_count: failedUrls.length,
      failed_urls_backoff_count: failedInBackoffCount,
      failed_urls_recent: failedRecent,
    });
  });

  app.get("/v1/events", async (req: Request, res: Response) => {
    const limitRaw = Number(req.query.limit ?? 50);
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(200, Math.floor(limitRaw))) : 50;
    const rawEvents = await store.getRecentAlertEvents(limit);
    const events = rawEvents.map((e) => ({
      ...e,
      created_at: toIsoSlst(e.created_at) ?? e.created_at,
    }));
    res.json({ event_count: events.length, events });
  });

  app.use("/v1", (_req: Request, res: Response) => {
    return res.status(404).json({ detail: "Endpoint not found." });
  });

  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      return next(err);
    }
    if (
      err instanceof SyntaxError &&
      (err as { status?: unknown }).status === 400 &&
      "body" in err
    ) {
      return res.status(400).json({ detail: "Malformed JSON request body." });
    }
    if ((err as { type?: string } | null)?.type === "entity.too.large") {
      return res.status(413).json({ detail: "Request body exceeds maximum allowed size." });
    }
    console.error("[api] Unhandled server error:", err);
    return res.status(500).json({ detail: "Internal server error." });
  });

  return app;
}
