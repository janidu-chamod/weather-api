import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

// api/index.ts wraps createApp() in its own express() instance to lazy-init the
// store, so the inner `app.disable("x-powered-by")` never applied to production
// responses. Boot the real Vercel entry point with an empty temp database and
// assert the wrapper does not leak the framework header either.
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "weather-api-entry-"));
process.env.DISASTER_DB_PATH = path.join(tmpDir, "entry.sqlite");
process.env.DISASTER_PLACES_PATH = path.join(tmpDir, "places.json");
process.env.DISASTER_DATA_PATH = path.join(tmpDir, "seed.json");
fs.writeFileSync(process.env.DISASTER_PLACES_PATH, "[]");
fs.writeFileSync(process.env.DISASTER_DATA_PATH, "[]");

test("Vercel entry app forwards requests without leaking X-Powered-By", async () => {
  const { default: entryApp } = await import("../api/index.js");
  const server = entryApp.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));

  try {
    const { port } = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("x-powered-by"), null);
    const body = (await res.json()) as { status: string };
    assert.equal(body.status, "ok");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
