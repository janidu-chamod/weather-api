import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "../src/app.js";
import { DisasterStore } from "../src/store.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function resolveProjectRoot(): string {
  const candidates = [
    process.cwd(),
    path.resolve(__dirname, ".."),
    path.resolve(__dirname, "../.."),
  ];
  for (const dir of candidates) {
    if (
      fs.existsSync(path.join(dir, "data", "disaster-data.json")) ||
      fs.existsSync(path.join(dir, "frontend", "index.html"))
    ) {
      return dir;
    }
  }
  return process.cwd();
}

const rootDir = resolveProjectRoot();
const isVercel = Boolean(process.env.VERCEL);

const legacySeedPath = process.env.DISASTER_DATA_PATH
  ? path.resolve(process.env.DISASTER_DATA_PATH)
  : path.join(rootDir, "data", "disaster-data.json");

const dbPath = process.env.DISASTER_DB_PATH
  ? path.resolve(process.env.DISASTER_DB_PATH)
  : isVercel
    ? path.join(os.tmpdir(), "disaster.sqlite")
    : path.join(rootDir, "data", "disaster.sqlite");

const cacheDir = isVercel
  ? path.join(os.tmpdir(), "weather-api-cache")
  : path.join(rootDir, "data", "cache");

const frontendDir = path.join(rootDir, "frontend");

const store = DisasterStore.fromFile(dbPath, legacySeedPath);
const app = createApp(store, { frontendDir, cacheDir });

export default app;
