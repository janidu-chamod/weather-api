# Sri Lanka Disaster & Weather Alerts API

Node.js 22+, TypeScript, Express 5, and **Turso / libSQL (`@libsql/client`)** service + Tailwind CSS v4 / Leaflet dashboard aggregating public Sri Lanka **DMC**, **NBRO**, **Department of Meteorology**, **Irrigation Department**, and **GSMB** bulletins into a spatial REST API, GeoJSON layers, and an OASIS CAP 1.2 XML feed with trilingual (`en` / `si` / `ta`) support.

> **Unofficial Feed & Life-Safety Disclaimer:** This project is an **unofficial automated extraction** from public Sri Lankan government PDF bulletins. It is **not** an official government warning channel and must **not** be used as the sole basis for life-safety or evacuation decisions. Always confirm active warnings directly with the Disaster Management Centre (**DMC — 117**), NBRO, Department of Meteorology, Irrigation Department, or GSMB. Every alert includes `source_url` pointing to the original PDF, and `/v1/alerts/cap` emits `<status>Draft</status>`.

## System Architecture

```mermaid
---
config:
  layout: elk
  theme: dark
---
flowchart LR
    CRON["Cloudflare Worker<br/>External Cron<br/>(Every 30 min)"]
    INGEST[["GitHub Actions +<br/>DMC Scraper & PDF<br/>6 Feeds • pdfjs-dist"]]

    ZERO["Zero-LLM Parsers<br/>waterlevel.ts<br/>Hydrology & Tsunami"]
    LLM["Multi-LLM Failover<br/>Gemini → Groq → OpenRouter<br/>+ PDF Vision Fallback"]
    SITREP["SitRep Parser<br/>sitrep.ts<br/>District Reconciliation"]

    GUARDS["Place Resolver &<br/>Quality Guards<br/>Bounds • Verify • Diffs"]

    CLIENTS["Web UI / Leaflet Map<br/>Mobile • GIS • CAP<br/>Consumers"]
    GATEWAY["Vercel Edge CDN +<br/>Express 5 API<br/>CORS • 300 req/m • ETag"]

    ALERTS_API["Alerts & Events (/v1)<br/>/alerts • /summary<br/>/events • /documents"]
    GEO_API["Geospatial & CAP (/v1)<br/>/point • /geojson<br/>/cap (CAP 1.2 XML)"]
    STATIC_DOCS["Static UI & Docs<br/>/ • /map • /docs<br/>Scalar OpenAPI"]

    LLMCACHE[("SHA-256 Disk Cache<br/>data/cache/<br/>Zod Schemas")]
    SPATIAL[("RAM Spatial Data<br/>places.json (~2.5 MB)<br/>414 Polygons")]
    LRU[("LRU Read Cache<br/>30s TTL • 256 Keys<br/>In-Memory")]
    DB[("Turso / libSQL DB<br/>+ SQLite WAL Fallback<br/>7 Operational Tables")]

    CRON -->|"workflow_dispatch"| INGEST
    INGEST --> ZERO
    INGEST --> LLM
    INGEST --> SITREP

    LLM <--> LLMCACHE
    ZERO --> GUARDS
    LLM --> GUARDS
    SITREP --> GUARDS

    GUARDS <--> SPATIAL
    GUARDS -->|"Write Lock + 30d Prune"| DB

    CLIENTS -->|"HTTPS"| GATEWAY
    GATEWAY --> ALERTS_API
    GATEWAY --> GEO_API
    GATEWAY -->|"0 Fn Invocations"| STATIC_DOCS

    GEO_API <--> SPATIAL
    ALERTS_API <--> LRU
    GEO_API <--> LRU
    LRU <-->|"Read-Only Token"| DB
```

## API Access, CORS & Caching

- **Interactive docs:** Scalar API Reference at **`/docs`** and OpenAPI 3.0.3 spec at **`/openapi.json`**.
- **Authentication:** None required — public read-only API (`GET`, `OPTIONS`).
- **CORS:** Wildcard enabled (`Access-Control-Allow-Origin: *`), safe to call directly from browsers and mobile apps.
- **Cache headers:**
  - `/v1/*` and `/openapi.json`: `Cache-Control: public, max-age=0, s-maxage=600, stale-while-revalidate=60`
  - `/v1/places/{p_code}/geometry`: `Cache-Control: public, max-age=86400` (static boundaries)
  - `/static/*`: `Cache-Control: public, max-age=0, s-maxage=86400, stale-while-revalidate=86400` + `X-Content-Type-Options: nosniff` (CDN-served, no function invocation)
  - `/health`: `Cache-Control: no-store`
