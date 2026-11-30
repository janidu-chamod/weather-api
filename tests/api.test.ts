import assert from "node:assert/strict";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createApp } from "../src/app.js";
import { DisasterStore } from "../src/store.js";
import type { SeedDataset } from "../src/types.js";

function makePolygon(minLon: number, minLat: number, maxLon: number, maxLat: number) {
  return {
    type: "Polygon" as const,
    coordinates: [
      [
        [minLon, minLat],
        [maxLon, minLat],
        [maxLon, maxLat],
        [minLon, maxLat],
        [minLon, minLat],
      ],
    ],
  };
}

function buildTestStore(): DisasterStore {
  const seed: SeedDataset = {
    places: [
      {
        p_code: "LK1",
        admin_level: "province",
        name_en: "Western",
        normalized_name: "western",
        province_pcode: "LK1",
        province_name: "Western",
        district_pcode: null,
        district_name: null,
        min_lon: 79.7,
        min_lat: 6.8,
        max_lon: 80.1,
        max_lat: 7.1,
        geometry: makePolygon(79.7, 6.8, 80.1, 7.1),
      },
      {
        p_code: "LK11",
        admin_level: "district",
        name_en: "Colombo",
        normalized_name: "colombo",
        province_pcode: "LK1",
        province_name: "Western",
        district_pcode: "LK11",
        district_name: "Colombo",
        min_lon: 79.7,
        min_lat: 6.8,
        max_lon: 80.0,
        max_lat: 7.0,
        geometry: makePolygon(79.7, 6.8, 80.0, 7.0),
      },
      {
        p_code: "LK1127",
        admin_level: "ds_division",
        name_en: "Thimbirigasyaya",
        normalized_name: "thimbirigasyaya",
        province_pcode: "LK1",
        province_name: "Western",
        district_pcode: "LK11",
        district_name: "Colombo",
        min_lon: 79.8,
        min_lat: 6.9,
        max_lon: 79.9,
        max_lat: 7.0,
        geometry: makePolygon(79.8, 6.9, 79.9, 7.0),
      },
      {
        p_code: "LK1101",
        admin_level: "ds_division",
        name_en: "Colombo",
        normalized_name: "colombo",
        province_pcode: "LK1",
        province_name: "Western",
        district_pcode: "LK11",
        district_name: "Colombo",
        min_lon: 79.7,
        min_lat: 6.9,
        max_lon: 79.8,
        max_lat: 7.0,
        geometry: makePolygon(79.7, 6.9, 79.8, 7.0),
      },
    ],
    documents: [
      {
        id: 1,
        source_system: "nbro_landslide",
        bulletin_type: "landslide_ew",
        source_url: "https://www.dmc.gov.lk/sample.pdf",
        content_hash: "abc123",
        issued_at: "2026-11-28 10:00:00",
        expires_at: null,
        is_superseded: 0,
        headline_summary: "Test bulletin",
        headline_summary_si: "පරීක්ෂණ නිවේදනය",
        headline_summary_ta: "சோதனை அறிவிப்பு",
      },
    ],
    alerts: [
      {
        id: 1,
        document_id: 1,
        source_system: "nbro_landslide",
        admin_level: "ds_division",
        province_pcode: "LK1",
        province_name: "Western",
        district_pcode: "LK11",
        district_name: "Colombo",
        ds_pcode: "LK1127",
        ds_name: "Thimbirigasyaya",
        hazard: "landslide",
        severity: "high",
        native_level: "Level 3 (Red)",
        affected_families: 12,
        affected_persons: 45,
        deaths: 0,
        injured: 1,
        missing: 0,
        houses_fully_damaged: 0,
        houses_partially_damaged: 4,
        safety_centers: 1,
        rainfall_mm: null,
        water_level_m: null,
        reason: "Heavy rainfall & slope instability.",
        source_snippet: "Thimbirigasyaya | Level 3 (Red)",
        verification_status: "verified",
      },
    ],
    audit_rejected: [],
    system_status: [
      {
        source_system: "nbro_landslide",
        last_checked_at: "2026-11-28T13:35:00Z",
        last_success_at: "2026-11-27T13:05:00Z",
        status: "degraded",
        last_error: "ValueError: AI returned bad JSON",
      },
    ],
    alert_events: [],
  };
  return new DisasterStore(seed, null);
}

