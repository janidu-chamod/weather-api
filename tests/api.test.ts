import assert from "node:assert/strict";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createApp } from "../src/app.js";
import { DisasterStore, loadPlacesFromFile, toIsoSlst } from "../src/store.js";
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

function sqlUtcOffset(hoursOffset: number): string {
  return new Date(Date.now() + hoursOffset * 3600_000).toISOString().replace("T", " ").slice(0, 19);
}

function slstOffset(hoursOffset: number): string {
  return new Date(Date.now() + (hoursOffset + 5.5) * 3600_000).toISOString().replace("T", " ").slice(0, 16);
}

async function buildTestStore(): Promise<DisasterStore> {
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
        issued_at: sqlUtcOffset(-2),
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
  return DisasterStore.create(seed, null);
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
  const store = await buildTestStore();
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
    assert.equal(statusData.meta.db_backend, "sqlite");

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
    assert.match(capText, /<alert xmlns="urn:oasis:names:tc:emergency:cap:1\.2">/);
    assert.match(capText, /<status>Draft<\/status>/);
    assert.match(capText, /<note>Unofficial automated extraction/);
    assert.equal(capText.includes("dmc.lk.local"), false);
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
            issued_at: slstOffset(-1),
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
  const store = await buildTestStore();
  await store.withWriteLock(async () => {
    const staleDoc = await store.insertDocument({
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
    await store.insertAuditRejected({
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
      const indexHtml = await indexResp.text();
      assert.match(indexHtml, /Sri Lanka Disaster/);
      assert.match(indexHtml, /href="\/static\/images\/sri-lanka\.png"/);

      const mapResp = await fetch(`${base}/map`);
      assert.equal(mapResp.status, 200);
      const mapHtml = await mapResp.text();
      assert.match(mapHtml, /Live Situation Map/);
      assert.match(mapHtml, /href="\/static\/images\/sri-lanka\.png"/);

      const docsResp = await fetch(`${base}/docs`);
      assert.equal(docsResp.status, 200);
      const docsHtml = await docsResp.text();
      assert.match(docsHtml, /@scalar\/api-reference/);
      assert.match(docsHtml, /href="\/static\/images\/sri-lanka\.png"/);

      const staticResp = await fetch(`${base}/static/styles.css`);
      assert.equal(staticResp.status, 200);

      const iconStaticResp = await fetch(`${base}/static/images/sri-lanka.png`);
      assert.equal(iconStaticResp.status, 200);
      assert.match(iconStaticResp.headers.get("content-type") || "", /^image\/png/);

      const faviconResp = await fetch(`${base}/favicon.ico`);
      assert.equal(faviconResp.status, 200);
      assert.match(faviconResp.headers.get("content-type") || "", /^image\/png/);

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

test("Marine zone spatial lookup, place search, GeoJSON, CAP XML, and summary isolation", async () => {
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
        min_lon: 79.82,
        min_lat: 6.85,
        max_lon: 80.1,
        max_lat: 7.05,
        geometry: makePolygon(79.82, 6.85, 80.1, 7.05),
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
        min_lon: 79.82,
        min_lat: 6.85,
        max_lon: 80.0,
        max_lat: 7.0,
        geometry: makePolygon(79.82, 6.85, 80.0, 7.0),
      },
      {
        p_code: "LK1103",
        admin_level: "ds_division",
        name_en: "Colombo",
        normalized_name: "colombo",
        province_pcode: "LK1",
        province_name: "Western",
        district_pcode: "LK11",
        district_name: "Colombo",
        min_lon: 79.82,
        min_lat: 6.91,
        max_lon: 79.89,
        max_lat: 6.98,
        geometry: makePolygon(79.82, 6.91, 79.89, 6.98),
      },
      {
        p_code: "LK-SEA-PUT-CMB",
        admin_level: "marine_zone",
        name_en: "Puttalam to Colombo",
        normalized_name: "puttalamtocolombo",
        province_pcode: "LK-SEA",
        province_name: "Sri Lanka Marine",
        district_pcode: null,
        district_name: null,
        min_lon: 79.55,
        min_lat: 6.94,
        max_lon: 79.81,
        max_lat: 8.20,
        geometry: makePolygon(79.55, 6.94, 79.81, 8.20),
      },
      {
        p_code: "LK-SEA-EEZ",
        admin_level: "marine_zone",
        name_en: "Sri Lanka Deep Sea",
        normalized_name: "srilankadeepsea",
        province_pcode: "LK-SEA",
        province_name: "Sri Lanka Marine",
        district_pcode: null,
        district_name: null,
        min_lon: 77.0,
        min_lat: 2.5,
        max_lon: 85.2,
        max_lat: 11.4,
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [77.0, 2.5],
              [85.2, 2.5],
              [85.2, 11.4],
              [77.0, 11.4],
              [77.0, 2.5],
            ],
            // Inner hole covering land DS box so land never resolves as EEZ
            [
              [79.81, 6.85],
              [80.1, 6.85],
              [80.1, 7.05],
              [79.81, 7.05],
              [79.81, 6.85],
            ],
          ],
        },
      },
    ],
    documents: [
      {
        id: 1,
        source_system: "meteo_advisory",
        bulletin_type: "marine_advisory",
        source_url: "https://www.meteo.gov.lk/marine.pdf",
        content_hash: "marine-hash-1",
        issued_at: sqlUtcOffset(-2),
        expires_at: null,
        is_superseded: 0,
        headline_summary: "Strong winds warned for Puttalam to Colombo coastal sea area and deep sea.",
        headline_summary_si: null,
        headline_summary_ta: null,
      },
    ],
    alerts: [
      {
        id: 1,
        document_id: 1,
        source_system: "meteo_advisory",
        admin_level: "marine_zone",
        province_pcode: "LK-SEA",
        province_name: "Sri Lanka Marine",
        district_pcode: null,
        district_name: null,
        ds_pcode: "LK-SEA-PUT-CMB",
        ds_name: "Puttalam to Colombo",
        hazard: "strong_wind",
        severity: "high",
        native_level: "Rough Seas / 60 kmph",
        affected_families: null,
        affected_persons: null,
        deaths: null,
        injured: null,
        missing: null,
        houses_fully_damaged: null,
        houses_partially_damaged: null,
        safety_centers: null,
        rainfall_mm: null,
        water_level_m: null,
        reason: "Wind speed may increase up to 60 kmph off Puttalam to Colombo.",
        source_snippet: "Puttalam to Colombo",
        verification_status: "verified",
      },
      {
        id: 2,
        document_id: 1,
        source_system: "meteo_advisory",
        admin_level: "marine_zone",
        province_pcode: "LK-SEA",
        province_name: "Sri Lanka Marine",
        district_pcode: null,
        district_name: null,
        ds_pcode: "LK-SEA-EEZ",
        ds_name: "Sri Lanka Deep Sea",
        hazard: "strong_wind",
        severity: "low",
        native_level: "Multi-day boats caution",
        reason: "Deep-sea fishing vessels advised to be vigilant.",
        source_snippet: "Sri Lanka Deep Sea",
        affected_families: null,
        affected_persons: null,
        deaths: null,
        injured: null,
        missing: null,
        houses_fully_damaged: null,
        houses_partially_damaged: null,
        safety_centers: null,
        rainfall_mm: null,
        water_level_m: null,
        verification_status: "verified",
      },
    ],
    audit_rejected: [],
    system_status: [],
    alert_events: [],
  };

  const store = await DisasterStore.create(seed, null);
  await withServer(store, async (base) => {
    // OpenAPI includes marine_zone and widened lat/lon bounds
    const openApi = await fetch(`${base}/openapi.json`).then((r) => r.json());
    const adminParam = openApi.paths["/v1/alerts"].get.parameters.find(
      (p: { name: string }) => p.name === "admin_level"
    );
    assert.ok(adminParam.schema.enum.includes("marine_zone"));
    const latParam = openApi.paths["/v1/alerts/point"].get.parameters.find(
      (p: { name: string }) => p.name === "lat"
    );
    assert.equal(latParam.schema.minimum, 2.0);
    assert.equal(latParam.schema.maximum, 16.0);

    // Coastal offshore point (only 0.015 deg from Colombo DS!) resolves to marine_zone, not DS pad snap
    const coastalRes = await fetch(`${base}/v1/alerts/point?lat=6.95&lon=79.805`).then((r) => r.json());
    assert.equal(coastalRes.resolved_location.admin_level, "marine_zone");
    assert.equal(coastalRes.resolved_location.marine_pcode, "LK-SEA-PUT-CMB");
    assert.equal(coastalRes.resolved_location.marine_zone, "Puttalam to Colombo");
    // Inherits both overlapping coastal zone AND deep sea EEZ alerts
    assert.equal(coastalRes.alert_count, 2);
    assert.equal(coastalRes.resolved_location.covering_zones.length, 2);

    // Deep-sea point outside 12nm sector resolves to EEZ
    const deepRes = await fetch(`${base}/v1/alerts/point?lat=4.0&lon=78.0`).then((r) => r.json());
    assert.equal(deepRes.resolved_location.marine_pcode, "LK-SEA-EEZ");
    assert.equal(deepRes.alert_count, 1);
    assert.equal(deepRes.alerts[0].place, "Sri Lanka Deep Sea");

    // Land DS point still resolves to land DS division with zero marine leakage
    const landRes = await fetch(`${base}/v1/alerts/point?lat=6.95&lon=79.85`).then((r) => r.json());
    assert.equal(landRes.resolved_location.ds_pcode, "LK1103");
    assert.equal(landRes.alert_count, 0);

    // Point lookup by place name works for marine_zone without colliding with Colombo District
    const marinePlace = await fetch(`${base}/v1/alerts/place?name=Puttalam%20to%20Colombo`).then((r) =>
      r.json()
    );
    assert.equal(marinePlace.resolved_location.admin_level, "marine_zone");
    assert.equal(marinePlace.resolved_location.p_code, "LK-SEA-PUT-CMB");
    assert.equal(marinePlace.alert_count, 1);

    const landPlace = await fetch(`${base}/v1/alerts/place?name=Colombo`).then((r) => r.json());
    assert.equal(landPlace.resolved_location.admin_level, "district");
    assert.equal(landPlace.alert_count, 0);

    // Search + geometry + GeoJSON + CAP + summary
    const searchMarine = await fetch(`${base}/v1/places/search?q=deep&level=marine_zone`).then((r) =>
      r.json()
    );
    assert.equal(searchMarine.results[0].p_code, "LK-SEA-EEZ");

    const geojson = await fetch(`${base}/v1/alerts/geojson`).then((r) => r.json());
    assert.equal(geojson.features.length, 2);
    assert.equal(geojson.features[0].properties.admin_level, "marine_zone");

    const capXml = await fetch(`${base}/v1/alerts/cap`).then((r) => r.text());
    assert.match(capXml, /<areaDesc>Puttalam to Colombo, Sri Lanka Marine<\/areaDesc>/);

    const summary = await fetch(`${base}/v1/summary`).then((r) => r.json());
    assert.equal(summary.total_alerts, 2);
    assert.deepEqual(summary.by_district, []);
  });
});

test("API serves river_basin point intersection, place lookup, search, GeoJSON, CAP, and OpenAPI schema", async () => {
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
        min_lon: 79.8,
        min_lat: 6.7,
        max_lon: 80.2,
        max_lat: 7.2,
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [79.8, 6.7],
              [80.2, 6.7],
              [80.2, 7.2],
              [79.8, 7.2],
              [79.8, 6.7],
            ],
          ],
        },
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
        min_lon: 79.82,
        min_lat: 6.8,
        max_lon: 80.1,
        max_lat: 7.05,
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [79.82, 6.8],
              [80.1, 6.8],
              [80.1, 7.05],
              [79.82, 7.05],
              [79.82, 6.8],
            ],
          ],
        },
      },
      {
        p_code: "LK1103",
        admin_level: "ds_division",
        name_en: "Colombo",
        normalized_name: "colombo",
        province_pcode: "LK1",
        province_name: "Western",
        district_pcode: "LK11",
        district_name: "Colombo",
        min_lon: 79.82,
        min_lat: 6.9,
        max_lon: 79.92,
        max_lat: 7.0,
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [79.82, 6.9],
              [79.92, 6.9],
              [79.92, 7.0],
              [79.82, 7.0],
              [79.82, 6.9],
            ],
          ],
        },
      },
      {
        p_code: "LK-RIV-KELANI",
        admin_level: "river_basin",
        name_en: "Kelani Ganga",
        normalized_name: "kelaniganga",
        province_pcode: "LK-RIV",
        province_name: "Sri Lanka River Basins",
        district_pcode: null,
        district_name: null,
        min_lon: 79.84,
        min_lat: 6.92,
        max_lon: 80.2,
        max_lat: 7.02,
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [79.84, 6.92],
              [80.2, 6.92],
              [80.2, 7.02],
              [79.84, 7.02],
              [79.84, 6.92],
            ],
          ],
        },
      },
    ],
    documents: [
      {
        id: 1,
        source_system: "irrigation_flood",
        bulletin_type: "river_flood_warning",
        source_url: "https://www.irrigation.gov.lk/kelani.pdf",
        content_hash: "river-hash-1",
        issued_at: sqlUtcOffset(-2),
        expires_at: null,
        is_superseded: 0,
        headline_summary: "Minor flood warning for Kelani Ganga basin.",
        headline_summary_si: null,
        headline_summary_ta: null,
      },
    ],
    alerts: [
      {
        id: 1,
        document_id: 1,
        source_system: "irrigation_flood",
        admin_level: "river_basin",
        province_pcode: "LK-RIV",
        province_name: "Sri Lanka River Basins",
        district_pcode: null,
        district_name: null,
        ds_pcode: "LK-RIV-KELANI",
        ds_name: "Kelani Ganga",
        hazard: "flood",
        severity: "high",
        native_level: "Minor Flood",
        affected_families: null,
        affected_persons: null,
        deaths: null,
        injured: null,
        missing: null,
        houses_fully_damaged: null,
        houses_partially_damaged: null,
        safety_centers: null,
        rainfall_mm: null,
        water_level_m: 4.5,
        reason: "Kelani Ganga river basin reached Minor Flood level.",
        source_snippet: "Kelani Ganga",
        verification_status: "verified",
      },
    ],
    audit_rejected: [],
    system_status: [],
    alert_events: [],
  };

  const store = await DisasterStore.create(seed, null);
  await withServer(store, async (base) => {
    const openApi = await fetch(`${base}/openapi.json`).then((r) => r.json());
    const adminParam = openApi.paths["/v1/alerts"].get.parameters.find(
      (p: { name: string }) => p.name === "admin_level"
    );
    assert.ok(adminParam.schema.enum.includes("river_basin"));
    assert.ok("river_basin" in openApi.components.schemas.AlertItem.properties);

    // Point inside Colombo DS AND inside Kelani Ganga floodplain inherits river_basin flood alert
    const floodPoint = await fetch(`${base}/v1/alerts/point?lat=6.95&lon=79.88`).then((r) =>
      r.json()
    );
    assert.equal(floodPoint.resolved_location.ds_pcode, "LK1103");
    assert.equal(floodPoint.resolved_location.river_basins[0].p_code, "LK-RIV-KELANI");
    assert.equal(floodPoint.alert_count, 1);
    assert.equal(floodPoint.alerts[0].admin_level, "river_basin");
    assert.equal(floodPoint.alerts[0].river_basin, "Kelani Ganga");

    // Point inside Colombo DS but outside Kelani Ganga polygon does NOT trigger river_basin flood alert
    const dryPoint = await fetch(`${base}/v1/alerts/point?lat=6.905&lon=79.83`).then((r) =>
      r.json()
    );
    assert.equal(dryPoint.resolved_location.ds_pcode, "LK1103");
    assert.equal(dryPoint.resolved_location.river_basins, undefined);
    assert.equal(dryPoint.alert_count, 0);

    // Place lookup by river alias works
    const placeRes = await fetch(`${base}/v1/alerts/place?name=Kelani%20River`).then((r) =>
      r.json()
    );
    assert.equal(placeRes.resolved_location.admin_level, "river_basin");
    assert.equal(placeRes.resolved_location.p_code, "LK-RIV-KELANI");
    assert.equal(placeRes.alert_count, 1);

    // Places search filtered by level=river_basin
    const searchRes = await fetch(`${base}/v1/places/search?q=kelani&level=river_basin`).then((r) =>
      r.json()
    );
    assert.equal(searchRes.results.length, 1);
    assert.equal(searchRes.results[0].p_code, "LK-RIV-KELANI");

    // GeoJSON, CAP XML, and Summary
    const geojson = await fetch(`${base}/v1/alerts/geojson`).then((r) => r.json());
    assert.equal(geojson.features.length, 1);
    assert.equal(geojson.features[0].properties.admin_level, "river_basin");

    const capXml = await fetch(`${base}/v1/alerts/cap`).then((r) => r.text());
    assert.match(capXml, /<areaDesc>Kelani Ganga, Sri Lanka River Basins<\/areaDesc>/);

    const summary = await fetch(`${base}/v1/summary`).then((r) => r.json());
    assert.equal(summary.total_alerts, 1);
    assert.deepEqual(summary.by_district, []);
  });
});

