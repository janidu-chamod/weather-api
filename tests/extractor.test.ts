import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  PlaceResolver,
  getGeminiApiKey,
  ingestReport,
  preparePromptText,
  stripJsonFences,
  validateMetricBounds,
  validatePublicWebhookUrl,
  verifySnippet,
} from "../src/extractor.js";
import {
  buildStructuredTablesBlock,
  groupRunsIntoRows,
  stripLegacyFontNoise,
} from "../src/pdf.js";
import {
  extractIssuedFromText,
  inferBulletinType,
  normalizeName,
  parseReportTimestamp,
  toUtcTimestamp,
  validityPeriodFromText,
} from "../src/places.js";
import { extractSitrepDistrictTotals } from "../src/sitrep.js";
import { DisasterStore } from "../src/store.js";
import type { ExtractedAlertItem, PlaceRecord, SeedDataset } from "../src/types.js";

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

function makeSeedPlaces(): PlaceRecord[] {
  return [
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
      min_lat: 6.8,
      max_lon: 80.1,
      max_lat: 7.1,
      geometry: makePolygon(79.8, 6.8, 80.1, 7.1),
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
      max_lon: 80.0,
      max_lat: 7.0,
      geometry: makePolygon(79.8, 6.8, 80.0, 7.0),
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
      min_lon: 79.82,
      min_lat: 6.86,
      max_lon: 79.9,
      max_lat: 6.95,
      geometry: makePolygon(79.82, 6.86, 79.9, 6.95),
    },
    {
      p_code: "LK2303",
      admin_level: "ds_division",
      name_en: "Kothmale East",
      normalized_name: "kothmaleeast",
      province_pcode: "LK2",
      province_name: "Central",
      district_pcode: "LK23",
      district_name: "Nuwara Eliya",
      min_lon: 80.5,
      min_lat: 7.0,
      max_lon: 80.6,
      max_lat: 7.1,
      geometry: makePolygon(80.5, 7.0, 80.6, 7.1),
    },
    {
      p_code: "LK2321",
      admin_level: "ds_division",
      name_en: "Kothmale West",
      normalized_name: "kothmalewest",
      province_pcode: "LK2",
      province_name: "Central",
      district_pcode: "LK23",
      district_name: "Nuwara Eliya",
      min_lon: 80.4,
      min_lat: 7.0,
      max_lon: 80.5,
      max_lat: 7.1,
      geometry: makePolygon(80.4, 7.0, 80.5, 7.1),
    },
  ];
}

test("normalizeName and timestamp conversions", () => {
  assert.equal(normalizeName("Galle (Four Gravets) 12"), "galle");
  assert.equal(toUtcTimestamp("2026-11-28 16:00"), "2026-11-28 10:30:00");
  assert.equal(toUtcTimestamp("30-Nov-2026"), "2026-11-29 18:30:00");
  assert.equal(parseReportTimestamp("Date: 28-11-2026, 16:00 hrs"), "2026-11-28 10:30:00");
  assert.equal(parseReportTimestamp("04.00 p.m. on 29 November 2026"), "2026-11-29 10:30:00");
  assert.equal(parseReportTimestamp("28th November 2026 at 1000hrs"), "2026-11-28 04:30:00");
  assert.equal(parseReportTimestamp("29 November 2026 11:48 am"), "2026-11-29 06:18:00");

  const [start, end] = validityPeriodFromText(
    "Validity Period: From 16:00 hrs on 26-11-2026 To 16:00 hrs on 27-11-2026\nNext line"
  );
  assert.equal(start, "2026-11-26 10:30:00");
  assert.equal(end, "2026-11-27 10:30:00");

  const meteoBlock =
    "Issued at Valid From Valid Until Bulletin No\n" +
    "29 November 2026 29 November 2026 29 November 2026 LLA/26/11/29/01-EN\n" +
    "11:48 am 01:00 pm 11:59 pm Auto Generated";
  const [mStart, mEnd] = validityPeriodFromText(meteoBlock);
  assert.equal(mStart, "2026-11-29 06:18:00");
  assert.equal(mEnd, "2026-11-29 18:29:00");
  assert.equal(extractIssuedFromText(meteoBlock), "2026-11-29 06:18:00");

  assert.equal(
    inferBulletinType("meteo_advisory", null, "Severe Lightning Advisory", ""),
    "thunderstorm_advisory"
  );
  assert.equal(
    inferBulletinType(
      "meteo_advisory",
      "https://www.dmc.gov.lk/images/dmcreports/Weather_report_at_1600.pdf",
      "",
      "GENERAL WEATHER FORECAST FOR NEXT 36 HOURS\nDamage caused by lightning during thundershowers."
    ),
    "general_forecast"
  );
  assert.equal(
    inferBulletinType(
      "meteo_advisory",
      "https://www.dmc.gov.lk/SPECIAL_WEATHER_BULLETIN_For_Multi-day_boats.pdf",
      "",
      "Bulletin No LSA/26/11/26/01-EN"
    ),
    "marine_advisory"
  );
  assert.equal(inferBulletinType("nbro_landslide"), "landslide_ew");
});

