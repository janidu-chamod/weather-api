# Sri Lanka Disaster & Weather Alerts API

Node.js 22+, TypeScript, Express 5, and `node:sqlite` service + Tailwind CSS v4 / Leaflet dashboard for official Sri Lanka DMC, NBRO, Department of Meteorology, and Irrigation Department bulletins.

## Architecture

1. `src/scraper.ts` & `src/cli-scrape.ts` poll six official DMC report feeds (`dmc_sitrep`, `meteo_advisory`, `nbro_landslide`, `irrigation_hydrology`, `meteo_tsunami`, `irrigation_flood`).
2. `src/pdf.ts` extracts text and structured column-aligned tables (`[STRUCTURED TABLES]`) from downloaded PDFs using `pdfjs-dist`.
3. `src/extractor.ts` runs zero-cost deterministic parsers first (`src/waterlevel.ts` for hydrology water-level tables, no-tsunami bulletins, flood withdrawals, and sub-basin flood notices), then falls back to the multi-provider LLM extraction chain (**Google Gemini → Groq → OpenRouter**, with scanned-PDF Gemini fallback), followed by `src/sitrep.ts` reconciliation and `src/places.ts` boundary matching against Provinces, Districts, DS Divisions, River Basins, and Marine Zones.
4. `src/store.ts` persists `places`, `documents`, `alerts`, `audit_rejected`, `system_status`, `alert_events`, `seen_urls`, and `failed_urls` in SQLite (`node:sqlite`, WAL mode) at `data/disaster.sqlite`. On first startup, it automatically migrates `data/disaster-data.json` into SQLite so a fresh checkout works immediately.
5. `src/app.ts` and `server.ts` serve the JSON REST API, GeoJSON layers, OASIS CAP 1.2 XML feed, Scalar API Reference (`/docs` & `/openapi.json`), and the Tailwind CSS v4 + Leaflet dashboard (`/` overview and `/map` live map in `frontend/`).

## Quick Start

Requires **Node.js 22+** (built-in `node:sqlite`).

