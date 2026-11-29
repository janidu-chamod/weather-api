import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "./src/app.js";
import { getGeminiApiKey, getOpenrouterApiKey } from "./src/extractor.js";
import { pollOnce } from "./src/scraper.js";
import { DisasterStore } from "./src/store.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DB_FILE = process.env.DISASTER_DB_PATH
  ? path.resolve(process.env.DISASTER_DB_PATH)
  : path.join(__dirname, "data", "disaster.sqlite");
const LEGACY_SEED_FILE = process.env.DISASTER_DATA_PATH
  ? path.resolve(process.env.DISASTER_DATA_PATH)
  : path.join(__dirname, "data", "disaster-data.json");
const FRONTEND_DIR = path.join(__dirname, "frontend");
const CACHE_DIR = path.join(__dirname, "data", "cache");

const PORT = Number(process.env.PORT) || 3000;
const HOST = "0.0.0.0";

const store = DisasterStore.fromFile(DB_FILE, LEGACY_SEED_FILE);
const app = createApp(store, { frontendDir: FRONTEND_DIR, cacheDir: CACHE_DIR });

app.listen(PORT, HOST, () => {
  console.log(`Sri Lanka Disaster & Weather Alerts API listening on http://${HOST}:${PORT}`);
  console.log(
    `Loaded ${store.allPlaces.length} places (${store.dsDivisions.length} DS divisions), ` +
      `${store.documents.length} documents, ${store.alerts.length} alerts.`
  );
});

const hasLlmKey = Boolean(getOpenrouterApiKey() || getGeminiApiKey());
const rawInterval = process.env.SCRAPE_INTERVAL_MINUTES;
const scrapeIntervalMin =
  rawInterval !== undefined && rawInterval.trim() !== ""
    ? Number(rawInterval)
    : hasLlmKey
      ? 20
      : 0;

if (hasLlmKey && Number.isFinite(scrapeIntervalMin) && scrapeIntervalMin > 0) {
  console.info(
    `[scheduler] LLM key detected; running initial DMC poll and scheduling every ${scrapeIntervalMin} min.`
  );
  let polling = false;
  const runPoll = () => {
    if (polling) return;
    polling = true;
    pollOnce(store, { cacheDir: CACHE_DIR, maxNewPerFeed: 3 })
      .then((results) => {
        console.info(
          "[scheduler] DMC poll finished:",
          JSON.stringify(
            results.map((r) => ({
              source: r.source_system,
              status: r.status,
              ingested: r.ingested,
              skipped: r.skipped,
            }))
          )
        );
      })
      .catch((err) => {
        console.warn("[scheduler] Background poll deferred:", err instanceof Error ? err.message : err);
      })
      .finally(() => {
        polling = false;
      });
  };

  setTimeout(runPoll, 2000).unref();
  setInterval(runPoll, scrapeIntervalMin * 60_000).unref();
}
