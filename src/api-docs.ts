import crypto from "node:crypto";
import type { Express, Request, Response } from "express";

// Documented query parameters per route, keyed exactly like /openapi.json paths.
// Anything else is a 400 so that typos are not silently ignored and so unknown
// parameter names cannot create unbounded distinct CDN cache keys for the same
// resource. tests/query-params.test.ts keeps this in sync with the spec.
export const ROUTE_QUERY_PARAMS: Record<string, readonly string[]> = {
  "/health": [],
  "/openapi.json": [],
  "/v1/alerts": [
    "admin_level",
    "bulletin_type",
    "district",
    "hazard",
    "include_expired",
    "include_geo",
    "include_sitrep",
    "include_unverified",
    "lang",
    "limit",
    "offset",
    "p_code",
    "province",
    "severity",
    "since",
    "source_system",
    "verification_status",
  ],
  "/v1/alerts/all": ["include_geo", "include_sitrep", "include_unverified", "lang"],
  "/v1/alerts/cap": [
    "admin_level",
    "bulletin_type",
    "hazard",
    "include_expired",
    "include_sitrep",
    "include_unverified",
    "lang",
    "severity",
    "source_system",
  ],
  "/v1/alerts/geojson": [
    "admin_level",
    "bulletin_type",
    "hazard",
    "include_expired",
    "include_sitrep",
    "include_unverified",
    "lang",
    "severity",
    "source_system",
  ],
  "/v1/alerts/place": ["include_sitrep", "include_unverified", "lang", "name"],
  "/v1/alerts/point": ["include_sitrep", "include_unverified", "lang", "lat", "lon"],
  "/v1/alerts/province": ["include_geo", "include_sitrep", "include_unverified", "lang", "name"],
  "/v1/alerts/{id}": ["include_geo", "lang"],
  "/v1/documents": [
    "bulletin_type",
    "include_expired",
    "include_superseded",
    "lang",
    "limit",
    "source_system",
  ],
  "/v1/events": ["limit"],
  "/v1/places/search": ["level", "limit", "q"],
  "/v1/places/{p_code}/geometry": [],
  "/v1/situation-report": ["bulletin_type", "district", "include_expired", "lang", "province"],
  "/v1/status": ["lang"],
  "/v1/summary": ["include_sitrep", "include_unverified", "lang"],
};

function resolveOpenApiServerUrl(): string {
  const configured = (process.env.PUBLIC_BASE_URL || "").trim();
  if (configured) {
    try {
      const parsed = new URL(configured);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return parsed.origin;
      }
    } catch {
      // Ignore invalid PUBLIC_BASE_URL and fall back to relative root
    }
  }
  return "/";
}

export interface ApiDocsRouteOptions {
  allowPreviewFrame: boolean;
  docsCsp: (nonce: string) => string;
  withFrameAncestors: (csp: string, allowPreviewFrame: boolean) => string;
}

