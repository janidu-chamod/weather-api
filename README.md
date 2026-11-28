# Sri Lanka Disaster & Weather Alerts API

FastAPI service + Leaflet dashboard for Sri Lanka DMC / NBRO / Meteo Department bulletins.

The pipeline is:

1. `backend/scraper.py` polls three DMC report pages every 6 hours (GitHub Actions) or every 20 minutes (`--loop`).
2. New PDFs are downloaded and parsed by `backend/extractor.py` (PyMuPDF text + table extraction, then an LLM normalises it to JSON).
3. Alerts are written to `backend/disaster.db` (committed to git) with place names resolved against province / district / DS-division boundaries.
4. `backend/main.py` serves the JSON API and the dashboard from `frontend/`.

The committed database means a fresh checkout works without API keys or GeoJSON files.

## Quick start

Requires Python 3.12+.

```bash
python -m venv backend/.venv
source backend/.venv/bin/activate
pip install -r backend/requirements-dev.txt
uvicorn main:app --app-dir backend --reload
# open http://127.0.0.1:8000/
```

Tests:

```bash
pytest -q
```

## Configuration

Copy `.env.example` to `.env` and fill in what you need. All values are environment variables — **never put API keys in `backend/extractor.py`**.

| Variable | Default | Purpose |
|---|---|---|
| `LLM_PROVIDER` | `auto` | `auto` tries OpenRouter first, then Gemini; or force `openrouter` / `gemini` |
| `OPENROUTER_API_KEY` | – | Required for OpenRouter extraction |
| `OPENROUTER_MODEL` | `openrouter/free` | Free OpenRouter model |
| `GEMINI_API_KEY` | – | Required for Gemini extraction and scanned-PDF vision fallback |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | Free Gemini model |
| `ALERT_WEBHOOK_URL` | – | Optional POST webhook when alerts appear/change/clear |
| `DMC_INSECURE_TLS` | unset | Set to `1` only if you must bypass DMC certificate verification |
| `DISASTER_DB_PATH` | `backend/disaster.db` | Override the SQLite path (used by some scripts) |

Both default models are on free tiers. With no keys, you can still run the API against the committed DB and ingest pre-extracted JSON via `backend/ingest_report.py`.

## Scraper / ingestion commands

```bash
# Dry run: show feeds, new PDFs and inferred bulletin types. No DB writes, no LLM calls.
python backend/scraper.py --check

# One poll now (downloads + ingests new PDFs)
python backend/scraper.py

# Continuous poller (every 20 minutes)
python backend/scraper.py --loop

# Ingest a pre-extracted report JSON without calling an LLM.
# Fixture PDFs are git-ignored; place the matching PDF locally first.
python backend/ingest_report.py \
  backend/fixtures/landslide_2026-11-26.pdf \
  backend/fixtures/landslide_2026-11-26.report.json \
  --source-system nbro_landslide
```

`system_status` records `last_error` for each degraded feed. Check it with:

```bash
curl http://127.0.0.1:8000/v1/status
```

## Docker

```bash
docker compose up --build api
# API + dashboard: http://localhost:8000

# One-off dry run
docker compose run --rm scraper python backend/scraper.py --check

# Continuous scraper (shares ./backend/disaster.db with the API)
docker compose up scraper
```

`.dockerignore` keeps `.venv`, git metadata, tests and large data files out of the image.

## Vercel

The existing `vercel.json` deploys `api/index.py` (the FastAPI app). Vercel installs dependencies from `[project].dependencies` in `pyproject.toml` and includes `backend/disaster.db` and `frontend/**` alongside the Python sources.

- The API is read-only on Vercel; the scheduled GitHub Actions workflow is the only writer of `backend/disaster.db`.
- Set `LLM_PROVIDER`, `OPENROUTER_API_KEY` and `GEMINI_API_KEY` as Vercel environment variables only if you run ingestion there (normally you do not).
- Keep `pyproject.toml` in sync with what `main.py` imports when changing API dependencies.

## Re-seeding places from GeoJSON

`backend/data/*.geojson` are ~96 MB and are intentionally git-ignored. A fresh clone still works because `backend/disaster.db` is committed. To rebuild the `places` table:

1. Download the OCHA COD-AB Sri Lanka GeoJSON bundle from <https://data.humdata.org/dataset/cod-ab-lka>.
2. Extract and rename the files to:
   - `backend/data/lka_admbnda_adm1.geojson` (provinces)
   - `backend/data/lka_admbnda_adm2.geojson` (districts)
   - `backend/data/lka_admbnda_adm3.geojson` (DS divisions)
3. Run `python backend/seed_places.py`.

The files must keep COD-AB property names such as `admin1Pcode` / `admin1Name_en` (or the uppercase `ADM1_*` variants) — see `load_layer()` in `backend/seed_places.py`.

## Main endpoints

- `/health`
- `/v1/alerts`, `/v1/alerts/all`, `/v1/alerts/point`, `/v1/alerts/place`, `/v1/alerts/province`
- `/v1/alerts/geojson`, `/v1/alerts/cap`
- `/v1/summary`, `/v1/events`, `/v1/status`
- `/v1/places/search`, `/v1/places/{p_code}/geometry`

Interactive OpenAPI docs are at `/docs`.

## Dependency notes

`backend/requirements.txt` (scraper + extractor) is pinned to the versions used locally. `backend/requirements-dev.txt` adds pytest, and `pyproject.toml` declares the Vercel API runtime dependencies. When upgrading, update these files together and re-run `pytest -q` plus `python backend/scraper.py --check`.