test("PlaceResolver resolves aliases and parent district", () => {
  const resolver = new PlaceResolver(makeSeedPlaces());
  const kotmale = resolver.resolveMany("Kotmale", "ds_division");
  assert.equal(kotmale.length, 2);
  assert.deepEqual(
    kotmale.map((p) => p.p_code).sort(),
    ["LK2303", "LK2321"]
  );

  const thimb = resolver.resolve("Thimbirigasyaya", "ds_division", "Colombo");
  assert.equal(thimb?.p_code, "LK1127");
});

test("verifySnippet and validateMetricBounds", () => {
  const rawText = "Colombo | Thimbirigasyaya | Level 2 (Amber) | 12 families affected";
  assert.equal(verifySnippet("Thimbirigasyaya | Level 2 (Amber)", rawText), "verified");
  assert.equal(verifySnippet("Colombo | Thimbirigasyaya, 12 families affected", rawText), "verified");
  assert.equal(verifySnippet("Nonexistent location snippet", rawText), "unverified_snippet");

  const validItem: ExtractedAlertItem = {
    location_name: "Colombo",
    parent_district: null,
    admin_level: "district",
    hazard: "flood",
    severity: "high",
    native_level: "Major Flood",
    reason: "Heavy rain caused river overflow.",
    source_snippet: "Colombo | Major Flood",
    affected_families: 120,
    affected_persons: null,
    deaths: 2,
    injured: 1,
    missing: null,
    houses_fully_damaged: null,
    houses_partially_damaged: null,
    safety_centers: 3,
    rainfall_mm: 150.5,
    water_level_m: 6.2,
  };
  assert.equal(validateMetricBounds(validItem), null);
  assert.match(validateMetricBounds({ ...validItem, deaths: 100_000 }) || "", /outside bounds/);
  assert.match(validateMetricBounds({ ...validItem, rainfall_mm: 5000 }) || "", /rainfall_mm/);
});

test("stripJsonFences extracts clean JSON", () => {
  const fenced = "```json\n{\"issued_at\":\"2026-11-28 10:00\",\"headline_summary\":\"ok\",\"alerts\":[]}\n```";
  assert.equal(
    stripJsonFences(fenced),
    '{"issued_at":"2026-11-28 10:00","headline_summary":"ok","alerts":[]}'
  );
});