export function buildOpenApiSpec() {
  // Use a relative server URL (or explicitly configured PUBLIC_BASE_URL) so publicly cached
  // OpenAPI specs cannot be poisoned by untrusted X-Forwarded-Host / X-Forwarded-Proto headers.
  const serverUrl = resolveOpenApiServerUrl();

  const langParam = {
    name: "lang",
    in: "query",
    schema: { type: "string", enum: ["en", "si", "ta"], default: "en" },
    description:
      "Response language for `hazard_label`, `severity_label`, and `headline_summary` (`en` English, `si` Sinhala, `ta` Tamil). Falls back to English when a localized summary is unavailable; canonical place names, `reason`, and `native_level` stay in English.",
  };
  const includeGeoParam = {
    name: "include_geo",
    in: "query",
    schema: { type: "boolean", default: false },
    description: "Include GeoJSON Polygon/MultiPolygon `geometry` on each alert item.",
  };
  const includeExpiredParam = {
    name: "include_expired",
    in: "query",
    schema: { type: "boolean", default: false },
    description: "Include records from expired bulletins (hidden by default).",
  };
  const includeUnverifiedParam = {
    name: "include_unverified",
    in: "query",
    schema: { type: "boolean", default: false },
    description:
      "Include alerts whose `source_snippet` could not be strictly verified against the source PDF (`verification_status: unverified_snippet`). Excluded by default.",
  };
  const includeSitrepParam = {
    name: "include_sitrep",
    in: "query",
    schema: { type: "boolean", default: true },
    description:
      "Include cumulative **DMC Situation Report** district impact entries (`alert_kind: \"situation_report\"`, `source_system: \"dmc_sitrep\"`, both regular `sitrep` and `drought_sitrep`). Defaults to `true` for API backward compatibility. Pass `include_sitrep=false` to receive strictly live early warnings (`alert_kind: \"early_warning\"`); query `GET /v1/situation-report` (with `bulletin_type=sitrep` or `bulletin_type=drought_sitrep`) for dedicated cumulative district impact totals.",
  };
  const hazardEnum = [
    "flood",
    "landslide",
    "heavy_rain",
    "strong_wind",
    "lightning",
    "heat",
    "tsunami",
    "earthquake",
    "general_disaster",
  ];
  const sourceEnum = [
    "dmc_sitrep",
    "nbro_landslide",
    "meteo_advisory",
    "irrigation_hydrology",
    "irrigation_flood",
    "meteo_tsunami",
  ];
  const bulletinTypeEnum = [
    "sitrep",
    "drought_sitrep",
    "landslide_ew",
    "general_forecast",
    "heavy_rain_advisory",
    "thunderstorm_advisory",
    "marine_advisory",
    "water_level_report",
    "river_flood_warning",
    "river_flood_withdrawal",
    "tsunami_advisory",
    "earthquake_bulletin",
    "advisory",
  ];
  const adminLevelEnum = ["province", "district", "ds_division", "marine_zone", "river_basin"];

  const errorRef = (description: string, exampleDetail: string) => ({
    description,
    content: {
      "application/json": {
        schema: { $ref: "#/components/schemas/ErrorDetail" },
        example: { detail: exampleDetail },
      },
    },
  });
  const etagHeaders = {
    ETag: { $ref: "#/components/headers/ETag" },
    "Cache-Control": { $ref: "#/components/headers/CacheControl" },
  };
  const notModifiedResponse = {
    description: "Not Modified — `If-None-Match` matched the current response `ETag`.",
    headers: etagHeaders,
  };
  const internalErrorResponse = errorRef(
    "Unexpected server or database error.",
    "Internal server error."
  );

  const apiDescription = [
    "Spatial REST API, GeoJSON layers, and OASIS CAP 1.2 XML feed aggregating public Sri Lanka **DMC**, **NBRO**, **Department of Meteorology**, **Irrigation Department**, and **GSMB** advisories with trilingual (`en` / `si` / `ta`) support.",
    "",
    "> **Unofficial Feed & Life-Safety Disclaimer:** This API is an **unofficial automated extraction** from public Sri Lankan government PDF bulletins. It is **not** an official government alert channel and must **not** be used as the sole basis for life-safety or evacuation decisions. Always confirm active warnings directly with the Disaster Management Centre (DMC — 117), NBRO, Department of Meteorology, Irrigation Department, or GSMB. Every alert includes `source_url` pointing to the original PDF, and `/v1/alerts/cap` emits `<status>Draft</status>`.",
    "",
    "## Access, CORS & Caching",
    "",
    "- **Authentication:** None required — public read-only API (`GET`, `OPTIONS`).",
    "- **CORS:** Wildcard origin (`Access-Control-Allow-Origin: *`), safe to call directly from browsers and mobile WebViews. Allowed request headers: `Content-Type`, `If-None-Match`; exposed response headers: `ETag`, `RateLimit`, `RateLimit-Policy`; preflight results cached for 24 hours.",
    "- **Query parameters:** strict — undocumented parameter names are rejected with `400` instead of being silently ignored, so typos are visible and cache keys stay bounded.",
    "- **Cache headers:**",
    "  - `/v1/*` and `/openapi.json`: `Cache-Control: public, max-age=0, s-maxage=600, stale-while-revalidate=60`",
    "  - `/v1/places/{p_code}/geometry`: `Cache-Control: public, max-age=86400` (static boundaries)",
    "  - `/health`, error responses (`4xx` / `5xx`, including `429`): `Cache-Control: no-store`",
    "- **Conditional requests (`ETag` / `304`):** Send the previous response's `ETag` header in `If-None-Match` to receive an empty `304 Not Modified` when nothing changed. Supported on `/v1/alerts`, `/v1/alerts/{id}`, `/v1/alerts/all`, `/v1/alerts/geojson`, `/v1/documents`, `/v1/summary`, `/v1/situation-report`, `/v1/status`, and `/v1/places/{p_code}/geometry`.",
    "",
    "## Error Codes & Response Format",
    "",
    "All error responses use a uniform JSON envelope: `{ \"detail\": \"Human-readable error reason\" }`.",
    "",
    "| Status | Meaning | Typical Causes |",
    "| :--- | :--- | :--- |",
    "| `200` | **OK** | Successful JSON, GeoJSON (`application/geo+json` on geometry), or CAP XML (`application/xml`) response. |",
    "| `304` | **Not Modified** | `If-None-Match` matched the current `ETag`. Reuse your cached payload. |",
    "| `400` | **Bad Request** | Invalid enum (`hazard`, `severity`, `source_system`, `bulletin_type`, `admin_level`, `lang`, `verification_status`), out-of-range `limit`/`offset`, invalid `since` timestamp, `name` outside 2–100 chars, `q`/filter values longer than 100 chars, non-numeric or out-of-bounds `lat`/`lon` (outside `lat 2.0–16.0, lon 70.0–92.0`), unrecognized `district`/`province` filter on `/v1/alerts`, or an undocumented query parameter. |",
    "| `404` | **Not Found** | Unknown `/v1/*` path, unknown alert `id` or place `p_code`, place/province/district name with no match (`/v1/alerts/place`, `/v1/alerts/province`, `/v1/situation-report`), or a coordinate outside all Sri Lanka land DS divisions and marine zones. |",
    "| `429` | **Too Many Requests** | Per-IP rate limit exceeded (default 300 requests/minute). Back off and retry using the `RateLimit` response headers. |",
    "| `503` | **Service Unavailable** | Spatial boundary index is not yet initialized (`/v1/alerts/point` only). Retry briefly. |",
    "| `500` | **Internal Server Error** | Unexpected server or database error. |",
    "",
    "## Data Model & Domain Semantics",
    "",
    "- **Live Early Warnings vs. Cumulative Situation Reports (`alert_kind` & `include_sitrep`):** Every alert carries `alert_kind` (`\"early_warning\"` | `\"situation_report\"`) so clients never confuse cumulative damage reports with active emergency warnings:",
    "  - `alert_kind: \"early_warning\"`: Time-bound active forecasts, warnings, or advisories (`nbro_landslide`, `meteo_advisory`, `meteo_tsunami` covering tsunami advisories and GSMB earthquake/tremor bulletins, `irrigation_flood`, `irrigation_hydrology`).",
    "  - `alert_kind: \"situation_report\"`: Cumulative **DMC Situation Report** (`dmc_sitrep`) district-level impact summaries (affected families/persons, casualties, damaged houses, safety centers) since an event commenced. DMC SitRep tables aggregate by **district** and do not list individual DS divisions.",
    "  - **`include_sitrep` parameter:** Defaults to `true` on `/v1/alerts*`, `/v1/summary`, and the `/map` dashboard so web and API defaults match. Uncheck `SitRep` on `/map` or pass **`include_sitrep=false`** to exclude SitRep entries and receive strictly live early warnings. On `/v1/alerts/point`, `/v1/alerts/place`, and `/v1/alerts/province`, check **`has_live_warning`** (true only when a live early warning is active) vs. **`has_situation_report`** (true when only/also a cumulative SitRep is present); `has_active_warning` is `true` if either is present.",
    "  - **Dedicated SitRep endpoint (`GET /v1/situation-report`):** Returns the active DMC Situation Report document(s), national cumulative `totals` (including `safe_families` and `safe_persons`), and the per-district `districts` array (`ds_divisions_count`, `commenced_at`, `remarks`, `metrics`). Regular `sitrep` (default) and `drought_sitrep` are independent cumulative families selected via `bulletin_type` and are never summed together; `/v1/summary` reports them separately in `sitrep_totals` and `drought_sitrep_totals`.",
    "- **Binary `severity` vs. 3-tier `native_level`:** `severity` is normalized to two coarse levels (`high` | `low`) for simple filtering and alert priority sorting. When rendering 3-tier **Red / Amber / Yellow** badges or flood stages, read `native_level` (for example `Level 3 (Red)`, `Level 2 (Amber)`, `Level 1 (Yellow)`, `Colour – Red`, `Colour – Amber`, `Major Flood`, `Minor Flood`, `Alert`, `Normal`, or GSMB magnitude tiers `M 5.2 (Red · Depth 12 km)`, `M 4.3 (Amber · Depth 10 km)`, `M 2.7 (Depth 10 km)`). For GSMB `earthquake_bulletin` entries, `M >= 5.0` maps to `severity: \"high\"` (Red) while `4.0–4.9` (Amber) and `< 4.0` (Yellow) map to `severity: \"low\"`.",
    "- **River basins & gauging stations:** `AlertItem.river_basin` is populated on both basin-level alerts (`admin_level: \"river_basin\"`) and DS-division river flood warnings or gauging-station water-level alerts. Querying `/v1/alerts/place?name=Kala+Oya` (or `Deduru Oya` / `Daduru Oya`) returns basin-level alerts plus all active downstream DS-division flood warnings and gauging-station water-level readings for that basin and its sub-basins. Common gauging stations and reservoirs (such as `Kala Wewa`, `Moragaswewa`, `Manampitiya`) resolve directly to their host DS Division.",
    "- **Timestamps & expiry:** Every `issued_at`, `expires_at`, and `created_at` field is an ISO-8601 timestamp in **Sri Lanka Standard Time (`Asia/Colombo`, `+05:30`)**. Expired and superseded bulletins are excluded by default unless you pass `include_expired=true` or `include_superseded=true`. When a bulletin omits an explicit `Valid Until` time, default active windows apply (`48h` standard warnings, `12h` hydrology water-level reports, `6h` GSMB `earthquake_bulletin` alerts).",
    "- **Snippet verification:** Each extracted alert is checked against its source PDF text. Only `verification_status: \"verified\"` alerts are returned by default; pass `include_unverified=true` to include unverified rows, or filter explicitly with `verification_status=unverified_snippet` on `/v1/alerts`.",
    "- **Feed health (`meta.data_status`):** Every major response includes `meta.data_status` (`live`, `degraded`, or `seeded_or_local`) and per-source `last_checked_at` / `last_success_at` / `has_error`. Error details are kept server-side; `has_error: true` means the last sync attempt failed. If `data_status === \"degraded\"`, at least one upstream government portal recently failed to sync—surface a subtle partial-data notice in your UI.",
    "- **Localization (`lang=en|si|ta`):** Localizes `hazard_label`, `severity_label`, and `headline_summary` (with automatic English fallback). Canonical identifiers (`place`, `district`, `province`, `reason`, `native_level`) stay in English.",
    "",
    "## Usage Patterns",
    "",
    "### 1. Check active alerts for a user's GPS location",
    "```bash",
    "curl \"/v1/alerts/point?lat=6.9271&lon=79.8612&lang=si\"",
    "```",
    "Check `has_live_warning` (for live emergency warnings) vs. `has_situation_report` (for cumulative DMC SitRep summaries), inspect `resolved_location` (returns DS Division + overlapping `river_basins` on land, or `admin_level: \"marine_zone\"` with `covering_zones` offshore), and render `alerts` sorted by severity.",
    "",
    "### 2. Separate live warnings from cumulative DMC Situation Reports",
    "```bash",
    "# Strictly live early warnings (exclude cumulative DMC SitRep summaries):",
    "curl \"/v1/alerts/place?name=Anuradhapura&include_sitrep=false\"",
    "# Dedicated cumulative DMC Situation Report district totals & safety centers:",
    "curl \"/v1/situation-report?district=Anuradhapura\"",
    "# Drought-specific cumulative DMC Situation Report family:",
    "curl \"/v1/situation-report?bulletin_type=drought_sitrep&district=Anuradhapura\"",
    "```",
    "",
    "### 3. Poll efficiently with `ETag` and `/v1/events`",
    "```bash",
    "# Save the ETag header from the first request, then revalidate:",
    "curl -i -H 'If-None-Match: W/\"a1b2c3d4e5f60718\"' \"/v1/alerts?severity=high\"",
    "# Or track incremental state changes (new / escalated / deescalated / cleared):",
    "curl \"/v1/events?limit=50\"",
    "```",
    "",
    "### 4. Render a live hazard map (Leaflet / Mapbox / QGIS)",
    "```bash",
    "curl \"/v1/alerts/geojson?lang=en&include_sitrep=false\"",
    "```",
    "Load directly as a GeoJSON `FeatureCollection`. Style polygons using `feature.properties.severity`, `feature.properties.native_level`, and `feature.properties.alert_kind`, and link popups to `feature.properties.source_url`.",
    "",
    "### 5. Consume OASIS CAP 1.2 XML",
    "```bash",
    "curl \"/v1/alerts/cap?severity=high&include_sitrep=false&lang=en\"",
    "# Filter recent seismic/earthquake bulletins (include_expired=true for >6h history):",
    "curl \"/v1/alerts/cap?hazard=earthquake&include_expired=true\"",
    "# Drought-specific cumulative DMC Situation Report family:",
    "curl \"/v1/alerts/cap?source_system=dmc_sitrep&bulletin_type=drought_sitrep\"",
    "```",
    "Returns `application/xml` conforming to `urn:oasis:names:tc:emergency:cap:1.2` with `<status>Draft</status>` and one `<info>` block per matching alert (live early warnings ordered first). Each `<info>` carries `<language>` from `lang`, `<category>` (`Met` for weather/flood alerts, `Geo` for landslide, tsunami, and earthquake alerts), `<certainty>` (`Observed` for cumulative SitReps and recorded `earthquake_bulletin` tremors, `Likely` for other live warnings), localized `event`/`headline`, `<parameter>` metadata (`alert_id`, `source_system`, `alert_kind`, `bulletin_type`, `hazard`, `admin_level`, `native_level`, `verification_status`, per-alert metrics, and `unofficial_extraction`), and `<area>` with `<areaDesc>` plus WGS84 `<polygon>` shapes in CAP `latitude,longitude` order when boundary geometry is available. Supports the same filter parameters as `/v1/alerts/geojson`; pass `include_sitrep=false` for strictly live early warnings or `bulletin_type=sitrep|drought_sitrep` for one cumulative DMC family.",
    "",
    "## Security",
    "",
    "For security architecture and private vulnerability reporting, see [SECURITY.md](https://github.com/janidu-chamod/weather-api/blob/main/SECURITY.md).",
  ].join("\n");

  return {
    openapi: "3.0.3",
    info: {
      title: "Sri Lanka Disaster & Weather Alerts API",
      version: "2.0.0",
      description: apiDescription,
      contact: {
        name: "Sri Lanka Weather API Repository",
        url: "https://github.com/janidu-chamod/weather-api",
      },
    },
    externalDocs: {
      description: "Repository README & Security Policy",
      url: "https://github.com/janidu-chamod/weather-api#readme",
    },
    servers: [
      {
        url: serverUrl,
        description: "Current API origin",
      },
    ],
    tags: [
      { name: "Alerts", description: "Spatial point-in-polygon, place/province lookup, filtered lists with live-warning vs. Situational Report separation (`alert_kind` / `include_sitrep`), GeoJSON, and CAP 1.2 XML feeds" },
      { name: "Summary & Events", description: "National impact KPIs, separate regular and drought DMC Situation Report totals, hazard breakdowns, and alert state transitions" },
      { name: "Places", description: "Sri Lanka Province, District, DS Division, River Basin, and Marine Zone lookup & GeoJSON boundaries" },
      { name: "Documents", description: "Ingested official PDF bulletin metadata and per-document alert counts" },
      { name: "Diagnostics", description: "Feed scraper health, active documents, and audit rejection logs" },
      { name: "Health", description: "Service liveness and dataset counters" },
    ],
    components: {
      headers: {
        ETag: {
          description: "Entity tag for conditional `If-None-Match` revalidation (`304 Not Modified`).",
          schema: { type: "string", example: 'W/"a1b2c3d4e5f60718"' },
        },
        CacheControl: {
          description: "HTTP cache policy for CDN edge and browser clients.",
          schema: { type: "string", example: "public, max-age=0, s-maxage=600, stale-while-revalidate=60" },
        },
      },
      schemas: {
        AlertMetrics: {
          type: "object",
          additionalProperties: false,
          description: "Sparse numeric impact and hydrological metrics extracted from the bulletin; only non-null fields are present.",
          properties: {
            affected_families: { type: "integer", example: 42 },
            affected_persons: { type: "integer", example: 168 },
            deaths: { type: "integer", example: 0 },
            injured: { type: "integer", example: 1 },
            missing: { type: "integer", example: 0 },
            houses_fully_damaged: { type: "integer", example: 2 },
            houses_partially_damaged: { type: "integer", example: 11 },
            safety_centers: { type: "integer", example: 1 },
            rainfall_mm: { type: "number", example: 124.5 },
            water_level_m: { type: "number", example: 5.4 },
          },
        },
        AlertItem: {
          type: "object",
          properties: {
            id: { type: "integer", example: 1042 },
            place: { type: "string", example: "Meegahakiula" },
            admin_level: { type: "string", enum: adminLevelEnum, example: "ds_division" },
            marine_zone: {
              type: "string",
              nullable: true,
              description: "Marine zone name when `admin_level` is `marine_zone`; otherwise `null`.",
              example: null,
            },
            river_basin: {
              type: "string",
              nullable: true,
              description:
                "River basin name(s) associated with the alert (e.g. `Kala Oya`, `Deduru Oya`, `Kelani Ganga`). Populated on `river_basin` alerts as well as DS-division river flood warnings and gauging-station water-level alerts.",
              example: null,
            },
            ds_division: { type: "string", nullable: true, example: "Meegahakiula" },
            district: { type: "string", nullable: true, example: "Badulla" },
            province: { type: "string", example: "Uva" },
            hazard: { type: "string", enum: hazardEnum, example: "landslide" },
            hazard_label: { type: "string", description: "Localized hazard label based on `lang`.", example: "Landslide" },
            severity: {
              type: "string",
              enum: ["high", "low"],
              description: "Normalized binary severity (`high` | `low`). Use `native_level` for 3-tier Red/Amber/Yellow UI styling.",
              example: "high",
            },
            severity_label: { type: "string", description: "Localized severity label based on `lang`.", example: "High" },
            native_level: {
              type: "string",
              nullable: true,
              description:
                "Original agency-native tier (e.g. `Level 3 (Red)`, `Level 2 (Amber)`, `Colour – Red`, `Major Flood`, `Minor Flood`, `Alert`, or `M 2.7 (Depth 10 km)`).",
              example: "Level 2 (Amber)",
            },
            reason: { type: "string", example: "Be ready to evacuate if rainfall continues." },
            metrics: { $ref: "#/components/schemas/AlertMetrics" },
            source_system: { type: "string", enum: sourceEnum, example: "nbro_landslide" },
            bulletin_type: {
              type: "string",
              description: `Document classification (${bulletinTypeEnum.map((b) => `\`${b}\``).join(", ")}, or \`general\`).`,
              example: "landslide_ew",
            },
            alert_kind: {
              type: "string",
              enum: ["early_warning", "situation_report"],
              description:
                "Distinguishes live warnings from cumulative situation summaries: `\"early_warning\"` = active forecast/warning/advisory; `\"situation_report\"` = cumulative **DMC Situation Report** (`dmc_sitrep`) district-level impact summary (not a DS-division emergency evacuation warning). Filter out SitReps with `include_sitrep=false`.",
              example: "early_warning",
            },
            headline_summary: {
              type: "string",
              nullable: true,
              description: "Bulletin headline localized to `lang` (`en`/`si`/`ta`) with automatic English fallback.",
              example: "NBRO landslide early warning issued for Badulla and Kandy districts.",
            },
            source_url: { type: "string", nullable: true, example: "https://www.dmc.gov.lk/images/dmcreports/NBRO_EW.pdf" },
            source_snippet: { type: "string", nullable: true, example: "Badulla District - Meegahakiula DS Division - Level 2 (Amber)" },
            verification_status: {
              type: "string",
              enum: ["verified", "unverified_snippet"],
              description: "Whether `source_snippet` was strictly verified against the extracted PDF text.",
              example: "verified",
            },
            issued_at: {
              type: "string",
              format: "date-time",
              description: "ISO-8601 timestamp in Sri Lanka Standard Time (Asia/Colombo, +05:30).",
              example: "2026-12-07T12:00:00+05:30",
            },
            expires_at: {
              type: "string",
              format: "date-time",
              nullable: true,
              description:
                "ISO-8601 expiry timestamp in Sri Lanka Standard Time (Asia/Colombo, +05:30). Defaults to 48h (12h hydrology water-level reports, 6h GSMB earthquake bulletins) when omitted from source PDF.",
              example: "2026-12-08T12:00:00+05:30",
            },
            geometry: {
              type: "object",
              nullable: true,
              description: "GeoJSON Polygon or MultiPolygon boundary. Present only when `include_geo=true`.",
            },
          },
        },
        DatasetMeta: {
          type: "object",
          properties: {
            data_status: {
              type: "string",
              enum: ["live", "degraded", "seeded_or_local"],
              description: "`live` when all tracked portals synced cleanly, `degraded` if one or more feeds failed recently, or `seeded_or_local` on local seed snapshots.",
              example: "live",
            },
            sources: {
              type: "object",
              additionalProperties: {
                type: "object",
                properties: {
                  status: { type: "string", example: "live" },
                  last_checked_at: { type: "string", format: "date-time", nullable: true },
                  last_success_at: { type: "string", format: "date-time", nullable: true },
                  has_error: { type: "boolean", example: false },
                },
              },
            },
          },
        },
        SingleAlertResponse: {
          type: "object",
          properties: {
            alert: { $ref: "#/components/schemas/AlertItem" },
            meta: { $ref: "#/components/schemas/DatasetMeta" },
          },
        },
        AlertsListResponse: {
          type: "object",
          properties: {
            query: {
              type: "object",
              properties: {
                type: { type: "string", example: "filtered" },
                hazard: { type: "string", nullable: true },
                severity: { type: "string", nullable: true },
                source_system: { type: "string", nullable: true },
                bulletin_type: { type: "string", nullable: true },
                admin_level: { type: "string", nullable: true },
                district: { type: "string", nullable: true },
                province: { type: "string", nullable: true },
                p_code: { type: "string", nullable: true },
                since: { type: "string", format: "date-time", nullable: true },
                verification_status: { type: "string", nullable: true },
                include_expired: { type: "boolean", example: false },
                include_sitrep: { type: "boolean", example: true },
                include_unverified: { type: "boolean", example: false },
                limit: { type: "integer", nullable: true, example: 20 },
                offset: { type: "integer", example: 0 },
              },
            },
            alert_count: { type: "integer", example: 20 },
            total_count: { type: "integer", example: 72 },
            has_more: { type: "boolean", example: true },
            alerts: { type: "array", items: { $ref: "#/components/schemas/AlertItem" } },
            meta: { $ref: "#/components/schemas/DatasetMeta" },
          },
        },
        AllHighAlertsResponse: {
          type: "object",
          properties: {
            query: {
              type: "object",
              properties: {
                type: { type: "string", example: "all" },
                severity_filter: { type: "string", example: "high" },
              },
            },
            alert_count: { type: "integer", example: 14 },
            alerts: { type: "array", items: { $ref: "#/components/schemas/AlertItem" } },
            meta: { $ref: "#/components/schemas/DatasetMeta" },
          },
        },
        PlaceRef: {
          type: "object",
          properties: {
            p_code: { type: "string", example: "LK-RIV-KELANI" },
            name: { type: "string", example: "Kelani Ganga" },
          },
        },
        ResolvedPlaceSummary: {
          type: "object",
          properties: {
            name: { type: "string", example: "Badulla" },
            admin_level: { type: "string", enum: adminLevelEnum, example: "district" },
            p_code: { type: "string", example: "LK81" },
            district: { type: "string", nullable: true, example: "Badulla" },
            province: { type: "string", example: "Uva" },
          },
        },
        PointAlertsResponse: {
          type: "object",
          properties: {
            query: {
              type: "object",
              properties: {
                type: { type: "string", example: "point" },
                lat: { type: "number", example: 6.9271 },
                lon: { type: "number", example: 79.8612 },
              },
            },
            resolved_location: {
              type: "object",
              description:
                "Resolved land DS Division (with optional `river_basins`) or offshore Marine Zone (`admin_level: \"marine_zone\"`, `marine_zone`, `marine_pcode`, `p_code`, `covering_zones`).",
              properties: {
                admin_level: {
                  type: "string",
                  enum: ["marine_zone"],
                  description: "Present (`\"marine_zone\"`) when coordinates resolve to offshore waters.",
                  example: "marine_zone",
                },
                ds_division: { type: "string", nullable: true, example: "Colombo" },
                ds_pcode: { type: "string", nullable: true, example: "LK1103" },
                district: { type: "string", nullable: true, example: "Colombo" },
                district_pcode: { type: "string", nullable: true, example: "LK11" },
                province: { type: "string", example: "Western" },
                province_pcode: { type: "string", example: "LK1" },
                marine_zone: { type: "string", nullable: true, example: null },
                marine_pcode: { type: "string", nullable: true, example: null },
                p_code: { type: "string", nullable: true, description: "Present for marine zone matches.", example: null },
                river_basins: {
                  type: "array",
                  description: "Overlapping Sri Lankan river basins for land coordinates (omitted if none).",
                  items: { $ref: "#/components/schemas/PlaceRef" },
                },
                covering_zones: {
                  type: "array",
                  description: "All covering marine zones for offshore coordinates (omitted on land).",
                  items: { $ref: "#/components/schemas/PlaceRef" },
                },
              },
            },
            has_active_warning: {
              type: "boolean",
              description: "True when `alerts` is non-empty (`has_live_warning || has_situation_report`).",
              example: true,
            },
            has_live_warning: {
              type: "boolean",
              description: "True only when at least one live early warning (`alert_kind: \"early_warning\"`) is active at this point. Use this (or `include_sitrep=false`) for emergency alert banners.",
              example: true,
            },
            has_situation_report: {
              type: "boolean",
              description: "True when cumulative DMC Situation Report (`alert_kind: \"situation_report\"`) district data is present in `alerts`.",
              example: false,
            },
            alert_count: { type: "integer", example: 2 },
            alerts: { type: "array", items: { $ref: "#/components/schemas/AlertItem" } },
            meta: { $ref: "#/components/schemas/DatasetMeta" },
          },
        },
        PlaceAlertsResponse: {
          type: "object",
          properties: {
            query: {
              type: "object",
              properties: {
                type: { type: "string", example: "place" },
                name: { type: "string", example: "Kala Oya" },
              },
            },
            resolved_location: { $ref: "#/components/schemas/ResolvedPlaceSummary" },
            resolved_locations: {
              type: "array",
              description: "Included when the query matches multiple places (e.g. a District and DS Division with the same name).",
              items: { $ref: "#/components/schemas/ResolvedPlaceSummary" },
            },
            has_active_warning: {
              type: "boolean",
              description: "True when `alerts` is non-empty (`has_live_warning || has_situation_report`).",
              example: true,
            },
            has_live_warning: {
              type: "boolean",
              description: "True only when at least one live early warning (`alert_kind: \"early_warning\"`) is active for the matched place.",
              example: true,
            },
            has_situation_report: {
              type: "boolean",
              description: "True when cumulative DMC Situation Report (`alert_kind: \"situation_report\"`) district data is present in `alerts`.",
              example: false,
            },
            alert_count: { type: "integer", example: 3 },
            alerts: { type: "array", items: { $ref: "#/components/schemas/AlertItem" } },
            meta: { $ref: "#/components/schemas/DatasetMeta" },
          },
        },
        ProvinceAlertsResponse: {
          type: "object",
          properties: {
            query: {
              type: "object",
              properties: {
                type: { type: "string", example: "province" },
                name: { type: "string", example: "Uva" },
              },
            },
            resolved_province: {
              type: "object",
              properties: {
                name: { type: "string", example: "Uva" },
                p_code: { type: "string", example: "LK8" },
              },
            },
            has_active_warning: {
              type: "boolean",
              description: "True when `alerts` is non-empty (`has_live_warning || has_situation_report`).",
              example: true,
            },
            has_live_warning: {
              type: "boolean",
              description: "True only when at least one live early warning (`alert_kind: \"early_warning\"`) is active inside the province.",
              example: true,
            },
            has_situation_report: {
              type: "boolean",
              description: "True when cumulative DMC Situation Report (`alert_kind: \"situation_report\"`) district data is present in `alerts`.",
              example: false,
            },
            alert_count: { type: "integer", example: 8 },
            alerts: { type: "array", items: { $ref: "#/components/schemas/AlertItem" } },
            meta: { $ref: "#/components/schemas/DatasetMeta" },
          },
        },
        PlaceSearchResponse: {
          type: "object",
          properties: {
            query: { type: "string", example: "Kandy" },
            results: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  p_code: { type: "string", example: "LK21" },
                  name: { type: "string", example: "Kandy" },
                  admin_level: { type: "string", enum: adminLevelEnum, example: "district" },
                  district: { type: "string", nullable: true, example: "Kandy" },
                  province: { type: "string", example: "Central" },
                },
              },
            },
          },
        },
        PlaceGeometryFeature: {
          type: "object",
          properties: {
            type: { type: "string", enum: ["Feature"], example: "Feature" },
            properties: {
              type: "object",
              properties: {
                p_code: { type: "string", example: "LK81" },
                name: { type: "string", example: "Badulla" },
                admin_level: { type: "string", enum: adminLevelEnum, example: "district" },
                district: { type: "string", nullable: true, example: "Badulla" },
                province: { type: "string", example: "Uva" },
              },
            },
            geometry: {
              type: "object",
              description: "GeoJSON Polygon or MultiPolygon geometry.",
            },
          },
        },
        DocumentItem: {
          type: "object",
          properties: {
            id: { type: "integer", example: 42 },
            source_system: { type: "string", enum: sourceEnum, example: "nbro_landslide" },
            bulletin_type: { type: "string", example: "landslide_ew" },
            scope_key: { type: "string", nullable: true, example: null },
            source_url: { type: "string", nullable: true },
            issued_at: { type: "string", format: "date-time" },
            expires_at: { type: "string", format: "date-time", nullable: true },
            is_superseded: { type: "boolean", example: false },
            alert_count: { type: "integer", example: 12 },
            high_severity_count: { type: "integer", example: 4 },
            headline_summary: { type: "string", nullable: true },
            headline_summary_si: { type: "string", nullable: true },
            headline_summary_ta: { type: "string", nullable: true },
          },
        },
        DocumentsResponse: {
          type: "object",
          properties: {
            document_count: { type: "integer", example: 6 },
            documents: { type: "array", items: { $ref: "#/components/schemas/DocumentItem" } },
            meta: { $ref: "#/components/schemas/DatasetMeta" },
          },
        },
        SummaryResponse: {
          type: "object",
          properties: {
            total_alerts: { type: "integer", example: 72 },
            high_severity_count: { type: "integer", example: 38 },
            by_hazard: {
              type: "object",
              additionalProperties: {
                type: "object",
                properties: {
                  high: { type: "integer" },
                  low: { type: "integer" },
                  total: { type: "integer" },
                },
              },
              example: { landslide: { high: 28, low: 16, total: 44 }, flood: { high: 2, low: 13, total: 15 } },
            },
            by_source: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  source_system: { type: "string", enum: sourceEnum },
                  bulletin_type: { type: "string" },
                  cnt: { type: "integer" },
                },
              },
            },
            by_district: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  district: { type: "string", example: "Badulla" },
                  province: { type: "string", example: "Uva" },
                  alert_count: { type: "integer", example: 8 },
                  high_count: { type: "integer", example: 3 },
                  affected_families: { type: "integer", example: 42 },
                  deaths: { type: "integer", example: 0 },
                },
              },
            },
            totals: {
              type: "object",
              description: "Aggregate national impact metrics across `active_alerts` excluding `drought_sitrep` cumulative rows (use `drought_sitrep_totals` or `/v1/situation-report?bulletin_type=drought_sitrep` for drought impact counts).",
              properties: {
                affected_families: { type: "integer", example: 117 },
                affected_persons: { type: "integer", example: 334 },
                deaths: { type: "integer", example: 1 },
                injured: { type: "integer", example: 0 },
                missing: { type: "integer", example: 0 },
                houses_fully_damaged: { type: "integer", example: 0 },
                houses_partially_damaged: { type: "integer", example: 25 },
                safety_centers: { type: "integer", example: 1 },
              },
            },
            sitrep_totals: {
              type: "object",
              description: "Active regular DMC Situation Report (`bulletin_type = \"sitrep\"`) cumulative impact totals (always reported regardless of `include_sitrep`). `drought_sitrep` is reported separately in `drought_sitrep_totals`.",
              properties: {
                district_count: { type: "integer", example: 23 },
                affected_families: { type: "integer", example: 37371 },
                affected_persons: { type: "integer", example: 127080 },
                deaths: { type: "integer", example: 12 },
                injured: { type: "integer", example: 18 },
                missing: { type: "integer", example: 1 },
                houses_fully_damaged: { type: "integer", example: 42 },
                houses_partially_damaged: { type: "integer", example: 1205 },
                safety_centers: { type: "integer", example: 12 },
                safe_families: { type: "integer", example: 184 },
                safe_persons: { type: "integer", example: 602 },
              },
            },
            drought_sitrep_totals: {
              type: "object",
              description: "Active DMC Drought Situation Report (`bulletin_type = \"drought_sitrep\"`) cumulative impact totals (always reported independently regardless of `include_sitrep` and never summed into `totals`, `by_district` impact metrics, or `sitrep_totals`).",
              properties: {
                district_count: { type: "integer", example: 0 },
                affected_families: { type: "integer", example: 0 },
                affected_persons: { type: "integer", example: 0 },
                deaths: { type: "integer", example: 0 },
                injured: { type: "integer", example: 0 },
                missing: { type: "integer", example: 0 },
                houses_fully_damaged: { type: "integer", example: 0 },
                houses_partially_damaged: { type: "integer", example: 0 },
                safety_centers: { type: "integer", example: 0 },
                safe_families: { type: "integer", example: 0 },
                safe_persons: { type: "integer", example: 0 },
              },
            },
            active_documents: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  id: { type: "integer" },
                  source_system: { type: "string", enum: sourceEnum },
                  bulletin_type: { type: "string" },
                  issued_at: { type: "string", format: "date-time" },
                  expires_at: { type: "string", format: "date-time", nullable: true },
                  headline_summary: { type: "string", nullable: true },
                  headline_summary_si: { type: "string", nullable: true },
                  headline_summary_ta: { type: "string", nullable: true },
                  source_url: { type: "string", nullable: true },
                },
              },
            },
            meta: { $ref: "#/components/schemas/DatasetMeta" },
          },
        },
        SituationReportResponse: {
          type: "object",
          description: "Dedicated cumulative DMC Situation Report response with national impact totals and per-district summaries.",
          properties: {
            query: {
              type: "object",
              properties: {
                bulletin_type: { type: "string", enum: ["sitrep", "drought_sitrep"], example: "sitrep" },
                district: { type: "string", nullable: true, example: "Anuradhapura" },
                province: { type: "string", nullable: true, example: null },
                include_expired: { type: "boolean", example: false },
                lang: { type: "string", enum: ["en", "si", "ta"], example: "en" },
              },
            },
            document: {
              allOf: [{ $ref: "#/components/schemas/DocumentItem" }],
              nullable: true,
              description: "Most recent active (or historical if `include_expired=true`) DMC Situation Report PDF metadata.",
            },
            documents: { type: "array", items: { $ref: "#/components/schemas/DocumentItem" } },
            district_count: { type: "integer", example: 23 },
            totals: {
              type: "object",
              description: "National cumulative sums across matching districts (including safety center shelter occupancy `safe_families` and `safe_persons`).",
              properties: {
                affected_families: { type: "integer", example: 29868 },
                affected_persons: { type: "integer", example: 96743 },
                deaths: { type: "integer", example: 1 },
                injured: { type: "integer", example: 11 },
                missing: { type: "integer", example: 0 },
                houses_fully_damaged: { type: "integer", example: 12 },
                houses_partially_damaged: { type: "integer", example: 1397 },
                safety_centers: { type: "integer", example: 76 },
                safe_families: { type: "integer", example: 2667 },
                safe_persons: { type: "integer", example: 8770 },
              },
            },
            districts: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  id: { type: "integer", example: 1113 },
                  district: { type: "string", nullable: true, example: "Anuradhapura" },
                  district_pcode: { type: "string", nullable: true, example: "LK71" },
                  province: { type: "string", example: "North Central" },
                  hazard: { type: "string", enum: hazardEnum, example: "heavy_rain" },
                  hazard_label: { type: "string", example: "Heavy Rain" },
                  severity: { type: "string", enum: ["high", "low"], example: "high" },
                  severity_label: { type: "string", example: "High" },
                  native_level: { type: "string", nullable: true, example: "16 DS Divisions" },
                  ds_divisions_count: { type: "integer", nullable: true, description: "Count of affected DS divisions reported in the SitRep district row.", example: 16 },
                  commenced_at: { type: "string", nullable: true, description: "Event commenced date reported by DMC (when present).", example: "2026-12-10" },
                  reason: { type: "string", example: "Cumulative DMC Situation Report across 16 DS Divisions (district-level summary — individual DS divisions not listed by DMC): Heavy rain and strong winds across 16 DS Divisions. Safety centers: 6 (50 families, 185 persons)." },
                  remarks: { type: "string", nullable: true, description: "Optional district remarks extracted from the DMC Situation Report table." },
                  metrics: { type: "object", additionalProperties: { type: "number" } },
                  source_url: { type: "string", nullable: true },
                  issued_at: { type: "string", format: "date-time" },
                  expires_at: { type: "string", format: "date-time", nullable: true },
                },
              },
            },
            meta: { $ref: "#/components/schemas/DatasetMeta" },
          },
        },
        StatusResponse: {
          type: "object",
          properties: {
            meta: {
              allOf: [
                { $ref: "#/components/schemas/DatasetMeta" },
                {
                  type: "object",
                  properties: {
                    db_backend: { type: "string", enum: ["turso", "sqlite"], example: "turso" },
                  },
                },
              ],
            },
            active_documents: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  id: { type: "integer" },
                  source_system: { type: "string", enum: sourceEnum },
                  bulletin_type: { type: "string" },
                  source_url: { type: "string", nullable: true },
                  issued_at: { type: "string", format: "date-time" },
                  expires_at: { type: "string", format: "date-time", nullable: true },
                  headline_summary: { type: "string", nullable: true },
                  headline_summary_si: { type: "string", nullable: true },
                  headline_summary_ta: { type: "string", nullable: true },
                },
              },
            },
            audit_rejected_count: { type: "integer", example: 0 },
            audit_rejected_total: { type: "integer", example: 0 },
            audit_rejected_recent: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  id: { type: "integer" },
                  document_id: { type: "integer" },
                  source_system: { type: "string", enum: sourceEnum },
                  raw_location_name: { type: "string" },
                  admin_level: { type: "string" },
                  rejection_reason: { type: "string" },
                },
              },
            },
            unverified_alerts_count: {
              type: "integer",
              example: 0,
              description: "Active (non-superseded, non-expired) alerts flagged with non-verified snippet status.",
            },
            unverified_alerts_total: {
              type: "integer",
              example: 0,
              description: "Total unverified alerts stored across all active and historical documents.",
            },
            unverified_alerts_recent: {
              type: "array",
              description: "Up to 20 most recent active unverified alerts (hidden from default /v1/alerts unless include_unverified=true).",
              items: {
                type: "object",
                properties: {
                  id: { type: "integer" },
                  document_id: { type: "integer" },
                  source_system: { type: "string", enum: sourceEnum },
                  bulletin_type: { type: "string" },
                  place: { type: "string" },
                  admin_level: { type: "string", enum: adminLevelEnum },
                  hazard: { type: "string", enum: hazardEnum },
                  severity: { type: "string", enum: ["high", "low"] },
                  verification_status: { type: "string", example: "unverified_snippet" },
                  source_snippet: { type: "string", nullable: true },
                  issued_at: { type: "string", format: "date-time" },
                },
              },
            },
            failed_urls_count: {
              type: "integer",
              example: 0,
              description: "Total PDF URLs currently tracked in failed_urls (download, parse, or quality-guard failures).",
            },
            failed_urls_backoff_count: {
              type: "integer",
              example: 0,
              description: "Number of failed URLs currently suppressed in exponential retry backoff.",
            },
            failed_urls_recent: {
              type: "array",
              description: "Up to 20 most recently scheduled failed PDF URLs with attempt counts. Error details stay server-side; `has_error` only signals whether one was recorded.",
              items: {
                type: "object",
                properties: {
                  url: { type: "string" },
                  attempts: { type: "integer" },
                  has_error: { type: "boolean", example: true },
                  next_retry_at: { type: "string", format: "date-time" },
                  in_backoff: { type: "boolean" },
                },
              },
            },
          },
        },
        AlertEventItem: {
          type: "object",
          properties: {
            id: { type: "integer", example: 105 },
            document_id: { type: "integer", example: 42 },
            source_system: { type: "string", enum: sourceEnum },
            bulletin_type: { type: "string" },
            event_type: { type: "string", enum: ["new", "escalated", "deescalated", "cleared"] },
            admin_level: { type: "string", enum: adminLevelEnum },
            p_code: { type: "string", example: "LK8103" },
            place_name: { type: "string", example: "Meegahakiula" },
            hazard: { type: "string", enum: hazardEnum },
            previous_severity: { type: "string", nullable: true },
            new_severity: { type: "string", nullable: true },
            created_at: { type: "string", format: "date-time" },
          },
        },
        EventsResponse: {
          type: "object",
          properties: {
            event_count: { type: "integer", example: 12 },
            events: { type: "array", items: { $ref: "#/components/schemas/AlertEventItem" } },
          },
        },
        GeoJsonFeatureCollection: {
          type: "object",
          properties: {
            type: { type: "string", enum: ["FeatureCollection"], example: "FeatureCollection" },
            features: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  type: { type: "string", enum: ["Feature"], example: "Feature" },
                  id: { type: "integer", example: 1042 },
                  geometry: { type: "object", description: "GeoJSON Polygon or MultiPolygon boundary." },
                  properties: { $ref: "#/components/schemas/AlertItem" },
                },
              },
            },
            meta: { $ref: "#/components/schemas/DatasetMeta" },
          },
        },
        HealthResponse: {
          type: "object",
          properties: {
            status: { type: "string", example: "ok" },
            alerts: { type: "integer", example: 72 },
            active_alerts: { type: "integer", example: 72 },
            audit_rejected: { type: "integer", example: 0 },
          },
        },
        ErrorDetail: {
          type: "object",
          required: ["detail"],
          properties: {
            detail: { type: "string", example: "Invalid 'lang' value 'fr'. Allowed values: en, si, ta." },
          },
        },
      },
    },
    paths: {
      "/health": {
        get: {
          tags: ["Health"],
          summary: "Service & dataset health check",
          description: "Returns liveness status and live dataset counters. Served with `Cache-Control: no-store`.",
          responses: {
            "200": {
              description: "Service health and active alert counts",
              content: { "application/json": { schema: { $ref: "#/components/schemas/HealthResponse" } } },
            },
            "500": internalErrorResponse,
          },
        },
      },
      "/openapi.json": {
        get: {
          tags: ["Health"],
          summary: "OpenAPI 3.0 document for this service",
          description:
            "Returns this specification. Accepts no query parameters; undocumented names are rejected with `400` like every other endpoint.",
          responses: {
            "200": {
              description: "OpenAPI 3.0.3 document",
              content: { "application/json": { schema: { type: "object" } } },
            },
          },
        },
      },
      "/v1/alerts": {
        get: {
          tags: ["Alerts"],
          summary: "Filter active or historical disaster alerts with optional pagination",
          description:
            "Returns active, verified alerts matching any combination of hazard, severity, source, bulletin type, administrative level, location (`district`, `province`, `p_code`), or `since` timestamp. Every item includes `alert_kind` (`\"early_warning\"` | `\"situation_report\"`); pass `include_sitrep=false` to exclude cumulative DMC Situation Report entries. Supports `ETag` / `If-None-Match` (`304`).",
          parameters: [
            { name: "hazard", in: "query", schema: { type: "string", enum: hazardEnum } },
            {
              name: "severity",
              in: "query",
              schema: { type: "string", enum: ["high", "low"] },
              description: "Coarse normalized severity (`high` | `low`). Read `native_level` on each alert for 3-tier Red/Amber/Yellow styling.",
            },
            { name: "source_system", in: "query", schema: { type: "string", enum: sourceEnum } },
            {
              name: "bulletin_type",
              in: "query",
              schema: { type: "string", enum: bulletinTypeEnum },
              description:
                "Filter by bulletin classification (e.g. `river_flood_warning`, `water_level_report`, `landslide_ew`, `marine_advisory`, `tsunami_advisory`, `earthquake_bulletin`). Regular DMC Situation Reports (`sitrep`) and drought reports (`drought_sitrep`) are independent cumulative families.",
            },
            { name: "admin_level", in: "query", schema: { type: "string", enum: adminLevelEnum } },
            {
              name: "district",
              in: "query",
              schema: { type: "string", example: "Badulla" },
              description: "Filter by Sri Lankan District name or `p_code`. Also includes overlapping river basin alerts unless `admin_level` excludes `river_basin`.",
            },
            {
              name: "province",
              in: "query",
              schema: { type: "string", example: "Western" },
              description: "Filter by Sri Lankan Province name or `p_code`. Also includes overlapping river basin alerts unless `admin_level` excludes `river_basin`.",
            },
            {
              name: "p_code",
              in: "query",
              schema: { type: "string", example: "LK81" },
              description: "Filter by exact place `p_code` (matches DS division, river basin, marine zone, district, or province).",
            },
            {
              name: "since",
              in: "query",
              schema: { type: "string", format: "date-time", example: "2026-12-01T00:00:00Z" },
              description:
                "Return alerts from bulletins issued at or after this ISO-8601 timestamp. Rounded down to the start of the minute.",
            },
            {
              name: "verification_status",
              in: "query",
              schema: { type: "string", enum: ["verified", "unverified_snippet"] },
              description:
                "Filter by snippet verification status. Pass `unverified_snippet` to return only unverified rows; omit to use `include_unverified` (verified rows only by default).",
            },
            {
              name: "limit",
              in: "query",
              schema: { type: "integer", minimum: 1, maximum: 500, default: 500, example: 20 },
              description: "Optional page size (`1–500`, default `500`).",
            },
            {
              name: "offset",
              in: "query",
              schema: { type: "integer", minimum: 0, maximum: 5000, default: 0 },
              description: "Optional zero-based pagination offset (`0–5000`).",
            },
            includeExpiredParam,
            includeSitrepParam,
            includeUnverifiedParam,
            includeGeoParam,
            langParam,
          ],
          responses: {
            "200": {
              description: "Filtered alerts payload with `total_count` and pagination metadata",
              headers: etagHeaders,
              content: { "application/json": { schema: { $ref: "#/components/schemas/AlertsListResponse" } } },
            },
            "304": notModifiedResponse,
            "400": errorRef(
              "Invalid query parameter value, range, timestamp, or unrecognized district/province.",
              "Invalid 'hazard' value 'cyclone'. Allowed values: flood, landslide, heavy_rain, strong_wind, lightning, heat, tsunami, earthquake, general_disaster."
            ),
            "500": internalErrorResponse,
          },
        },
      },
      "/v1/alerts/{id}": {
        get: {
          tags: ["Alerts"],
          summary: "Retrieve a single alert by numeric ID",
          description: "Returns `{ alert, meta }` for a single active, verified alert ID. Unverified, superseded, and expired rows are not returned. Supports `ETag` / `If-None-Match` (`304`).",
          parameters: [
            {
              name: "id",
              in: "path",
              required: true,
              schema: { type: "integer", minimum: 1, example: 1 },
            },
            includeGeoParam,
            langParam,
          ],
          responses: {
            "200": {
              description: "Single formatted alert wrapped with dataset metadata (`{ alert, meta }`)",
              headers: etagHeaders,
              content: { "application/json": { schema: { $ref: "#/components/schemas/SingleAlertResponse" } } },
            },
            "304": notModifiedResponse,
            "400": errorRef("Invalid alert ID or `lang` parameter.", "Alert id must be a positive integer."),
            "404": errorRef("Alert ID not found.", "Alert '999999' not found."),
            "500": internalErrorResponse,
          },
        },
      },
      "/v1/alerts/all": {
        get: {
          tags: ["Alerts"],
          summary: "List all active high-severity warnings",
          description:
            "Convenience endpoint returning all active alerts where `severity = \"high\"`. Includes cumulative SitRep entries by default (`include_sitrep=true`); pass `include_sitrep=false` for strictly live high-severity warnings. Supports `ETag` / `If-None-Match` (`304`).",
          parameters: [includeGeoParam, includeSitrepParam, includeUnverifiedParam, langParam],
          responses: {
            "200": {
              description: "Active high-severity alerts",
              headers: etagHeaders,
              content: { "application/json": { schema: { $ref: "#/components/schemas/AllHighAlertsResponse" } } },
            },
            "304": notModifiedResponse,
            "400": errorRef("Invalid `lang` query parameter.", "Invalid 'lang' value 'fr'. Allowed values: en, si, ta."),
            "500": internalErrorResponse,
          },
        },
      },
      "/v1/alerts/point": {
        get: {
          tags: ["Alerts"],
          summary: "Query active alerts at lat/lon coordinates",
          description:
            "Performs point-in-polygon resolution across Sri Lanka DS Divisions, overlapping River Basins, and coastal/offshore Marine Zones (with tight shoreline GPS snapping for coastal points) and returns matching alerts. Check `has_live_warning` vs. `has_situation_report` (or pass `include_sitrep=false`) to distinguish live early warnings from district-level cumulative DMC Situation Reports.",
          parameters: [
            {
              name: "lat",
              in: "query",
              required: true,
              schema: { type: "number", minimum: 2.0, maximum: 16.0, example: 6.9271 },
              description: "Latitude inside Sri Lanka land and maritime bounding box (`2.0–16.0`). Example: Colombo `6.9271`, Badulla `6.9934`.",
            },
            {
              name: "lon",
              in: "query",
              required: true,
              schema: { type: "number", minimum: 70.0, maximum: 92.0, example: 79.8612 },
              description: "Longitude inside Sri Lanka land and maritime bounding box (`70.0–92.0`). Example: Colombo `79.8612`, Badulla `81.0550`.",
            },
            includeSitrepParam,
            includeUnverifiedParam,
            langParam,
          ],
          responses: {
            "200": {
              description: "Resolved land DS division (with optional river basins) or offshore marine zone and matching active alerts",
              content: { "application/json": { schema: { $ref: "#/components/schemas/PointAlertsResponse" } } },
            },
            "400": errorRef(
              "Missing, non-numeric, or out-of-bounds coordinates, or invalid `lang`.",
              "Coordinates fall outside the Sri Lanka land and maritime bounding box (lat 2.0–16.0, lon 70.0–92.0)."
            ),
            "404": errorRef(
              "Point is inside the bounding box but outside all Sri Lanka land and marine zone polygons.",
              "Point is outside Sri Lanka land and marine zone boundaries."
            ),
            "503": errorRef("Spatial boundary index has not finished initializing.", "Spatial index not initialized."),
            "500": internalErrorResponse,
          },
        },
      },
      "/v1/alerts/place": {
        get: {
          tags: ["Alerts"],
          summary: "Query active alerts by District, DS Division, River Basin, Gauging Station, or Marine Zone name",
          description:
            "Fuzzy lookup with Sri Lankan spelling aliases. Querying a **river basin** (e.g. `Kala Oya`, `Deduru Oya`, `Daduru Oya`, `Kelani Ganga`) returns basin-level alerts plus all active downstream DS-division river flood warnings and gauging-station water-level alerts in that basin and its sub-basins. Querying common **gauging stations or reservoirs** (e.g. `Kala Wewa`, `Moragaswewa`, `Manampitiya`) resolves to their host DS Division. Check `has_live_warning` vs. `has_situation_report` (or pass `include_sitrep=false`) to separate live warnings from cumulative DMC Situation Reports.",
          parameters: [
            {
              name: "name",
              in: "query",
              required: true,
              schema: { type: "string", minLength: 2, example: "Kala Oya" },
              description:
                "District, DS Division, River Basin, Gauging Station/Reservoir, or Marine Zone name (minimum 2 characters; supports fuzzy matching and aliases such as `Badulla`, `Kala Oya`, `Deduru Oya`, `Moragaswewa`, `Colombo`).",
            },
            includeSitrepParam,
            includeUnverifiedParam,
            langParam,
          ],
          responses: {
            "200": {
              description: "Matched place(s) (`resolved_location`, plus `resolved_locations` when multiple places match) and active alerts",
              content: { "application/json": { schema: { $ref: "#/components/schemas/PlaceAlertsResponse" } } },
            },
            "400": errorRef(
              "Query parameter `name` is shorter than 2 characters or `lang` is invalid.",
              "Query parameter 'name' must be at least 2 characters."
            ),
            "404": errorRef(
              "No Sri Lankan District, DS Division, River Basin, or Marine Zone matched `name`.",
              "Could not match 'Atlantis' to a Sri Lankan District, DS Division, River Basin, or Marine Zone."
            ),
            "500": internalErrorResponse,
          },
        },
      },
      "/v1/alerts/province": {
        get: {
          tags: ["Alerts"],
          summary: "Query active alerts by Province name",
          description:
            "Returns all active alerts inside the matched Sri Lankan Province, including overlapping river basin warnings. Check `has_live_warning` vs. `has_situation_report` (or pass `include_sitrep=false`) to separate live early warnings from cumulative DMC Situation Report summaries.",
          parameters: [
            {
              name: "name",
              in: "query",
              required: true,
              schema: { type: "string", minLength: 2, example: "Uva" },
            },
            includeGeoParam,
            includeSitrepParam,
            includeUnverifiedParam,
            langParam,
          ],
          responses: {
            "200": {
              description: "Matched province (`resolved_province`) and active alerts",
              content: { "application/json": { schema: { $ref: "#/components/schemas/ProvinceAlertsResponse" } } },
            },
            "400": errorRef(
              "Query parameter `name` is shorter than 2 characters or `lang` is invalid.",
              "Query parameter 'name' must be at least 2 characters."
            ),
            "404": errorRef("Unknown Sri Lankan Province name.", "Could not match 'Unknown' to a Sri Lankan Province."),
            "500": internalErrorResponse,
          },
        },
      },
      "/v1/alerts/geojson": {
        get: {
          tags: ["Alerts"],
          summary: "GeoJSON FeatureCollection of matching alerts",
          description:
            "Returns an RFC 7946 `FeatureCollection` of active alert polygons with alert fields (including `alert_kind`) in `properties` and dataset `meta` at the root. Pass `include_sitrep=false` to exclude cumulative DMC Situation Report polygons. Ready for Leaflet, Mapbox GL, or QGIS. Supports `ETag` / `If-None-Match` (`304`).",
          parameters: [
            { name: "hazard", in: "query", schema: { type: "string", enum: hazardEnum } },
            { name: "severity", in: "query", schema: { type: "string", enum: ["high", "low"] } },
            { name: "source_system", in: "query", schema: { type: "string", enum: sourceEnum } },
            {
              name: "bulletin_type",
              in: "query",
              schema: { type: "string", enum: bulletinTypeEnum },
              description: "Filter by bulletin classification.",
            },
            { name: "admin_level", in: "query", schema: { type: "string", enum: adminLevelEnum } },
            includeExpiredParam,
            includeSitrepParam,
            includeUnverifiedParam,
            langParam,
          ],
          responses: {
            "200": {
              description: "GeoJSON FeatureCollection with alert polygon features and `meta`",
              headers: etagHeaders,
              content: { "application/json": { schema: { $ref: "#/components/schemas/GeoJsonFeatureCollection" } } },
            },
            "304": notModifiedResponse,
            "400": errorRef(
              "Invalid filter or `lang` query parameter.",
              "Invalid 'admin_level' value 'city'. Allowed values: province, district, ds_division, marine_zone, river_basin."
            ),
            "500": internalErrorResponse,
          },
        },
      },
      "/v1/alerts/cap": {
        get: {
          tags: ["Alerts"],
          summary: "Unofficial OASIS CAP 1.2 XML alert document of active alerts",
          description:
            "Returns an OASIS Common Alerting Protocol 1.2 (`urn:oasis:names:tc:emergency:cap:1.2`) XML `<alert>` document containing one `<info>` block per matching alert, ordered with live early warnings before cumulative SitReps. Each block includes `<language>` from `lang`, `<category>` (`Met` for weather/flood alerts, `Geo` for landslide, tsunami, and earthquake alerts), `<certainty>` (`Observed` for cumulative SitReps and recorded `earthquake_bulletin` tremors, `Likely` for other live warnings), localized `event`/`headline`, `<parameter>` metadata (`alert_id`, `source_system`, `alert_kind`, `bulletin_type`, `hazard`, `admin_level`, `native_level`, `verification_status`, and per-alert metrics), and an `<area>` with `<areaDesc>` plus WGS84 `<polygon>` shapes in CAP `latitude,longitude` order when geometry is available. Marked `<status>Draft</status>` with an unofficial extraction `<note>`. Supports the same filters as `/v1/alerts/geojson`; pass `include_sitrep=false` to emit strictly live early warnings or `bulletin_type=sitrep|drought_sitrep` for a single cumulative DMC Situation Report family.",
          parameters: [
            { name: "hazard", in: "query", schema: { type: "string", enum: hazardEnum } },
            { name: "severity", in: "query", schema: { type: "string", enum: ["high", "low"] } },
            { name: "source_system", in: "query", schema: { type: "string", enum: sourceEnum } },
            {
              name: "bulletin_type",
              in: "query",
              schema: { type: "string", enum: bulletinTypeEnum },
              description:
                "Filter by bulletin classification. Regular DMC Situation Reports (`sitrep`) and drought reports (`drought_sitrep`) are independent cumulative families.",
            },
            { name: "admin_level", in: "query", schema: { type: "string", enum: adminLevelEnum } },
            includeExpiredParam,
            includeSitrepParam,
            includeUnverifiedParam,
            langParam,
          ],
          responses: {
            "200": {
              description:
                "OASIS CAP 1.2 XML `<alert>` document with `<info>` blocks, `<parameter>` metadata, and `<polygon>` area geometry",
              content: { "application/xml": { schema: { type: "string" } } },
            },
            "400": errorRef(
              "Invalid filter or `lang` query parameter.",
              "Invalid 'severity' value 'critical'. Allowed values: high, low."
            ),
            "500": internalErrorResponse,
          },
        },
      },
      "/v1/documents": {
        get: {
          tags: ["Documents"],
          summary: "List active or historical ingested disaster bulletins",
          description:
            "Returns ingested PDF bulletin records with source URLs, SLST timestamps, trilingual summaries, and per-document alert counts. Supports `ETag` / `If-None-Match` (`304`).",
          parameters: [
            {
              name: "source_system",
              in: "query",
              schema: { type: "string", enum: sourceEnum },
              description: "Filter documents by originating agency feed.",
            },
            {
              name: "bulletin_type",
              in: "query",
              schema: { type: "string", enum: bulletinTypeEnum },
              description:
                "Filter by bulletin classification. Regular DMC Situation Reports (`sitrep`) and drought reports (`drought_sitrep`) are independent cumulative families.",
            },
            includeExpiredParam,
            {
              name: "include_superseded",
              in: "query",
              schema: { type: "boolean", default: false },
              description: "Include older bulletins superseded by newer issues.",
            },
            {
              name: "limit",
              in: "query",
              schema: { type: "integer", minimum: 1, maximum: 200, default: 50 },
              description: "Maximum number of documents to return (`1–200`, default `50`).",
            },
            langParam,
          ],
          responses: {
            "200": {
              description: "Ingested bulletins with per-document alert counts",
              headers: etagHeaders,
              content: { "application/json": { schema: { $ref: "#/components/schemas/DocumentsResponse" } } },
            },
            "304": notModifiedResponse,
            "400": errorRef(
              "Invalid `source_system`, `lang`, or `limit` parameter.",
              "Query parameter 'limit' must be an integer between 1 and 200."
            ),
            "500": internalErrorResponse,
          },
        },
      },
      "/v1/summary": {
        get: {
          tags: ["Summary & Events"],
          summary: "Aggregate national KPIs, hazard counts, and district breakdown",
          description:
            "Returns national disaster impact totals, active alert counts grouped by hazard, source, and district, active document metadata, and separate cumulative `sitrep_totals` (`sitrep`) and `drought_sitrep_totals` (`drought_sitrep`). Alert count fields (`total_alerts`, `high_severity_count`, `by_hazard`, `by_source`, `by_district.alert_count`, `active_documents`) reflect all active alerts controlled by `include_sitrep`, while `totals` and `by_district` impact metrics exclude `drought_sitrep` so cumulative drought totals are never mixed with weather SitRep counts. Pass `include_sitrep=false` to scope alert counts and `totals` strictly to live early warnings while still receiving `sitrep_totals` and `drought_sitrep_totals`. Supports `ETag` / `If-None-Match` (`304`).",
          parameters: [includeSitrepParam, includeUnverifiedParam, langParam],
          responses: {
            "200": {
              description: "National impact totals, hazard counts, source counts, district breakdown, and active documents",
              headers: etagHeaders,
              content: { "application/json": { schema: { $ref: "#/components/schemas/SummaryResponse" } } },
            },
            "304": notModifiedResponse,
            "400": errorRef("Invalid `lang` query parameter.", "Invalid 'lang' value 'fr'. Allowed values: en, si, ta."),
            "500": internalErrorResponse,
          },
        },
      },
      "/v1/situation-report": {
        get: {
          tags: ["Summary & Events"],
          summary: "Cumulative DMC Situation Report district impact breakdown and national totals",
          description:
            "Dedicated endpoint for cumulative DMC Situation Reports (`dmc_sitrep`), returning district-level disaster impact counts, DS division counts (`ds_divisions_count`), commenced dates (`commenced_at`), safety center occupancy (`safe_families`, `safe_persons`), and PDF `remarks` cleanly separated from live early warnings. Regular `sitrep` and `drought_sitrep` are separate cumulative families; select one with `bulletin_type` (defaults to `sitrep`) so families are never summed together. Supports `ETag` / `If-None-Match` (`304`).",
          parameters: [
            {
              name: "bulletin_type",
              in: "query",
              schema: { type: "string", enum: ["sitrep", "drought_sitrep"], default: "sitrep" },
              description:
                "Cumulative DMC Situation Report family to return. Defaults to `sitrep`; pass `drought_sitrep` for drought reports. Families are aggregated independently and never merged.",
            },
            {
              name: "district",
              in: "query",
              schema: { type: "string", example: "Anuradhapura" },
              description: "Filter SitRep entries by Sri Lankan District name or `p_code`.",
            },
            {
              name: "province",
              in: "query",
              schema: { type: "string", example: "North Central" },
              description: "Filter SitRep entries by Sri Lankan Province name or `p_code`.",
            },
            includeExpiredParam,
            langParam,
          ],
          responses: {
            "200": {
              description: "Situation Report metadata, cumulative national totals, and per-district impact rows",
              headers: etagHeaders,
              content: { "application/json": { schema: { $ref: "#/components/schemas/SituationReportResponse" } } },
            },
            "304": notModifiedResponse,
            "400": errorRef(
              "Invalid `bulletin_type`, `lang`, or parameter length.",
              "Invalid 'bulletin_type' value 'general'. Allowed values: sitrep, drought_sitrep."
            ),
            "404": errorRef("Unknown district or province filter.", "Could not match district 'Atlantis' to a Sri Lankan District."),
            "500": internalErrorResponse,
          },
        },
      },
      "/v1/places/search": {
        get: {
          tags: ["Places"],
          summary: "Fuzzy search Sri Lankan Provinces, Districts, DS Divisions, River Basins, and Marine Zones",
          description:
            "Autocomplete and fuzzy lookup across all loaded Sri Lankan administrative boundaries, river basins, and marine zones, including common spelling aliases and gauging-station aliases.",
          parameters: [
            {
              name: "q",
              in: "query",
              required: true,
              schema: { type: "string", example: "Kandy" },
              description: "Search term (e.g. `Kandy`, `Kala Oya`, `Moragaswewa`, `Mannar`).",
            },
            {
              name: "level",
              in: "query",
              schema: { type: "string", enum: adminLevelEnum },
              description: "Optional administrative level filter.",
            },
            {
              name: "limit",
              in: "query",
              schema: { type: "integer", minimum: 1, maximum: 50, default: 10 },
            },
          ],
          responses: {
            "200": {
              description: "Matching Sri Lankan places ranked by exact/prefix match and administrative granularity",
              content: { "application/json": { schema: { $ref: "#/components/schemas/PlaceSearchResponse" } } },
            },
            "400": errorRef("Missing `q` query parameter or invalid `level`.", "Query parameter 'q' is required."),
            "500": internalErrorResponse,
          },
        },
      },
      "/v1/places/{p_code}/geometry": {
        get: {
          tags: ["Places"],
          summary: "GeoJSON boundary for a place p_code",
          description:
            "Returns an RFC 7946 GeoJSON `Feature` (`Content-Type: application/geo+json`) for the given `p_code`. Cached for 24 hours (`Cache-Control: public, max-age=86400`) with strong `ETag` / `304` support.",
          parameters: [
            {
              name: "p_code",
              in: "path",
              required: true,
              schema: { type: "string", example: "LK81" },
              description: "Place `p_code` returned by `/v1/places/search` or `/v1/alerts/point` (e.g. `LK81`, `LK1103`, `LK-RIV-KELANI`).",
            },
          ],
          responses: {
            "200": {
              description: "GeoJSON Feature with `ETag` and 24-hour `Cache-Control` headers",
              headers: etagHeaders,
              content: {
                "application/geo+json": { schema: { $ref: "#/components/schemas/PlaceGeometryFeature" } },
              },
            },
            "304": notModifiedResponse,
            "404": errorRef("Unknown place `p_code`.", "Unknown place p_code 'LK9999'."),
            "500": internalErrorResponse,
          },
        },
      },
      "/v1/status": {
        get: {
          tags: ["Diagnostics"],
          summary: "Feed scraper health, database backend & audit rejection diagnostics",
          description:
            "Operational telemetry showing per-source sync health, database backend, active documents, recently rejected extraction rows, active unverified alerts, and failed PDF URLs in retry backoff. Supports `ETag` / `If-None-Match` (`304`).",
          parameters: [langParam],
          responses: {
            "200": {
              description:
                "Source status metadata, database backend, active documents, audit rejections, unverified alerts, and failed URLs",
              headers: etagHeaders,
              content: { "application/json": { schema: { $ref: "#/components/schemas/StatusResponse" } } },
            },
            "304": notModifiedResponse,
            "400": errorRef("Invalid `lang` query parameter.", "Invalid 'lang' value 'fr'. Allowed values: en, si, ta."),
            "500": internalErrorResponse,
          },
        },
      },
      "/v1/events": {
        get: {
          tags: ["Summary & Events"],
          summary: "Recent alert state transitions",
          description:
            "Returns the latest alert lifecycle transitions (`new`, `escalated`, `deescalated`, `cleared`) ordered newest-first. Ideal for polling bots and notification services.",
          parameters: [
            {
              name: "limit",
              in: "query",
              schema: { type: "integer", minimum: 1, maximum: 200, default: 50 },
              description: "Number of recent events to return (`1–200`, clamped automatically).",
            },
          ],
          responses: {
            "200": {
              description: "Recent alert state transition events",
              content: { "application/json": { schema: { $ref: "#/components/schemas/EventsResponse" } } },
            },
            "500": internalErrorResponse,
          },
        },
      },
    },
  };
}

