import fs from "node:fs";
import path from "node:path";
import { checkFeeds, pollOnce } from "./scraper.js";
import { DisasterStore } from "./store.js";
import { SourceSystemSchema, type SourceSystem } from "./types.js";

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

async function runLoop(
  store: DisasterStore,
  intervalMinutes = 20,
  sources?: SourceSystem[]
): Promise<void> {
  console.info(`[scraper] Starting gentle DMC poller (interval: ${intervalMinutes} min)...`);
  while (true) {
    const startedAt = Date.now();
    const retentionDays = Number(process.env.DATA_RETENTION_DAYS) || 30;
    try {
      const results = await pollOnce(store, { cacheDir: CACHE_DIR, sources });
      await store.withWriteLock(() => {
        store.pruneOldData(retentionDays);
      });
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

function parseSourceArgs(argv: string[]): SourceSystem[] | undefined {
  const rawSources: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--source" && argv[i + 1]) {
      rawSources.push(...argv[i + 1].split(","));
      i += 1;
    } else if (token.startsWith("--source=")) {
      rawSources.push(...token.slice("--source=".length).split(","));
    }
  }
  const cleaned = rawSources.map((s) => s.trim()).filter(Boolean);
  if (!cleaned.length) return undefined;
  const validated: SourceSystem[] = [];
  for (const s of cleaned) {
    const parsed = SourceSystemSchema.safeParse(s);
    if (!parsed.success) {
      throw new Error(
        `Invalid --source '${s}'. Expected one of: ${SourceSystemSchema.options.join(", ")}`
      );
    }
    if (!validated.includes(parsed.data)) {
      validated.push(parsed.data);
    }
  }
  return validated;
}

async function main() {
  const argv = process.argv.slice(2);
  const args = new Set(argv);
  const sources = parseSourceArgs(argv);
  const store = DisasterStore.fromFile(DB_FILE, LEGACY_SEED_FILE);
  const cleanup = () => {
    try {
      store.persistAtomic();
      store.close();
    } catch {
      // Ignore already-closed errors
    }
  };
  process.once("SIGTERM", () => {
    cleanup();
    process.exit(0);
  });
  process.once("SIGINT", () => {
    cleanup();
    process.exit(0);
  });

  try {
    if (args.has("--check")) {
      const summary = await checkFeeds(store, { sources });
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
      await runLoop(store, 20, sources);
      return;
    }

    const retentionDays = Number(process.env.DATA_RETENTION_DAYS) || 30;
    const prevDocs = store.getDocumentCount();
    const prevAlerts = store.getAlertCount();
    const prevSeen = store.seenUrls.length;
    const failedFingerprint = () =>
      JSON.stringify(
        store.failedUrls.map((f) => ({
          url: f.url,
          attempts: f.attempts,
          next_retry_at: f.next_retry_at,
        }))
      );
    const prevFailed = failedFingerprint();
    const statusFingerprint = () =>
      JSON.stringify(
        store.systemStatus
          .map((s) => ({
            source_system: s.source_system,
            status: s.status,
            last_error: s.last_error ?? null,
          }))
          .sort((a, b) => a.source_system.localeCompare(b.source_system))
      );
    const prevStatus = statusFingerprint();
    const results = await pollOnce(store, { cacheDir: CACHE_DIR, sources });
    const pruned = await store.withWriteLock(() => store.pruneOldData(retentionDays));
    if (args.has("--export-seed")) {
      const hasDataChanges =
        args.has("--force-export") ||
        !fs.existsSync(LEGACY_SEED_FILE) ||
        results.some((r) => r.ingested > 0) ||
        pruned.documentsDeleted > 0 ||
        pruned.eventsDeleted > 0 ||
        pruned.failedUrlsDeleted > 0 ||
        store.getDocumentCount() !== prevDocs ||
        store.getAlertCount() !== prevAlerts ||
        store.seenUrls.length !== prevSeen ||
        failedFingerprint() !== prevFailed ||
        statusFingerprint() !== prevStatus;
      if (hasDataChanges) {
        store.exportSeedFile(LEGACY_SEED_FILE);
        console.info(`[scraper] Exported updated snapshot to ${LEGACY_SEED_FILE}`);
      } else {
        console.info("[scraper] No new bulletins, seen URLs, or status changes; skipped seed export.");
      }
    }
    console.log(JSON.stringify(results, null, 2));
  } finally {
    cleanup();
  }
}

main().catch((err) => {
  console.error("[scraper] Fatal error:", err);
  process.exit(1);
});
