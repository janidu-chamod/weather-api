import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "./src/app.js";
import { getGeminiApiKey, getGroqApiKey, getOpenrouterApiKey } from "./src/extractor.js";
import { pollOnce } from "./src/scraper.js";
import { DisasterStore } from "./src/store.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

if (fs.existsSync(".env") && typeof process.loadEnvFile === "function") {
  try {
    process.loadEnvFile(".env");
  } catch {
    // Ignore optional .env parse failures
  }
}

function resolveProjectRoot(): string {
  const candidates = [
    __dirname,
    path.resolve(__dirname, ".."),
    process.cwd(),
    path.resolve(__dirname, "../.."),
  ];
  for (const dir of candidates) {
    if (
      fs.existsSync(path.join(dir, "data", "places.json")) ||
      fs.existsSync(path.join(dir, "data", "disaster-data.json")) ||
      fs.existsSync(path.join(dir, "frontend", "index.html"))
    ) {
      return dir;
    }
  }
  return process.cwd();
}

const ROOT_DIR = resolveProjectRoot();

const DB_FILE = process.env.DISASTER_DB_PATH
  ? path.resolve(process.env.DISASTER_DB_PATH)
  : path.join(ROOT_DIR, "data", "disaster.sqlite");
const PLACES_FILE = process.env.DISASTER_PLACES_PATH
  ? path.resolve(process.env.DISASTER_PLACES_PATH)
  : path.join(ROOT_DIR, "data", "places.json");
const LEGACY_SEED_FILE = process.env.DISASTER_DATA_PATH
  ? path.resolve(process.env.DISASTER_DATA_PATH)
  : path.join(ROOT_DIR, "data", "disaster-data.json");
const FRONTEND_DIR = path.join(ROOT_DIR, "frontend");
const CACHE_DIR = path.join(ROOT_DIR, "data", "cache");

const PORT = Number(process.env.PORT) || 3000;
const HOST = "0.0.0.0";

async function startServer() {
  const pollLock = { inFlight: false };
  const store = await DisasterStore.connect({
    dbFilePath: DB_FILE,
    placesPath: PLACES_FILE,
    legacyJsonSeedPath: LEGACY_SEED_FILE,
  });
  const allowPreviewFrame = /^https:\/\/ais-(?:dev|pre)-[a-z0-9.-]+\.run\.app\/?$/i.test(
    (process.env.APP_URL || "").trim()
  );
  const app = createApp(store, { frontendDir: FRONTEND_DIR, allowPreviewFrame });

  const [docCount, alertCount] = await Promise.all([
    store.getDocumentCount(),
    store.getAlertCount(),
  ]);

  const server = app.listen(PORT, HOST, () => {
    console.log(
      `Sri Lanka Disaster & Weather Alerts API listening on http://${HOST}:${PORT} (${store.dbBackend})`
    );
    console.log(
      `Loaded ${store.allPlaces.length} places (${store.dsDivisions.length} DS divisions), ` +
        `${docCount} documents, ${alertCount} alerts.`
    );
  });

  const hasLlmKey = Boolean(getGeminiApiKey() || getGroqApiKey() || getOpenrouterApiKey());
  const rawInterval = process.env.SCRAPE_INTERVAL_MINUTES;
  const scrapeIntervalMin =
    rawInterval !== undefined && rawInterval.trim() !== ""
      ? Number(rawInterval)
      : hasLlmKey
        ? 20
        : 0;

  let initTimer: ReturnType<typeof setTimeout> | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;

  if (hasLlmKey && Number.isFinite(scrapeIntervalMin) && scrapeIntervalMin > 0) {
    console.info(
      `[scheduler] LLM key detected; running initial DMC poll and scheduling every ${scrapeIntervalMin} min.`
    );
    const retentionDays = Number(process.env.DATA_RETENTION_DAYS) || 30;
    const runPoll = () => {
      if (pollLock.inFlight) return;
      pollLock.inFlight = true;
      pollOnce(store, { cacheDir: CACHE_DIR, maxNewPerFeed: 3 })
        .then(async (results) => {
          await store.withWriteLock(async () => {
            await store.pruneOldData(retentionDays);
          });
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
          console.warn(
            "[scheduler] Background poll deferred:",
            err instanceof Error ? err.message : err
          );
        })
        .finally(() => {
          pollLock.inFlight = false;
        });
    };

    initTimer = setTimeout(runPoll, 2000);
    initTimer.unref();
    pollTimer = setInterval(runPoll, scrapeIntervalMin * 60_000);
    pollTimer.unref();
  }

  let shuttingDown = false;
  function shutdown(signal: string): void {
    if (shuttingDown) return;
    shuttingDown = true;
    console.info(`[server] Received ${signal}, shutting down cleanly...`);
    if (initTimer) clearTimeout(initTimer);
    if (pollTimer) clearInterval(pollTimer);
    const forceExit = setTimeout(() => {
      try {
        store.close();
      } catch {
        // Ignore close errors during forced exit
      }
      process.exit(1);
    }, 5000);
    forceExit.unref();
    server.close(() => {
      void store
        .persistAtomic()
        .catch((err) => {
          console.warn("[server] Error checkpointing store:", err);
        })
        .finally(() => {
          try {
            store.close();
          } catch (err) {
            console.warn("[server] Error closing store:", err);
          }
          clearTimeout(forceExit);
          process.exit(0);
        });
    });
  }

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

startServer().catch((err) => {
  console.error("[server] Fatal startup error:", err);
  process.exit(1);
});
