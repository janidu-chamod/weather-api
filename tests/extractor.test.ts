import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ThinkingLevel } from "@google/genai";
import {
  PlaceResolver,
  buildFeedPromptConfig,
  getGeminiApiKey,
  getGeminiModel,
  getThinkingConfigForModel,
  ingestReport,
  isGeminiModelUnavailableError,
  preparePromptText,
  pruneCache,
  stripJsonFences,
  validateMetricBounds,
  validatePublicWebhookUrl,
  verifySnippet,
} from "../src/extractor.js";
import {
  buildStructuredTablesBlock,
  extractNbroColumnsFromRuns,
  extractNbroTableWithBounds,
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
import { extractSitrepDistrictTotals, reconcileSitrepAlerts } from "../src/sitrep.js";
import { DisasterStore } from "../src/store.js";
import type { ExtractedAlertItem, PlaceRecord, SeedDataset } from "../src/types.js";
import {
  parseFloodWithdrawalBulletin,
  parseSubBasinFloodNotice,
  parseWaterLevelReport,
} from "../src/waterlevel.js";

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

test("getGeminiModel defaults to gemini-3.1-flash-lite with minimal thinking config", () => {
  const prevModel = process.env.GEMINI_MODEL;
  try {
    delete process.env.GEMINI_MODEL;
    assert.equal(getGeminiModel(), "gemini-3.1-flash-lite");
    assert.deepEqual(getThinkingConfigForModel("gemini-3.1-flash-lite"), {
      thinkingLevel: ThinkingLevel.MINIMAL,
    });
    assert.deepEqual(getThinkingConfigForModel("gemini-4-hydrogen"), {
      thinkingLevel: ThinkingLevel.LOW,
    });

    process.env.GEMINI_MODEL = "gemini-4-hydrogen";
    assert.equal(getGeminiModel(), "gemini-4-hydrogen");
  } finally {
    if (prevModel === undefined) delete process.env.GEMINI_MODEL;
    else process.env.GEMINI_MODEL = prevModel;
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

test("extractIssuedFromText and validityPeriodFromText parse hydrology, irrigation flood, and tsunami dates", () => {
  assert.equal(
    extractIssuedFromText("DATE : 29-Nov-2026 | TIME : 12:30 AM"),
    "2026-11-28 19:00:00"
  );
  assert.equal(
    extractIssuedFromText("My No. DI/Hydro/103(V) Date 2026/09/21\nnd Time :- 1.00 PM"),
    "2026-09-21 07:30:00"
  );
  assert.equal(
    extractIssuedFromText("Date 2025.12.10\nWithdrawal"),
    "2025-12-09 18:30:00"
  );
  assert.equal(
    extractIssuedFromText("Issued at: 15/08/2026 04:02 AM"),
    "2026-08-14 22:32:00"
  );
  const [, floodExpiry] = validityPeriodFromText("Valid till 1.00 pm on 22 of September 2026\nNext");
  assert.equal(floodExpiry, "2026-09-22 07:30:00");
});

test("parseWaterLevelReport skips Normal stations, handles ft conversion, and ingests valid alerts", async () => {
  const sampleHydroText = [
    "Gauging Station Water Alert Level Minor Flood Level Major Flood Level",
    "[STRUCTURED TABLES]",
    "DATE : 29-Nov-2026 | TIME : 12:30 AM",
    "Kelani Ganga | Nagalagam Street | ft | 4.00 | 5.00 | 7.00 | 7.20 | 7.50 | Major Flood | Rising | 18.4",
    "Kelani Ganga | Hanwella | m | 6.50 | 7.50 | 9.50 | 2.10 | 2.07 | Normal | 0.0",
    "Kalu Ganga | Putupaula | m | 3.00 | 4.00 | 5.00 | 3.10 | 3.25 | Alert | Rising | 7.0",
    "Nilwala Ganga | Panadugama | m | 5.00 | 6.00 | 7.50 | 6.08 | 6.09 | Minor Flood | Rising | 0.0",
    "Mahaweli Ganga | Weraganthota | m | 5.00 | 6.00 | 8.00 | - | - | 0.0",
    "Attanagalu Oya | Dunamale | m | 3.30 | 4.40 | 5.50 | 2.58 | 2.58 | Normal | 0.0",
  ].join("\n");

  const parsed = parseWaterLevelReport(sampleHydroText);
  assert.ok(parsed);
  assert.equal(parsed.issued_at, "2026-11-28 19:00:00");
  assert.equal(parsed.bulletin_type, "water_level_report");
  assert.equal(parsed.alerts.length, 3);

  const colombo = parsed.alerts.find((a) => a.location_name === "Colombo");
  assert.ok(colombo);
  assert.equal(colombo.severity, "high");
  assert.equal(colombo.native_level, "Major Flood");
  assert.equal(colombo.water_level_m, 2.29); // 7.50 ft -> 2.29 m
  assert.equal(colombo.rainfall_mm, 18.4);

  const dodangoda = parsed.alerts.find((a) => a.location_name === "Dodangoda");
  assert.ok(dodangoda);
  assert.equal(dodangoda.severity, "low");
  assert.equal(dodangoda.native_level, "Alert");

  const athuraliya = parsed.alerts.find((a) => a.location_name === "Athuraliya");
  assert.ok(athuraliya);
  assert.equal(athuraliya.severity, "high");
  assert.equal(athuraliya.water_level_m, 6.09);

  // All-Normal snapshot safely produces empty alerts
  const allNormalText = [
    "Gauging Station Water Alert Level Minor Flood Level Major Flood Level",
    "[STRUCTURED TABLES]",
    "DATE : 29-Nov-2026 | TIME : 06:30 AM",
    "Kelani Ganga | Nagalagam Street | ft | 4.00 | 5.00 | 7.00 | 1.20 | 1.30 | Normal | - | 0.0",
    "Kelani Ganga | Hanwella | m | 6.50 | 7.50 | 9.50 | 2.10 | 2.07 | Normal | 0.0",
    "Kalu Ganga | Putupaula | m | 3.00 | 4.00 | 5.00 | 1.40 | 1.38 | Normal | 0.0",
    "Nilwala Ganga | Panadugama | m | 5.00 | 6.00 | 7.50 | 2.08 | 2.09 | Normal | 0.0",
    "Attanagalu Oya | Dunamale | m | 3.30 | 4.40 | 5.50 | 2.58 | 2.58 | Normal | 0.0",
  ].join("\n");
  const allNormal = parseWaterLevelReport(allNormalText);
  assert.ok(allNormal);
  assert.equal(allNormal.alerts.length, 0);
  assert.match(allNormal.headline_summary, /all 5 monitored/);
});

test("river flood withdrawal supersedes active warning and no-tsunami bulletin ingests empty alerts", async () => {
  const places = makeSeedPlaces();
  places.push(
    {
      p_code: "LK13",
      admin_level: "district",
      name_en: "Kalutara",
      normalized_name: "kalutara",
      province_pcode: "LK1",
      province_name: "Western",
      district_pcode: "LK13",
      district_name: "Kalutara",
      min_lon: 79.9,
      min_lat: 6.4,
      max_lon: 80.3,
      max_lat: 6.8,
      geometry: makePolygon(79.9, 6.4, 80.3, 6.8),
    },
    {
      p_code: "LK1336",
      admin_level: "ds_division",
      name_en: "Palindanuwara",
      normalized_name: "palindanuwara",
      province_pcode: "LK1",
      province_name: "Western",
      district_pcode: "LK13",
      district_name: "Kalutara",
      min_lon: 80.1,
      min_lat: 6.5,
      max_lon: 80.25,
      max_lat: 6.65,
      geometry: makePolygon(80.1, 6.5, 80.25, 6.65),
    }
  );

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

  const warnRes = await ingestReport(store, {
    sourceSystem: "irrigation_flood",
    sourceUrl: "https://www.dmc.gov.lk/images/dmcreports/Flood_Warning_Kuda_Ganga.pdf",
    rawText: "Date 2026/09/21 Time :- 1.00 PM Flood Warning Message Colour – Amber Kuda Ganga Sub Basin of Kalu River",
    report: {
      issued_at: "2026-09-21 13:00",
      expires_at: "2026-09-22 13:00",
      bulletin_type: "river_flood_warning",
      headline_summary: "Amber flood warning for Kuda Ganga sub-basin.",
      headline_summary_si: null,
      headline_summary_ta: null,
      alerts: [
        {
          location_name: "Palindanuwara",
          parent_district: "Kalutara",
          admin_level: "ds_division",
          hazard: "flood",
          severity: "low",
          native_level: "Colour – Amber",
          reason: "Flood Warning extended for Kuda Ganga sub-basin.",
          source_snippet: "Kuda Ganga Sub Basin of Kalu River",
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
  assert.equal(warnRes.status, "ingested");
  assert.equal(store.queryFilteredAlerts({ include_expired: true }).length, 1);

  const withdrawRes = await ingestReport(store, {
    sourceSystem: "irrigation_flood",
    sourceUrl: "https://www.dmc.gov.lk/images/dmcreports/Withdrawal_of_Flood_warning.pdf",
    rawText: "Date 2026.09.23 Withdrawal of Flood warning",
    report: {
      issued_at: "2026-09-23 14:00",
      expires_at: null,
      bulletin_type: "river_flood_withdrawal",
      headline_summary: "Flood warning withdrawn as river levels returned to normal.",
      headline_summary_si: null,
      headline_summary_ta: null,
      alerts: [],
    },
  });
  assert.equal(withdrawRes.status, "ingested");
  assert.equal(store.getDocumentById(warnRes.document_id)?.is_superseded, 1);
  assert.equal(store.queryFilteredAlerts({ include_expired: true }).length, 0);
  assert.equal(store.alertEvents[store.alertEvents.length - 1].event_type, "cleared");

  const tsunamiRes = await ingestReport(store, {
    sourceSystem: "meteo_tsunami",
    sourceUrl: "https://www.dmc.gov.lk/images/dmcreports/NO_TSUNAMI_THREAT_BULLETIN.pdf",
    rawText: "Issued at: 15/08/2026 04:02 AM\nCOLOR : White\nThere is no tsunami threat to Sri Lanka at present.",
    report: {
      issued_at: "2026-08-15 04:02",
      expires_at: null,
      bulletin_type: "tsunami_advisory",
      headline_summary: "No tsunami threat to Sri Lanka from magnitude 7.7 earthquake.",
      headline_summary_si: null,
      headline_summary_ta: null,
      alerts: [],
    },
  });
  assert.equal(tsunamiRes.status, "ingested");
  assert.equal(tsunamiRes.bulletin_type, "tsunami_advisory");
});

test("stripLegacyFontNoise cleans FM-Abhaya Sinhala letterhead and extra legacy Tamil tokens", () => {
  const cleaned = stripLegacyFontNoise(
    "jdßud¾. fomd¾;fïka ;=j IRRIGATION DEPARTMENT *elaia 011-2581636 ³rl:kh^fmd³& uf.a wxlh fdjpahd jp.kiy ddhydrology@gmail.com"
  );
  assert.equal(cleaned, "IRRIGATION DEPARTMENT 011-2581636 ddhydrology@gmail.com");
});

test("extractNbroColumnsFromRuns preserves Level 1/2/3 column alignment even when Level 1 is empty", () => {
  const runs = [
    { text: "District", x: 58, y: 746, width: 44 },
    { text: "Level 1 (Yellow)", x: 182, y: 746, width: 94 },
    { text: "Level 2 (Amber)", x: 349, y: 746, width: 94 },
    { text: "Level 3 (Red)", x: 470, y: 746, width: 77 },
    { text: "Badulla", x: 37, y: 695, width: 37 },
    { text: "Haldummulla", x: 124, y: 722, width: 66 },
    { text: "Divisional Secretariat Division(s) (DSD) and surrounding areas.", x: 124, y: 675, width: 150 },
    // Kandy centered below Yatinuwara and above Udadumbara
    { text: "Yatinuwara", x: 335, y: 651, width: 60 },
    { text: "Kandy", x: 37, y: 596, width: 32 },
    { text: "Udunuwara", x: 468, y: 575, width: 60 },
    { text: "Divisional Secretariat Division(s) (DSD) and surrounding areas.", x: 124, y: 555, width: 150 },
    { text: "Note: arrow shifted", x: 37, y: 520, width: 90 },
  ];
  const table = extractNbroColumnsFromRuns(runs);
  assert.ok(table);
  const lines = table.split("\n");
  assert.equal(lines[0], "District | Level 1 (Yellow) | Level 2 (Amber) | Level 3 (Red)");
  assert.match(lines[1], /^Badulla \| Haldummulla .* \| - \| -$/);
  assert.match(lines[2], /^Kandy \| .* \| Yatinuwara \| Udunuwara$/);
});

test("buildFeedPromptConfig keeps multi-page Meteo District/DS tables and routes per-feed prompts", () => {
  const multiPageWarning = [
    "අකුණු\nකාලගුණ විද්‍යා දෙපාර්තමේන්තුව\nපහත සඳහන් ප්‍රදේශවල",
    "THUNDERSTORMS\nDepartment of Meteorology\nAreas likely affected\nDistrict DS Division\nColombo All DSs",
    "District DS Division\nHambantota Tangalla, Beliatta\nKurunegala All DSs",
    "IMPACT MATRIX\nDamage Expected\nHigh probability",
  ].join("\n--- PAGE BREAK ---\n");

  const warnCfg = buildFeedPromptConfig(multiPageWarning, "meteo_advisory", "thunderstorm_advisory");
  assert.equal(warnCfg.feedProfile, "meteo_warning");
  assert.equal(warnCfg.preparedText.includes("Colombo All DSs"), true);
  assert.equal(warnCfg.preparedText.includes("Hambantota Tangalla, Beliatta"), true);
  assert.equal(warnCfg.preparedText.includes("Kurunegala All DSs"), true);
  assert.equal(warnCfg.preparedText.includes("IMPACT MATRIX"), false);
  assert.equal(warnCfg.preparedText.includes("[SINHALA HEADER SNIPPET]"), true);
  assert.match(warnCfg.systemInstruction, /Areas likely affected/);

  const bilingualForecast =
    "ශ්‍රී ලංකාව සඳහා සාමාන්‍ය කාලගුණ අනාවැකිය අද පස්වරු කාලයේදී වැසි ඇති වේ.\n" +
    "GENERAL WEATHER FORECAST FOR SRI LANKA\nColombo 32 26 Mainly fair\n" +
    "[STRUCTURED TABLES]\nවැසි | ඇතිවිය | හැක";
  const forecastCfg = buildFeedPromptConfig(bilingualForecast, "meteo_advisory", "general_forecast");
  assert.equal(forecastCfg.feedProfile, "meteo_general_forecast");
  assert.equal(forecastCfg.preparedText.includes("[STRUCTURED TABLES]"), false);
  assert.equal(forecastCfg.preparedText.includes("[SINHALA HEADER SNIPPET]"), false);
  assert.equal(forecastCfg.preparedText.includes("Mainly fair"), false);
  assert.match(forecastCfg.systemInstruction, /alerts: \[\]/);

  const sitrepRaw =
    "Situation Report\n1 13 DS Divisions 2026.11.01-19 125 507\n[STRUCTURED TABLES]\n | | | | | ";
  const sitrepCfg = buildFeedPromptConfig(sitrepRaw, "dmc_sitrep", "sitrep");
  assert.equal(sitrepCfg.feedProfile, "dmc_sitrep");
  assert.equal(sitrepCfg.preparedText.includes("[STRUCTURED TABLES]"), false);
  assert.match(sitrepCfg.systemInstruction, /ONE alert per affected District/);
});

test("extractIssuedFromText, inferBulletinType, and flood parsers handle live PDF edge cases", () => {
  // 1. Irrigation time with seconds before PM ("7.30.00 PM" -> 14:00:00 UTC, NOT 02:00:00 UTC)
  assert.equal(
    extractIssuedFromText("Date 2026.06.13\nTime :- 7.30.00 PM"),
    "2026-06-13 14:00:00"
  );

  // 2. General weather forecast with long Sinhala prefix mentioning thundershowers
  const longSinhalaPrefix = "වැසි හෝ ගිගුරුම් සහිත වැසි ".repeat(150);
  const fullForecast = `${longSinhalaPrefix}\nGENERAL WEATHER FORECAST FOR SRI LANKA\nShowers or thundershowers may occur.`;
  assert.equal(inferBulletinType("meteo_advisory", null, "", fullForecast), "general_forecast");

  // 3. Sinhala-only withdrawal PDF + sourceUrl detection
  const sinhalaWithdrawal =
    "Date 2025.12.10\nගංවතුර අනතුරු ඇඟවීම් ඉවත් කිරීම\nවාරිමාර්ග දෙපාර්තමේන්තුව";
  const wRes = parseFloodWithdrawalBulletin(
    sinhalaWithdrawal,
    "https://www.dmc.gov.lk/images/dmcreports/Withdrawal_of_Flood_warning_2025__1765357918.pdf"
  );
  assert.ok(wRes);
  assert.equal(wRes.bulletin_type, "river_flood_withdrawal");
  assert.equal(wRes.alerts.length, 0);

  // 4. Multi-DS sub-basin flood notice defers to LLM while extension-only notice stays deterministic
  const multiDsNotice =
    "Flood Warning Message : Number - 01 Colour – Amber\nKuda Ganga Sub Basin of Kalu River\n" +
    "within the Bulathsinhala, Madurawala, and Palindanuwara Divisional Secretariat Divisions.";
  assert.equal(parseSubBasinFloodNotice(multiDsNotice), null);

  const extensionNotice =
    "Date 2026/09/21 Time :- 1.00 PM\nFlood Warning Message : Number - 02 Colour – Amber\n" +
    "Kuda Ganga Sub Basin of Kalu River extension for next 24 hours.";
  const extRes = parseSubBasinFloodNotice(extensionNotice);
  assert.ok(extRes);
  assert.equal(extRes.alerts[0].location_name, "Palindanuwara");
});

test("reconcileSitrepAlerts avoids double-counting when LLM splits a district across hazards", () => {
  const places = makeSeedPlaces();
  const sitrepRawText = [
    "10 12 DS Division 2026.11.01-19 106 402 3 90",
    "Colombo Wind/Tree fallen",
    "දිස්ත්‍රි ක් එකතුව/ /District Total 106 402 0 3 0 0 90 0 0 0 0 0",
  ].join("\n");
  const colombo = places.find((p) => p.p_code === "LK11")!;
  const staged = [
    {
      place: colombo,
      verificationStatus: "verified" as const,
      item: {
        location_name: "Colombo",
        parent_district: null,
        admin_level: "district" as const,
        hazard: "flood" as const,
        severity: "low" as const,
        native_level: "Flood",
        reason: "Flood",
        source_snippet: "Colombo",
        affected_families: 106,
        affected_persons: 402,
        deaths: 0,
        injured: 0,
        missing: 0,
        houses_fully_damaged: 0,
        houses_partially_damaged: 0,
        safety_centers: 0,
        rainfall_mm: null,
        water_level_m: null,
      },
    },
    {
      place: colombo,
      verificationStatus: "verified" as const,
      item: {
        location_name: "Colombo",
        parent_district: null,
        admin_level: "district" as const,
        hazard: "strong_wind" as const,
        severity: "low" as const,
        native_level: "High Wind",
        reason: "High Wind",
        source_snippet: "Colombo",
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
    },
  ];
  const reconciled = reconcileSitrepAlerts(staged, sitrepRawText, places);
  assert.equal(reconciled, 1);
  assert.equal(staged[0].item.injured, 3);
  assert.equal(staged[0].item.houses_partially_damaged, 90);
  assert.equal(staged[1].item.affected_families, null);
  assert.equal(staged[1].item.houses_partially_damaged, null);
});

test("parseWaterLevelReport recovers wrapped station names like Kalawellawa (Millakanda) and verifies snippet", () => {
  const wrappedHydroText = [
    "Gauging Station Water Alert Level Minor Flood Level Major Flood Level",
    "[STRUCTURED TABLES]",
    "DATE : 29-Nov-2026 | TIME : 12:30 AM",
    "Kelani Ganga | Hanwella | m | 6.50 | 7.50 | 9.50 | 2.10 | 2.07 | Normal | 0.0",
    "Kalu Ganga | Putupaula | m | 3.00 | 4.00 | 5.00 | 1.40 | 1.38 | Normal | 0.0",
    "Nilwala Ganga | Panadugama | m | 5.00 | 6.00 | 7.50 | 2.08 | 2.09 | Normal | 0.0",
    "Attanagalu Oya | Dunamale | m | 3.30 | 4.40 | 5.50 | 2.58 | 2.58 | Normal | 0.0",
    " | Kalawellawa |  |  |  |  |  |  |  |  | ",
    " | Kuda Ganga |  | m | 5.00 | 6.50 | 8.00 | 5.10 | 5.45 | Alert | Rising | 12.0",
    " | (Millakanda) |  |  |  |  |  |  |  |  | ",
  ].join("\n");

  const parsed = parseWaterLevelReport(wrappedHydroText);
  assert.ok(parsed);
  assert.equal(parsed.alerts.length, 1);
  const kuda = parsed.alerts[0];
  assert.equal(kuda.location_name, "Palindanuwara");
  assert.equal(kuda.parent_district, "Kalutara");
  assert.equal(kuda.native_level, "Alert");
  assert.equal(kuda.water_level_m, 5.45);
  assert.equal(kuda.rainfall_mm, 12);
  assert.match(kuda.reason, /Kalawellawa \(Millakanda\) gauging station \(Kuda Ganga\)/);
  assert.equal(verifySnippet(kuda.source_snippet, wrappedHydroText), "verified");
});

test("extractNbroTableWithBounds carries Level 1/2/3 column boundaries across multi-page continuation", () => {
  const page1Runs = [
    { text: "District", x: 58, y: 746, width: 44 },
    { text: "Level 1 (Yellow)", x: 182, y: 746, width: 94 },
    { text: "Level 2 (Amber)", x: 349, y: 746, width: 94 },
    { text: "Level 3 (Red)", x: 470, y: 746, width: 77 },
    { text: "Badulla", x: 37, y: 695, width: 37 },
    { text: "Haldummulla", x: 124, y: 722, width: 66 },
    { text: "Divisional Secretariat Division(s) (DSD) and surrounding areas.", x: 124, y: 675, width: 150 },
    // Kandy started at bottom of page 1 without 'surrounding areas.' terminator
    { text: "Kandy", x: 37, y: 120, width: 32 },
    { text: "Yatinuwara", x: 335, y: 120, width: 60 },
  ];

  const res1 = extractNbroTableWithBounds(page1Runs);
  assert.ok(res1);
  assert.equal(res1.ended, false);
  assert.equal(res1.carryoverDistrict, "Kandy");

  // Page 2 has no column headers, finishes Kandy DS list, adds Ratnapura Level 3, then hits Note:
  const page2Runs = [
    { text: "Udapalatha", x: 335, y: 740, width: 58 },
    { text: "Divisional Secretariat Division(s) (DSD) and surrounding areas.", x: 335, y: 720, width: 110 },
    { text: "Ratnapura", x: 37, y: 680, width: 48 },
    { text: "Kalawana", x: 470, y: 685, width: 50 },
    { text: "Divisional Secretariat Division(s) (DSD) and surrounding areas.", x: 470, y: 660, width: 110 },
    { text: "Note: arrow shifted", x: 37, y: 610, width: 90 },
  ];

  const res2 = extractNbroTableWithBounds(page2Runs, {
    bounds: res1.bounds,
    carryoverDistrict: res1.carryoverDistrict,
  });
  assert.ok(res2);
  assert.equal(res2.ended, true);
  const lines = res2.table.split("\n");
  assert.match(lines[1], /^Kandy \| - \| Udapalatha .* \| -$/);
  assert.match(lines[2], /^Ratnapura \| - \| - \| Kalawana .*$/);
});

test("isGeminiModelUnavailableError matches invalid/404 model errors only", () => {
  assert.equal(
    isGeminiModelUnavailableError({
      status: 404,
      message: "models/gemini-3.5-flash-lite is not found for API version v1beta",
    }),
    true
  );
  assert.equal(
    isGeminiModelUnavailableError(new Error("Model gemini-3.5-flash-lite is not supported for generateContent")),
    true
  );
  assert.equal(
    isGeminiModelUnavailableError({ status: 429, message: "RESOURCE_EXHAUSTED" }),
    false
  );
  assert.equal(
    isGeminiModelUnavailableError({ status: 400, message: "Invalid JSON schema argument" }),
    false
  );
});

test("PlaceResolver resolves newly added Kandy and Kurunegala DS aliases", () => {
  const places: PlaceRecord[] = [
    ...makeSeedPlaces(),
    {
      p_code: "LK21",
      admin_level: "district",
      name_en: "Kandy",
      normalized_name: "kandy",
      province_pcode: "LK2",
      province_name: "Central",
      district_pcode: "LK21",
      district_name: "Kandy",
      min_lon: 80.5,
      min_lat: 7.2,
      max_lon: 80.7,
      max_lat: 7.4,
      geometry: makePolygon(80.5, 7.2, 80.7, 7.4),
    },
    {
      p_code: "LK2106",
      admin_level: "ds_division",
      name_en: "Poojapitiya",
      normalized_name: "poojapitiya",
      province_pcode: "LK2",
      province_name: "Central",
      district_pcode: "LK21",
      district_name: "Kandy",
      min_lon: 80.55,
      min_lat: 7.3,
      max_lon: 80.65,
      max_lat: 7.4,
      geometry: makePolygon(80.55, 7.3, 80.65, 7.4),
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
      min_lon: 80.0,
      min_lat: 7.4,
      max_lon: 80.5,
      max_lat: 7.9,
      geometry: makePolygon(80.0, 7.4, 80.5, 7.9),
    },
    {
      p_code: "LK6124",
      admin_level: "ds_division",
      name_en: "Maho",
      normalized_name: "maho",
      province_pcode: "LK6",
      province_name: "North Western",
      district_pcode: "LK61",
      district_name: "Kurunegala",
      min_lon: 80.2,
      min_lat: 7.7,
      max_lon: 80.3,
      max_lat: 7.8,
      geometry: makePolygon(80.2, 7.7, 80.3, 7.8),
    },
    {
      p_code: "LK6151",
      admin_level: "ds_division",
      name_en: "Bamunakotuwa",
      normalized_name: "bamunakotuwa",
      province_pcode: "LK6",
      province_name: "North Western",
      district_pcode: "LK61",
      district_name: "Kurunegala",
      min_lon: 80.2,
      min_lat: 7.5,
      max_lon: 80.3,
      max_lat: 7.6,
      geometry: makePolygon(80.2, 7.5, 80.3, 7.6),
    },
    {
      p_code: "LK6166",
      admin_level: "ds_division",
      name_en: "Rideegama",
      normalized_name: "rideegama",
      province_pcode: "LK6",
      province_name: "North Western",
      district_pcode: "LK61",
      district_name: "Kurunegala",
      min_lon: 80.4,
      min_lat: 7.5,
      max_lon: 80.5,
      max_lat: 7.6,
      geometry: makePolygon(80.4, 7.5, 80.5, 7.6),
    },
  ];
  const resolver = new PlaceResolver(places);
  assert.equal(resolver.resolve("Pujapitiya", "ds_division", "Kandy")?.p_code, "LK2106");
  assert.equal(resolver.resolve("Mahawa", "ds_division", "Kurunegala")?.p_code, "LK6124");
  assert.equal(resolver.resolve("Katupota", "ds_division", "Kurunegala")?.p_code, "LK6151");
  assert.equal(resolver.resolve("Ridigama", "ds_division", "Kurunegala")?.p_code, "LK6166");
});

test("extractSitrepDistrictTotals and ingestReport handle wrapped District Total rows and drought_sitrep", async () => {
  const places: PlaceRecord[] = [
    ...makeSeedPlaces(),
    {
      p_code: "LK52",
      admin_level: "district",
      name_en: "Ampara",
      normalized_name: "ampara",
      province_pcode: "LK5",
      province_name: "Eastern",
      district_pcode: "LK52",
      district_name: "Ampara",
      min_lon: 81.4,
      min_lat: 6.9,
      max_lon: 81.9,
      max_lat: 7.6,
      geometry: makePolygon(81.4, 6.9, 81.9, 7.6),
    },
  ];

  const wrappedDroughtText = [
    "Situation Report- Sri Lanka Date 25th October 2026 at 1000hrs",
    "Mahaoya Drought 2026.06.08 865 2806",
    "1 Navithanveli Drought 2026.08.17 19 64 පීඩාවට පත්ප්‍රා.ලේ",
    "Ampara ලකාට්ඨාශ 03කපවුේ",
    "Padiyathalawa Drought 2026.07.08 2910 9177",
    "දිස්ත්‍රි ක් එකතුව/ /District Total ලෙයි.",
    "3794 12047 0 0 0 0 0 0 0 0 0 0",
  ].join("\n");

  const totals = extractSitrepDistrictTotals(wrappedDroughtText, places);
  assert.equal(totals.get("LK52")?.affected_families, 3794);
  assert.equal(totals.get("LK52")?.affected_persons, 12047);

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
    sourceUrl: "https://www.dmc.gov.lk/images/dmcreports/Drought_Situation_Report_test.pdf",
    rawText: wrappedDroughtText,
    report: {
      issued_at: "2026-10-25 10:00",
      expires_at: null,
      bulletin_type: "drought_sitrep",
      headline_summary: "Drought Situation Report",
      headline_summary_si: null,
      headline_summary_ta: null,
      alerts: [
        {
          location_name: "Ampara",
          parent_district: null,
          admin_level: "district",
          hazard: "general_disaster",
          severity: "low",
          native_level: "Drought - 3 DS Divisions",
          reason: "Drinking water distributed for drought-affected families.",
          source_snippet: "Ampara",
          // Intentionally wrong values to verify drought_sitrep runs reconcileSitrepAlerts
          affected_families: 100,
          affected_persons: 200,
          deaths: 0,
          injured: 0,
          missing: 0,
          houses_fully_damaged: 0,
          houses_partially_damaged: 0,
          safety_centers: 0,
          rainfall_mm: null,
          water_level_m: null,
        },
      ],
    },
  });

  assert.equal(res.status, "ingested");
  assert.equal(res.bulletin_type, "drought_sitrep");
  const ampara = store.alerts.find((a) => a.district_pcode === "LK52");
  assert.equal(ampara?.affected_families, 3794);
  assert.equal(ampara?.affected_persons, 12047);
});

test("pruneCache removes expired and excess entries while preserving protectedHash", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "weather-cache-prune-"));
  try {
    const hOld = "a".repeat(64);
    const hOlderExcess = "b".repeat(64);
    const hRecent = "c".repeat(64);
    const hProtected = "d".repeat(64);

    for (const h of [hOld, hOlderExcess, hRecent, hProtected]) {
      fs.writeFileSync(path.join(dir, `${h}.pdf`), "pdf");
      fs.writeFileSync(path.join(dir, `${h}.json`), "{}");
    }

    const nowMs = Date.now();
    const expiredTime = new Date(nowMs - 40 * 24 * 60 * 60 * 1000);
    const midOldTime = new Date(nowMs - 5 * 24 * 60 * 60 * 1000);
    const recentTime = new Date(nowMs - 1000);

    fs.utimesSync(path.join(dir, `${hOld}.pdf`), expiredTime, expiredTime);
    fs.utimesSync(path.join(dir, `${hOld}.json`), expiredTime, expiredTime);
    fs.utimesSync(path.join(dir, `${hOlderExcess}.pdf`), midOldTime, midOldTime);
    fs.utimesSync(path.join(dir, `${hOlderExcess}.json`), midOldTime, midOldTime);
    fs.utimesSync(path.join(dir, `${hRecent}.pdf`), recentTime, recentTime);
    fs.utimesSync(path.join(dir, `${hRecent}.json`), recentTime, recentTime);
    // Even if protectedHash looks expired, pruneCache keeps it safe
    fs.utimesSync(path.join(dir, `${hProtected}.pdf`), expiredTime, expiredTime);
    fs.utimesSync(path.join(dir, `${hProtected}.json`), expiredTime, expiredTime);

    const removed = pruneCache(dir, {
      maxEntries: 2,
      maxAgeMs: 30 * 24 * 60 * 60 * 1000,
      nowMs,
      protectedHash: hProtected,
    });

    assert.equal(removed, 4);
    assert.equal(fs.existsSync(path.join(dir, `${hOld}.pdf`)), false);
    assert.equal(fs.existsSync(path.join(dir, `${hOlderExcess}.pdf`)), false);
    assert.equal(fs.existsSync(path.join(dir, `${hRecent}.pdf`)), true);
    assert.equal(fs.existsSync(path.join(dir, `${hProtected}.pdf`)), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ingestReport guards against unparseable issued_at, pre-expired expires_at, and duplicate alerts", async () => {
  const store = new DisasterStore(
    {
      places: makeSeedPlaces(),
      documents: [],
      alerts: [],
      audit_rejected: [],
      system_status: [],
      alert_events: [],
    },
    null
  );

  // Seed one valid active alert first
  await ingestReport(store, {
    sourceSystem: "nbro_landslide",
    sourceUrl: "https://www.dmc.gov.lk/nbro-1.pdf",
    rawText: "Thimbirigasyaya | Level 2 (Amber) | 2026-11-29 10:00",
    report: {
      issued_at: "2026-11-29 10:00",
      expires_at: null,
      bulletin_type: "landslide_ew",
      headline_summary: "Initial landslide warning",
      headline_summary_si: null,
      headline_summary_ta: null,
      alerts: [
        {
          location_name: "Thimbirigasyaya",
          parent_district: "Colombo",
          admin_level: "ds_division",
          hazard: "landslide",
          severity: "low",
          native_level: "Level 2 (Amber)",
          reason: "Moderate rainfall",
          source_snippet: "Thimbirigasyaya | Level 2 (Amber)",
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

  // 1. Unparseable issued_at must fail BEFORE touching active DB records
  await assert.rejects(
    () =>
      ingestReport(store, {
        sourceSystem: "nbro_landslide",
        sourceUrl: "https://www.dmc.gov.lk/nbro-bad-date.pdf",
        rawText: "Some text without any valid date header",
        report: {
          issued_at: "Unknown date",
          expires_at: null,
          bulletin_type: "landslide_ew",
          headline_summary: "Bad date",
          headline_summary_si: null,
          headline_summary_ta: null,
          alerts: [],
        },
      }),
    /timestamp guard/i
  );
  assert.equal(store.documents.length, 1);
  assert.equal(store.alerts.length, 1);

  // 2. Corrupted expires_at <= issued_at is cleared to null, and duplicate place+hazard collapses cleanly
  const dedupRes = await ingestReport(store, {
    sourceSystem: "nbro_landslide",
    sourceUrl: "https://www.dmc.gov.lk/nbro-2.pdf",
    rawText: "Thimbirigasyaya | Level 3 (Red) | 2026-11-29 16:00",
    report: {
      issued_at: "2026-11-29 16:00",
      expires_at: "2025-11-29 16:00",
      bulletin_type: "landslide_ew",
      headline_summary: "Escalated landslide warning",
      headline_summary_si: null,
      headline_summary_ta: null,
      alerts: [
        {
          location_name: "Thimbirigasyaya",
          parent_district: "Colombo",
          admin_level: "ds_division",
          hazard: "landslide",
          severity: "low",
          native_level: "Level 2 (Amber)",
          reason: "Duplicate low entry",
          source_snippet: "Nonexistent snippet",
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
        {
          location_name: "Thimbirigasyaya",
          parent_district: "Colombo",
          admin_level: "ds_division",
          hazard: "landslide",
          severity: "high",
          native_level: "Level 3 (Red)",
          reason: "Evacuate immediately",
          source_snippet: "Thimbirigasyaya | Level 3 (Red)",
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

  assert.equal(dedupRes.status, "ingested");
  assert.equal(dedupRes.alerts_inserted, 1);
  const newestDoc = store.documents[store.documents.length - 1];
  assert.equal(newestDoc.expires_at, null);
  const activeAlerts = store.queryFilteredAlerts({ include_expired: false });
  assert.equal(activeAlerts.length, 1);
  assert.equal(activeAlerts[0].severity, "high");
  assert.equal(activeAlerts[0].verification_status, "verified");
});