- **Strict query parameters:** undocumented parameter names are rejected with `400` rather than silently ignored, so typos are visible and arbitrary names cannot create unbounded CDN cache keys. The platform-reserved `path` parameter injected by the Vercel rewrite is ignored.
- **Conditional requests (`ETag` / `304`):** Pass the previous `ETag` header in `If-None-Match` to receive an empty `304 Not Modified` when data has not changed. Supported on `/v1/alerts`, `/v1/alerts/{id}`, `/v1/alerts/all`, `/v1/alerts/geojson`, `/v1/documents`, `/v1/summary`, `/v1/situation-report`, `/v1/status`, and `/v1/places/{p_code}/geometry`.

## API Endpoints

Most alert and document endpoints support `?lang=en|si|ta` for localized `hazard_label`, `severity_label`, and `headline_summary`.

| Method & Path | Description |
|---|---|
| `GET /` & `GET /map` | Tailwind CSS v4 overview dashboard and interactive Leaflet alert map |
| `GET /docs` & `GET /openapi.json` | Interactive Scalar API Reference UI and OpenAPI 3.0.3 JSON specification |
| `GET /health` | Service liveness, total alerts, active alerts, and audit rejection count (`Cache-Control: no-store`) |
| `GET /v1/alerts` | Filter active or historical alerts (`hazard`, `severity`, `source_system`, `bulletin_type`, `admin_level`, `district`, `province`, `p_code`, `since`, `verification_status`, `limit`, `offset`, `include_expired`, `include_sitrep`, `include_unverified`, `include_geo`, `lang`) with `ETag` support |
| `GET /v1/alerts/{id}` | Retrieve `{ alert, meta }` for a single active, verified, non-superseded alert ID (`include_geo`, `lang`) with `ETag` support; hidden/inactive rows return `404` |
| `GET /v1/alerts/all` | List all active `severity=high` warnings (`include_geo`, `include_sitrep`, `include_unverified`, `lang`) with `ETag` support |
| `GET /v1/alerts/point` | Point-in-polygon lookup by `lat` & `lon` across Sri Lanka land DS Divisions, River Basins, and coastal/offshore Marine Zones (`include_sitrep`, `include_unverified`, `lang`) |
| `GET /v1/alerts/place` | Fuzzy lookup by District, DS Division, River Basin (`Kala Oya`, `Deduru Oya` / `Daduru Oya`, `Kelani Ganga`), Gauging Station/Reservoir (`Kala Wewa`, `Moragaswewa`), or Marine Zone `name` (`include_sitrep`, `include_unverified`, `lang`) |
| `GET /v1/alerts/province` | Query active warnings by Province `name` including overlapping river basins (`include_geo`, `include_sitrep`, `include_unverified`, `lang`) |
| `GET /v1/alerts/geojson` | RFC 7946 GeoJSON `FeatureCollection` of matching alert polygons + root `meta` (`hazard`, `severity`, `source_system`, `bulletin_type`, `admin_level`, `include_expired`, `include_sitrep`, `include_unverified`, `lang`) with `ETag` support |
| `GET /v1/alerts/cap` | Unofficial OASIS CAP 1.2 XML `<alert>` document (`<status>Draft</status>`) with `<category>` (`Met` for weather/flood, `Geo` for landslide/tsunami/earthquake), localized `<language>`/`event`/headline (`lang`), `<urgency>` (`Immediate` for high severity, else `Expected`), `<certainty>` (`Observed` for SitReps and recorded GSMB earthquake tremors, `Likely` for forecasts/warnings), `<parameter>` metadata (`alert_kind`, `bulletin_type`, `hazard`, `admin_level`, `native_level`, `verification_status`, per-alert metrics), and WGS84 `<polygon>` areas in CAP `latitude,longitude` order (`hazard`, `severity`, `source_system`, `bulletin_type`, `admin_level`, `include_expired`, `include_sitrep`, `include_unverified`, `lang`) |
| `GET /v1/documents` | List active or historical ingested PDF bulletins with per-document alert counts (`source_system`, `bulletin_type`, `include_expired`, `include_superseded`, `limit`, `lang`) with `ETag` support |
| `GET /v1/summary` | National impact totals (`affected_families`, `affected_persons`, `deaths`, `injured`, `missing`, `houses_fully_damaged`, `houses_partially_damaged`, `safety_centers`), separate `sitrep_totals` (`sitrep`) and `drought_sitrep_totals` (`drought_sitrep`), alert counts by hazard/source/district (`total_alerts`, `by_hazard`, `by_source`, `by_district`, `active_documents`), (`include_sitrep`, `include_unverified`, `lang`) with `ETag` support |
| `GET /v1/situation-report` | Dedicated cumulative **DMC Situation Report** endpoint returning national cumulative `totals` (including `safe_families` / `safe_persons`) and per-district `districts` impact breakdown (`bulletin_type` = `sitrep` (default) or `drought_sitrep`, `district`, `province`, `include_expired`, `lang`) with `ETag` support |
| `GET /v1/places/search` | Fuzzy autocomplete for Sri Lankan Provinces, Districts, DS Divisions, River Basins, and Marine Zones (`q`, `level`, `limit`) |
| `GET /v1/places/{p_code}/geometry` | GeoJSON `Feature` boundary (`application/geo+json`) for a place `p_code` with `ETag` and 24-hour caching |
| `GET /v1/status` | Per-feed scraper status, active DB backend (`turso` / `sqlite`), active documents, recent audit rejections, active unverified alerts, and failed PDF retry state (`lang`) with `ETag` support |
| `GET /v1/events` | Recent alert lifecycle transitions (`new`, `escalated`, `deescalated`, `cleared`) ordered newest-first (`limit`) |

