# Sri Lanka Disaster & Weather Alerts API

Node.js, TypeScript, Express, and `node:sqlite` service + Leaflet dashboard for official Sri Lanka DMC, NBRO, and Department of Meteorology bulletins.

## Architecture

1. `src/scraper.ts` & `src/cli-scrape.ts` poll six official DMC report feeds (`dmc_sitrep`, `meteo_advisory`, `nbro_landslide`, `irrigation_hydrology`, `meteo_tsunami`, `irrigation_flood`).
2. `src/pdf.ts` extracts text and structured column-aligned tables (`[STRUCTURED TABLES]`) from downloaded PDFs using `pdfjs-dist`.
3. `src/extractor.ts` parses hydrology river water-level tables deterministically (`src/waterlevel.ts`, filtering out `Normal` stations), normalizes remaining warnings into structured JSON (Gemini or OpenRouter, with scanned-PDF fallback), and runs `src/sitrep.ts` column reconciliation plus `src/places.ts` boundary matching against Provinces, Districts, and DS Divisions.
4. `src/store.ts` persists `places`, `documents`, `alerts`, `audit_rejected`, `system_status`, and `alert_events` in SQLite (`node:sqlite`, WAL mode) at `data/disaster.sqlite`. On first startup, it automatically migrates `data/disaster-data.json` into SQLite so a fresh checkout works immediately.
5. `src/app.ts` and `server.ts` serve the JSON REST API, GeoJSON, OASIS CAP 1.2 XML feed, Swagger UI (`/docs`), and dashboard (`frontend/`).

## Quick Start

Requires **Node.js 22+** (built-in `node:sqlite`).

```bash
npm install
npm run dev
# Dashboard: http://localhost:3000/
# Interactive API docs: http://localhost:3000/docs
```

Production build & run:

```bash
npm run build
npm start
```

Tests & typecheck:

```bash
npm test
npm run lint
```

## Configuration

Copy `.env.example` to `.env` and set the values you need. **Never commit `.env` or hardcode API keys.**

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP server port |
| `LLM_PROVIDER` | `auto` | `auto` tries OpenRouter first, then Gemini; or set `gemini` / `openrouter` |
| `GOOGLE_AI_API_KEY` | – | Gemini API key (also accepts `GEMINI_API_KEY`, `GOOGLE_API_KEY`, or `GEMINI_FREE_KEY`) |
| `GEMINI_MODEL` | `gemini-3.1-flash-lite` | Gemini model used for text/structured PDF extraction |
| `OPENROUTER_API_KEY` | – | OpenRouter API key |
| `OPENROUTER_MODEL` | `openrouter/free` | OpenRouter model alias |
| `DISASTER_DB_PATH` | `data/disaster.sqlite` | SQLite database file path |
| `DISASTER_DATA_PATH` | `data/disaster-data.json` | Initial seed + Sri Lanka boundary dataset migrated into SQLite on first boot |
| `INGEST_API_TOKEN` | unset | Bearer token protecting `POST /v1/ingest/*` (returns `503` if unset) |
| `ALERT_WEBHOOK_URL` | – | Optional HTTP POST webhook notified on alert state transitions (`new`, `escalated`, `deescalated`, `cleared`) |
| `DMC_INSECURE_TLS` | unset | Set to `1` only if you must bypass TLS verification for `dmc.gov.lk` |
| `SCRAPE_INTERVAL_MINUTES` | `20` (if LLM key set, else `0`) | Background DMC poll cadence in `server.ts` (`0` disables background polling) |

Without any LLM key, the API and dashboard still boot cleanly against the seeded database.

## Scraper Commands

```bash
# Dry run: list feeds, discovered PDFs, and inferred bulletin types (no DB writes or LLM calls)
npm run scrape:check

# Run one poll cycle now (downloads & ingests new PDFs into data/disaster.sqlite)
npm run scrape

# Continuous poller (every 20 minutes)
npx tsx src/cli-scrape.ts --loop
```

Check feed health and recent audit rejections at any time:

```bash
curl http://localhost:3000/v1/status
```

## API Endpoints

Interactive OpenAPI 3.0.3 documentation is available at **`/docs`** (and raw spec at **`/openapi.json`**). Most alert endpoints support `?lang=en|si|ta` for localized hazard/severity labels and bulletin summaries.

