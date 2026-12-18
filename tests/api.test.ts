import assert from "node:assert/strict";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createApp } from "../src/app.js";
import {
  extractParenNorms,
  fuzzyScore,
  normalizeName,
  resolvePlacesByName,
} from "../src/places.js";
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

test("REST, spatial, GeoJSON, and CAP XML endpoints", async () => {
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
    assert.equal(openApi.components.securitySchemes, undefined);
    assert.ok(openApi.paths["/v1/alerts"].get.parameters.some((p: { name: string }) => p.name === "bulletin_type"));
    const verifParam = openApi.paths["/v1/alerts"].get.parameters.find(
      (p: { name: string }) => p.name === "verification_status"
    );
    assert.deepEqual(verifParam?.schema?.enum, ["verified", "unverified_snippet"]);
    assert.ok(openApi.paths["/v1/alerts/point"].get.parameters.some((p: { name: string }) => p.name === "lat"));
    assert.equal("/v1/ingest/report" in openApi.paths, false);
    assert.equal("/v1/ingest/poll" in openApi.paths, false);

    const statusData = await fetch(`${base}/v1/status`).then((r) => r.json());
    assert.equal(statusData.meta.sources.nbro_landslide.status, "degraded");
    assert.equal(statusData.meta.sources.nbro_landslide.has_error, true);
    assert.equal("last_error" in statusData.meta.sources.nbro_landslide, false);
    assert.equal(statusData.meta.db_backend, "sqlite");
    assert.equal(statusData.meta.llm_providers, undefined);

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
    for (const ifNoneMatch of [etag, `W/${etag}`, `"nope", ${etag}`, "*"]) {
      const notMod = await fetch(`${base}/v1/places/LK1127/geometry`, {
        headers: { "If-None-Match": ifNoneMatch },
      });
      assert.equal(notMod.status, 304, `If-None-Match: ${ifNoneMatch} should revalidate`);
    }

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
    assert.match(capText, /<language>en<\/language>/);
    assert.match(capText, /<description>Heavy rainfall &amp; slope instability\.<\/description>/);
    assert.match(capText, /<areaDesc>Thimbirigasyaya, Colombo, Western<\/areaDesc>/);
    assert.match(
      capText,
      /<polygon>6\.90000,79\.80000 6\.90000,79\.90000 7\.00000,79\.90000 7\.00000,79\.80000 6\.90000,79\.80000<\/polygon>/
    );
    for (const [name, value] of [
      ["alert_kind", "early_warning"],
      ["bulletin_type", "landslide_ew"],
      ["hazard", "landslide"],
      ["admin_level", "ds_division"],
      ["native_level", "Level 3 \\(Red\\)"],
      ["verification_status", "verified"],
      ["affected_families", "12"],
      ["affected_persons", "45"],
      ["injured", "1"],
      ["safety_centers", "1"],
      ["unofficial_extraction", "true"],
    ]) {
      assert.match(
        capText,
        new RegExp(`<valueName>${name}</valueName>\\s*<value>${value}</value>`),
        `CAP parameter ${name} missing`
      );
    }
    const capLocalized = await fetch(`${base}/v1/alerts/cap?lang=si`).then((r) => r.text());
    assert.match(capLocalized, /<language>si<\/language>/);
    assert.match(capLocalized, /<event>නායයෑම්<\/event>/);

    const capBulletinFiltered = await fetch(`${base}/v1/alerts/cap?bulletin_type=landslide_ew`).then((r) =>
      r.text()
    );
    assert.equal(capBulletinFiltered.includes("lk-alert-1"), true);
    const capAdminFiltered = await fetch(`${base}/v1/alerts/cap?admin_level=district`).then((r) => r.text());
    assert.equal(capAdminFiltered.includes("<info>"), false);

    // Removed HTTP ingest routes return 404
    assert.equal((await fetch(`${base}/v1/ingest/report`, { method: "POST" })).status, 404);
    assert.equal((await fetch(`${base}/v1/ingest/poll`, { method: "POST" })).status, 404);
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
  const prevTursoUrl = process.env.TURSO_DATABASE_URL;
  const prevTursoToken = process.env.TURSO_AUTH_TOKEN;
  process.env.VERCEL = "1";
  process.env.DISASTER_DB_PATH = path.join(tmpDir, "vercel.sqlite");
  delete process.env.TURSO_DATABASE_URL;
  delete process.env.TURSO_AUTH_TOKEN;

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
    if (prevTursoUrl === undefined) delete process.env.TURSO_DATABASE_URL;
    else process.env.TURSO_DATABASE_URL = prevTursoUrl;
    if (prevTursoToken === undefined) delete process.env.TURSO_AUTH_TOKEN;
    else process.env.TURSO_AUTH_TOKEN = prevTursoToken;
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
    assert.deepEqual(summary.by_district, [
      {
        district: "Colombo",
        province: "Western",
        alert_count: 1,
        high_count: 1,
        affected_families: 0,
        deaths: 0,
      },
    ]);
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
  const app = createApp(store);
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
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("seed export preserves seen_urls and /v1/status caches active documents", async () => {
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

  const app = createApp(store2);
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;

  try {
    const statusRes = await fetch(`${base}/v1/status`);
    assert.match(statusRes.headers.get("cache-control") || "", /s-maxage=600/);
    const statusBody = (await statusRes.json()) as { active_documents: Array<{ id: number }> };
    assert.deepEqual(
      statusBody.active_documents.map((d) => d.id),
      [1]
    );
  } finally {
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
      assert.equal(defaultAlerts.query.limit, 500);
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

test("API validates query enums, supports pagination/district/since filters, /v1/alerts/:id, /v1/documents, ETag 304, security headers, and JSON 400/404", async () => {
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

  const app = createApp(store);
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;

  try {
    // 1. Browser-hardening headers and disabled x-powered-by
    const healthRes = await fetch(`${base}/health`);
    assert.equal(healthRes.headers.get("x-content-type-options"), "nosniff");
    assert.equal(healthRes.headers.get("referrer-policy"), "no-referrer");
    assert.equal(healthRes.headers.get("x-powered-by"), null);
    assert.equal(healthRes.headers.get("x-frame-options"), "DENY");
    assert.match(healthRes.headers.get("content-security-policy") || "", /default-src 'none'/);
    assert.match(healthRes.headers.get("permissions-policy") || "", /camera=\(\)/);
    assert.equal(healthRes.headers.get("cross-origin-opener-policy"), "same-origin");
    assert.equal(healthRes.headers.get("access-control-allow-headers"), "Content-Type, If-None-Match");
    assert.match(healthRes.headers.get("access-control-expose-headers") || "", /ETag/);
    assert.equal(healthRes.headers.get("strict-transport-security"), null);

    // HSTS is only emitted on HTTPS (including trusted proxy termination).
    const httpsHealth = await fetch(`${base}/health`, {
      headers: { "X-Forwarded-Proto": "https" },
    });
    assert.match(httpsHealth.headers.get("strict-transport-security") || "", /max-age=31536000/);

    // HTML pages get a CSP that allows their own assets and blocks framing.
    const homeRes = await fetch(`${base}/`);
    assert.match(homeRes.headers.get("content-security-policy") || "", /script-src 'self'/);
    assert.equal(homeRes.headers.get("x-frame-options"), "DENY");

    // Scalar is CDN-hosted with SRI and a per-request nonce for inline scripts.
    const docsCspRes = await fetch(`${base}/docs`);
    assert.match(docsCspRes.headers.get("content-security-policy") || "", /nonce-/);
    const docsCspHtml = await docsCspRes.text();
    assert.match(docsCspHtml, /integrity="sha384-[A-Za-z0-9+/=]+"/);
    assert.match(docsCspHtml, /crossorigin="anonymous"/);

    // 2. Strict enum / range / timestamp validation returns 400 with helpful detail
    for (const badPath of [
      "/v1/alerts?hazard=volcano",
      "/v1/alerts?severity=extreme",
      "/v1/alerts?source_system=unknown_feed",
      "/v1/alerts?admin_level=village",
      "/v1/alerts?lang=fr",
      "/v1/alerts?limit=0",
      "/v1/alerts?limit=abc",
      "/v1/alerts?offset=-1",
      "/v1/alerts?since=not-a-date",
      "/v1/alerts?district=Atlantis",
      "/v1/alerts?bulletin_type=whatever",
      "/v1/alerts?bulletin_type=thunderstorm_advisory_extra",
      "/v1/alerts?p_code=ZZZZ",
      "/v1/alerts?offset=5001",
      "/v1/alerts/geojson?hazard=invalid",
      "/v1/alerts/geojson?bulletin_type=whatever",
      "/v1/alerts/cap?source_system=invalid",
      "/v1/alerts/cap?bulletin_type=whatever",
      "/v1/alerts/cap?admin_level=village",
      "/v1/alerts/cap?lang=fr",
      "/v1/places/search?q=Colombo&level=invalid",
      "/v1/documents?source_system=invalid",
      "/v1/documents?bulletin_type=whatever",
    ]) {
      const badRes = await fetch(`${base}${badPath}`);
      assert.equal(badRes.status, 400, `Expected 400 for ${badPath}`);
      const errBody = await badRes.json();
      assert.ok(typeof errBody.detail === "string" && errBody.detail.length > 0);
    }

    // Empty query parameters remain allowed for frontend filter compatibility
    const emptyFilterRes = await fetch(`${base}/v1/alerts?hazard=&severity=&source_system=`);
    assert.equal(emptyFilterRes.status, 200);

    // The longest canonical bulletin_type must remain accepted after the length cap.
    const longestBulletin = await fetch(`${base}/v1/alerts?bulletin_type=thunderstorm_advisory`);
    assert.equal(longestBulletin.status, 200);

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

    // `since` is rounded down to the start of the minute so millisecond
    // precision cannot mint unbounded distinct CDN cache keys.
    const millisSince = await fetch(
      `${base}/v1/alerts?since=2099-01-01T00:00:30.123Z`
    ).then((r) => r.json());
    assert.equal(millisSince.query.since, "2099-01-01T00:00:00.000Z");
    assert.equal(millisSince.alert_count, 0);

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

    // 8. Unknown /v1/* route returns JSON 404
    const unknownRes = await fetch(`${base}/v1/does-not-exist`);
    assert.equal(unknownRes.status, 404);
    assert.match(unknownRes.headers.get("content-type") || "", /application\/json/);
    assert.equal((await unknownRes.json()).detail, "Endpoint not found.");

    // 9. OpenAPI spec documents public routes and omits removed ingest routes
    const openApi = await fetch(`${base}/openapi.json`).then((r) => r.json());
    assert.ok("/v1/alerts/{id}" in openApi.paths);
    assert.ok("/v1/documents" in openApi.paths);
    assert.equal("/v1/ingest/poll" in openApi.paths, false);
    assert.equal("/v1/ingest/report" in openApi.paths, false);
  } finally {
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

test("river_basin alerts are included in /v1/alerts district/province filters, /v1/summary by_district, and CAP Met category", async () => {
  const placesPath = path.resolve(process.cwd(), "data", "places.json");
  const allPlaces = loadPlacesFromFile(placesPath);
  const kelani = allPlaces.find((p) => p.p_code === "LK-RIV-KELANI");
  assert.ok(kelani, "Expected LK-RIV-KELANI in data/places.json");

  const store = await DisasterStore.create(
    {
      places: allPlaces,
      documents: [
        {
          id: 1,
          source_system: "irrigation_flood",
          bulletin_type: "river_flood_warning",
          scope_key: "kelaniganga",
          source_url: "https://www.dmc.gov.lk/kelani.pdf",
          content_hash: "kelani-hash",
          issued_at: sqlUtcOffset(-1),
          expires_at: sqlUtcOffset(47),
          is_superseded: 0,
          headline_summary: "Extended flood warning for Kelani Ganga Basin.",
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
          province_name: "River Basins",
          district_pcode: null,
          district_name: null,
          ds_pcode: kelani.p_code,
          ds_name: kelani.name_en,
          hazard: "flood",
          severity: "high",
          native_level: "Colour – Red",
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
          reason: "Kelani Ganga basin major flood warning.",
          source_snippet: "Kelani Ganga Basin",
          verification_status: "verified",
        },
      ],
      audit_rejected: [],
      system_status: [],
      alert_events: [],
    },
    null
  );

  await withServer(store, async (base) => {
    // /v1/alerts?district=Colombo includes overlapping Kelani Ganga basin alert
    const colomboAlerts = await fetch(`${base}/v1/alerts?district=Colombo`).then((r) => r.json());
    assert.equal(colomboAlerts.alert_count, 1);
    assert.equal(colomboAlerts.alerts[0].admin_level, "river_basin");
    assert.equal(colomboAlerts.alerts[0].river_basin, "Kelani Ganga");

    // Non-overlapping district (Jaffna) does NOT receive Kelani Ganga alert
    const jaffnaAlerts = await fetch(`${base}/v1/alerts?district=Jaffna`).then((r) => r.json());
    assert.equal(jaffnaAlerts.alert_count, 0);

    // Explicit admin_level=district excludes river_basin rows
    const districtOnly = await fetch(`${base}/v1/alerts?district=Colombo&admin_level=district`).then((r) =>
      r.json()
    );
    assert.equal(districtOnly.alert_count, 0);

    // /v1/alerts?province=Western includes overlapping Kelani Ganga basin alert
    const westernAlerts = await fetch(`${base}/v1/alerts?province=Western`).then((r) => r.json());
    assert.equal(westernAlerts.alert_count, 1);
    assert.equal(westernAlerts.alerts[0].river_basin, "Kelani Ganga");

    // /v1/summary includes Colombo in by_district while keeping total_alerts === 1
    const summary = await fetch(`${base}/v1/summary`).then((r) => r.json());
    assert.equal(summary.total_alerts, 1);
    const colomboBucket = summary.by_district.find((d: { district: string }) => d.district === "Colombo");
    assert.ok(colomboBucket, "Colombo should appear in /v1/summary by_district for overlapping Kelani Ganga alert");
    assert.equal(colomboBucket.alert_count, 1);
    assert.equal(colomboBucket.high_count, 1);

    // /v1/alerts/cap classifies flood alerts under CAP category 'Met'
    const capXml = await fetch(`${base}/v1/alerts/cap`).then((r) => r.text());
    assert.match(capXml, /<category>Met<\/category>/);
    assert.doesNotMatch(capXml, /<category>Geo<\/category>/);
  });
});

test("/v1/alerts/place resolves river basins to DS-division flood & water-level alerts, resolves station aliases, and avoids cross-basin leakage", async () => {
  const issuedSql = sqlUtcOffset(-1);
  const expiresSql = sqlUtcOffset(47);
  const seedPlaces: PlaceRecord[] = [
    {
      p_code: "LK6",
      admin_level: "province",
      name_en: "North Western",
      normalized_name: "northwestern",
      province_pcode: "LK6",
      province_name: "North Western",
      district_pcode: null,
      district_name: null,
      min_lon: 79.7,
      min_lat: 7.2,
      max_lon: 80.6,
      max_lat: 8.3,
      geometry: makePolygon(79.7, 7.2, 80.6, 8.3),
    },
    {
      p_code: "LK61",
      admin_level: "district",
      name_en: "Kurunegala",
      normalized_name: "kurunegala",
      province_pcode: "LK6",
      province_name: "North Western",
      district_pcode: "LK61",
      district_name: "Kurunegala",
      min_lon: 79.9,
      min_lat: 7.3,
      max_lon: 80.5,
      max_lat: 8.1,
      geometry: makePolygon(79.9, 7.3, 80.5, 8.1),
    },
    {
      p_code: "LK62",
      admin_level: "district",
      name_en: "Puttalam",
      normalized_name: "puttalam",
      province_pcode: "LK6",
      province_name: "North Western",
      district_pcode: "LK62",
      district_name: "Puttalam",
      min_lon: 79.7,
      min_lat: 7.4,
      max_lon: 80.1,
      max_lat: 8.3,
      geometry: makePolygon(79.7, 7.4, 80.1, 8.3),
    },
    {
      p_code: "LK6133",
      admin_level: "ds_division",
      name_en: "Wariyapola",
      normalized_name: "wariyapola",
      province_pcode: "LK6",
      province_name: "North Western",
      district_pcode: "LK61",
      district_name: "Kurunegala",
      min_lon: 80.15,
      min_lat: 7.55,
      max_lon: 80.32,
      max_lat: 7.72,
      geometry: makePolygon(80.15, 7.55, 80.32, 7.72),
    },
    {
      p_code: "LK6124",
      admin_level: "ds_division",
      name_en: "Rasnayakapura",
      normalized_name: "rasnayakapura",
      province_pcode: "LK6",
      province_name: "North Western",
      district_pcode: "LK61",
      district_name: "Kurunegala",
      min_lon: 80.0,
      min_lat: 7.65,
      max_lon: 80.15,
      max_lat: 7.8,
      geometry: makePolygon(80.0, 7.65, 80.15, 7.8),
    },
    {
      p_code: "LK6212",
      admin_level: "ds_division",
      name_en: "Karuwalagaswewa",
      normalized_name: "karuwalagaswewa",
      province_pcode: "LK6",
      province_name: "North Western",
      district_pcode: "LK62",
      district_name: "Puttalam",
      min_lon: 79.88,
      min_lat: 7.95,
      max_lon: 80.05,
      max_lat: 8.12,
      geometry: makePolygon(79.88, 7.95, 80.05, 8.12),
    },
    {
      p_code: "LK-RIV-DEDURU",
      admin_level: "river_basin",
      name_en: "Deduru Oya",
      normalized_name: "deduruoya",
      province_pcode: "LK-RIV",
      province_name: "Sri Lanka River Basins",
      district_pcode: null,
      district_name: null,
      min_lon: 79.77,
      min_lat: 7.33,
      max_lon: 80.59,
      max_lat: 7.86,
      geometry: makePolygon(79.77, 7.33, 80.59, 7.86),
    },
    {
      p_code: "LK-RIV-KALA",
      admin_level: "river_basin",
      name_en: "Kala Oya",
      normalized_name: "kalaoya",
      province_pcode: "LK-RIV",
      province_name: "Sri Lanka River Basins",
      district_pcode: null,
      district_name: null,
      min_lon: 79.82,
      min_lat: 7.9,
      max_lon: 80.6,
      max_lat: 8.35,
      geometry: makePolygon(79.82, 7.9, 80.6, 8.35),
    },
    {
      p_code: "LK-RIV-MI",
      admin_level: "river_basin",
      name_en: "Mi Oya",
      normalized_name: "mioya",
      province_pcode: "LK-RIV",
      province_name: "Sri Lanka River Basins",
      district_pcode: null,
      district_name: null,
      min_lon: 79.8,
      min_lat: 7.85,
      max_lon: 80.4,
      max_lat: 8.15,
      geometry: makePolygon(79.8, 7.85, 80.4, 8.15),
    },
  ];

  const store = await DisasterStore.create(
    {
      places: seedPlaces,
      documents: [
        {
          id: 1,
          source_system: "irrigation_flood",
          bulletin_type: "river_flood_warning",
          scope_key: "deduruoya",
          source_url: "https://www.dmc.gov.lk/images/dmcreports/Deduru_Oya_Flood_Warning_-_NO_02.pdf",
          content_hash: "deduru-no2-hash",
          issued_at: issuedSql,
          expires_at: expiresSql,
          is_superseded: 0,
          headline_summary: "Major flood warning for Deduru Oya basin.",
          headline_summary_si: null,
          headline_summary_ta: null,
        },
        {
          id: 2,
          source_system: "irrigation_hydrology",
          bulletin_type: "water_level_report",
          scope_key: null,
          source_url: "https://www.dmc.gov.lk/images/dmcreports/Water_level_2026.pdf",
          content_hash: "wl-moragaswewa-hash",
          issued_at: issuedSql,
          expires_at: expiresSql,
          is_superseded: 0,
          headline_summary: "Water level report: Moragaswewa at Major Flood.",
          headline_summary_si: null,
          headline_summary_ta: null,
        },
        {
          id: 3,
          source_system: "irrigation_flood",
          bulletin_type: "river_flood_warning",
          scope_key: "kalaoya",
          source_url: "https://www.dmc.gov.lk/images/dmcreports/Kala_Oya_No_02.pdf",
          content_hash: "kala-no2-hash",
          issued_at: issuedSql,
          expires_at: expiresSql,
          is_superseded: 0,
          headline_summary: "Minor flood warning for Kala Oya basin.",
          headline_summary_si: null,
          headline_summary_ta: null,
        },
      ],
      alerts: [
        {
          id: 1,
          document_id: 1,
          source_system: "irrigation_flood",
          admin_level: "ds_division",
          province_pcode: "LK6",
          province_name: "North Western",
          district_pcode: "LK61",
          district_name: "Kurunegala",
          ds_pcode: "LK6133",
          ds_name: "Wariyapola",
          hazard: "flood",
          severity: "high",
          native_level: "Colour – Red",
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
          reason: "Deduru Oya major flood warning.",
          source_snippet: "Wariyapola, Nikaweratiya, Mahawa",
          verification_status: "verified",
        },
        {
          id: 2,
          document_id: 2,
          source_system: "irrigation_hydrology",
          admin_level: "ds_division",
          province_pcode: "LK6",
          province_name: "North Western",
          district_pcode: "LK61",
          district_name: "Kurunegala",
          ds_pcode: "LK6124",
          ds_name: "Rasnayakapura",
          hazard: "flood",
          severity: "high",
          native_level: "Major Flood",
          affected_families: null,
          affected_persons: null,
          deaths: null,
          injured: null,
          missing: null,
          houses_fully_damaged: null,
          houses_partially_damaged: null,
          safety_centers: null,
          rainfall_mm: 0,
          water_level_m: 7.03,
          reason: "Moragaswewa station on Deduru Oya at Major Flood level.",
          source_snippet: "Deduru Oya | Moragaswewa | m | 4.75 | 6.00 | 7.00 | 7.10 | 7.03 | Major Flood",
          verification_status: "verified",
        },
        {
          id: 3,
          document_id: 3,
          source_system: "irrigation_flood",
          admin_level: "ds_division",
          province_pcode: "LK6",
          province_name: "North Western",
          district_pcode: "LK62",
          district_name: "Puttalam",
          ds_pcode: "LK6212",
          ds_name: "Karuwalagaswewa",
          hazard: "flood",
          severity: "low",
          native_level: "Colour – Amber",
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
          reason: "Kala Oya minor flood warning.",
          source_snippet: "Rajanganaya, Nochchiyagama, Vanathavilluwa and Karuwalagaswewa",
          verification_status: "verified",
        },
      ],
      audit_rejected: [],
      system_status: [],
      alert_events: [],
    },
    null
  );

  await withServer(store, async (base) => {
    // 1. Deduru Oya AND Daduru Oya alias return both the DS-division warning AND Moragaswewa water-level alert
    for (const q of ["Deduru Oya", "Daduru Oya"]) {
      const res = await fetch(`${base}/v1/alerts/place?name=${encodeURIComponent(q)}`).then((r) => r.json());
      assert.equal(res.resolved_location.p_code, "LK-RIV-DEDURU");
      assert.equal(res.has_active_warning, true);
      assert.equal(res.alert_count, 2);
      assert.ok(res.alerts.every((a: { river_basin: string | null }) => a.river_basin === "Deduru Oya"));
    }

    // 2. Kala Oya returns Karuwalagaswewa Amber alert with river_basin="Kala Oya"
    const kalaRes = await fetch(`${base}/v1/alerts/place?name=Kala%20Oya`).then((r) => r.json());
    assert.equal(kalaRes.resolved_location.p_code, "LK-RIV-KALA");
    assert.equal(kalaRes.alert_count, 1);
    assert.equal(kalaRes.alerts[0].ds_division, "Karuwalagaswewa");
    assert.equal(kalaRes.alerts[0].river_basin, "Kala Oya");

    // 3. Neighboring Mi Oya (whose polygon overlaps Karuwalagaswewa) MUST NOT receive Kala Oya's scoped alert
    const miRes = await fetch(`${base}/v1/alerts/place?name=Mi%20Oya`).then((r) => r.json());
    assert.equal(miRes.resolved_location.p_code, "LK-RIV-MI");
    assert.equal(miRes.alert_count, 0);

    // 4. Station alias Moragaswewa resolves to Rasnayakapura DS division and returns its Major Flood alert
    const stationRes = await fetch(`${base}/v1/alerts/place?name=Moragaswewa`).then((r) => r.json());
    assert.equal(stationRes.resolved_location.p_code, "LK6124");
    assert.equal(stationRes.resolved_location.name, "Rasnayakapura");
    assert.equal(stationRes.alert_count, 1);
    assert.equal(stationRes.alerts[0].river_basin, "Deduru Oya");

    // 5. CAP XML preserves DS division name alongside basin name
    const capXml = await fetch(`${base}/v1/alerts/cap`).then((r) => r.text());
    assert.match(capXml, /<areaDesc>Wariyapola, Deduru Oya Basin, Kurunegala, North Western<\/areaDesc>/);
  });
});

test("OpenAPI spec matches live endpoint schemas, error codes, and developer guidance", async () => {
  const store = await buildTestStore();
  await withServer(store, async (base) => {
    const spec = await fetch(`${base}/openapi.json`).then((r) => r.json());
    const docsHtml = await fetch(`${base}/docs`).then((r) => r.text());

    // Servers uses relative root '/' by default so cached specs cannot be poisoned by proxy headers
    assert.equal(spec.servers?.[0]?.url, "/");

    // Rich top-level guide sections for Scalar sidebar
    const desc: string = spec.info?.description ?? "";
    assert.match(desc, /Unofficial Feed & Life-Safety Disclaimer/);
    assert.match(desc, /## Access, CORS & Caching/);
    assert.match(desc, /## Error Codes & Response Format/);
    assert.match(desc, /## Data Model & Domain Semantics/);
    assert.match(desc, /## Usage Patterns/);
    assert.match(desc, /native_level/);
    assert.match(desc, /Kala\+Oya/);

    // /v1/alerts/{id} documents the real { alert, meta } wrapper
    assert.equal(
      spec.paths["/v1/alerts/{id}"].get.responses["200"].content["application/json"].schema.$ref,
      "#/components/schemas/SingleAlertResponse"
    );
    assert.ok(spec.components.schemas.SingleAlertResponse.properties.alert);
    assert.ok(spec.components.schemas.SingleAlertResponse.properties.meta);

    // Previously empty or incomplete 200 schemas are now fully defined
    assert.equal(
      spec.paths["/v1/alerts/place"].get.responses["200"].content["application/json"].schema.$ref,
      "#/components/schemas/PlaceAlertsResponse"
    );
    assert.ok(spec.components.schemas.PlaceAlertsResponse.properties.resolved_location);
    assert.ok(spec.components.schemas.PlaceAlertsResponse.properties.resolved_locations);

    assert.equal(
      spec.paths["/v1/alerts/province"].get.responses["200"].content["application/json"].schema.$ref,
      "#/components/schemas/ProvinceAlertsResponse"
    );
    assert.equal(
      spec.paths["/v1/places/search"].get.responses["200"].content["application/json"].schema.$ref,
      "#/components/schemas/PlaceSearchResponse"
    );
    assert.equal(
      spec.paths["/v1/places/{p_code}/geometry"].get.responses["200"].content["application/geo+json"].schema.$ref,
      "#/components/schemas/PlaceGeometryFeature"
    );

    // GeoJSON FeatureCollection includes meta & feature id
    assert.ok(spec.components.schemas.GeoJsonFeatureCollection.properties.meta);
    assert.ok(spec.components.schemas.GeoJsonFeatureCollection.properties.features.items.properties.id);

    // AlertItem includes optional geometry & verification_status enum; PointAlertsResponse includes marine fields
    assert.ok(spec.components.schemas.AlertItem.properties.geometry);
    assert.deepEqual(spec.components.schemas.AlertItem.properties.verification_status.enum, [
      "verified",
      "unverified_snippet",
    ]);
    assert.ok(spec.components.schemas.PointAlertsResponse.properties.resolved_location.properties.marine_pcode);
    assert.ok(spec.components.schemas.PointAlertsResponse.properties.resolved_location.properties.covering_zones);

    // bulletin_type query param exposes canonical enum values
    const btParam = spec.paths["/v1/alerts"].get.parameters.find(
      (p: { name: string }) => p.name === "bulletin_type"
    );
    assert.ok(Array.isArray(btParam?.schema?.enum));
    assert.ok(btParam.schema.enum.includes("river_flood_warning"));
    assert.ok(btParam.schema.enum.includes("water_level_report"));

    // ErrorDetail schema wired on 400 / 404 / 503 responses + 304 on ETag routes
    assert.equal(
      spec.paths["/v1/alerts/point"].get.responses["503"].content["application/json"].schema.$ref,
      "#/components/schemas/ErrorDetail"
    );
    assert.equal(
      spec.paths["/v1/alerts/all"].get.responses["400"].content["application/json"].schema.$ref,
      "#/components/schemas/ErrorDetail"
    );
    assert.ok(spec.paths["/v1/alerts/all"].get.responses["304"]);
    assert.ok(spec.paths["/v1/alerts/geojson"].get.responses["304"]);
    assert.equal(
      spec.paths["/v1/alerts/geojson"].get.responses["400"].content["application/json"].schema.$ref,
      "#/components/schemas/ErrorDetail"
    );
    assert.equal(
      spec.paths["/v1/summary"].get.responses["400"].content["application/json"].schema.$ref,
      "#/components/schemas/ErrorDetail"
    );
    assert.equal(
      spec.paths["/v1/status"].get.responses["400"].content["application/json"].schema.$ref,
      "#/components/schemas/ErrorDetail"
    );

    // /docs configures Scalar custom header height so sticky topbar does not cover sidebar
    assert.match(docsHtml, /--scalar-custom-header-height:\s*56px/);

    // Metadata, external docs, caching response headers, and Security policy reference
    assert.ok(spec.info?.contact?.url);
    assert.ok(spec.externalDocs?.url);
    assert.match(desc, /## Security/);
    assert.ok(spec.components.headers?.ETag);
    assert.ok(spec.components.headers?.CacheControl);
    assert.equal(
      spec.paths["/v1/alerts"].get.responses["200"].headers.ETag.$ref,
      "#/components/headers/ETag"
    );
    assert.equal(
      spec.paths["/v1/alerts"].get.responses["304"].headers.ETag.$ref,
      "#/components/headers/ETag"
    );
  });
});

test("Security hardening: rate limiting returns 429, normalization stays linear-time, GeoJSON preserves content-type, and workflows declare read-only permissions", async () => {
  // 1. Rate limiting protects routes including /, /map, /favicon.ico, and /v1/*
  const store = await buildTestStore();
  const limitedApp = createApp(store, { rateLimitMax: 2, rateLimitWindowMs: 60_000 });
  const server = await new Promise<ReturnType<typeof limitedApp.listen>>((resolve) => {
    const s = limitedApp.listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    const addr = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${addr.port}`;

    const first = await fetch(`${base}/v1/places/LK1127/geometry`);
    assert.equal(first.status, 200);
    assert.match(first.headers.get("content-type") || "", /application\/geo\+json/);
    assert.ok(first.headers.get("etag"));
    assert.ok(first.headers.get("ratelimit") || first.headers.get("ratelimit-limit"));

    const second = await fetch(`${base}/health`);
    assert.equal(second.status, 200);

    const third = await fetch(`${base}/`);
    assert.equal(third.status, 429);
    const rateLimitedBody = (await third.json()) as { detail: string };
    assert.match(rateLimitedBody.detail, /Too many requests/i);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }

  // 2. normalizeName and extractParenNorms run in linear time on pathological inputs
  assert.equal(normalizeName("Kandy (Four Gravets) 2"), "kandy");
  assert.deepEqual(extractParenNorms("Kandy (Four Gravets) (Central)"), ["fourgravets", "central"]);
  const pathological = "(".repeat(50_000) + " ".repeat(50_000) + "a";
  const startMs = performance.now();
  assert.equal(normalizeName(pathological), "");
  assert.deepEqual(extractParenNorms(pathological), []);
  const elapsedMs = performance.now() - startMs;
  assert.ok(elapsedMs < 50, `Expected linear-time normalization (<50ms), got ${elapsedMs.toFixed(2)}ms`);

  // 3. GitHub Actions workflows explicitly restrict token permissions to contents: read
  for (const wf of [
    ".github/workflows/ci.yml",
    ".github/workflows/scrape-and-sync.yml",
    ".github/workflows/security.yml",
  ]) {
    const content = fs.readFileSync(path.resolve(process.cwd(), wf), "utf8");
    assert.match(content, /^permissions:\s*\n\s+contents:\s+read\b/m);
  }
});

test("Security hardening round 2: fuzzy query limits, non-cacheable 429/errors, trust-proxy XFF spoofing defense, OpenAPI host isolation, and bounded readCache", async () => {
  const store = await buildTestStore();

  // 1. Direct server ignores spoofed X-Forwarded-For and marks 429 responses Cache-Control: no-store
  const limitedApp = createApp(store, { rateLimitMax: 2, rateLimitWindowMs: 60_000, trustProxy: false });
  const limitedServer = await new Promise<ReturnType<typeof limitedApp.listen>>((resolve) => {
    const s = limitedApp.listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    const addr = limitedServer.address() as AddressInfo;
    const base = `http://127.0.0.1:${addr.port}`;

    const r1 = await fetch(`${base}/v1/summary`, { headers: { "X-Forwarded-For": "203.0.113.1" } });
    assert.equal(r1.status, 200);
    assert.match(r1.headers.get("cache-control") || "", /s-maxage=600/);

    const r2 = await fetch(`${base}/v1/summary`, { headers: { "X-Forwarded-For": "203.0.113.2" } });
    assert.equal(r2.status, 200);

    // Rotating X-Forwarded-For MUST NOT bypass the rate limit; 429 MUST NOT be publicly cached
    const r3 = await fetch(`${base}/v1/summary`, { headers: { "X-Forwarded-For": "203.0.113.3" } });
    assert.equal(r3.status, 429);
    assert.equal(r3.headers.get("cache-control"), "no-store");
  } finally {
    await new Promise<void>((resolve, reject) =>
      limitedServer.close((err) => (err ? reject(err) : resolve()))
    );
  }

  // 2. OpenAPI spec ignores untrusted X-Forwarded-Host / X-Forwarded-Proto, and long queries return 400 + no-store
  await withServer(store, async (base) => {
    const specResp = await fetch(`${base}/openapi.json`, {
      headers: {
        "X-Forwarded-Host": "evil.example",
        "X-Forwarded-Proto": "javascript",
      },
    });
    assert.equal(specResp.status, 200);
    const specText = await specResp.text();
    assert.equal(specText.includes("evil.example"), false);
    const specJson = JSON.parse(specText) as { servers: Array<{ url: string }> };
    assert.equal(specJson.servers[0]?.url, "/");

    const longInput = "a".repeat(250);
    for (const url of [
      `${base}/v1/alerts/place?name=${longInput}`,
      `${base}/v1/alerts/province?name=${longInput}`,
      `${base}/v1/places/search?q=${longInput}`,
      `${base}/v1/alerts?p_code=${longInput}`,
      `${base}/v1/documents?bulletin_type=${longInput}`,
    ]) {
      const resp = await fetch(url);
      assert.equal(resp.status, 400, `Expected 400 for ${url}`);
      assert.equal(resp.headers.get("cache-control"), "no-store");
    }
  });

  // 3. Direct fuzzy matcher stays fast on multi-kilobyte inputs
  const hugeA = "x".repeat(5_000);
  const hugeB = "y".repeat(5_000);
  const start = performance.now();
  assert.deepEqual(resolvePlacesByName(store.allPlaces, hugeA, ["ds_division"]), []);
  assert.equal(fuzzyScore(hugeA, hugeB), 0);
  assert.ok(performance.now() - start < 50);

  // 3b. Crafted max-length input stays cheap (CWE-407): the O(n) overlap
  // pre-filter must reject gibberish before Levenshtein runs for every place.
  const gibberish = "zqxjvkw".repeat(15).slice(0, 100);
  const fuzzyStart = performance.now();
  for (let i = 0; i < 20; i++) {
    const matches = resolvePlacesByName(store.allPlaces, gibberish, [
      "district",
      "ds_division",
      "river_basin",
      "marine_zone",
    ]);
    assert.deepEqual(matches, []);
  }
  const perCallMs = (performance.now() - fuzzyStart) / 20;
  assert.ok(perCallMs < 25, `Crafted fuzzy query took ${perCallMs.toFixed(2)}ms per call`);
  assert.equal(fuzzyScore("zzzzzzzz", "colombo"), 0);
  assert.ok(fuzzyScore("colomboo", "colombo") >= 80, "Typos must still match");

  // 4. Read cache stays strictly bounded (<= 256 entries) even under 350 distinct filter keys
  const cachedStore = await DisasterStore.create(
    {
      places: [],
      documents: [],
      alerts: [],
      audit_rejected: [],
      system_status: [],
      alert_events: [],
    },
    { url: null, readCacheTtlMs: 60_000 }
  );
  try {
    for (let i = 0; i < 350; i++) {
      await cachedStore.queryFilteredAlerts({ p_code: `LK99${i}` });
    }
    assert.ok(
      cachedStore.readCacheSize <= 256,
      `Expected readCacheSize <= 256, got ${cachedStore.readCacheSize}`
    );
  } finally {
    cachedStore.close();
  }
});

test("/v1/status exposes active unverified alerts, failed URLs backoff diagnostics, ETag updates, and OpenAPI schema", async () => {
  const store = await buildTestStore();
  const now = Date.now();
  const pad = (n: number) => String(n).padStart(2, "0");
  const toUtcSql = (ms: number) => {
    const d = new Date(ms);
    return (
      `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ` +
      `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`
    );
  };
  const issuedNow = toUtcSql(now - 3600_000);
  const expiresFuture = toUtcSql(now + 24 * 3600_000);
  const expiresPast = toUtcSql(now - 3600_000);
  const longSnippet = "Deep-sea cyclone warning ".repeat(20).trim();

  await store.withWriteLock(async () => {
    // 1. Active document with 1 unverified alert
    const activeDoc = await store.insertDocument({
      source_system: "meteo_advisory",
      bulletin_type: "marine_advisory",
      source_url: "https://www.dmc.gov.lk/active-marine.pdf",
      content_hash: "active-marine-hash",
      issued_at: issuedNow,
      expires_at: expiresFuture,
      headline_summary: "Active marine cyclone warning",
      headline_summary_si: null,
      headline_summary_ta: null,
    });
    await store.insertAlert({
      document_id: activeDoc.id,
      source_system: "meteo_advisory",
      admin_level: "marine_zone",
      province_pcode: "LK-MARINE",
      province_name: "Sri Lanka Sea Areas",
      district_pcode: null,
      district_name: null,
      ds_pcode: "LK-M00",
      ds_name: "Sri Lanka Deep Sea",
      hazard: "strong_wind",
      severity: "high",
      native_level: "Warning",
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
      reason: "Deep sea warning",
      source_snippet: longSnippet,
      verification_status: "unverified_snippet",
    });

    // 2. Superseded document with 1 historical unverified alert (must count in total only)
    const supersededDoc = await store.insertDocument({
      source_system: "irrigation_flood",
      bulletin_type: "river_flood_warning",
      source_url: "https://www.dmc.gov.lk/superseded-flood.pdf",
      content_hash: "superseded-flood-hash",
      issued_at: issuedNow,
      expires_at: expiresFuture,
      is_superseded: 1,
      headline_summary: "Old flood warning",
      headline_summary_si: null,
      headline_summary_ta: null,
    });
    await store.insertAlert({
      document_id: supersededDoc.id,
      source_system: "irrigation_flood",
      admin_level: "ds_division",
      province_pcode: "LK8",
      province_name: "Uva",
      district_pcode: "LK81",
      district_name: "Badulla",
      ds_pcode: "LK8103",
      ds_name: "Meegahakiula",
      hazard: "flood",
      severity: "low",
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
      water_level_m: null,
      reason: "Old minor flood",
      source_snippet: "Old flood snippet",
      verification_status: "unverified_snippet",
    });

    // 3. Expired document with 1 historical unverified alert (must count in total only)
    const expiredDoc = await store.insertDocument({
      source_system: "nbro_landslide",
      bulletin_type: "landslide_ew",
      source_url: "https://www.dmc.gov.lk/expired-landslide.pdf",
      content_hash: "expired-landslide-hash",
      issued_at: toUtcSql(now - 72 * 3600_000),
      expires_at: expiresPast,
      headline_summary: "Expired landslide warning",
      headline_summary_si: null,
      headline_summary_ta: null,
    });
    await store.insertAlert({
      document_id: expiredDoc.id,
      source_system: "nbro_landslide",
      admin_level: "district",
      province_pcode: "LK8",
      province_name: "Uva",
      district_pcode: "LK81",
      district_name: "Badulla",
      ds_pcode: null,
      ds_name: null,
      hazard: "landslide",
      severity: "high",
      native_level: "Level 2",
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
      reason: "Expired landslide",
      source_snippet: "Expired landslide snippet",
      verification_status: "unverified_snippet",
    });

    // 4. Two failed URLs: one actively in backoff (future), one past retry window
    await store.recordFailedUrl(
      "https://www.dmc.gov.lk/broken-quality-guard.pdf",
      "Extraction quality guard: 0 valid alerts staged for landslide_ew",
      now
    );
    await store.recordFailedUrl(
      "https://www.dmc.gov.lk/past-retry.pdf",
      "HTTP 503 fetching PDF",
      now - 4 * 3600_000
    );
  });

  await withServer(store, async (base) => {
    const firstResp = await fetch(`${base}/v1/status`);
    assert.equal(firstResp.status, 200);
    const firstEtag = firstResp.headers.get("etag");
    assert.ok(firstEtag, "/v1/status must return an ETag");
    const data = await firstResp.json();

    assert.equal(data.unverified_alerts_count, 1);
    assert.equal(data.unverified_alerts_total, 3);
    assert.equal(data.unverified_alerts_recent.length, 1);
    assert.equal(data.unverified_alerts_recent[0].place, "Sri Lanka Deep Sea");
    assert.equal(data.unverified_alerts_recent[0].bulletin_type, "marine_advisory");
    assert.equal(data.unverified_alerts_recent[0].verification_status, "unverified_snippet");
    assert.ok(data.unverified_alerts_recent[0].source_snippet.length <= 240);
    assert.match(data.unverified_alerts_recent[0].issued_at, /\+05:30$/);

    assert.equal(data.failed_urls_count, 2);
    assert.equal(data.failed_urls_backoff_count, 1);
    assert.equal(data.failed_urls_recent.length, 2);
    assert.equal(data.failed_urls_recent[0].url, "https://www.dmc.gov.lk/broken-quality-guard.pdf");
    assert.equal(data.failed_urls_recent[0].in_backoff, true);
    assert.equal(data.failed_urls_recent[0].has_error, true);
    assert.equal("last_error" in data.failed_urls_recent[0], false);
    assert.match(data.failed_urls_recent[0].next_retry_at, /\+05:30$/);
    assert.equal(data.failed_urls_recent[1].url, "https://www.dmc.gov.lk/past-retry.pdf");
    assert.equal(data.failed_urls_recent[1].in_backoff, false);
    // Raw upstream/model error text must never reach the public status payload.
    assert.equal(JSON.stringify(data).includes("Extraction quality guard"), false);

    // Recording another failed URL must invalidate the /v1/status ETag
    await store.withWriteLock(async () => {
      await store.recordFailedUrl("https://www.dmc.gov.lk/new-failure.pdf", "Parse error", now + 60_000);
    });
    const secondResp = await fetch(`${base}/v1/status`, {
      headers: { "If-None-Match": firstEtag },
    });
    assert.equal(secondResp.status, 200, "Failed URL mutation must invalidate ETag");
    assert.notEqual(secondResp.headers.get("etag"), firstEtag);
    const secondData = await secondResp.json();
    assert.equal(secondData.failed_urls_count, 3);
    assert.equal(secondData.failed_urls_backoff_count, 2);

    // OpenAPI StatusResponse schema documents all new diagnostic fields
    const spec = await fetch(`${base}/openapi.json`).then((r) => r.json());
    const statusProps = spec.components.schemas.StatusResponse.properties;
    for (const key of [
      "unverified_alerts_count",
      "unverified_alerts_total",
      "unverified_alerts_recent",
      "failed_urls_count",
      "failed_urls_backoff_count",
      "failed_urls_recent",
    ]) {
      assert.ok(key in statusProps, `StatusResponse schema missing ${key}`);
    }
  });
});

test("include_sitrep=false separates live early warnings from DMC SitRep and /v1/situation-report exposes cumulative totals", async () => {
  const store = await buildTestStore();
  await store.withWriteLock(async () => {
    const sitrepDoc = await store.insertDocument({
      source_system: "dmc_sitrep",
      bulletin_type: "sitrep",
      source_url: "https://www.dmc.gov.lk/images/dmcreports/Situation_Report_live.pdf",
      content_hash: "sitrep-live-hash-1",
      issued_at: sqlUtcOffset(-1),
      expires_at: sqlUtcOffset(47),
      is_superseded: 0,
      headline_summary: "Cumulative DMC situation report across affected districts.",
      headline_summary_si: null,
      headline_summary_ta: null,
    });
    await store.insertAlert({
      document_id: sitrepDoc.id,
      source_system: "dmc_sitrep",
      admin_level: "district",
      province_pcode: "LK1",
      province_name: "Western",
      district_pcode: "LK11",
      district_name: "Colombo",
      ds_pcode: null,
      ds_name: null,
      hazard: "heavy_rain",
      severity: "high",
      native_level: "Heavy Rain (10 DS Divisions)",
      affected_families: 1204,
      affected_persons: 3771,
      deaths: 0,
      injured: 0,
      missing: 0,
      houses_fully_damaged: 0,
      houses_partially_damaged: 60,
      safety_centers: 6,
      rainfall_mm: null,
      water_level_m: null,
      reason: "Heavy rain and strong winds across 10 DS Divisions.",
      source_snippet: "District Total 1204 3771 0 0 0 0 60 0 0 6 88 265",
      verification_status: "verified",
    });
  });

  await withServer(store, async (base) => {
    // 1. Default API preserves backwards compatibility (returns both live warning + sitrep) and orders early_warning first
    const defaultAlerts = await fetch(`${base}/v1/alerts`).then((r) => r.json());
    assert.equal(defaultAlerts.alert_count, 2);
    assert.equal(defaultAlerts.alerts[0].alert_kind, "early_warning");
    assert.equal(defaultAlerts.alerts[1].alert_kind, "situation_report");
    const sitrepItem = defaultAlerts.alerts[1];
    const liveItem = defaultAlerts.alerts[0];
    assert.equal(sitrepItem.source_system, "dmc_sitrep");
    assert.equal(liveItem.source_system, "nbro_landslide");
    assert.match(sitrepItem.reason, /^Cumulative DMC Situation Report across 10 DS Divisions/);
    assert.match(sitrepItem.reason, /individual DS divisions not listed by DMC/);
    assert.match(sitrepItem.reason, /Safety centers: 6 \(88 families, 265 persons\)/);

    const capDefault = await fetch(`${base}/v1/alerts/cap`).then((r) => r.text());
    assert.match(capDefault, /<valueName>alert_kind<\/valueName>\s*<value>early_warning<\/value>/);
    assert.match(capDefault, /<valueName>alert_kind<\/valueName>\s*<value>situation_report<\/value>/);
    assert.match(capDefault, /<urgency>Immediate<\/urgency>\s*<severity>Severe<\/severity>\s*<certainty>Likely<\/certainty>/);
    assert.match(capDefault, /<urgency>Immediate<\/urgency>\s*<severity>Severe<\/severity>\s*<certainty>Observed<\/certainty>/);
    assert.match(capDefault, /<valueName>bulletin_type<\/valueName>\s*<value>sitrep<\/value>/);
    assert.match(capDefault, /<valueName>affected_families<\/valueName>\s*<value>1204<\/value>/);

    // 2. include_sitrep=false excludes dmc_sitrep across /v1/alerts, /geojson, /point, /place, /province, /cap, /summary
    const liveOnly = await fetch(`${base}/v1/alerts?include_sitrep=false`).then((r) => r.json());
    assert.equal(liveOnly.alert_count, 1);
    assert.equal(liveOnly.query.include_sitrep, false);
    assert.equal(liveOnly.alerts[0].alert_kind, "early_warning");

    const geoLiveOnly = await fetch(`${base}/v1/alerts/geojson?include_sitrep=false`).then((r) => r.json());
    assert.equal(geoLiveOnly.features.length, 1);
    assert.equal(geoLiveOnly.features[0].properties.alert_kind, "early_warning");

    // Point in Colombo DS (no direct DS warning, only district SitRep)
    const colomboDefaultPoint = await fetch(`${base}/v1/alerts/point?lat=6.95&lon=79.75`).then((r) => r.json());
    assert.equal(colomboDefaultPoint.has_active_warning, true);
    assert.equal(colomboDefaultPoint.has_live_warning, false);
    assert.equal(colomboDefaultPoint.has_situation_report, true);

    const colomboLivePoint = await fetch(`${base}/v1/alerts/point?lat=6.95&lon=79.75&include_sitrep=false`).then((r) =>
      r.json()
    );
    assert.equal(colomboLivePoint.has_active_warning, false);
    assert.equal(colomboLivePoint.has_live_warning, false);
    assert.equal(colomboLivePoint.has_situation_report, false);
    assert.equal(colomboLivePoint.alert_count, 0);

    const capLive = await fetch(`${base}/v1/alerts/cap?include_sitrep=false`).then((r) => r.text());
    assert.ok(capLive.includes("lk-alert-1"));
    assert.equal(capLive.includes("dmc_sitrep"), false);

    // /v1/summary?include_sitrep=false keeps active early warning count while preserving sitrep_totals
    const summaryLive = await fetch(`${base}/v1/summary?include_sitrep=false`).then((r) => r.json());
    assert.equal(summaryLive.total_alerts, 1);
    assert.equal(summaryLive.totals.affected_families, 12);
    assert.equal(summaryLive.sitrep_totals.district_count, 1);
    assert.equal(summaryLive.sitrep_totals.affected_families, 1204);
    assert.equal(summaryLive.sitrep_totals.safe_families, 88);
    assert.equal(summaryLive.sitrep_totals.safe_persons, 265);

    // 3. Dedicated /v1/situation-report endpoint
    const sitrepResp = await fetch(`${base}/v1/situation-report?district=Colombo`);
    assert.equal(sitrepResp.status, 200);
    const sitrepEtag = sitrepResp.headers.get("etag");
    assert.ok(sitrepEtag);
    const sitrepBody = await sitrepResp.json();
    assert.equal(sitrepBody.district_count, 1);
    assert.equal(sitrepBody.totals.affected_families, 1204);
    assert.equal(sitrepBody.totals.safe_families, 88);
    assert.equal(sitrepBody.totals.safe_persons, 265);
    assert.equal(sitrepBody.districts[0].district, "Colombo");
    assert.equal(sitrepBody.districts[0].ds_divisions_count, 10);
    assert.equal(sitrepBody.districts[0].metrics.safe_families, 88);

    // ETag 304 check
    const notMod = await fetch(`${base}/v1/situation-report?district=Colombo`, {
      headers: { "If-None-Match": sitrepEtag! },
    });
    assert.equal(notMod.status, 304);

    // Unknown district rejected with 404
    assert.equal((await fetch(`${base}/v1/situation-report?district=Atlantis`)).status, 404);
  });
});

test("GET /v1/alerts/:id enforces verified, non-superseded, and active checks", async () => {
  const store = await buildTestStore();
  let unverifiedId = 0;
  let supersededId = 0;
  let expiredId = 0;
  let activeId = 0;
  await store.withWriteLock(async () => {
    const unverifiedDoc = await store.insertDocument({
      source_system: "nbro_landslide",
      bulletin_type: "landslide_ew",
      source_url: "https://www.dmc.gov.lk/unverified-sample.pdf",
      content_hash: "unverified-alert-hash-1",
      issued_at: sqlUtcOffset(-1),
      expires_at: sqlUtcOffset(47),
      is_superseded: 0,
      headline_summary: "Unverified landslide bulletin",
      headline_summary_si: null,
      headline_summary_ta: null,
    });
    const unverifiedAlert = await store.insertAlert({
      document_id: unverifiedDoc.id,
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
      reason: "Unverified fabricated warning",
      source_snippet: "Unverified source snippet for enumeration test",
      verification_status: "unverified_snippet",
    });
    unverifiedId = unverifiedAlert.id;

    const supersededDoc = await store.insertDocument({
      source_system: "nbro_landslide",
      bulletin_type: "landslide_ew",
      source_url: "https://www.dmc.gov.lk/superseded-sample.pdf",
      content_hash: "superseded-alert-hash-1",
      issued_at: sqlUtcOffset(-6),
      expires_at: sqlUtcOffset(42),
      is_superseded: 1,
      headline_summary: "Superseded landslide bulletin",
      headline_summary_si: null,
      headline_summary_ta: null,
    });
    const supersededAlert = await store.insertAlert({
      document_id: supersededDoc.id,
      source_system: "nbro_landslide",
      admin_level: "ds_division",
      province_pcode: "LK1",
      province_name: "Western",
      district_pcode: "LK11",
      district_name: "Colombo",
      ds_pcode: "LK1103",
      ds_name: "Colombo",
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
      reason: "Superseded bulletin row",
      source_snippet: "Superseded snippet",
      verification_status: "verified",
    });
    supersededId = supersededAlert.id;

    const expiredDoc = await store.insertDocument({
      source_system: "meteo_advisory",
      bulletin_type: "heavy_rain_advisory",
      source_url: "https://www.dmc.gov.lk/expired-sample.pdf",
      content_hash: "expired-alert-hash-1",
      issued_at: sqlUtcOffset(-72),
      expires_at: sqlUtcOffset(-12),
      is_superseded: 0,
      headline_summary: "Expired rain advisory",
      headline_summary_si: null,
      headline_summary_ta: null,
    });
    const expiredAlert = await store.insertAlert({
      document_id: expiredDoc.id,
      source_system: "meteo_advisory",
      admin_level: "district",
      province_pcode: "LK1",
      province_name: "Western",
      district_pcode: "LK11",
      district_name: "Colombo",
      ds_pcode: null,
      ds_name: null,
      hazard: "heavy_rain",
      severity: "low",
      native_level: "Advisory",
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
      reason: "Expired advisory row",
      source_snippet: "Expired snippet",
      verification_status: "verified",
    });
    expiredId = expiredAlert.id;

    const activeDoc = await store.insertDocument({
      source_system: "meteo_advisory",
      bulletin_type: "heavy_rain_advisory",
      source_url: "https://www.dmc.gov.lk/active-sample.pdf",
      content_hash: "active-alert-hash-1",
      issued_at: sqlUtcOffset(-1),
      expires_at: sqlUtcOffset(23),
      is_superseded: 0,
      headline_summary: "Active rain advisory",
      headline_summary_si: null,
      headline_summary_ta: null,
    });
    const activeAlert = await store.insertAlert({
      document_id: activeDoc.id,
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
      native_level: "Amber",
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
      reason: "Active verified warning",
      source_snippet: "Active snippet",
      verification_status: "verified",
    });
    activeId = activeAlert.id;
  });

  await withServer(store, async (base) => {
    // Sanity check: the unverified row exists and is reachable through the explicit opt-in list.
    const withUnverified = await fetch(`${base}/v1/alerts?include_unverified=true`).then((r) => r.json());
    assert.ok(withUnverified.alerts.some((a: { id: number }) => a.id === unverifiedId));

    const byUnverified = await fetch(`${base}/v1/alerts/${unverifiedId}`);
    assert.equal(byUnverified.status, 404, "Unverified alert must not be exposed by direct ID enumeration");
    const unverifiedBody = await byUnverified.json();
    assert.equal("alert" in unverifiedBody, false);
    assert.equal(JSON.stringify(unverifiedBody).includes("fabricated"), false);

    assert.equal(
      (await fetch(`${base}/v1/alerts/${supersededId}`)).status,
      404,
      "Superseded alert must not be exposed by direct ID lookup"
    );
    assert.equal(
      (await fetch(`${base}/v1/alerts/${expiredId}`)).status,
      404,
      "Expired alert must not be exposed by direct ID lookup"
    );
    assert.equal(
      (await fetch(`${base}/v1/alerts/${activeId}?include_unverified=true`)).status,
      400,
      "Undocumented include_unverified query parameter on /v1/alerts/:id must return 400"
    );

    const byActive = await fetch(`${base}/v1/alerts/${activeId}`);
    assert.equal(byActive.status, 200);
    const activeBody = await byActive.json();
    assert.equal(activeBody.alert.id, activeId);

    const capDefault = await fetch(`${base}/v1/alerts/cap`).then((r) => r.text());
    assert.equal(capDefault.includes("Expired advisory row"), false);
    assert.equal(capDefault.includes("Active verified warning"), true);
    const capWithExpired = await fetch(`${base}/v1/alerts/cap?include_expired=true`).then((r) => r.text());
    assert.equal(capWithExpired.includes("Expired advisory row"), true);
  });
});

test("active sitrep and drought_sitrep are not merged or double-counted by /v1/situation-report and /v1/summary", async () => {
  const store = await buildTestStore();
  await store.withWriteLock(async () => {
    const olderExpiredSitrepDoc = await store.insertDocument({
      source_system: "dmc_sitrep",
      bulletin_type: "sitrep",
      source_url: "https://www.dmc.gov.lk/images/dmcreports/Situation_Report_older_expired.pdf",
      content_hash: "sitrep-family-hash-older-expired",
      issued_at: sqlUtcOffset(-96),
      expires_at: sqlUtcOffset(-48),
      is_superseded: 0,
      headline_summary: "Older expired un-superseded DMC situation report.",
      headline_summary_si: null,
      headline_summary_ta: null,
    });
    await store.insertAlert({
      document_id: olderExpiredSitrepDoc.id,
      source_system: "dmc_sitrep",
      admin_level: "district",
      province_pcode: "LK1",
      province_name: "Western",
      district_pcode: "LK11",
      district_name: "Colombo",
      ds_pcode: null,
      ds_name: null,
      hazard: "heavy_rain",
      severity: "high",
      native_level: "Heavy Rain (8 DS Divisions)",
      affected_families: 900,
      affected_persons: 2700,
      deaths: 0,
      injured: 0,
      missing: 0,
      houses_fully_damaged: 0,
      houses_partially_damaged: 30,
      safety_centers: 4,
      rainfall_mm: null,
      water_level_m: null,
      reason: "Older cumulative report for Colombo.",
      source_snippet: "District Total 900 2700 0 0 0 0 30 0 0 4 50 150",
      verification_status: "verified",
    });

    const sitrepDoc = await store.insertDocument({
      source_system: "dmc_sitrep",
      bulletin_type: "sitrep",
      source_url: "https://www.dmc.gov.lk/images/dmcreports/Situation_Report_live.pdf",
      content_hash: "sitrep-family-hash-1",
      issued_at: sqlUtcOffset(-2),
      expires_at: sqlUtcOffset(46),
      is_superseded: 0,
      headline_summary: "Cumulative DMC situation report across affected districts.",
      headline_summary_si: null,
      headline_summary_ta: null,
    });
    await store.insertAlert({
      document_id: sitrepDoc.id,
      source_system: "dmc_sitrep",
      admin_level: "district",
      province_pcode: "LK1",
      province_name: "Western",
      district_pcode: "LK11",
      district_name: "Colombo",
      ds_pcode: null,
      ds_name: null,
      hazard: "heavy_rain",
      severity: "high",
      native_level: "Heavy Rain (10 DS Divisions)",
      affected_families: 1204,
      affected_persons: 3771,
      deaths: 0,
      injured: 0,
      missing: 0,
      houses_fully_damaged: 0,
      houses_partially_damaged: 60,
      safety_centers: 6,
      rainfall_mm: null,
      water_level_m: null,
      reason: "Heavy rain and strong winds across 10 DS Divisions.",
      source_snippet: "District Total 1204 3771 0 0 0 0 60 0 0 6 88 265",
      verification_status: "verified",
    });

    const droughtDoc = await store.insertDocument({
      source_system: "dmc_sitrep",
      bulletin_type: "drought_sitrep",
      source_url: "https://www.dmc.gov.lk/images/dmcreports/Drought_Situation_Report_live.pdf",
      content_hash: "drought-sitrep-family-hash-1",
      issued_at: sqlUtcOffset(-1),
      expires_at: sqlUtcOffset(47),
      is_superseded: 0,
      headline_summary: "Cumulative DMC drought situation report across affected districts.",
      headline_summary_si: null,
      headline_summary_ta: null,
    });
    await store.insertAlert({
      document_id: droughtDoc.id,
      source_system: "dmc_sitrep",
      admin_level: "district",
      province_pcode: "LK1",
      province_name: "Western",
      district_pcode: "LK11",
      district_name: "Colombo",
      ds_pcode: null,
      ds_name: null,
      hazard: "general_disaster",
      severity: "low",
      native_level: "Drought (10 DS Divisions)",
      affected_families: 500,
      affected_persons: 1500,
      deaths: 0,
      injured: 0,
      missing: 0,
      houses_fully_damaged: 0,
      houses_partially_damaged: 10,
      safety_centers: 2,
      rainfall_mm: null,
      water_level_m: null,
      reason: "Drought impacts across 10 DS Divisions.",
      source_snippet: "District Total 500 1500 0 0 0 0 10 0 0 2 10 30",
      verification_status: "verified",
    });
  });

  await withServer(store, async (base) => {
    const sitrepResp = await fetch(`${base}/v1/situation-report?district=Colombo`);
    assert.equal(sitrepResp.status, 200);
    const sitrep = await sitrepResp.json();

    const colomboRows = sitrep.districts.filter((d: { district: string | null }) => d.district === "Colombo");
    assert.equal(
      colomboRows.length,
      1,
      "SitRep and drought SitRep rows for the same district must not both be returned as duplicate district entries"
    );
    assert.equal(sitrep.district_count, sitrep.districts.length);

    const summedFamilies = sitrep.districts.reduce(
      (sum: number, d: { metrics?: Record<string, number> }) =>
        sum + (d.metrics?.affected_families ?? 0),
      0
    );
    assert.equal(sitrep.totals.affected_families, summedFamilies);
    assert.notEqual(
      sitrep.totals.affected_families,
      1704,
      "Must not sum sitrep and drought_sitrep totals into one national figure"
    );

    const sitrepWithExpired = await fetch(
      `${base}/v1/situation-report?district=Colombo&include_expired=true`
    ).then((r) => r.json());
    assert.equal(
      sitrepWithExpired.district_count,
      1,
      "Multiple un-superseded SitRep docs with include_expired=true must deduplicate by district"
    );
    assert.equal(
      sitrepWithExpired.totals.affected_families,
      1204,
      "Deduplication must retain only the newest report's district row (1204, not 1204 + 900)"
    );

    const droughtResp = await fetch(
      `${base}/v1/situation-report?district=Colombo&bulletin_type=drought_sitrep`
    );
    assert.equal(droughtResp.status, 200);
    const drought = await droughtResp.json();
    assert.equal(drought.query.bulletin_type, "drought_sitrep");
    assert.equal(drought.district_count, 1);
    assert.equal(drought.totals.affected_families, 500);
    assert.equal(
      (await fetch(`${base}/v1/situation-report?bulletin_type=general`)).status,
      400
    );

    const capDrought = await fetch(
      `${base}/v1/alerts/cap?source_system=dmc_sitrep&bulletin_type=drought_sitrep`
    ).then((r) => r.text());
    assert.equal((capDrought.match(/<info>/g) || []).length, 1);
    assert.match(capDrought, /<valueName>bulletin_type<\/valueName>\s*<value>drought_sitrep<\/value>/);
    assert.match(capDrought, /<valueName>affected_families<\/valueName>\s*<value>500<\/value>/);
    assert.equal(/<value>sitrep<\/value>/.test(capDrought), false);
    assert.match(capDrought, /<certainty>Observed<\/certainty>/);

    const summaryDefault = await fetch(`${base}/v1/summary`).then((r) => r.json());
    assert.equal(summaryDefault.sitrep_totals.affected_families, 1204);
    assert.equal(summaryDefault.drought_sitrep_totals.district_count, 1);
    assert.equal(summaryDefault.drought_sitrep_totals.affected_families, 500);
    assert.equal(summaryDefault.drought_sitrep_totals.safe_families, 10);
    assert.equal(
      summaryDefault.totals.affected_families,
      1216,
      "Default /v1/summary totals must equal live warning (12) + regular sitrep (1204) without summing drought_sitrep (500)"
    );
    const colomboSummary = summaryDefault.by_district.find(
      (d: { district: string }) => d.district === "Colombo"
    );
    assert.equal(
      colomboSummary?.affected_families,
      1216,
      "Default /v1/summary by_district must not merge drought_sitrep impact counts into regular sitrep"
    );

    const summary = await fetch(`${base}/v1/summary?include_sitrep=false`).then((r) => r.json());
    assert.equal(summary.sitrep_totals.district_count, sitrep.district_count);
    assert.equal(summary.sitrep_totals.affected_families, sitrep.totals.affected_families);
    assert.equal(summary.drought_sitrep_totals.affected_families, 500);
    assert.notEqual(
      summary.sitrep_totals.affected_families,
      1704,
      "Summary sitrep_totals must not double-count both SitRep families"
    );
  });
});

test("/v1/summary consistently isolates drought_sitrep impact counts even when no regular sitrep is active", async () => {
  const store = await buildTestStore();
  await store.withWriteLock(async () => {
    const droughtDoc = await store.insertDocument({
      source_system: "dmc_sitrep",
      bulletin_type: "drought_sitrep",
      source_url: "https://www.dmc.gov.lk/images/dmcreports/Drought_Only_SitRep.pdf",
      content_hash: "drought-only-sitrep-hash-1",
      issued_at: sqlUtcOffset(-1),
      expires_at: sqlUtcOffset(47),
      is_superseded: 0,
      headline_summary: "Cumulative DMC drought situation report.",
      headline_summary_si: null,
      headline_summary_ta: null,
    });
    await store.insertAlert({
      document_id: droughtDoc.id,
      source_system: "dmc_sitrep",
      admin_level: "district",
      province_pcode: "LK1",
      province_name: "Western",
      district_pcode: "LK11",
      district_name: "Colombo",
      ds_pcode: null,
      ds_name: null,
      hazard: "general_disaster",
      severity: "low",
      native_level: "Drought (10 DS Divisions)",
      affected_families: 500,
      affected_persons: 1500,
      deaths: 0,
      injured: 0,
      missing: 0,
      houses_fully_damaged: 0,
      houses_partially_damaged: 10,
      safety_centers: 2,
      rainfall_mm: null,
      water_level_m: null,
      reason: "Drought impacts across 10 DS Divisions.",
      source_snippet: "District Total 500 1500 0 0 0 0 10 0 0 2 10 30",
      verification_status: "verified",
    });
  });

  await withServer(store, async (base) => {
    const summaryDefault = await fetch(`${base}/v1/summary`).then((r) => r.json());
    assert.equal(summaryDefault.total_alerts, 2, "Alert count includes active drought SitRep alert when include_sitrep=true");
    assert.ok(
      summaryDefault.by_source.some(
        (s: { source_system: string; bulletin_type: string; cnt: number }) =>
          s.source_system === "dmc_sitrep" && s.bulletin_type === "drought_sitrep" && s.cnt === 1
      )
    );
    assert.equal(
      summaryDefault.totals.affected_families,
      12,
      "totals.affected_families must not absorb drought_sitrep counts when no regular sitrep is active"
    );
    const colomboSummary = summaryDefault.by_district.find(
      (d: { district: string }) => d.district === "Colombo"
    );
    assert.equal(colomboSummary?.alert_count, 2);
    assert.equal(
      colomboSummary?.affected_families,
      12,
      "by_district impact metrics must consistently exclude drought_sitrep"
    );
    assert.equal(summaryDefault.sitrep_totals.affected_families, 0);
    assert.equal(summaryDefault.drought_sitrep_totals.district_count, 1);
    assert.equal(summaryDefault.drought_sitrep_totals.affected_families, 500);
    assert.equal(summaryDefault.drought_sitrep_totals.safe_families, 10);

    const summaryLive = await fetch(`${base}/v1/summary?include_sitrep=false`).then((r) => r.json());
    assert.equal(summaryLive.total_alerts, 1);
    assert.equal(summaryLive.drought_sitrep_totals.affected_families, 500);
  });
});

test("/v1/alerts, /v1/alerts/geojson, /v1/alerts/cap, and /v1/summary support earthquake hazard and earthquake_bulletin", async () => {
  const store = await buildTestStore();
  await store.withWriteLock(async () => {
    const doc = await store.insertDocument({
      source_system: "meteo_tsunami",
      bulletin_type: "earthquake_bulletin",
      source_url: "https://www.dmc.gov.lk/images/dmcreports/Local_M_2__1797435482.pdf",
      content_hash: "quake-api-test-hash",
      issued_at: sqlUtcOffset(-1),
      expires_at: sqlUtcOffset(5),
      is_superseded: 0,
      headline_summary: "GSMB seismic bulletin: 2 earthquake tremors reported near around 20km from Badulla (peak Magnitude 2.7 M, depth 10 km).",
      headline_summary_si: "භූ විද්‍යා සමීක්ෂණ හා පතල් කාර්යාංශය (GSMB): Badulla ආසන්නයේ භූමිකම්පාවක් වාර්තා වී ඇත.",
      headline_summary_ta: "புவிச்சரிதவியல் அளவை மற்றும் சுரங்கப் பணியகம் (GSMB): Badulla அருகே நிலநடுக்கம் பதிவாகியுள்ளது.",
    });
    await store.insertAlert({
      document_id: doc.id,
      source_system: "meteo_tsunami",
      admin_level: "ds_division",
      province_pcode: "LK1",
      province_name: "Western",
      district_pcode: "LK11",
      district_name: "Colombo",
      ds_pcode: "LK1127",
      ds_name: "Thimbirigasyaya",
      hazard: "earthquake",
      severity: "low",
      native_level: "M 2.7 (Depth 10 km)",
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
      reason: "GSMB recorded a Magnitude 2.7 earthquake tremor (around 20km from Badulla; 6.99°N, 80.82°E; depth 10 km).",
      source_snippet: "Location M 2.7 – around 20km from Badulla Magnitude 2.7 M Depth (km) 10km Latitude 6.99°N Longitude 80.82°E",
      verification_status: "verified",
    });
  });

  await withServer(store, async (base) => {
    const filtered = await fetch(`${base}/v1/alerts?hazard=earthquake`).then((r) => r.json());
    assert.equal(filtered.alert_count, 1);
    assert.equal(filtered.alerts[0].hazard, "earthquake");
    assert.equal(filtered.alerts[0].hazard_label, "Earthquake");
    assert.equal(filtered.alerts[0].bulletin_type, "earthquake_bulletin");

    const byBulletin = await fetch(`${base}/v1/alerts?bulletin_type=earthquake_bulletin`).then((r) => r.json());
    assert.equal(byBulletin.alert_count, 1);

    const siAlerts = await fetch(`${base}/v1/alerts?hazard=earthquake&lang=si`).then((r) => r.json());
    assert.equal(siAlerts.alerts[0].hazard_label, "භූමිකම්පා");

    const taAlerts = await fetch(`${base}/v1/alerts?hazard=earthquake&lang=ta`).then((r) => r.json());
    assert.equal(taAlerts.alerts[0].hazard_label, "நிலநடுக்கம்");

    const geojson = await fetch(`${base}/v1/alerts/geojson?hazard=earthquake`).then((r) => r.json());
    assert.equal(geojson.features.length, 1);
    assert.equal(geojson.features[0].properties.hazard, "earthquake");

    const capRes = await fetch(`${base}/v1/alerts/cap?hazard=earthquake`);
    assert.equal(capRes.status, 200);
    const capXml = await capRes.text();
    assert.match(capXml, /<category>Geo<\/category>/);
    assert.match(capXml, /<certainty>Observed<\/certainty>/);
    assert.match(capXml, /<value>earthquake<\/value>/);
    assert.match(capXml, /<value>earthquake_bulletin<\/value>/);
    assert.match(capXml, /<note>.*GSMB bulletins\./);

    const openapi = await fetch(`${base}/openapi.json`).then((r) => r.json());
    assert.match(openapi.info.description, /GSMB/);
    assert.match(openapi.info.description, /earthquake_bulletin/);
    assert.match(openapi.info.description, /6h/);
    assert.match(openapi.paths["/v1/alerts/cap"].get.description, /earthquake_bulletin/);

    const summary = await fetch(`${base}/v1/summary`).then((r) => r.json());
    assert.deepEqual(summary.by_hazard.earthquake, { total: 1, high: 0, low: 1 });
  });
});