## Error Codes & Response Format

All error responses return JSON in a uniform envelope:

```json
{ "detail": "Human-readable error reason" }
```

| Status | Meaning | Typical Causes |
|---|---|---|
| `200` | **OK** | Successful JSON, GeoJSON (`application/geo+json` on geometry), or CAP XML (`application/xml`) response |
| `304` | **Not Modified** | `If-None-Match` matched the current `ETag` — reuse your cached payload |
| `400` | **Bad Request** | Invalid enum (`hazard`, `severity`, `source_system`, `bulletin_type`, `admin_level`, `lang`, `verification_status`), unknown `p_code` filter on `/v1/alerts`, out-of-range `limit` (`1–500`) / `offset` (`0–5000`), invalid `since` ISO timestamp, `name` outside 2–100 chars, missing or oversized `q`, non-numeric or out-of-bounds `lat`/`lon` (outside `lat 2.0–16.0, lon 70.0–92.0`), unrecognized `district`/`province` filter on `/v1/alerts`, or an undocumented query parameter |
| `404` | **Not Found** | Unknown `/v1/*` path, unknown alert `id` or place `p_code`, place/province/district name with no match (`/v1/alerts/place`, `/v1/alerts/province`, `/v1/situation-report`), or a coordinate outside all Sri Lanka land DS Divisions and marine zones |
| `429` | **Too Many Requests** | Per-IP rate limit exceeded (default 300 requests/minute); back off and honor `RateLimit` headers |
| `503` | **Service Unavailable** | Spatial boundary index is not yet initialized (`/v1/alerts/point` only) |
| `500` | **Internal Server Error** | Unexpected server or database error |

## Data Model & Domain Semantics

- **Live Early Warnings vs. Cumulative Situation Reports (`alert_kind` & `include_sitrep`):** Every alert includes `alert_kind` (`"early_warning"` | `"situation_report"`) — in JSON/GeoJSON, CAP XML `<parameter>alert_kind</parameter>`, and `/map` — so callers never mistake cumulative damage reports for live emergency warnings:
  - `alert_kind: "early_warning"` — Time-bound forecasts, warnings, or advisories (`nbro_landslide`, `meteo_advisory`, `meteo_tsunami` covering tsunami advisories and GSMB earthquake/tremor bulletins, `irrigation_flood`, `irrigation_hydrology`).
  - `alert_kind: "situation_report"` — Cumulative **DMC Situation Report** (`dmc_sitrep`) district-level impact summaries (affected families/persons, casualties, damaged houses, safety centers) since an event commenced. DMC SitRep tables summarize by **district** and do not list individual DS divisions.
  - **`include_sitrep` parameter:** Defaults to `true` across `/v1/alerts*`, `/v1/summary`, and the `/map` dashboard so web and API defaults match. Uncheck **SitRep** on `/map` or pass **`include_sitrep=false`** to exclude regular and drought cumulative SitRep entries and receive strictly live early warnings.
  - **`has_live_warning` vs. `has_situation_report`:** On `/v1/alerts/point`, `/v1/alerts/place`, and `/v1/alerts/province`, `has_live_warning` is `true` only when a live early warning is active, `has_situation_report` indicates cumulative SitRep coverage, and `has_active_warning` is `true` if either is present. Use **`has_live_warning`** or **`?include_sitrep=false`** for emergency warning banners/notifications.
  - **Dedicated SitRep endpoint (`GET /v1/situation-report`):** Returns the active DMC Situation Report PDF metadata, national cumulative `totals` (including `safe_families` and `safe_persons`), and the per-district `districts` breakdown (`ds_divisions_count`, `commenced_at`, `remarks`, `metrics`). Regular `sitrep` (default) and `drought_sitrep` are independent cumulative families selected via `bulletin_type` and are never summed together; `/v1/summary` reports them separately in `sitrep_totals` and `drought_sitrep_totals` and excludes `drought_sitrep` impact metrics from `totals` and `by_district`.