test("API formats CAP XML ISO-8601 timestamps without (null), snaps tight shoreline jitter, surfaces river basins on place/province, and locks concurrent poll", async () => {
  const capIssuedSql = sqlUtcOffset(-2);
  const capExpiresSql = sqlUtcOffset(46);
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
        min_lon: 79.82,
        min_lat: 6.7,
        max_lon: 80.2,
        max_lat: 7.2,
        geometry: makePolygon(79.82, 6.7, 80.2, 7.2),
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
        min_lon: 79.82,
        min_lat: 6.8,
        max_lon: 80.1,
        max_lat: 7.05,
        geometry: makePolygon(79.82, 6.8, 80.1, 7.05),
      },
      {
        p_code: "LK1103",
        admin_level: "ds_division",
        name_en: "Colombo",
        normalized_name: "colombo",
        province_pcode: "LK1",
        province_name: "Western",
        district_pcode: "LK11",
        district_name: "Colombo",
        min_lon: 79.82,
        min_lat: 6.9,
        max_lon: 79.92,
        max_lat: 7.0,
        geometry: makePolygon(79.82, 6.9, 79.92, 7.0),
      },
      {
        p_code: "LK-SEA-PUT-CMB",
        admin_level: "marine_zone",
        name_en: "Puttalam to Colombo",
        normalized_name: "puttalamtocolombo",
        province_pcode: "LK-SEA",
        province_name: "Sri Lanka Marine",
        district_pcode: null,
        district_name: null,
        min_lon: 79.55,
        min_lat: 6.9,
        max_lon: 79.82,
        max_lat: 7.2,
        geometry: makePolygon(79.55, 6.9, 79.82, 7.2),
      },
      {
        p_code: "LK-RIV-KELANI",
        admin_level: "river_basin",
        name_en: "Kelani Ganga",
        normalized_name: "kelaniganga",
        province_pcode: "LK-RIV",
        province_name: "Sri Lanka River Basins",
        district_pcode: null,
        district_name: null,
        min_lon: 79.84,
        min_lat: 6.92,
        max_lon: 80.2,
        max_lat: 7.02,
        geometry: makePolygon(79.84, 6.92, 80.2, 7.02),
      },
    ],
    documents: [
      {
        id: 1,
        source_system: "irrigation_flood",
        bulletin_type: "river_flood_warning",
        scope_key: "kelaniganga",
        source_url: "https://www.dmc.gov.lk/kelani.pdf",
        content_hash: "cap-river-hash",
        issued_at: capIssuedSql,
        expires_at: capExpiresSql,
        is_superseded: 0,
        headline_summary: "Kelani Ganga flood warning",
        headline_summary_si: null,
        headline_summary_ta: null,
      },
    ],
    alerts: [
      {
        id: 1,
        document_id: 1,
        source_system: "irrigation_flood",
        admin_level: "river_basin",
        province_pcode: "LK-RIV",
        province_name: "Sri Lanka River Basins",
        district_pcode: null,
        district_name: null,
        ds_pcode: "LK-RIV-KELANI",
        ds_name: "Kelani Ganga",
        hazard: "flood",
        severity: "high",
        native_level: null,
        affected_families: null,
        affected_persons: null,
        deaths: null,
        injured: null,
        missing: null,
        houses_fully_damaged: null,
        houses_partially_damaged: null,
        safety_centers: null,
        rainfall_mm: null,
        water_level_m: 4.5,
        reason: "Kelani Ganga river basin flood warning.",
        source_snippet: "Kelani Ganga",
        verification_status: "verified",
      },
    ],
    audit_rejected: [],
    system_status: [],
    alert_events: [],
  };

  const store = await DisasterStore.create(seed, null);
  let releasePoll!: () => void;
  const pollGate = new Promise<void>((resolve) => {
    releasePoll = resolve;
  });
  let pollStartedResolve!: () => void;
  const pollStarted = new Promise<void>((resolve) => {
    pollStartedResolve = resolve;
  });

  const prevToken = process.env.INGEST_API_TOKEN;
  process.env.INGEST_API_TOKEN = "test-lock-token";

  const app = createApp(store, {
    pollRunner: async () => {
      pollStartedResolve();
      await pollGate;
      return [];
    },
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;

  try {
    // 1. CAP 1.2 XML uses <alert> root, ISO-8601 timestamps, unofficial Draft status, and avoids "(null)"
    const capXml = await fetch(`${base}/v1/alerts/cap`).then((r) => r.text());
    assert.match(capXml, /<alert xmlns="urn:oasis:names:tc:emergency:cap:1\.2">/);
    assert.match(capXml, /<status>Draft<\/status>/);
    assert.equal(capXml.includes("dmc.lk.local"), false);
    assert.ok(capXml.includes(`<effective>${toIsoSlst(capIssuedSql)}</effective>`));
    assert.ok(capXml.includes(`<expires>${toIsoSlst(capExpiresSql)}</expires>`));
    assert.match(capXml, /<sent>\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+05:30<\/sent>/);
    assert.match(capXml, /<identifier>lk-weather-api-[0-9A-Za-z-]+<\/identifier>/);
    assert.match(capXml, /<headline>Kelani Ganga: Flood<\/headline>/);
    assert.equal(capXml.includes("(null)"), false);

    // 2. Tight shoreline jitter (0.001 deg west of Colombo DS) snaps to land DS division, while 0.015 deg stays marine
    const shoreRes = await fetch(`${base}/v1/alerts/point?lat=6.95&lon=79.819`).then((r) => r.json());
    assert.equal(shoreRes.resolved_location.ds_pcode, "LK1103");

    const offshoreRes = await fetch(`${base}/v1/alerts/point?lat=6.95&lon=79.805`).then((r) => r.json());
    assert.equal(offshoreRes.resolved_location.admin_level, "marine_zone");
    assert.equal(offshoreRes.resolved_location.marine_pcode, "LK-SEA-PUT-CMB");

    // 3. /v1/alerts/place (Colombo District) and /v1/alerts/province (Western) include overlapping Kelani Ganga river_basin alert
    const placeRes = await fetch(`${base}/v1/alerts/place?name=Colombo`).then((r) => r.json());
    assert.equal(placeRes.alert_count, 1);
    assert.equal(placeRes.alerts[0].admin_level, "river_basin");
    assert.equal(placeRes.alerts[0].river_basin, "Kelani Ganga");

    const provRes = await fetch(`${base}/v1/alerts/province?name=Western`).then((r) => r.json());
    assert.equal(provRes.alert_count, 1);
    assert.equal(provRes.alerts[0].river_basin, "Kelani Ganga");

    // 4. Concurrent POST /v1/ingest/poll returns 409 Conflict
    const firstPollPromise = fetch(`${base}/v1/ingest/poll`, {
      method: "POST",
      headers: { Authorization: "Bearer test-lock-token" },
    });
    await pollStarted;
    const secondPoll = await fetch(`${base}/v1/ingest/poll`, {
      method: "POST",
      headers: { Authorization: "Bearer test-lock-token" },
    });
    assert.equal(secondPoll.status, 409);
    releasePoll();
    const firstPoll = await firstPollPromise;
    assert.equal(firstPoll.status, 200);
  } finally {
    if (prevToken === undefined) delete process.env.INGEST_API_TOKEN;
    else process.env.INGEST_API_TOKEN = prevToken;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("shared pollLock coordinates external scheduler with /v1/ingest/poll and seed export preserves seen_urls", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "weather-ops-"));
  const seedPath = path.join(tmpDir, "disaster-data.json");
  const db1Path = path.join(tmpDir, "db1.sqlite");
  const db2Path = path.join(tmpDir, "db2.sqlite");

  const seedWithDoc: SeedDataset = {
    places: [],
    documents: [
      {
        id: 1,
        source_system: "nbro_landslide",
        bulletin_type: "landslide_ew",
        scope_key: null,
        source_url: "https://www.dmc.gov.lk/images/dmcreports/original.pdf",
        content_hash: "hash-seen-url-1",
        issued_at: sqlUtcOffset(-2),
        expires_at: sqlUtcOffset(46),
        is_superseded: 0,
        headline_summary: "Test bulletin",
        headline_summary_si: null,
        headline_summary_ta: null,
      },
      {
        id: 2,
        source_system: "irrigation_flood",
        bulletin_type: "river_flood_withdrawal",
        scope_key: null,
        source_url: "https://www.dmc.gov.lk/images/dmcreports/old-withdrawal.pdf",
        content_hash: "hash-old-withdrawal",
        issued_at: "2025-12-10 08:30:00",
        expires_at: null,
        is_superseded: 0,
        headline_summary: "Old 2025 withdrawal",
        headline_summary_si: null,
        headline_summary_ta: null,
      },
    ],
    alerts: [],
    audit_rejected: [],
    system_status: [],
    alert_events: [],
  };
  const store1 = await DisasterStore.create(seedWithDoc, db1Path);
  const dupUrl = "https://www.dmc.gov.lk/images/dmcreports/duplicate-copy.pdf";
  await store1.recordSeenUrl(dupUrl, 1);
  assert.equal(await store1.hasDocumentUrl(dupUrl), true);
  await store1.exportSeedFile(seedPath);
  store1.close();

  // Cold-start SQLite DB from exported JSON snapshot preserves seen_urls
  const store2 = await DisasterStore.fromFile(db2Path, seedPath);
  assert.equal(await store2.hasDocumentUrl(dupUrl), true);
  assert.deepEqual(await store2.getSeenUrls(), [{ url: dupUrl, document_id: 1 }]);

  // Shared pollLock blocks HTTP poll when background scheduler holds lock
  const sharedLock = { inFlight: true };
  const prevToken = process.env.INGEST_API_TOKEN;
  process.env.INGEST_API_TOKEN = "shared-lock-token";
  const app = createApp(store2, {
    pollLock: sharedLock,
    pollRunner: async () => [],
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;

  try {
    const statusRes = await fetch(`${base}/v1/status`);
    assert.match(statusRes.headers.get("cache-control") || "", /s-maxage=300/);
    const statusBody = (await statusRes.json()) as { active_documents: Array<{ id: number }> };
    assert.deepEqual(
      statusBody.active_documents.map((d) => d.id),
      [1]
    );

    const blocked = await fetch(`${base}/v1/ingest/poll`, {
      method: "POST",
      headers: { Authorization: "Bearer shared-lock-token" },
    });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.headers.get("cache-control"), "no-store");

    sharedLock.inFlight = false;
    const allowed = await fetch(`${base}/v1/ingest/poll`, {
      method: "POST",
      headers: { Authorization: "Bearer shared-lock-token" },
    });
    assert.equal(allowed.status, 200);
    assert.equal(sharedLock.inFlight, false);
  } finally {
    if (prevToken === undefined) delete process.env.INGEST_API_TOKEN;
    else process.env.INGEST_API_TOKEN = prevToken;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    store2.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("API enforces no-store on /health, hides unverified alerts by default, returns ISO-8601 UTC timestamps, enforces null-expiry TTL, and prunes old rows", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "weather-hardening-"));
  const db1 = path.join(tmpDir, "db1.sqlite");
  const db2 = path.join(tmpDir, "db2.sqlite");
  const seedPath = path.join(tmpDir, "seed.json");

  const recentIsoSql = (hoursAgo: number) =>
    new Date(Date.now() - hoursAgo * 3600_000).toISOString().replace("T", " ").slice(0, 19);

  const store = await DisasterStore.create(
    {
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
          min_lat: 6.7,
          max_lon: 80.2,
          max_lat: 7.2,
          geometry: makePolygon(79.7, 6.7, 80.2, 7.2),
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
          min_lon: 79.8,
          min_lat: 6.8,
          max_lon: 80.1,
          max_lat: 7.05,
          geometry: makePolygon(79.8, 6.8, 80.1, 7.05),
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
      ],
      documents: [
        {
          id: 1,
          source_system: "nbro_landslide",
          bulletin_type: "landslide_ew",
          source_url: "https://www.dmc.gov.lk/active.pdf",
          content_hash: "active-doc",
          issued_at: recentIsoSql(2),
          expires_at: null,
          is_superseded: 0,
          headline_summary: "Active bulletin",
          headline_summary_si: null,
          headline_summary_ta: null,
        },
        {
          id: 2,
          source_system: "dmc_sitrep",
          bulletin_type: "sitrep",
          source_url: "https://www.dmc.gov.lk/stale-null-expiry.pdf",
          content_hash: "stale-null",
          issued_at: recentIsoSql(60), // >48h ago with null expires_at -> must be treated as expired
          expires_at: null,
          is_superseded: 0,
          headline_summary: "Legacy stale sitrep",
          headline_summary_si: null,
          headline_summary_ta: null,
        },
        {
          id: 3,
          source_system: "irrigation_hydrology",
          bulletin_type: "water_level",
          source_url: "https://www.dmc.gov.lk/stale-hydrology.pdf",
          content_hash: "stale-hydro",
          issued_at: recentIsoSql(14), // >12h hydrology TTL -> expired
          expires_at: null,
          is_superseded: 0,
          headline_summary: "Old hydrology report",
          headline_summary_si: null,
          headline_summary_ta: null,
        },
        {
          id: 4,
          source_system: "dmc_sitrep",
          bulletin_type: "sitrep",
          source_url: "https://www.dmc.gov.lk/ancient-superseded.pdf",
          content_hash: "ancient-sup",
          issued_at: "2025-01-01 00:00:00",
          expires_at: "2025-01-03 00:00:00",
          is_superseded: 1,
          headline_summary: "Ancient superseded",
          headline_summary_si: null,
          headline_summary_ta: null,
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
          affected_families: null,
          affected_persons: null,
          deaths: null,
          injured: null,
          missing: null,
          houses_fully_damaged: null,
          houses_partially_damaged: null,
          safety_centers: null,
          rainfall_mm: null,
          water_level_m: null,
          reason: "Verified warning",
          source_snippet: "Thimbirigasyaya | Level 3 (Red)",
          verification_status: "verified",
        },
        {
          id: 2,
          document_id: 1,
          source_system: "nbro_landslide",
          admin_level: "district",
          province_pcode: "LK1",
          province_name: "Western",
          district_pcode: "LK11",
          district_name: "Colombo",
          ds_pcode: null,
          ds_name: null,
          hazard: "landslide",
          severity: "high",
          native_level: "Level 3 (Red)",
          affected_families: null,
          affected_persons: null,
          deaths: null,
          injured: null,
          missing: null,
          houses_fully_damaged: null,
          houses_partially_damaged: null,
          safety_centers: null,
          rainfall_mm: null,
          water_level_m: null,
          reason: "Unverified hallucinated alert",
          source_snippet: "Bad snippet",
          verification_status: "unverified_snippet",
        },
        {
          id: 3,
          document_id: 2,
          source_system: "dmc_sitrep",
          admin_level: "district",
          province_pcode: "LK1",
          province_name: "Western",
          district_pcode: "LK11",
          district_name: "Colombo",
          ds_pcode: null,
          ds_name: null,
          hazard: "flood",
          severity: "high",
          native_level: "Flood",
          affected_families: 50,
          affected_persons: null,
          deaths: 1,
          injured: null,
          missing: null,
          houses_fully_damaged: null,
          houses_partially_damaged: null,
          safety_centers: null,
          rainfall_mm: null,
          water_level_m: null,
          reason: "Expired null-expiry sitrep alert",
          source_snippet: "Colombo 50 1",
          verification_status: "verified",
        },
      ],
      audit_rejected: [],
      system_status: [
        {
          source_system: "nbro_landslide",
          last_checked_at: "2026-11-30 10:00:00",
          last_success_at: "2026-11-30 09:00:00",
          status: "live",
          last_error: null,
        },
      ],
      alert_events: [
        {
          id: 1,
          document_id: 1,
          source_system: "nbro_landslide",
          bulletin_type: "landslide_ew",
          event_type: "new",
          admin_level: "ds_division",
          p_code: "LK1127",
          place_name: "Thimbirigasyaya",
          hazard: "landslide",
          previous_severity: null,
          new_severity: "high",
          created_at: recentIsoSql(1),
        },
        {
          id: 2,
          document_id: 1,
          source_system: "dmc_sitrep",
          bulletin_type: "sitrep",
          event_type: "cleared",
          admin_level: "district",
          p_code: "LK11",
          place_name: "Colombo",
          hazard: "flood",
          previous_severity: "high",
          new_severity: null,
          created_at: "2025-01-01 00:00:00",
        },
      ],
    },
    db1
  );

  await store.recordFailedUrl("https://www.dmc.gov.lk/bad.pdf", "Parse error");

  try {
    await withServer(store, async (base) => {
      // 1. /health must NOT be CDN-cached
      const healthResp = await fetch(`${base}/health`);
      assert.equal(healthResp.headers.get("cache-control"), "no-store");
      const healthBody = await healthResp.json();
      assert.equal(healthBody.active_alerts, 1);

      // 2. Unverified alerts are hidden by default across endpoints and surfaced with include_unverified=true
      const defaultAlerts = await fetch(`${base}/v1/alerts`).then((r) => r.json());
      assert.equal(defaultAlerts.alert_count, 1);
      assert.equal(defaultAlerts.alerts[0].verification_status, "verified");
      assert.match(defaultAlerts.alerts[0].issued_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+05:30$/);

      const withUnverified = await fetch(`${base}/v1/alerts?include_unverified=true`).then((r) => r.json());
      assert.equal(withUnverified.alert_count, 2);

      const pointDefault = await fetch(`${base}/v1/alerts/point?lat=6.95&lon=79.85`).then((r) => r.json());
      assert.equal(pointDefault.alert_count, 1);
      const pointAll = await fetch(`${base}/v1/alerts/point?lat=6.95&lon=79.85&include_unverified=true`).then((r) =>
        r.json()
      );
      assert.equal(pointAll.alert_count, 2);

      const capDefault = await fetch(`${base}/v1/alerts/cap`).then((r) => r.text());
      assert.ok(capDefault.includes("lk-alert-1"));
      assert.equal(capDefault.includes("lk-alert-2"), false);

      // 3. ISO-8601 Sri Lanka (+05:30) timestamps on /v1/summary, /v1/status, /v1/events, and legacy null-expiry docs filtered out
      const summary = await fetch(`${base}/v1/summary`).then((r) => r.json());
      assert.equal(summary.active_documents.length, 1);
      assert.equal(summary.active_documents[0].id, 1);
      assert.match(summary.active_documents[0].issued_at, /\+05:30$/);

      const status = await fetch(`${base}/v1/status`).then((r) => r.json());
      assert.equal(status.active_documents.length, 1);
      assert.match(status.active_documents[0].issued_at, /\+05:30$/);
      assert.equal(status.meta.sources.nbro_landslide.last_checked_at, "2026-11-30T15:30:00+05:30");

      const events = await fetch(`${base}/v1/events`).then((r) => r.json());
      assert.match(events.events[0].created_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+05:30$/);

      // Direct toIsoSlst edge cases: midnight/year rollover, millisecond stripping, and idempotency
      assert.equal(toIsoSlst("2026-12-01 04:30:00"), "2026-12-01T10:00:00+05:30");
      assert.equal(toIsoSlst("2026-12-01T20:00:00.219Z"), "2026-12-02T01:30:00+05:30");
      assert.equal(toIsoSlst("2026-12-31T21:00:00Z"), "2027-01-01T02:30:00+05:30");
      assert.equal(toIsoSlst("2026-12-01T10:00:00+05:30"), "2026-12-01T10:00:00+05:30");
    });

    // 4. Retention pruning deletes ancient superseded doc + ancient event while keeping active doc
    const pruned = await store.pruneOldData(30);
    assert.equal(pruned.documentsDeleted, 1);
    assert.equal(pruned.eventsDeleted, 1);
    assert.ok(await store.getDocumentById(1));
    assert.equal(await store.getDocumentById(4), undefined);

    // 5. failed_urls round-trips through seed export and cold-start import
    await store.exportSeedFile(seedPath);
    store.close();
    const store2 = await DisasterStore.fromFile(db2, seedPath);
    const failedUrls = await store2.getFailedUrls();
    assert.equal(failedUrls.length, 1);
    assert.equal(failedUrls[0].url, "https://www.dmc.gov.lk/bad.pdf");
    assert.equal(await store2.isUrlInBackoff("https://www.dmc.gov.lk/bad.pdf"), true);
    store2.close();
  } finally {
    try {
      store.close();
    } catch {
      // already closed
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("API localizes clean SI/TA headlines on /v1/alerts, /v1/summary, and /v1/status while falling back to EN on legacy garbled glyphs", async () => {
  const store = await buildTestStore();
  // Add a second active document carrying legacy garbled SI/TA copied from a visual-order PDF
  await store.withWriteLock(async () => {
    const garbledDoc = await store.insertDocument({
      source_system: "meteo_advisory",
      bulletin_type: "heavy_rain_advisory",
      source_url: "https://www.dmc.gov.lk/legacy-garbled.pdf",
      content_hash: "legacy-garbled-hash",
      issued_at: sqlUtcOffset(-1),
      expires_at: sqlUtcOffset(23),
      is_superseded: 0,
      headline_summary: "Heavy rain advisory for coastal districts.",
      headline_summary_si: "ශී  ලංකාවට ගිනිෙකාණ ෙදසින් පවතින අඩු පීඩන කලාපය",
      headline_summary_ta: "இலங்ைகக்குத் ெதன்க ழக்ேக நிைலெகாண்டுள்ள காற்றழுத்த தாழ்வு",
    });
    await store.insertAlert({
      document_id: garbledDoc.id,
      source_system: "meteo_advisory",
      admin_level: "district",
      province_pcode: "LK1",
      province_name: "Western",
      district_pcode: "LK11",
      district_name: "Colombo",
      ds_pcode: null,
      ds_name: null,
      hazard: "heavy_rain",
      severity: "high",
      native_level: "Red Advisory",
      affected_families: null,
      affected_persons: null,
      deaths: null,
      injured: null,
      missing: null,
      houses_fully_damaged: null,
      houses_partially_damaged: null,
      safety_centers: null,
      rainfall_mm: 120,
      water_level_m: null,
      reason: "Heavy rainfall expected.",
      source_snippet: "Colombo heavy rain",
      verification_status: "verified",
    });
  });

  await withServer(store, async (base) => {
    // /v1/alerts?lang=si keeps clean SI for doc #1 and falls back to EN for legacy garbled doc #2
    const alertsSi = await fetch(`${base}/v1/alerts?lang=si`).then((r) => r.json());
    const cleanAlertSi = alertsSi.alerts.find((a: { source_system: string }) => a.source_system === "nbro_landslide");
    const garbledAlertSi = alertsSi.alerts.find((a: { source_system: string }) => a.source_system === "meteo_advisory");
    assert.equal(cleanAlertSi.headline_summary, "පරීක්ෂණ නිවේදනය");
    assert.equal(garbledAlertSi.headline_summary, "Heavy rain advisory for coastal districts.");

    // /v1/alerts?lang=ta keeps clean TA for doc #1 and falls back to EN for legacy garbled doc #2
    const alertsTa = await fetch(`${base}/v1/alerts?lang=ta`).then((r) => r.json());
    const cleanAlertTa = alertsTa.alerts.find((a: { source_system: string }) => a.source_system === "nbro_landslide");
    const garbledAlertTa = alertsTa.alerts.find((a: { source_system: string }) => a.source_system === "meteo_advisory");
    assert.equal(cleanAlertTa.headline_summary, "சோதனை அறிவிப்பு");
    assert.equal(garbledAlertTa.headline_summary, "Heavy rain advisory for coastal districts.");

    // /v1/summary?lang=si and /v1/status?lang=ta localize active_documents and sanitize SI/TA fields
    const summarySi = await fetch(`${base}/v1/summary?lang=si`).then((r) => r.json());
    const sumDoc1 = summarySi.active_documents.find((d: { id: number }) => d.id === 1);
    const sumDoc2 = summarySi.active_documents.find((d: { source_system: string }) => d.source_system === "meteo_advisory");
    assert.equal(sumDoc1.headline_summary, "පරීක්ෂණ නිවේදනය");
    assert.equal(sumDoc1.headline_summary_si, "පරීක්ෂණ නිවේදනය");
    assert.equal(sumDoc2.headline_summary, "Heavy rain advisory for coastal districts.");
    assert.equal(sumDoc2.headline_summary_si, null);
    assert.equal(sumDoc2.headline_summary_ta, null);

    const statusTa = await fetch(`${base}/v1/status?lang=ta`).then((r) => r.json());
    const statDoc1 = statusTa.active_documents.find((d: { id: number }) => d.id === 1);
    const statDoc2 = statusTa.active_documents.find((d: { source_system: string }) => d.source_system === "meteo_advisory");
    assert.equal(statDoc1.headline_summary, "சோதனை அறிவிப்பு");
    assert.equal(statDoc1.headline_summary_ta, "சோதனை அறிவிப்பு");
    assert.equal(statDoc2.headline_summary, "Heavy rain advisory for coastal districts.");
    assert.equal(statDoc2.headline_summary_ta, null);
  });
});

test("API validates query enums, supports pagination/district/since filters, /v1/alerts/:id, /v1/documents, ETag 304, security headers, scoped poll, 422 guards, and JSON 400/404", async () => {
  const store = await buildTestStore();
  await store.insertAlert({
    document_id: 1,
    source_system: "nbro_landslide",
    admin_level: "ds_division",
    province_pcode: "LK1",
    province_name: "Western",
    district_pcode: "LK11",
    district_name: "Colombo",
    ds_pcode: "LK1101",
    ds_name: "Colombo",
    hazard: "landslide",
    severity: "low",
    native_level: "Level 1 (Yellow)",
    affected_families: null,
    affected_persons: null,
    deaths: null,
    injured: null,
    missing: null,
    houses_fully_damaged: null,
    houses_partially_damaged: null,
    safety_centers: null,
    rainfall_mm: null,
    water_level_m: null,
    reason: "Watch advisory for Colombo DS division.",
    source_snippet: "Colombo | Level 1 (Yellow)",
    verification_status: "verified",
  });
  const prevToken = process.env.INGEST_API_TOKEN;
  process.env.INGEST_API_TOKEN = "api-v2-test-token";

  let receivedPollOpts: { sources?: string[]; maxNewPerFeed?: number } | undefined;
  const app = createApp(store, {
    pollRunner: async (_s, opts) => {
      receivedPollOpts = { sources: opts?.sources, maxNewPerFeed: opts?.maxNewPerFeed };
      return [];
    },
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;

  try {
    // 1. Security headers (without X-Frame-Options) and disabled x-powered-by
    const healthRes = await fetch(`${base}/health`);
    assert.equal(healthRes.headers.get("x-content-type-options"), "nosniff");
    assert.equal(healthRes.headers.get("referrer-policy"), "no-referrer");
    assert.equal(healthRes.headers.get("x-powered-by"), null);
    assert.equal(healthRes.headers.get("x-frame-options"), null);

    // 2. Strict enum / range / timestamp validation returns 400 with helpful detail
    for (const badPath of [
      "/v1/alerts?hazard=earthquake",
      "/v1/alerts?severity=extreme",
      "/v1/alerts?source_system=unknown_feed",
      "/v1/alerts?admin_level=village",
      "/v1/alerts?lang=fr",
      "/v1/alerts?limit=0",
      "/v1/alerts?limit=abc",
      "/v1/alerts?offset=-1",
      "/v1/alerts?since=not-a-date",
      "/v1/alerts?district=Atlantis",
      "/v1/alerts/geojson?hazard=invalid",
      "/v1/alerts/cap?source_system=invalid",
      "/v1/places/search?q=Colombo&level=invalid",
      "/v1/documents?source_system=invalid",
    ]) {
      const badRes = await fetch(`${base}${badPath}`);
      assert.equal(badRes.status, 400, `Expected 400 for ${badPath}`);
      const errBody = await badRes.json();
      assert.ok(typeof errBody.detail === "string" && errBody.detail.length > 0);
    }

    // Empty query parameters remain allowed for frontend filter compatibility
    const emptyFilterRes = await fetch(`${base}/v1/alerts?hazard=&severity=&source_system=`);
    assert.equal(emptyFilterRes.status, 200);

    // 3. Filtering by district, province, p_code, since + pagination metadata
    const distFiltered = await fetch(`${base}/v1/alerts?district=Colombo&limit=1&offset=0`).then((r) =>
      r.json()
    );
    assert.equal(distFiltered.alert_count, 1);
    assert.equal(distFiltered.total_count, 2);
    assert.equal(distFiltered.has_more, true);

    const page2 = await fetch(`${base}/v1/alerts?district=LK11&limit=1&offset=1`).then((r) => r.json());
    assert.equal(page2.alert_count, 1);
    assert.equal(page2.total_count, 2);
    assert.equal(page2.has_more, false);
    assert.notEqual(page2.alerts[0].id, distFiltered.alerts[0].id);

    const pcodeFiltered = await fetch(`${base}/v1/alerts?p_code=LK1127`).then((r) => r.json());
    assert.equal(pcodeFiltered.alert_count, 1);
    assert.equal(pcodeFiltered.alerts[0].ds_division, "Thimbirigasyaya");

    const futureSince = await fetch(`${base}/v1/alerts?since=2099-01-01T00:00:00Z`).then((r) => r.json());
    assert.equal(futureSince.alert_count, 0);

    // 4. Single alert endpoint GET /v1/alerts/:id
    const singleOk = await fetch(`${base}/v1/alerts/1?include_geo=true`);
    assert.equal(singleOk.status, 200);
    const singleBody = await singleOk.json();
    assert.equal(singleBody.alert.id, 1);
    assert.ok(singleBody.alert.geometry);
    assert.equal((await fetch(`${base}/v1/alerts/not-a-number`)).status, 400);
    assert.equal((await fetch(`${base}/v1/alerts/99999`)).status, 404);

    // 5. Documents endpoint GET /v1/documents
    const docsRes = await fetch(`${base}/v1/documents?source_system=nbro_landslide`);
    assert.equal(docsRes.status, 200);
    const docsBody = await docsRes.json();
    assert.equal(docsBody.document_count, 1);
    assert.equal(docsBody.documents[0].alert_count, 2);
    assert.equal(docsBody.documents[0].high_severity_count, 1);

    // 6. CAP endpoint filters by hazard and source_system
    const capFiltered = await fetch(`${base}/v1/alerts/cap?hazard=flood&source_system=nbro_landslide`).then(
      (r) => r.text()
    );
    assert.equal(capFiltered.includes("<info>"), false);

    // 7. Conditional GET ETag + 304 Not Modified
    const alertsRes1 = await fetch(`${base}/v1/alerts`);
    const etag = alertsRes1.headers.get("etag");
    assert.ok(etag && etag.length > 0);
    const alertsRes304 = await fetch(`${base}/v1/alerts`, {
      headers: { "If-None-Match": etag! },
    });
    assert.equal(alertsRes304.status, 304);

    // 8. Unknown /v1/* route returns JSON 404; malformed JSON returns JSON 400
    const unknownRes = await fetch(`${base}/v1/does-not-exist`);
    assert.equal(unknownRes.status, 404);
    assert.match(unknownRes.headers.get("content-type") || "", /application\/json/);
    assert.equal((await unknownRes.json()).detail, "Endpoint not found.");

    const malformedJsonRes = await fetch(`${base}/v1/ingest/report`, {
      method: "POST",
      headers: {
        Authorization: "Bearer api-v2-test-token",
        "Content-Type": "application/json",
      },
      body: "{bad json",
    });
    assert.equal(malformedJsonRes.status, 400);
    assert.match((await malformedJsonRes.json()).detail, /Malformed JSON/);

    // 9. POST /v1/ingest/poll supports scoped source_system and max_new_per_feed
    const badPollRes = await fetch(`${base}/v1/ingest/poll?source_system=invalid_feed`, {
      method: "POST",
      headers: { Authorization: "Bearer api-v2-test-token" },
    });
    assert.equal(badPollRes.status, 400);

    const scopedPollRes = await fetch(
      `${base}/v1/ingest/poll?source_system=dmc_sitrep,nbro_landslide&max_new_per_feed=2`,
      {
        method: "POST",
        headers: { Authorization: "Bearer api-v2-test-token" },
      }
    );
    assert.equal(scopedPollRes.status, 200);
    assert.deepEqual(receivedPollOpts, {
      sources: ["dmc_sitrep", "nbro_landslide"],
      maxNewPerFeed: 2,
    });

    // 10. POST /v1/ingest/report rejects unsafe source_url with 400 and unparseable timestamp with 422
    const badUrlRes = await fetch(`${base}/v1/ingest/report`, {
      method: "POST",
      headers: {
        Authorization: "Bearer api-v2-test-token",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        source_system: "nbro_landslide",
        source_url: "javascript:alert(1)",
        report: { issued_at: "2026-12-01 10:00", headline_summary: "Bad URL", alerts: [] },
      }),
    });
    assert.equal(badUrlRes.status, 400);

    const badTsRes = await fetch(`${base}/v1/ingest/report`, {
      method: "POST",
      headers: {
        Authorization: "Bearer api-v2-test-token",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        source_system: "nbro_landslide",
        raw_text: "No valid date anywhere",
        report: { issued_at: "not-a-timestamp", headline_summary: "Bad timestamp", alerts: [] },
      }),
    });
    assert.equal(badTsRes.status, 422);

    // 11. OpenAPI spec documents new routes
    const openApi = await fetch(`${base}/openapi.json`).then((r) => r.json());
    assert.ok("/v1/alerts/{id}" in openApi.paths);
    assert.ok("/v1/documents" in openApi.paths);
  } finally {
    if (prevToken === undefined) delete process.env.INGEST_API_TOKEN;
    else process.env.INGEST_API_TOKEN = prevToken;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("static data/places.json loads all 414 polygons and read-cache invalidates on write", async () => {
  const placesPath = path.resolve(process.cwd(), "data", "places.json");
  const places = loadPlacesFromFile(placesPath);
  assert.equal(places.length, 414);
  assert.ok(places.some((p) => p.admin_level === "marine_zone"));
  assert.ok(places.some((p) => p.admin_level === "river_basin"));
  assert.ok(places.some((p) => p.admin_level === "ds_division"));

  const store = await DisasterStore.create(
    {
      places: places.slice(0, 5),
      documents: [],
      alerts: [],
      audit_rejected: [],
      system_status: [],
      alert_events: [],
    },
    { dbTarget: null, readCacheTtlMs: 60_000 }
  );
  try {
    assert.equal((await store.getDocuments()).length, 0);
    await store.insertDocument({
      source_system: "nbro_landslide",
      bulletin_type: "landslide_ew",
      source_url: "https://www.dmc.gov.lk/cache-test.pdf",
      content_hash: "cache-test-hash",
      issued_at: sqlUtcOffset(-1),
      expires_at: sqlUtcOffset(23),
      is_superseded: 0,
      headline_summary: "Cache invalidation test",
      headline_summary_si: null,
      headline_summary_ta: null,
    });
    // Write must immediately clear cached reads even within the 60s TTL window
    const docsAfter = await store.getDocuments();
    assert.equal(docsAfter.length, 1);
    assert.equal(docsAfter[0].headline_summary, "Cache invalidation test");
  } finally {
    store.close();
  }
});