test("ingestReport handles deduplication, supersession, audit rejection, events, and atomic persistence", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "weather-api-test-"));
  const dbPath = path.join(tmpDir, "disaster.sqlite");

  const emptySeed: SeedDataset = {
    places: makeSeedPlaces(),
    documents: [],
    alerts: [],
    audit_rejected: [],
    system_status: [],
    alert_events: [],
  };
  const store = new DisasterStore(emptySeed, dbPath);

  const first = await ingestReport(store, {
    sourceSystem: "nbro_landslide",
    sourceUrl: "https://www.dmc.gov.lk/doc1.pdf",
    rawText: "Thimbirigasyaya | Level 1 (Yellow) warning issued.",
    report: {
      issued_at: "2026-11-28 10:00",
      expires_at: "2026-11-29 10:00",
      bulletin_type: "landslide_ew",
      headline_summary: "Initial yellow warning",
      headline_summary_si: null,
      headline_summary_ta: null,
      alerts: [
        {
          location_name: "Thimbirigasyaya",
          parent_district: "Colombo",
          admin_level: "ds_division",
          hazard: "landslide",
          severity: "low",
          native_level: "Level 1 (Yellow)",
          reason: "Initial slope instability.",
          source_snippet: "Thimbirigasyaya | Level 1 (Yellow)",
          affected_families: 5,
          affected_persons: null,
          deaths: null,
          injured: null,
          missing: null,
          houses_fully_damaged: null,
          houses_partially_damaged: null,
          safety_centers: null,
          rainfall_mm: null,
          water_level_m: null,
        },
        {
          location_name: "Atlantis",
          parent_district: null,
          admin_level: "ds_division",
          hazard: "landslide",
          severity: "low",
          native_level: "Level 1",
          reason: "Unknown place test.",
          source_snippet: "Atlantis | Level 1",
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
        },
      ],
    },
  });

  assert.equal(first.status, "ingested");
  assert.equal(first.alerts_inserted, 1);
  assert.deepEqual(first.rejected, ["Atlantis (ds_division)"]);
  assert.equal(first.events_recorded, 1);
  assert.equal(store.alertEvents[0].event_type, "new");
  assert.equal(fs.existsSync(dbPath), true);

  // Duplicate rawText is skipped
  const dup = await ingestReport(store, {
    sourceSystem: "nbro_landslide",
    rawText: "Thimbirigasyaya | Level 1 (Yellow) warning issued.",
    report: {
      issued_at: "2026-11-28 10:00",
      expires_at: null,
      bulletin_type: null,
      headline_summary: "Dup",
      headline_summary_si: null,
      headline_summary_ta: null,
      alerts: [],
    },
  });
  assert.equal(dup.status, "skipped_duplicate");

  // Escalation supersedes doc 1 and records escalated event
  const escalated = await ingestReport(store, {
    sourceSystem: "nbro_landslide",
    sourceUrl: "https://www.dmc.gov.lk/doc2.pdf",
    rawText: "Thimbirigasyaya | Level 3 (Red) evacuation warning.",
    report: {
      issued_at: "2026-11-28 16:00",
      expires_at: "2026-11-29 16:00",
      bulletin_type: "landslide_ew",
      headline_summary: "Escalated red warning",
      headline_summary_si: null,
      headline_summary_ta: null,
      alerts: [
        {
          location_name: "Thimbirigasyaya",
          parent_district: "Colombo",
          admin_level: "ds_division",
          hazard: "landslide",
          severity: "high",
          native_level: "Level 3 (Red)",
          reason: "Severe landslide risk.",
          source_snippet: "Thimbirigasyaya | Level 3 (Red)",
          affected_families: 20,
          affected_persons: null,
          deaths: null,
          injured: null,
          missing: null,
          houses_fully_damaged: null,
          houses_partially_damaged: null,
          safety_centers: null,
          rainfall_mm: null,
          water_level_m: null,
        },
      ],
    },
  });

  assert.equal(escalated.status, "ingested");
  assert.equal(store.getDocumentById(first.document_id)?.is_superseded, 1);
  assert.equal(store.alertEvents[store.alertEvents.length - 1].event_type, "escalated");

  // Reloading from SQLite database preserves full state
  store.close();
  const reloaded = DisasterStore.fromFile(dbPath);
  assert.equal(reloaded.documents.length, 2);
  assert.equal(reloaded.alerts.length, 2);
  assert.equal(reloaded.auditRejected.length, 1);
  reloaded.close();

  // Automatic migration from legacy JSON seed file into new SQLite DB
  const legacyJsonPath = path.join(tmpDir, "disaster-data.json");
  const migratedDbPath = path.join(tmpDir, "migrated.sqlite");
  fs.writeFileSync(legacyJsonPath, JSON.stringify(emptySeed), "utf-8");
  const migrated = DisasterStore.fromFile(migratedDbPath, legacyJsonPath);
  assert.equal(fs.existsSync(migratedDbPath), true);
  assert.equal(migrated.allPlaces.length, emptySeed.places.length);
  migrated.close();

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("validatePublicWebhookUrl rejects loopback and private targets", async () => {
  await assert.rejects(() => validatePublicWebhookUrl("http://127.0.0.1:8080/hook"));
  await assert.rejects(() => validatePublicWebhookUrl("http://localhost:3000/hook"));
  await assert.rejects(() => validatePublicWebhookUrl("http://169.254.169.254/latest/meta-data/"));
  await assert.rejects(() => validatePublicWebhookUrl("http://10.0.0.5/hook"));
  await assert.rejects(() => validatePublicWebhookUrl("file:///etc/passwd"));
});

