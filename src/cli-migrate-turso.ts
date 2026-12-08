import fs from "node:fs";
import path from "node:path";
import { DisasterStore, getTursoConfig } from "./store.js";
import type { SeedDataset } from "./types.js";

if (fs.existsSync(".env") && typeof process.loadEnvFile === "function") {
  try {
    process.loadEnvFile(".env");
  } catch {
    // Ignore optional .env parse failures
  }
}

function getArgValue(argv: string[], flag: string): string | null {
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === flag && argv[i + 1]) {
      return argv[i + 1];
    }
    if (token.startsWith(`${flag}=`)) {
      return token.slice(flag.length + 1);
    }
  }
  return null;
}

async function main() {
  const argv = process.argv.slice(2);
  const fromPath = path.resolve(
    getArgValue(argv, "--from") ||
      process.env.DISASTER_DATA_PATH ||
      path.join(process.cwd(), "data", "disaster-data.json")
  );
  const placesOutPath = path.resolve(
    getArgValue(argv, "--places-out") || path.join(process.cwd(), "data", "places.json")
  );
  const explicitTarget = getArgValue(argv, "--target");
  const { url: tursoUrl, authToken } = getTursoConfig();

  const targetUrl = explicitTarget || tursoUrl;
  if (!targetUrl) {
    throw new Error(
      "TURSO_DATABASE_URL is not set. Add TURSO_DATABASE_URL and TURSO_AUTH_TOKEN to .env (or pass --target for a local file test)."
    );
  }
  if (!fs.existsSync(fromPath)) {
    throw new Error(`Source snapshot not found at ${fromPath}`);
  }

  console.info(`[migrate] Reading snapshot from ${fromPath}...`);
  const parsed = JSON.parse(fs.readFileSync(fromPath, "utf-8")) as SeedDataset;

  if (parsed.places?.length && !fs.existsSync(placesOutPath)) {
    fs.mkdirSync(path.dirname(placesOutPath), { recursive: true });
    fs.writeFileSync(placesOutPath, JSON.stringify(parsed.places), "utf-8");
    console.info(`[migrate] Wrote ${parsed.places.length} static places to ${placesOutPath}`);
  }

  console.info(`[migrate] Connecting to target database...`);
  const store = await DisasterStore.create(null, {
    url: targetUrl,
    authToken,
    places: parsed.places || [],
    readCacheTtlMs: 0,
  });

  try {
    const [beforeDocs, beforeAlerts] = await Promise.all([
      store.getDocumentCount(),
      store.getAlertCount(),
    ]);
    console.info(
      `[migrate] Target (${store.dbBackend}) before import: ${beforeDocs} documents, ${beforeAlerts} alerts.`
    );

    const summary = await store.importSeedDataset(parsed);
    const [afterDocs, afterAlerts, afterEvents] = await Promise.all([
      store.getDocumentCount(),
      store.getAlertCount(),
      store.getAlertEvents().then((rows) => rows.length),
    ]);

    console.info("[migrate] Batched upload finished:", JSON.stringify(summary));
    console.info(
      `[migrate] Target (${store.dbBackend}) now has ${afterDocs} documents, ${afterAlerts} alerts, ${afterEvents} alert events.`
    );
    console.info(
      "[migrate] Static places stay local in data/places.json (not stored in Turso to save bandwidth and row reads)."
    );
  } finally {
    await store.persistAtomic();
    store.close();
  }
}

main().catch((err) => {
  console.error("[migrate] Failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
