import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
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
      fs.existsSync(path.join(dir, "data", "places.json")) ||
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

const placesPath = process.env.DISASTER_PLACES_PATH
  ? path.resolve(process.env.DISASTER_PLACES_PATH)
  : path.join(rootDir, "data", "places.json");

const legacySeedPath = process.env.DISASTER_DATA_PATH
  ? path.resolve(process.env.DISASTER_DATA_PATH)
  : path.join(rootDir, "data", "disaster-data.json");

const dbPath = process.env.DISASTER_DB_PATH
  ? path.resolve(process.env.DISASTER_DB_PATH)
  : isVercel
    ? path.join(os.tmpdir(), "disaster.sqlite")
    : path.join(rootDir, "data", "disaster.sqlite");

const frontendDir = path.join(rootDir, "frontend");

let appPromise: Promise<ReturnType<typeof createApp>> | null = null;

function getApp() {
  if (!appPromise) {
    appPromise = (async () => {
      const store = await DisasterStore.connect({
        dbFilePath: dbPath,
        placesPath,
        legacyJsonSeedPath: legacySeedPath,
      });
      return createApp(store, { frontendDir });
    })().catch((err) => {
      appPromise = null;
      throw err;
    });
  }
  return appPromise;
}

const entryApp = express();
entryApp.disable("x-powered-by");
entryApp.use((req, res, next) => {
  getApp()
    .then((app) => app(req, res, next))
    .catch((err) => {
      // Store bootstrap failures happen outside createApp(), so the inner
      // error handler never sees them. Never let Express' default handler
      // return an HTML/stack trace page from the public entry point.
      console.error("[api] Failed to initialize application:", err);
      if (res.headersSent) return next(err);
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
      return res.status(500).json({ detail: "Service unavailable." });
    });
});

export default entryApp;