test("stripLegacyFontNoise and preparePromptText clean PDF noise and fair-weather rows", () => {
  const cleaned = stripLegacyFontNoise("Badulla gJs;is 125 ,uj;jpdGhp khtl;l $l;Lj;njhif 507 https://www.dmc.gov.lk");
  assert.equal(cleaned, "Badulla 125 507 https://www.dmc.gov.lk");

  const rawMeteo =
    "සිංහල පෙර අනතුරු ඇඟවීම\n--- PAGE BREAK ---\n" +
    "Department of Meteorology\nIssued at 04.00 p.m. on 29 November 2026\n" +
    "Weather Forecast for Main Cities\nAnuradhapura 31 25 Mainly fair\nColombo 32 26 Showers\n--- PAGE BREAK ---\n" +
    "Recommended Actions\nSuspend outdoor sports.";
  const prompt = preparePromptText(rawMeteo, "meteo_advisory", "general_forecast");
  assert.equal(prompt.includes("Anuradhapura"), false);
  assert.equal(prompt.includes("Colombo 32 26 Showers"), true);
  assert.equal(prompt.includes("Suspend outdoor sports"), false);
});

test("ingestReport staging guard, chronological guard, and deep-sea marine empty alerts", async () => {
  const emptySeed: SeedDataset = {
    places: makeSeedPlaces(),
    documents: [],
    alerts: [],
    audit_rejected: [],
    system_status: [],
    alert_events: [],
  };
  const store = new DisasterStore(emptySeed, null);

  // 1. Seed a valid NBRO bulletin
  const initial = await ingestReport(store, {
    sourceSystem: "nbro_landslide",
    sourceUrl: "https://www.dmc.gov.lk/nbro-new.pdf",
    rawText: "Locations for Potential Risk\nDistrict Level 1\nColombo | Thimbirigasyaya",
    report: {
      issued_at: "2026-11-29 12:00",
      expires_at: null,
      bulletin_type: "landslide_ew",
      headline_summary: "Active landslide warning",
      headline_summary_si: null,
      headline_summary_ta: null,
      alerts: [
        {
          location_name: "Thimbirigasyaya",
          parent_district: "Colombo",
          admin_level: "ds_division",
          hazard: "landslide",
          severity: "high",
          native_level: "Level 3 (Red)",
          reason: "Heavy rainfall.",
          source_snippet: "Colombo | Thimbirigasyaya",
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
        },
      ],
    },
  });
  assert.equal(initial.status, "ingested");

  // 2. Quality guard: bad extraction with 0 valid alerts must NOT supersede initial good doc
  await assert.rejects(
    () =>
      ingestReport(store, {
        sourceSystem: "nbro_landslide",
        sourceUrl: "https://www.dmc.gov.lk/nbro-bad.pdf",
        rawText: "Locations for Potential Risk\nDistrict Level 1\nColombo | UnknownPlaceXYZ",
        report: {
          issued_at: "2026-11-29 16:00",
          expires_at: null,
          bulletin_type: "landslide_ew",
          headline_summary: "Broken extraction",
          headline_summary_si: null,
          headline_summary_ta: null,
          alerts: [
            {
              location_name: "UnknownPlaceXYZ",
              parent_district: null,
              admin_level: "ds_division",
              hazard: "landslide",
              severity: "high",
              native_level: "Level 3",
              reason: "Bad match",
              source_snippet: "UnknownPlaceXYZ",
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
            },
          ],
        },
      }),
    /Extraction quality guard/
  );
  assert.equal(store.getDocumentById(initial.document_id)?.is_superseded, 0);
  assert.equal(store.alerts.length, 1);

  // 3. Chronological guard: older timestamp must NOT supersede newer active bulletin
  const stale = await ingestReport(store, {
    sourceSystem: "nbro_landslide",
    sourceUrl: "https://www.dmc.gov.lk/nbro-older.pdf",
    rawText: "Older NBRO update\nColombo | Thimbirigasyaya",
    report: {
      issued_at: "2026-11-28 08:00",
      expires_at: null,
      bulletin_type: "landslide_ew",
      headline_summary: "Older warning",
      headline_summary_si: null,
      headline_summary_ta: null,
      alerts: [
        {
          location_name: "Thimbirigasyaya",
          parent_district: "Colombo",
          admin_level: "ds_division",
          hazard: "landslide",
          severity: "low",
          native_level: "Level 1",
          reason: "Old level",
          source_snippet: "Colombo | Thimbirigasyaya",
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
        },
      ],
    },
  });
  assert.equal(stale.status, "skipped_stale");
  assert.equal(store.getDocumentById(initial.document_id)?.is_superseded, 0);
  assert.equal(store.getDocumentById(stale.document_id)?.is_superseded, 1);

  // 4. Deep-sea marine advisory with empty alerts succeeds without tripping quality guard
  const marine = await ingestReport(store, {
    sourceSystem: "meteo_advisory",
    sourceUrl: "https://www.dmc.gov.lk/SPECIAL_WEATHER_BULLETIN_For_Multi-day_boats.pdf",
    rawText: "SPECIAL WEATHER BULLETIN\nBulletin No LSA/26/11/26/01-EN\nFor Multi-day boats in the Bay of Bengal",
    report: {
      issued_at: "2026-11-26 17:30",
      expires_at: null,
      bulletin_type: "thunderstorm_advisory", // Intentionally wrong LLM guess; deterministic detector must win
      headline_summary: "Deep sea low pressure advisory",
      headline_summary_si: null,
      headline_summary_ta: null,
      alerts: [],
    },
  });
  assert.equal(marine.status, "ingested");
  assert.equal(marine.bulletin_type, "marine_advisory");
});

