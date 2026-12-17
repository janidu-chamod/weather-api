import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const FRONTEND_DIR = path.join(ROOT, "frontend");
const OUT_DIR = path.join(ROOT, "public_vercel");
const STATIC_OUT_DIR = path.join(OUT_DIR, "static");

const RUNTIME_ASSETS = ["styles.css", "landing.js", "map.js"];

fs.rmSync(OUT_DIR, { recursive: true, force: true });
fs.mkdirSync(STATIC_OUT_DIR, { recursive: true });

fs.cpSync(path.join(FRONTEND_DIR, "images"), path.join(STATIC_OUT_DIR, "images"), {
  recursive: true,
});

for (const file of RUNTIME_ASSETS) {
  fs.copyFileSync(path.join(FRONTEND_DIR, file), path.join(STATIC_OUT_DIR, file));
}

fs.copyFileSync(path.join(FRONTEND_DIR, "index.html"), path.join(OUT_DIR, "index.html"));
fs.copyFileSync(path.join(FRONTEND_DIR, "map.html"), path.join(OUT_DIR, "map.html"));