- **Binary `severity` vs. 3-tier `native_level`:** `severity` is normalized to two coarse levels (`high` | `low`) for simple filtering and priority sorting. When rendering 3-tier **Red / Amber / Yellow** badges or flood stages, read `native_level` (e.g. `Level 3 (Red)`, `Level 2 (Amber)`, `Level 1 (Yellow)`, `Colour – Red`, `Colour – Amber`, `Major Flood`, `Minor Flood`, `Alert`, `Normal`, or GSMB magnitude tiers `M 5.2 (Red · Depth 12 km)`, `M 4.3 (Amber · Depth 10 km)`, `M 2.7 (Depth 10 km)`). For GSMB `earthquake_bulletin` entries, `M >= 5.0` maps to `severity: "high"` (Red), while `4.0–4.9` (Amber) and `< 4.0` (Yellow) map to `severity: "low"`.
- **River basins & gauging stations:** `AlertItem.river_basin` is populated on both basin-level alerts (`admin_level: "river_basin"`) and DS-division river flood warnings or gauging-station water-level alerts. Querying `/v1/alerts/place?name=Kala+Oya` (or `Deduru Oya` / `Daduru Oya`) returns basin-level alerts plus all active downstream DS-division flood warnings and gauging-station water-level readings for that basin and its sub-basins. Common gauging stations and reservoirs (e.g. `Kala Wewa`, `Moragaswewa`, `Manampitiya`) resolve directly to their host DS Division.
- **`bulletin_type` values:** `sitrep`, `drought_sitrep`, `landslide_ew`, `general_forecast`, `heavy_rain_advisory`, `thunderstorm_advisory`, `marine_advisory`, `water_level_report`, `river_flood_warning`, `river_flood_withdrawal`, `tsunami_advisory`, `earthquake_bulletin`, `advisory` (or `general` for legacy records).
- **Timestamps & expiry:** Every `issued_at`, `expires_at`, and `created_at` field uses ISO-8601 in **Sri Lanka Standard Time (`Asia/Colombo`, `+05:30`)**. Expired alerts and inactive documents are excluded by default; pass `include_expired=true` where supported to include expired bulletins, or `include_superseded=true` on `/v1/documents` to include superseded documents. When a source PDF omits an explicit expiry time, default active TTLs apply (`48h` standard warnings, `12h` hydrology water-level reports, `6h` GSMB `earthquake_bulletin` alerts).
- **Snippet verification:** Extracted alerts are checked against the source PDF text. Only `verification_status: "verified"` rows are returned by default; pass `include_unverified=true` to include unverified rows, or filter explicitly with `verification_status=unverified_snippet` on `/v1/alerts`.
- **Feed health (`meta.data_status`):** Major responses include `meta.data_status` (`live`, `degraded`, or `seeded_or_local`) and per-source `last_checked_at`, `last_success_at`, and `has_error`. `has_error: true` means the last sync attempt failed — error details stay server-side and are never exposed in the public API. If `data_status === "degraded"`, one or more upstream government portals recently failed to sync.
- **Localization (`lang=en|si|ta`):** Localizes `hazard_label`, `severity_label`, and `headline_summary` (falling back to English when a localized headline is unavailable). Canonical fields (`place`, `district`, `province`, `reason`, `native_level`) stay in English.

## Usage Patterns

### 1. Check active alerts for a GPS coordinate

```bash
curl "http://localhost:3000/v1/alerts/point?lat=6.9271&lon=79.8612&lang=si"
```