| Method & Path | Description |
|---|---|
| `GET /health` | Service status, total alerts, active alerts, and audit rejection count |
| `GET /v1/alerts` | Filter active or historical alerts (`hazard`, `severity`, `source_system`, `bulletin_type`, `admin_level`, `verification_status`, `include_expired`, `include_geo`, `lang`) |
| `GET /v1/alerts/all` | List all active high-severity warnings (`include_geo`, `lang`) |
| `GET /v1/alerts/point` | Query active warnings by `lat` & `lon` inside Sri Lanka (`lang`) |
| `GET /v1/alerts/place` | Query active warnings by District or DS Division `name` (`lang`) |
| `GET /v1/alerts/province` | Query active warnings by Province `name` (`include_geo`, `lang`) |
| `GET /v1/alerts/geojson` | GeoJSON `FeatureCollection` of matching alerts (`hazard`, `severity`, `source_system`, `include_expired`, `lang`) |
| `GET /v1/alerts/cap` | OASIS CAP 1.2 XML feed of active alerts (`severity`) |
| `GET /v1/summary` | Aggregate national KPIs (`affected_families`, `affected_persons`, `deaths`, `injured`, `missing`, `houses_fully_damaged`, `houses_partially_damaged`, `safety_centers`), hazard/source counts, and district breakdown |
| `GET /v1/places/search` | Fuzzy search Sri Lankan Provinces, Districts, and DS Divisions (`q`, `level`, `limit`) |
| `GET /v1/places/{p_code}/geometry` | GeoJSON boundary polygon for a place `p_code` with `ETag` caching |
| `GET /v1/status` | Per-feed scraper status, configured LLM providers, active documents, and recent audit rejections |
| `GET /v1/events` | Recent alert state transitions (`limit`) |
| `POST /v1/ingest/poll` | Trigger a live DMC/NBRO/Meteo poll cycle (requires `Authorization: Bearer <INGEST_API_TOKEN>`) |
| `POST /v1/ingest/report` | Ingest a pre-extracted structured report JSON without calling an LLM (requires `Authorization: Bearer <INGEST_API_TOKEN>`) |

## Persistence & GitHub Workflows

- `data/disaster-data.json` is tracked in git as the compact administrative boundary + seed snapshot (`places` polygons + initial records).
- `data/disaster.sqlite` (`-wal`, `-shm`) and `data/cache/` are runtime artifacts ignored by `.gitignore` and auto-created from `data/disaster-data.json` on first run.
- `.github/workflows/ci.yml` runs `npm install`, `npm run lint`, `npm run build`, and `npm test` on Node.js 22 for every push and pull request.
- `.github/workflows/scrape-and-sync.yml` runs `npx tsx src/cli-scrape.ts --export-seed` every 30 minutes (using repository secrets `GOOGLE_AI_API_KEY`, `GEMINI_API_KEY`, or `OPENROUTER_API_KEY`) and commits updates to `data/disaster-data.json` only when new bulletins or seen URLs are recorded.
- `Dockerfile` and `docker-compose.yml` package the Node.js 22 API (`port 3000`) and `--loop` scraper with `./data` mounted to `/app/data`.

## Vercel Deployment

The repository includes `api/index.ts`, `vercel.json`, and `.vercelignore` for serverless Node.js 22 deployment on Vercel:

- `vercel.json` sets `"framework": null` (overriding any legacy FastAPI preset), bundles `data/disaster-data.json` and `frontend/**` with `api/index.ts`, serves `/static/*` from `public_vercel/static`, and rewrites all routes (`/`, `/docs`, `/openapi.json`, `/health`, `/v1/*`) to the Express app.
- Because Vercel's deployment filesystem is read-only, `api/index.ts` hydrates SQLite into `/tmp/disaster.sqlite` from `data/disaster-data.json` on cold start; scheduled updates come from `.github/workflows/scrape-and-sync.yml` committing refreshed snapshots to `data/disaster-data.json`.
- Set Vercel Project Settings **Node.js Version** to `22.x` (already declared in `package.json` `engines`) and **Framework Preset** to `Other` if upgrading from the legacy Python project; optionally add `INGEST_API_TOKEN`, `GOOGLE_AI_API_KEY`, or `OPENROUTER_API_KEY` if you invoke `POST /v1/ingest/*` directly.