```bash
npm install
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

Tests, CSS build & typecheck:

```bash
npm test
npm run lint
npm run build:css
```

## Configuration

Copy `.env.example` to `.env` and set the values you need. **Never commit `.env` or hardcode API keys.**

For live PDF extraction with full failover, you only need the three provider keys: `GEMINI_API_KEY`, `GROQ_API_KEY`, and `OPENROUTER_API_KEY`. Without any LLM key, the API, dashboard, and deterministic parsers still boot cleanly against the seeded database.

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP server port |
| `LLM_PROVIDER` | `auto` | `auto` runs **Google Gemini → Groq → OpenRouter** (skipping unconfigured keys); or set `gemini` / `groq` / `openrouter` to prioritize one provider first with automatic failover |
| `GEMINI_API_KEY` | – | Google Gemini API key (also accepts `GOOGLE_AI_API_KEY`, `GOOGLE_API_KEY`, or `GEMINI_FREE_KEY`) |
| `GEMINI_MODEL` | `gemini-3.1-flash-lite` | Primary Gemini model (automatically falls back to `gemini-2.5-flash-lite` on quota/overload; also handles scanned PDFs) |
| `GEMINI_REQUEST_TIMEOUT_MS` | `75000` (`25000` on Vercel) | Per-request timeout for Gemini API calls in milliseconds |
| `GROQ_API_KEY` | – | Groq API key (`openai/gpt-oss-120b` → `openai/gpt-oss-20b` → `qwen/qwen3-32b`; auto-skipped for prompts > 20k chars when another provider is configured) |
| `OPENROUTER_API_KEY` | – | OpenRouter API key |
| `OPENROUTER_MODEL` | `openrouter/free` | OpenRouter model alias (`google/gemma-4-31b-it:free` → `google/gemma-4-26b-a4b-it:free` → `openrouter/free` → dynamic `:free`) |
| `DISASTER_DB_PATH` | `data/disaster.sqlite` | SQLite database file path |
| `DISASTER_DATA_PATH` | `data/disaster-data.json` | Initial seed + Sri Lanka boundary dataset migrated into SQLite on first boot |
| `DATA_RETENTION_DAYS` | `30` | Retention window in days for pruning old superseded documents, alerts, events, and extraction cache |
| `INGEST_API_TOKEN` | unset | Bearer token protecting `POST /v1/ingest/*` (returns `503` if unset) |
| `ALERT_WEBHOOK_URL` | – | Optional HTTP/HTTPS POST webhook notified on `new` and `escalated` high-severity alert transitions (SSRF-protected) |
| `CAP_SENDER` | `unofficial@weather-api.local` | Sender identifier embedded in `/v1/alerts/cap` OASIS CAP 1.2 XML |
| `DMC_INSECURE_TLS` | unset | Set to `1` only if you must bypass TLS verification for `dmc.gov.lk` |
| `SCRAPE_INTERVAL_MINUTES` | `20` (if any LLM key set, else `0`) | Background DMC poll cadence in `server.ts` (`0` disables background polling) |

## Scraper Commands

```bash
# Dry run: list feeds, discovered PDFs, and inferred bulletin types (no DB writes or LLM calls)
npm run scrape:check

# Run one poll cycle now (downloads & ingests new PDFs into data/disaster.sqlite)
npm run scrape

# Poll a single feed only (e.g. dmc_sitrep, nbro_landslide, meteo_advisory, irrigation_hydrology, irrigation_flood, meteo_tsunami)
npx tsx src/cli-scrape.ts --source nbro_landslide

# Poll and export updated snapshot back to data/disaster-data.json
npx tsx src/cli-scrape.ts --export-seed

# Continuous poller (every 20 minutes)
npx tsx src/cli-scrape.ts --loop
```

Check feed health, configured LLM providers, and recent audit rejections at any time:

```bash
curl http://localhost:3000/v1/status
```

## API Endpoints

Interactive OpenAPI 3.0.3 documentation powered by **Scalar** is available at **`/docs`** (and raw spec at **`/openapi.json`**). Most alert and document endpoints support `?lang=en|si|ta` for localized hazard/severity labels and bulletin summaries.

| Method & Path | Description |
|---|---|
| `GET /` & `GET /map` | Tailwind CSS v4 overview dashboard and interactive Leaflet alert map |
| `GET /docs` & `GET /openapi.json` | Interactive Scalar API Reference UI and OpenAPI 3.0.3 JSON specification |
| `GET /health` | Service status, total alerts, active alerts, and audit rejection count |
| `GET /v1/alerts` | Filter active or historical alerts (`hazard`, `severity`, `source_system`, `bulletin_type`, `admin_level`, `district`, `province`, `p_code`, `since`, `verification_status`, `limit`, `offset`, `include_expired`, `include_unverified`, `include_geo`, `lang`) |
| `GET /v1/alerts/{id}` | Retrieve a single alert record by numeric ID (`include_geo`, `lang`) |
| `GET /v1/alerts/all` | List all active high-severity warnings (`include_geo`, `include_unverified`, `lang`) |
| `GET /v1/alerts/point` | Query active warnings by `lat` & `lon` inside Sri Lanka land or maritime boundaries (`include_unverified`, `lang`) |
| `GET /v1/alerts/place` | Query active warnings by District, DS Division, River Basin, or Marine Zone `name` (`include_unverified`, `lang`) |
| `GET /v1/alerts/province` | Query active warnings by Province `name` (`include_geo`, `include_unverified`, `lang`) |
| `GET /v1/alerts/geojson` | GeoJSON `FeatureCollection` of matching alerts (`hazard`, `severity`, `source_system`, `bulletin_type`, `admin_level`, `include_expired`, `include_unverified`, `lang`) |
| `GET /v1/alerts/cap` | OASIS CAP 1.2 XML feed of active alerts (`hazard`, `severity`, `source_system`, `include_unverified`) |
| `GET /v1/documents` | List active or historical ingested PDF bulletins with per-document alert counts (`source_system`, `bulletin_type`, `include_expired`, `include_superseded`, `limit`, `lang`) |
| `GET /v1/summary` | Aggregate national KPIs (`affected_families`, `affected_persons`, `deaths`, `injured`, `missing`, `houses_fully_damaged`, `houses_partially_damaged`, `safety_centers`), hazard/source counts, and district breakdown (`include_unverified`, `lang`) |
| `GET /v1/places/search` | Fuzzy search Sri Lankan Provinces, Districts, DS Divisions, River Basins, and Marine Zones (`q`, `level`, `limit`) |
| `GET /v1/places/{p_code}/geometry` | GeoJSON boundary polygon for a place `p_code` with `ETag` caching |
| `GET /v1/status` | Per-feed scraper status, configured LLM providers (`gemini`, `groq`, `openrouter`), active documents, and recent audit rejections (`lang`) |
| `GET /v1/events` | Recent alert state transitions (`limit`) |
| `POST /v1/ingest/poll` | Trigger a live DMC/NBRO/Meteo/Irrigation poll cycle (`source_system`, `max_new_per_feed`; requires `Authorization: Bearer <INGEST_API_TOKEN>`) |
| `POST /v1/ingest/report` | Ingest a pre-extracted structured report JSON without calling an LLM (requires `Authorization: Bearer <INGEST_API_TOKEN>`) |

## Persistence & GitHub Workflows

- `data/disaster-data.json` is tracked in git as the compact administrative boundary + seed snapshot (`places` polygons + active records, `seen_urls`, and `failed_urls`).
- `data/disaster.sqlite` (`-wal`, `-shm`) and `data/cache/` are runtime artifacts ignored by `.gitignore` and auto-created from `data/disaster-data.json` on first run.
- `.github/workflows/ci.yml` runs `npm ci --no-audit --no-fund`, `npm run lint`, `npm run build`, and `npm test` on Node.js 22 for every push and pull request.
- `.github/workflows/scrape-and-sync.yml` runs `npx tsx src/cli-scrape.ts --export-seed` via `workflow_dispatch` (triggered every 30 minutes by an external cron / Cloudflare Worker) using repository secrets `GEMINI_API_KEY` (or `GOOGLE_AI_API_KEY`), `GROQ_API_KEY`, and `OPENROUTER_API_KEY`, committing updates to `data/disaster-data.json` only when new bulletins or seen URLs are recorded.
- `Dockerfile` and `docker-compose.yml` package the Node.js 22 API (`port 3000`) and `--loop` scraper with `./data` mounted to `/app/data`.

## Vercel Deployment

The repository includes `api/index.ts`, `vercel.json`, and `.vercelignore` for serverless Node.js 22 deployment on Vercel:

- `vercel.json` sets `"framework": null`, runs `npm run build` (Tailwind CSS + TypeScript) and copies `frontend/` to `public_vercel/static`, sets `maxDuration: 60` for `api/index.ts`, bundles `data/disaster-data.json` and `frontend/**`, and rewrites all routes (`/(.*)`) to `/api`.
- Because Vercel's deployment filesystem is read-only, `api/index.ts` hydrates SQLite into `/tmp/disaster.sqlite` from `data/disaster-data.json` on cold start; scheduled updates come from `.github/workflows/scrape-and-sync.yml` committing refreshed snapshots to `data/disaster-data.json`.
- Set Vercel Project Settings **Node.js Version** to `22.x` (declared in `package.json` `engines`) and **Framework Preset** to `Other`; optionally add `INGEST_API_TOKEN`, `GEMINI_API_KEY`, `GROQ_API_KEY`, or `OPENROUTER_API_KEY` if you invoke `POST /v1/ingest/*` directly.