async function withServer(store: DisasterStore, fn: (baseUrl: string) => Promise<void>) {
  const app = createApp(store);
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    const addr = server.address() as AddressInfo;
    await fn(`http://127.0.0.1:${addr.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
}

test("REST, spatial, GeoJSON, CAP XML, and protected ingest endpoints", async () => {
  const store = buildTestStore();
  await withServer(store, async (base) => {
    const health = await fetch(`${base}/health`).then((r) => r.json());
    assert.equal(health.status, "ok");
    assert.equal(health.alerts, 1);
    assert.equal(health.active_alerts, 1);

    const docsResp = await fetch(`${base}/docs`);
    assert.equal(docsResp.status, 200);

    const openApi = await fetch(`${base}/openapi.json`).then((r) => r.json());
    assert.equal(openApi.openapi, "3.0.3");
    assert.equal(openApi.components.securitySchemes.bearerAuth.scheme, "bearer");
    assert.ok(openApi.paths["/v1/alerts"].get.parameters.some((p: { name: string }) => p.name === "bulletin_type"));
    const verifParam = openApi.paths["/v1/alerts"].get.parameters.find(
      (p: { name: string }) => p.name === "verification_status"
    );
    assert.deepEqual(verifParam?.schema?.enum, ["verified", "unverified_snippet"]);
    assert.ok(openApi.paths["/v1/alerts/point"].get.parameters.some((p: { name: string }) => p.name === "lat"));
    assert.ok(openApi.paths["/v1/ingest/report"].post.requestBody.required);
    assert.deepEqual(openApi.paths["/v1/ingest/poll"].post.security, [{ bearerAuth: [] }]);

    const statusData = await fetch(`${base}/v1/status`).then((r) => r.json());
    assert.equal(statusData.meta.sources.nbro_landslide.status, "degraded");

    const allHigh = await fetch(`${base}/v1/alerts/all`).then((r) => r.json());
    assert.equal(allHigh.alert_count, 1);
    assert.equal(allHigh.alerts[0].metrics.injured, 1);

    const provSi = await fetch(`${base}/v1/alerts/province?name=Western&lang=si`).then((r) => r.json());
    assert.equal(provSi.alerts[0].hazard_label, "නායයෑම්");
    assert.equal(provSi.alerts[0].headline_summary, "පරීක්ෂණ නිවේදනය");

    // Adjacent polygon boundary check
    const east = await fetch(`${base}/v1/alerts/point?lat=6.95&lon=79.805`).then((r) => r.json());
    assert.equal(east.resolved_location.ds_pcode, "LK1127");
    const west = await fetch(`${base}/v1/alerts/point?lat=6.95&lon=79.795`).then((r) => r.json());
    assert.equal(west.resolved_location.ds_pcode, "LK1101");

    // Out-of-bounds and unknown place errors
    assert.equal((await fetch(`${base}/v1/alerts/point?lat=1.0&lon=80.0`)).status, 400);
    assert.equal((await fetch(`${base}/v1/alerts/place?name=Nowhere`)).status, 404);

    // Geometry ETag + 304
    const geomResp = await fetch(`${base}/v1/places/LK1127/geometry`);
    assert.equal(geomResp.status, 200);
    const etag = geomResp.headers.get("etag")!;
    const notMod = await fetch(`${base}/v1/places/LK1127/geometry`, {
      headers: { "If-None-Match": etag },
    });
    assert.equal(notMod.status, 304);

    // CAP 1.2 XML
    const capResp = await fetch(`${base}/v1/alerts/cap`);
    assert.equal(capResp.status, 200);
    assert.match(capResp.headers.get("content-type") || "", /application\/xml/);
    const capText = await capResp.text();
    assert.match(capText, /<feed xmlns="urn:oasis:names:tc:emergency:cap:1\.2">/);
    assert.match(capText, /lk-alert-1/);

    // Protected ingest route checks
    delete process.env.INGEST_API_TOKEN;
    const disabledResp = await fetch(`${base}/v1/ingest/report`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(disabledResp.status, 503);

    process.env.INGEST_API_TOKEN = "test-secret-token";
    try {
      const unauthResp = await fetch(`${base}/v1/ingest/report`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer wrong" },
        body: "{}",
      });
      assert.equal(unauthResp.status, 401);

      const okResp = await fetch(`${base}/v1/ingest/report`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer test-secret-token",
        },
        body: JSON.stringify({
          source_system: "dmc_sitrep",
          source_url: "https://www.dmc.gov.lk/sitrep.pdf",
          raw_text: "Colombo | Flood | 50 families affected",
          report: {
            issued_at: "2026-11-29 08:00",
            headline_summary: "Flood sitrep",
            alerts: [
              {
                location_name: "Colombo",
                admin_level: "district",
                hazard: "flood",
                severity: "high",
                native_level: "50 families affected",
                reason: "Flash flooding reported.",
                source_snippet: "Colombo | Flood | 50 families affected",
                affected_families: 50,
              },
            ],
          },
        }),
      });
      assert.equal(okResp.status, 200);
      const ingested = await okResp.json();
      assert.equal(ingested.status, "ingested");
      assert.equal(ingested.alerts_inserted, 1);

      const summary = await fetch(`${base}/v1/summary`).then((r) => r.json());
      assert.equal(summary.total_alerts, 2);
      assert.equal(summary.totals.affected_families, 62);
    } finally {
      delete process.env.INGEST_API_TOKEN;
    }
  });
});

test("/v1/status and /health exclude stale audit_rejected rows from superseded documents", async () => {
  const store = buildTestStore();
  await store.withWriteLock(() => {
    const staleDoc = store.insertDocument({
      source_system: "meteo_advisory",
      bulletin_type: "thunderstorm_advisory",
      source_url: "https://www.dmc.gov.lk/stale.pdf",
      content_hash: "stale-hash-1",
      issued_at: "2026-11-27 10:00:00",
      expires_at: null,
      is_superseded: 1,
      headline_summary: "Old superseded warning",
      headline_summary_si: null,
      headline_summary_ta: null,
    });
    store.insertAuditRejected({
      document_id: staleDoc.id,
      raw_location_name: "OldUnknownTown",
      admin_level: "ds_division",
      rejection_reason: "Unmatched place name",
      source_snippet: "OldUnknownTown",
    });
  });

  await withServer(store, async (base) => {
    const health = await fetch(`${base}/health`).then((r) => r.json());
    assert.equal(health.audit_rejected, 0);

    const statusData = await fetch(`${base}/v1/status`).then((r) => r.json());
    assert.equal(statusData.audit_rejected_count, 0);
    assert.equal(statusData.audit_rejected_total, 1);
    assert.deepEqual(statusData.audit_rejected_recent, []);
  });
});

test("Vercel serverless entrypoint api/index.ts serves dashboard, static assets, and API from seed", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "weather-api-vercel-"));
  const prevVercel = process.env.VERCEL;
  const prevDbPath = process.env.DISASTER_DB_PATH;
  process.env.VERCEL = "1";
  process.env.DISASTER_DB_PATH = path.join(tmpDir, "vercel.sqlite");

  try {
    const { default: vercelApp } = await import("../api/index.js");
    const server = await new Promise<ReturnType<typeof vercelApp.listen>>((resolve) => {
      const s = vercelApp.listen(0, "127.0.0.1", () => resolve(s));
    });
    try {
      const addr = server.address() as AddressInfo;
      const base = `http://127.0.0.1:${addr.port}`;

      const indexResp = await fetch(`${base}/`);
      assert.equal(indexResp.status, 200);
      assert.match(await indexResp.text(), /Sri Lanka Disaster/);

      const staticResp = await fetch(`${base}/static/styles.css`);
      assert.equal(staticResp.status, 200);

      const health = await fetch(`${base}/health`).then((r) => r.json());
      assert.equal(health.status, "ok");
      assert.ok(health.alerts > 0);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    }
  } finally {
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
    if (prevDbPath === undefined) delete process.env.DISASTER_DB_PATH;
    else process.env.DISASTER_DB_PATH = prevDbPath;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