test("getGeminiApiKey falls back to GOOGLE_AI_API_KEY and GEMINI_FREE_KEY", () => {
  const prevGemini = process.env.GEMINI_API_KEY;
  const prevGoogleAi = process.env.GOOGLE_AI_API_KEY;
  const prevFree = process.env.GEMINI_FREE_KEY;
  try {
    delete process.env.GEMINI_API_KEY;
    delete process.env.GOOGLE_AI_API_KEY;
    process.env.GEMINI_FREE_KEY = "free-key-123";
    assert.equal(getGeminiApiKey(), "free-key-123");

    process.env.GOOGLE_AI_API_KEY = "google-ai-456";
    assert.equal(getGeminiApiKey(), "google-ai-456");

    process.env.GEMINI_API_KEY = "primary-789";
    assert.equal(getGeminiApiKey(), "primary-789");
  } finally {
    if (prevGemini === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevGemini;
    if (prevGoogleAi === undefined) delete process.env.GOOGLE_AI_API_KEY;
    else process.env.GOOGLE_AI_API_KEY = prevGoogleAi;
    if (prevFree === undefined) delete process.env.GEMINI_FREE_KEY;
    else process.env.GEMINI_FREE_KEY = prevFree;
  }
});

test("buildStructuredTablesBlock keeps adjacent right-aligned numeric columns separate", () => {
  const runs = [
    // Multi-line header runs that previously bridged Houses Fully and Partially
    { text: "Houses", x: 539, y: 452, width: 19 },
    { text: "Damaged", x: 528, y: 446, width: 24 },
    { text: "Fully", x: 530, y: 432, width: 12 },
    { text: "Partially", x: 549, y: 430, width: 20 },
    // Row 1: Badulla District Total
    { text: "/District Total", x: 203, y: 408, width: 40 },
    { text: "125", x: 392, y: 407, width: 11 },
    { text: "507", x: 422, y: 407, width: 11 },
    { text: "0", x: 454, y: 407, width: 4 },
    { text: "0", x: 478, y: 407, width: 4 },
    { text: "0", x: 504, y: 407, width: 4 },
    { text: "2", x: 538, y: 407, width: 4 },
    { text: "122", x: 558, y: 407, width: 11 },
    { text: "0", x: 611, y: 407, width: 4 },
    { text: "2", x: 656, y: 407, width: 4 },
    { text: "0", x: 686, y: 407, width: 4 },
    // Row 2: Colombo District Total
    { text: "/District Total", x: 203, y: 386, width: 40 },
    { text: "106", x: 392, y: 386, width: 11 },
    { text: "402", x: 422, y: 386, width: 11 },
    { text: "0", x: 454, y: 386, width: 4 },
    { text: "3", x: 478, y: 386, width: 4 },
    { text: "0", x: 504, y: 386, width: 4 },
    { text: "0", x: 538, y: 386, width: 4 },
    { text: "90", x: 562, y: 386, width: 8 },
    { text: "0", x: 611, y: 386, width: 4 },
    { text: "0", x: 656, y: 386, width: 4 },
    { text: "0", x: 686, y: 386, width: 4 },
  ];

  const rows = groupRunsIntoRows(runs);
  const block = buildStructuredTablesBlock(rows);
  const badullaLine = block.split("\n").find((l) => l.includes("125")) || "";
  assert.equal(badullaLine.includes("2 122"), false);
  assert.equal(badullaLine.includes("| 2 | 122 |"), true);
});

test("reconcileSitrepAlerts corrects shifted LLM SitRep metrics from District Total rows", async () => {
  const places = makeSeedPlaces();
  places.push({
    p_code: "LK81",
    admin_level: "district",
    name_en: "Badulla",
    normalized_name: "badulla",
    province_pcode: "LK8",
    province_name: "Uva",
    district_pcode: "LK81",
    district_name: "Badulla",
    min_lon: 80.8,
    min_lat: 6.7,
    max_lon: 81.3,
    max_lat: 7.3,
    geometry: makePolygon(80.8, 6.7, 81.3, 7.3),
  });

  const sitrepRawText = [
    "Situation Report- Sri Lanka Date 29th November 2026 at 1000hrs",
    "1 13 DS Divisions 2026.11.01-19 125 507 2 122",
    "Uva Badulla fallen/ Heavy",
    ";Uva දිස්ත්‍රි ක් එකතුව/ /District Total 125 507 0 0 0 2 122 0 2 0 0 0",
    "10 12 DS Division 2026.11.01-19 106 402 3 90",
    "Colombo Wind/Tree fallen",
    "දිස්ත්‍රි ක් එකතුව/ /District Total 106 402 0 3 0 0 90 0 0 0 0 0",
    "GRAND TOTAL 231 909 0 3 0 2 212 0 2 0 0 0",
  ].join("\n");

  const totals = extractSitrepDistrictTotals(sitrepRawText, places);
  assert.equal(totals.get("LK81")?.houses_fully_damaged, 2);
  assert.equal(totals.get("LK81")?.houses_partially_damaged, 122);
  assert.equal(totals.get("LK81")?.safety_centers, 0);
  assert.equal(totals.get("LK11")?.injured, 3);

  const store = new DisasterStore(
    {
      places,
      documents: [],
      alerts: [],
      audit_rejected: [],
      system_status: [],
      alert_events: [],
    },
    null
  );

  const res = await ingestReport(store, {
    sourceSystem: "dmc_sitrep",
    sourceUrl: "https://www.dmc.gov.lk/images/dmcreports/Situation_Report_test.pdf",
    rawText: sitrepRawText,
    report: {
      issued_at: "2026-11-29 10:00",
      expires_at: null,
      bulletin_type: "sitrep",
      headline_summary: "SitRep summary",
      headline_summary_si: null,
      headline_summary_ta: null,
      alerts: [
        {
          location_name: "Badulla",
          parent_district: null,
          admin_level: "district",
          hazard: "flood",
          severity: "low",
          native_level: "Flood/ High Wind",
          reason: "Flood and wind impact.",
          source_snippet: "1 13 DS Divisions 2026.11.01-19 125 507 2 122",
          affected_families: 125,
          affected_persons: 507,
          deaths: 0,
          injured: 0,
          missing: 0,
          // Intentionally shifted values simulating LLM column drift:
          houses_fully_damaged: 0,
          houses_partially_damaged: 2,
          safety_centers: 2,
          rainfall_mm: null,
          water_level_m: null,
        },
        {
          location_name: "Colombo",
          parent_district: null,
          admin_level: "district",
          hazard: "flood",
          severity: "low",
          native_level: "Flood/ High Wind",
          reason: "Flood and wind impact.",
          source_snippet: "10 12 DS Division 2026.11.01-19 106 402 3 90",
          affected_families: 106,
          affected_persons: 402,
          deaths: 0,
          injured: 3,
          missing: 0,
          houses_fully_damaged: 0,
          houses_partially_damaged: 90,
          safety_centers: 0,
          rainfall_mm: null,
          water_level_m: null,
        },
      ],
    },
  });

  assert.equal(res.status, "ingested");
  const badullaAlert = store.alerts.find((a) => a.district_pcode === "LK81");
  assert.equal(badullaAlert?.houses_fully_damaged, 2);
  assert.equal(badullaAlert?.houses_partially_damaged, 122);
  assert.equal(badullaAlert?.safety_centers, 0);
  assert.equal(badullaAlert?.deaths, 0);
});

test("exportSeedFile writes a complete SeedDataset snapshot reloadable into SQLite", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "weather-api-export-"));
  try {
    const dbPath = path.join(tmpDir, "source.sqlite");
    const exportPath = path.join(tmpDir, "exported-seed.json");
    const store = new DisasterStore(
      {
        places: makeSeedPlaces(),
        documents: [],
        alerts: [],
        audit_rejected: [],
        system_status: [],
        alert_events: [],
      },
      dbPath
    );

    store.updateSystemStatus("dmc_sitrep", true, null);
    store.exportSeedFile(exportPath);
    store.close();

    const reloaded = DisasterStore.fromFile(path.join(tmpDir, "reloaded.sqlite"), exportPath);
    assert.equal(reloaded.allPlaces.length, 5);
    assert.equal(reloaded.systemStatus.length, 1);
    assert.equal(reloaded.systemStatus[0].status, "live");
    reloaded.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