Inspect `has_live_warning` vs. `has_situation_report` and `resolved_location` (returns DS Division + overlapping `river_basins` on land, or `admin_level: "marine_zone"` with `covering_zones` offshore), then display `alerts` (already ordered by severity and granularity).

### 2. Separate live early warnings from cumulative DMC Situation Reports

```bash
# Strictly live early warnings (exclude regular and drought cumulative DMC SitRep entries):
curl "http://localhost:3000/v1/alerts/place?name=Anuradhapura&include_sitrep=false"

# Dedicated cumulative DMC Situation Report district totals & safety center occupancy:
curl "http://localhost:3000/v1/situation-report?district=Anuradhapura"

# Drought-specific cumulative DMC Situation Report family:
curl "http://localhost:3000/v1/situation-report?bulletin_type=drought_sitrep&district=Anuradhapura"
```

### 3. Poll efficiently with `ETag` and `/v1/events`

```bash
# Save the ETag header from the previous response and revalidate:
curl -i -H 'If-None-Match: W/"a1b2c3d4e5f60718"' "http://localhost:3000/v1/alerts?severity=high"

# Or read incremental alert transitions (new / escalated / deescalated / cleared):
curl "http://localhost:3000/v1/events?limit=50"
```

### 4. Render a live hazard map (Leaflet / Mapbox / QGIS)

```bash
curl "http://localhost:3000/v1/alerts/geojson?lang=en&include_sitrep=false"
```

Feed the GeoJSON `FeatureCollection` directly into your map layer, style polygons using `feature.properties.severity`, `feature.properties.native_level`, and `feature.properties.alert_kind`, and link popups to `feature.properties.source_url`.

### 5. Consume OASIS CAP 1.2 XML

```bash
# Live high-severity warnings in Sinhala:
curl "http://localhost:3000/v1/alerts/cap?severity=high&include_sitrep=false&lang=si"

# Drought-specific cumulative DMC Situation Report family:
curl "http://localhost:3000/v1/alerts/cap?source_system=dmc_sitrep&bulletin_type=drought_sitrep"
```

Returns `application/xml` conforming to `urn:oasis:names:tc:emergency:cap:1.2` with `<status>Draft</status>` and one `<info>` block per matching alert (live early warnings ordered before cumulative SitReps). Each block includes:

- `<language>` from `lang` (`en` / `si` / `ta`) with localized `event` and `headline` labels.
- CAP metadata defaults: `<category>` is `Met` for weather/flood alerts and `Geo` for landslide, tsunami, and earthquake alerts; `<urgency>` is `Immediate` for high-severity alerts and `Expected` otherwise; `<certainty>` is `Observed` for cumulative SitRep entries and recorded `earthquake_bulletin` tremors, and `Likely` for other live early warnings.
- `<parameter>` metadata: `alert_id`, `source_system`, `alert_kind` (`early_warning` | `situation_report`), `bulletin_type` (including `sitrep` / `drought_sitrep` / `earthquake_bulletin`), `hazard`, `admin_level`, optional `native_level`, `verification_status`, per-alert metrics, and `unofficial_extraction=true`.
- `<area>` with `<areaDesc>` plus WGS84 `<polygon>` shapes in CAP `latitude,longitude` order when boundary geometry is available.

Supports the same filters as `/v1/alerts/geojson`; pass `include_sitrep=false` for strictly live early warnings, or `bulletin_type=sitrep` / `bulletin_type=drought_sitrep` to isolate one cumulative DMC report family.

---

## Architecture

1. `src/scraper.ts` & `src/cli-scrape.ts` poll six official DMC report feeds (`dmc_sitrep`, `meteo_advisory`, `nbro_landslide`, `irrigation_hydrology`, `meteo_tsunami`, `irrigation_flood`).
2. `src/pdf.ts` extracts text and structured column-aligned tables (`[STRUCTURED TABLES]`) from downloaded PDFs using `pdfjs-dist`.
3. `src/extractor.ts` runs zero-cost deterministic parsers first (`src/waterlevel.ts` for hydrology water-level tables, GSMB earthquake/tremor bulletins, no-tsunami bulletins, flood withdrawals, and sub-basin flood notices), then falls back to the multi-provider LLM extraction chain (**Google Gemini → Groq → OpenRouter**, with scanned-PDF Gemini fallback), followed by `src/sitrep.ts` reconciliation and `src/places.ts` boundary matching against Provinces, Districts, DS Divisions, River Basins, and Marine Zones.
4. `src/store.ts` persists live operational tables (`documents`, `alerts`, `audit_rejected`, `system_status`, `alert_events`, `seen_urls`, `failed_urls`) in **Turso (`@libsql/client`)** when `TURSO_DATABASE_URL` is set—or falls back to local SQLite (`data/disaster.sqlite`, or `/tmp/disaster.sqlite` in Vercel, seeded from `data/disaster-data.json` when empty) for offline dev, tests, and serverless fallback. Static Sri Lanka boundary polygons (**414 places, ~2.5 MB**) live in `data/places.json` and stay in RAM so geospatial lookups are instant and never consume Turso row reads or bandwidth.
5. `src/app.ts`, `server.ts`, and `api/index.ts` serve the JSON REST API, GeoJSON layers, OASIS CAP 1.2 XML feed, Scalar API Reference (`/docs` & `/openapi.json`), and the Tailwind CSS v4 + Leaflet dashboard (`/` overview and `/map` live map in `frontend/`).