function renderDocsHtml(nonce: string): string {
  return `<!DOCTYPE html>
<html lang="en" class="dark">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>API Reference — Sri Lanka Disaster &amp; Weather Alerts API</title>
  <link rel="icon" type="image/png" href="/static/images/sri-lanka.png" />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500&family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap" rel="stylesheet" />
  <style>
    :root {
      --scalar-custom-header-height: 56px;
      --scalar-font: "Plus Jakarta Sans", ui-sans-serif, system-ui, sans-serif;
      --scalar-font-code: "JetBrains Mono", ui-monospace, monospace;
      --scalar-background-1: #09090b;
      --scalar-background-2: #111114;
      --scalar-background-3: #18181b;
      --scalar-border-color: rgba(255, 255, 255, 0.08);
      --scalar-color-1: #fafafa;
      --scalar-color-2: #a1a1aa;
      --scalar-color-3: #71717a;
      --scalar-color-accent: #38bdf8;
    }
    html, body {
      margin: 0;
      padding: 0;
      background: #09090b;
      color: #fafafa;
      font-family: "Plus Jakarta Sans", ui-sans-serif, system-ui, sans-serif;
    }
    .docs-topbar {
      position: sticky;
      top: 0;
      z-index: 50;
      height: 56px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 0 24px;
      background: rgba(9, 9, 11, 0.88);
      backdrop-filter: blur(12px);
      border-bottom: 1px solid rgba(255, 255, 255, 0.08);
    }
    .docs-brand {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      color: #fafafa;
      text-decoration: none;
      font-weight: 700;
      font-size: 14px;
      letter-spacing: -0.02em;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .docs-brand-mark {
      width: 22px;
      height: 22px;
      border-radius: 6px;
      background: #fafafa;
      color: #09090b;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-family: "JetBrains Mono", monospace;
      font-size: 11px;
      font-weight: 700;
    }
    .docs-nav {
      display: flex;
      align-items: center;
      gap: 20px;
      white-space: nowrap;
    }
    .docs-nav a {
      color: #a1a1aa;
      text-decoration: none;
      font-size: 13px;
      font-weight: 500;
      transition: color 120ms ease;
    }
    .docs-nav a:hover, .docs-nav a.active {
      color: #fafafa;
    }
    .docs-cta {
      display: inline-flex;
      align-items: center;
      height: 32px;
      padding: 0 14px;
      border-radius: 7px;
      background: #fafafa;
      color: #09090b;
      text-decoration: none;
      font-size: 13px;
      font-weight: 600;
      white-space: nowrap;
      flex-shrink: 0;
      transition: background 120ms ease;
    }
    .docs-cta:hover {
      background: #e4e4e7;
    }
    @media (max-width: 767px) {
      .docs-topbar { padding: 0 14px; }
      .docs-nav { display: none; }
    }
    .scroll-top-btn {
      position: fixed;
      right: 20px;
      bottom: 20px;
      z-index: 60;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 40px;
      height: 40px;
      border-radius: 9999px;
      border: 1px solid rgba(255, 255, 255, 0.14);
      background: rgba(17, 17, 20, 0.88);
      color: #e4e4e7;
      backdrop-filter: blur(10px);
      -webkit-backdrop-filter: blur(10px);
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
      cursor: pointer;
      opacity: 0;
      pointer-events: none;
      transform: translateY(8px);
      transition: opacity 160ms ease, transform 160ms ease, background-color 140ms ease, border-color 140ms ease, color 140ms ease;
    }
    .scroll-top-btn svg {
      width: 18px;
      height: 18px;
    }
    .scroll-top-btn.is-visible {
      opacity: 1;
      pointer-events: auto;
      transform: translateY(0);
    }
    .scroll-top-btn:hover {
      background: #27272a;
      border-color: rgba(255, 255, 255, 0.28);
      color: #fafafa;
      transform: translateY(-2px);
    }
    .scroll-top-btn:focus-visible {
      outline: 2px solid #38bdf8;
      outline-offset: 2px;
    }
    @media (max-width: 639px) {
      .scroll-top-btn { right: 16px; bottom: 16px; }
    }
    @media (prefers-reduced-motion: reduce) {
      .scroll-top-btn { transition: none; }
    }
  </style>
</head>
<body>
  <header class="docs-topbar">
    <a href="/" class="docs-brand">
      <span class="docs-brand-mark">LK</span>
      <span>Sri Lanka Weather API</span>
    </a>
    <nav class="docs-nav" aria-label="Primary">
      <a href="/">Overview</a>
      <a href="/map">Live Map</a>
      <a href="/docs" class="active">API Docs</a>
      <a href="/openapi.json">OpenAPI</a>
      <a href="/v1/alerts/cap">CAP XML</a>
    </nav>
    <a href="/map" class="docs-cta">Open Live Map</a>
  </header>
  <script
    id="api-reference"
    nonce="${nonce}"
    data-url="/openapi.json"
    data-configuration='{"theme":"default","darkMode":true,"forceDarkModeState":"dark","hideDarkModeToggle":true,"hideClientButton":true,"withDefaultFonts":false,"layout":"modern","defaultHttpClient":{"targetKey":"shell","clientKey":"curl"}}'
  ></script>
  <script
    src="https://cdn.jsdelivr.net/npm/@scalar/api-reference@1.28.30/dist/browser/standalone.js"
    integrity="sha384-Jz11CLP4zULF177wyc775WIKaD4BZOlG6lgfymXOaEo2lTTa92P6T6XXRBGRbcTe"
    crossorigin="anonymous"
  ></script>
  <button
    id="scrollTopBtn"
    type="button"
    class="scroll-top-btn"
    aria-label="Scroll to top"
    title="Scroll to top"
  >
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="m5 12 7-7 7 7" />
      <path d="M12 19V5" />
    </svg>
  </button>
  <script nonce="${nonce}">
    (function () {
      const btn = document.getElementById("scrollTopBtn");
      if (!btn) return;
      let activeContainer = null;
      const isPrimaryContainer = (el) => {
        if (!el || el === document || el === document.documentElement || el === document.body) return false;
        return el.scrollHeight > el.clientHeight && el.clientWidth > window.innerWidth * 0.45;
      };
      const updateVisibility = () => {
        const winScrolled = window.scrollY || document.documentElement.scrollTop || 0;
        const containerScrolled = activeContainer ? activeContainer.scrollTop : 0;
        btn.classList.toggle("is-visible", Math.max(winScrolled, containerScrolled) > 280);
      };
      window.addEventListener("scroll", updateVisibility, { passive: true });
      document.addEventListener(
        "scroll",
        (ev) => {
          if (isPrimaryContainer(ev.target)) {
            activeContainer = ev.target;
          }
          updateVisibility();
        },
        { capture: true, passive: true }
      );
      btn.addEventListener("click", () => {
        const reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        const behavior = reduced ? "auto" : "smooth";
        window.scrollTo({ top: 0, behavior });
        if (activeContainer && activeContainer.scrollTop > 0) {
          activeContainer.scrollTo({ top: 0, behavior });
        }
      });
      updateVisibility();
    })();
  </script>
</body>
</html>`;
}

export function registerApiDocsRoutes(app: Express, options: ApiDocsRouteOptions): void {
  app.get("/openapi.json", (_req: Request, res: Response) => {
    return res.json(buildOpenApiSpec());
  });

  app.get("/docs", (_req: Request, res: Response) => {
    const nonce = crypto.randomBytes(18).toString("base64");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader(
      "Content-Security-Policy",
      options.withFrameAncestors(options.docsCsp(nonce), options.allowPreviewFrame)
    );
    res.type("html").send(renderDocsHtml(nonce));
  });
}
