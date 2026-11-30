import fs from "node:fs";
import path from "node:path";
import { checkFeeds, pollOnce } from "./scraper.js";
import { DisasterStore } from "./store.js";

if (fs.existsSync(".env") && typeof process.loadEnvFile === "function") {
  try {
    process.loadEnvFile(".env");
  } catch {
    // Ignore optional .env parse failures
  }
}

const DB_FILE = process.env.DISASTER_DB_PATH
  ? path.resolve(process.env.DISASTER_DB_PATH)
  : path.resolve(process.cwd(), "data", "disaster.sqlite");
const LEGACY_SEED_FILE = process.env.DISASTER_DATA_PATH
  ? path.resolve(process.env.DISASTER_DATA_PATH)
  : path.resolve(process.cwd(), "data", "disaster-data.json");

const CACHE_DIR = path.resolve(process.cwd(), "data", "cache");

async function runLoop(store: DisasterStore, intervalMinutes = 20): Promise<void> {
  console.info(`[scraper] Starting gentle DMC poller (interval: ${intervalMinutes} min)...`);
  while (true) {
    const startedAt = Date.now();
    try {
      const results = await pollOnce(store, { cacheDir: CACHE_DIR });
      console.info("[scraper] Poll complete:", JSON.stringify(results));
    } catch (err) {
      console.error("[scraper] Unexpected scheduler error:", err);
    }
    const elapsedMs = Date.now() - startedAt;
    const waitMs = Math.max(0, intervalMinutes * 60_000 - elapsedMs);
    console.info(`[scraper] Sleeping ${(waitMs / 60_000).toFixed(1)} min until next check...`);
    await new Promise((r) => setTimeout(r, waitMs));
  }
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const store = DisasterStore.fromFile(DB_FILE, LEGACY_SEED_FILE);

  if (args.has("--check")) {
    const summary = await checkFeeds(store);
    for (const [source, info] of Object.entries(summary)) {
      if (info.error) {
        console.log(`[${source}] ERROR ${info.error}`);
      } else {
        console.log(`[${source}] ${info.found} PDF(s) found, ${info.new.length} new`);
        for (const entry of info.new) {
          console.log(
            `  NEW ${entry.published_at} ${entry.title} (${entry.bulletin_type || "auto"}) ${entry.url}`
          );
        }
      }
    }
    return;
  }

  if (args.has("--loop")) {
    await runLoop(store, 20);
    return;
  }

  const results = await pollOnce(store, { cacheDir: CACHE_DIR });
  if (args.has("--export-seed")) {
    store.exportSeedFile(LEGACY_SEED_FILE);
    console.info(`[scraper] Exported updated snapshot to ${LEGACY_SEED_FILE}`);
  }
  console.log(JSON.stringify(results, null, 2));
}

main().catch((err) => {
  console.error("[scraper] Fatal error:", err);
  process.exit(1);
});