## Quick Start

Requires **Node.js 22+**.

```bash
npm ci
npm run dev
# Overview dashboard:   http://localhost:3000/
# Live alert map:       http://localhost:3000/map
# Interactive API docs: http://localhost:3000/docs
```

Production build (compiles Tailwind CSS v4 + TypeScript) & run:

```bash
npm run build
npm start
```

Tests, CSS build, typecheck & supply-chain/header parity verification:

```bash
npm run security:check
npm run lint
npm test
npm run build:css
```

### Dependency pinning & updates

- Dependencies are exact-pinned (no `^`/`~`), and `npm run security:check` enforces that for both `dependencies`/`devDependencies` and `overrides`.
- `.npmrc` sets `save-exact=true`, `package-lock=true`, `ignore-scripts=true` (no third-party install scripts), and `min-release-age=3` (3-day cooldown, so brand-new releases can't be pulled in by accident).
- Always install with `npm ci` — it installs exactly what `package-lock.json` pins and never resolves newer versions. Avoid `npm update`.
- Update deliberately: `npm install --save-exact <pkg>@<version>` (or edit `package.json` by hand), review the `package-lock.json` diff, then run `npm audit && npm test`, and commit both files together.
- If a security fix is newer than the 3-day cooldown, bypass it explicitly for that command: `npm install --save-exact --min-release-age=0 <pkg>@<version>`.
- Dependabot only refreshes the SHA pins for GitHub Actions; scheduled npm version PRs are disabled so upgrades stay manual.

### API tests with Bruno

The [`bruno/`](bruno/) collection covers every endpoint (Health, Alerts, Places, Documents, Summary & Events, Diagnostics).
Open it with the [Bruno app](https://www.usebruno.com/), or run it headless via the pinned Bruno CLI
(`npx @usebruno/cli@4.4.0`; the first run downloads it):

```bash
npm run api:test        # full collection against http://localhost:3000 (start `npm run dev` first)
npm run api:test:smoke  # Health tag only — good first check
npm run api:test:prod   # full collection against the Vercel production deployment
```

Pick the target with `--env Local` (default) or `--env Production`; both are defined in
`bruno/Sri Lanka Disaster & Weather Alerts API/environments/`. Add more targets there (e.g. staging) and
pass `--env <name>`. Requests are read-only GETs, so runs are safe against production.

> Note: Bruno CLI 4.4.0 does not serialize `params:` blocks when running a collection (upstream issue), so
> sample values for required query parameters live in the request URL. The `params:` entries are kept for
> the Bruno app and documentation. Requests include runtime assertions (health, alert routes, summary,
> situation reports, documents, places, and diagnostics); add more under `runtime.assertions`.

## Turso Database Setup & Migration

1. Create a free Turso database (choose the region closest to your Vercel deployment, e.g. `aws-ap-south-1` Mumbai or `aws-ap-southeast-1` Singapore) and generate an auth token.
2. Add `TURSO_DATABASE_URL` (`libsql://...`) and `TURSO_AUTH_TOKEN` to `.env`, your GitHub repository secrets, and your Vercel environment variables.
3. Run the one-time migration command to copy existing bulletins, alerts, and URL history from `data/disaster-data.json` into Turso:

```bash
npm run db:migrate-to-turso
```

Static boundary polygons remain in `data/places.json` (bundled with the app) and are not uploaded to Turso.

## Configuration

Copy `.env.example` to `.env` and set the values you need. **Never commit `.env` or hardcode API keys.**

For live PDF extraction with full failover, set your provider keys (`GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`) and Turso credentials (`TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`). Without Turso or LLM keys, the API, dashboard, and deterministic parsers still boot cleanly against local SQLite.

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP server port |
| `TURSO_DATABASE_URL` | unset | Remote Turso libSQL URL (`libsql://...` or `https://...`). When unset, falls back to local `DISASTER_DB_PATH` |
| `TURSO_AUTH_TOKEN` | unset | Turso database authentication token (use a read-only token on public read deployments) |
| `LLM_PROVIDER` | `auto` | `auto` runs **Google Gemini → Groq → OpenRouter** (skipping unconfigured keys); or set `gemini` / `groq` / `openrouter` to prioritize one provider first with automatic failover |
| `GEMINI_API_KEY` | – | Google Gemini API key (also accepts `GOOGLE_AI_API_KEY`, `GOOGLE_API_KEY`, or `GEMINI_FREE_KEY`) |
| `GEMINI_MODEL` | `gemini-3.1-flash-lite` | Primary Gemini model (automatically falls back to `gemini-2.5-flash-lite` on quota/overload; also handles scanned PDFs) |
| `GEMINI_REQUEST_TIMEOUT_MS` | `75000` (`25000` on Vercel) | Per-request timeout for Gemini API calls in milliseconds |
| `LLM_REQUEST_TIMEOUT_MS` | `90000` (`25000` on Vercel) | Per-request timeout for Groq and OpenRouter HTTP API calls in milliseconds |
| `GROQ_API_KEY` | – | Groq API key (`openai/gpt-oss-120b` → `openai/gpt-oss-20b` → `qwen/qwen3-32b`; auto-skipped for prompts > 20k chars when another provider is configured) |
| `OPENROUTER_API_KEY` | – | OpenRouter API key |
| `OPENROUTER_MODEL` | `openrouter/free` | OpenRouter model alias (`google/gemma-4-31b-it:free` → `google/gemma-4-26b-a4b-it:free` → `openrouter/free` → dynamic `:free`) |
| `DISASTER_PLACES_PATH` | `data/places.json` | Static Sri Lanka boundary polygons loaded into RAM (Provinces, Districts, DS Divisions, River Basins, Marine Zones) |
| `DISASTER_DB_PATH` | `data/disaster.sqlite` | Local SQLite fallback database file path (used when `TURSO_DATABASE_URL` is unset) |
| `DISASTER_DATA_PATH` | `data/disaster-data.json` | Legacy JSON seed path used by `db:migrate-to-turso` and optional local offline fallback |
| `DATA_RETENTION_DAYS` | `30` | Retention window in days for pruning old superseded documents, alerts, events, and extraction cache |
| `DMC_INSECURE_TLS` | unset | Set to `1` only if you must bypass TLS verification for `dmc.gov.lk` |
| `SCRAPE_INTERVAL_MINUTES` | `20` (if any LLM key set, else `0`) | Background DMC poll cadence in `server.ts` (`0` disables background polling) |
| `RATE_LIMIT_MAX` | `300` | Per-IP requests allowed per minute (`express-rate-limit`) |
| `TRUST_PROXY` | `false` (`1` on Vercel) | Express `trust proxy` setting for resolving client IP behind reverse proxies |
| `PUBLIC_BASE_URL` | unset | Canonical public origin emitted in `/openapi.json` `servers` (defaults to relative `/` when unset) |
| `CAP_SENDER` | `unofficial@weather-api.local` | OASIS CAP 1.2 `<sender>` identifier emitted by `/v1/alerts/cap` |

## Scraper & Database Commands

```bash
# One-time migration from data/disaster-data.json into Turso (live tables only)
npm run db:migrate-to-turso

# Dry run: list feeds, discovered PDFs, and inferred bulletin types (no DB writes or LLM calls)
npm run scrape:check

# Run one poll cycle now (downloads & ingests new PDFs into Turso or local SQLite)
npm run scrape

# Poll a single feed only (e.g. dmc_sitrep, nbro_landslide, meteo_advisory, irrigation_hydrology, irrigation_flood, meteo_tsunami)
npx tsx src/cli-scrape.ts --source nbro_landslide

# Continuous poller (every 20 minutes)
npx tsx src/cli-scrape.ts --loop
```

Check feed health, active database backend (`turso` or `sqlite`), and recent audit rejections at any time:

```bash
curl http://localhost:3000/v1/status
```

## Persistence & GitHub Workflows

- `data/places.json` holds the static 414 Sri Lanka boundary polygons (Provinces, Districts, DS Divisions, River Basins, Marine Zones) and is loaded into RAM at startup—never written by bots and never stored in Turso.
- Live operational tables (`documents`, `alerts`, `audit_rejected`, `system_status`, `alert_events`, `seen_urls`, `failed_urls`) are stored in **Turso** (`TURSO_DATABASE_URL` + `TURSO_AUTH_TOKEN`). In remote mode, `DisasterStore` uses a short 30-second in-memory read cache (invalidated immediately on writes) combined with Vercel CDN `s-maxage=600` caching to minimize Turso row reads and bandwidth.
- `data/disaster.sqlite` (`-wal`, `-shm`) and `data/cache/` are local-only runtime artifacts ignored by `.gitignore`. When `TURSO_DATABASE_URL` is unset on Vercel, `api/index.ts` uses an ephemeral per-instance SQLite database at `/tmp/disaster.sqlite` (unless `DISASTER_DB_PATH` is set) seeded from `data/disaster-data.json` if present; configure Turso for durable production data.
- `.github/workflows/ci.yml` runs `npm run security:check`, `npm ci --no-audit --no-fund --ignore-scripts`, `npm run lint`, `npm run build`, and `npm test` on Node.js 22 for every push and pull request.
- `.github/workflows/scrape-and-sync.yml` runs `./node_modules/.bin/tsx src/cli-scrape.ts` via `workflow_dispatch` (triggered every 30 minutes by an external cron / Cloudflare Worker) writing directly to Turso using `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, `GEMINI_API_KEY` (or `GOOGLE_AI_API_KEY`), `GROQ_API_KEY`, and `OPENROUTER_API_KEY`—with **zero Git bot commits** and **zero unnecessary Vercel rebuilds**.
- `Dockerfile` and `docker-compose.yml` package the Node.js 22 API (`port 3000`) and `--loop` scraper. **Docker is a work-in-progress; see ROADMAP.md "Later: self-hosting on Docker" for gaps, acceptance criteria, and why it is not yet production-ready.**

## Vercel Deployment

The repository includes `api/index.ts`, `vercel.json`, and `.vercelignore` for serverless Node.js 22 deployment on Vercel:

- `vercel.json` sets `"framework": null`, installs with `npm ci --no-audit --no-fund --ignore-scripts`, runs `npm run security:check && npm run lint && npm run build && npm test && node scripts/stage-vercel.mjs`, which publishes `public_vercel/`: only runtime static assets (`styles.css`, `landing.js`, `map.js`, `images/`) are copied into `public_vercel/static` (matching Express's `STATIC_ASSET_PATH_RE` allowlist), while `index.html` and `map.html` are published at the output root so `/`, `/map`, `/favicon.ico` and `/static/*` are served straight from the CDN with **zero function invocations**. `maxDuration: 60` is set for `api/index.ts`, which bundles `data/places.json` and `frontend/**`; `rewrites` map only `/v1/*`, `/health`, `/openapi.json`, `/docs` and `/api/*` to the function, so no request for a static asset ever starts a serverless instance.
- `headers` in `vercel.json` re-apply the page CSP / `Referrer-Policy` / `X-Content-Type-Options` / `X-Frame-Options` / `Permissions-Policy` / `COOP` headers to the static `/` and `/map` responses, and give that HTML `s-maxage=3600` (a deploy purges the edge cache). The same file adds `nosniff` and a 24-hour edge TTL to `/static/*` and `/favicon.ico`; `npm run security:check` fails if the page CSP, static-asset headers, or `public_vercel/static` hygiene drifts.
- Add `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` in Vercel Project Settings → Environment Variables so every serverless instance reads live alerts directly from Turso without redeploying.
- Set Vercel Project Settings **Node.js Version** to `22.x` (declared in `package.json` `engines`) and **Framework Preset** to `Other`. The Vercel deployment is read-only and only needs `TURSO_DATABASE_URL` and a read-only `TURSO_AUTH_TOKEN`. Without Turso, `api/index.ts` still boots on ephemeral `/tmp/disaster.sqlite` seeded from `data/disaster-data.json` (state is per-instance and not durable).

## Security

See [`SECURITY.md`](SECURITY.md) for supported versions, security architecture, and private vulnerability reporting instructions.

## Roadmap

See [`ROADMAP.md`](ROADMAP.md) for planned work and the self-hosting (Docker) track.
