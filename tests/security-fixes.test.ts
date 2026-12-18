import assert from "node:assert/strict";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { createApp } from "../src/app.js";
import { verifyHeadline } from "../src/extractor.js";
import { parseReportTimestamp } from "../src/places.js";
import { assertAllowedDmcUrl } from "../src/scraper.js";
import { DisasterStore, parseUtcTimestampMs } from "../src/store.js";
import type { SeedDataset } from "../src/types.js";

function emptySeed(): SeedDataset {
  return {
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
        min_lat: 6.4,
        max_lon: 80.3,
        max_lat: 7.3,
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [79.8, 6.4],
              [80.3, 6.4],
              [80.3, 7.3],
              [79.8, 7.3],
              [79.8, 6.4],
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
        min_lat: 6.75,
        max_lon: 80.15,
        max_lat: 6.99,
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [79.82, 6.75],
              [80.15, 6.75],
              [80.15, 6.99],
              [79.82, 6.99],
              [79.82, 6.75],
            ],
          ],
        },
      },
    ],
    documents: [],
    alerts: [],
    audit_rejected: [],
    system_status: [],
    alert_events: [],
  };
}

test("withWriteLock releases write mutex cleanly if client.transaction throws", async () => {
  const store = await DisasterStore.create(emptySeed(), null);
  try {
    const internal = store as unknown as {
      client: { transaction: (mode?: string) => Promise<unknown> };
    };
    const origTransaction = internal.client.transaction.bind(internal.client);
    let failNext = true;
    internal.client.transaction = async (mode?: string) => {
      if (failNext) {
        failNext = false;
        throw new Error("SQLITE_BUSY: database is locked");
      }
      return origTransaction(mode);
    };

    await assert.rejects(
      () => store.withWriteLock(async () => "should-not-run"),
      /SQLITE_BUSY/
    );

    const recovered = await store.withWriteLock(async () => "recovered");
    assert.equal(recovered, "recovered");
  } finally {
    store.close();
  }
});

test("verifyHeadline strips all control characters across the entire headline", () => {
  const rawText = "Heavy rain expected in Colombo and Gampaha over the next 24 hours.";
  const dirtyHeadline = "Heavy\u0000 rain\u001b in Colombo\u0007 and Gampaha\u007f over\u009b 24 hours.";
  const res = verifyHeadline(dirtyHeadline, rawText);
  assert.equal(res.ok, true);
  assert.equal(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/.test(res.headline), false);
  assert.equal(res.headline, "Heavy rain in Colombo and Gampaha over 24 hours.");
});

test("parseReportTimestamp rejects invalid calendar dates instead of silently rolling over", () => {
  assert.equal(parseReportTimestamp("2026-02-30 10:00"), null);
  assert.equal(parseReportTimestamp("2026-04-31 08:30"), null);
  assert.equal(parseReportTimestamp("31-02-2026 12:00"), null);
  assert.equal(parseReportTimestamp("2024-02-29 10:00"), "2024-02-29 04:30:00");
});

test("assertAllowedDmcUrl rejects embedded credentials and non-443 ports", () => {
  assert.throws(() => assertAllowedDmcUrl("https://user:pass@www.dmc.gov.lk/report.pdf"), /credentials/i);
  assert.throws(() => assertAllowedDmcUrl("https://token@dmc.gov.lk/report.pdf"), /credentials/i);
  assert.throws(() => assertAllowedDmcUrl("https://www.dmc.gov.lk:8443/report.pdf"), /port/i);
  assert.throws(() => assertAllowedDmcUrl("https://www.dmc.gov.lk:8080/report.pdf"), /port/i);
  assert.equal(assertAllowedDmcUrl("https://www.dmc.gov.lk:443/report.pdf").hostname, "www.dmc.gov.lk");
});

test("parseUtcTimestampMs and summary/situation-report select the newest UTC row across T and space timestamps", async () => {
  assert.equal(parseUtcTimestampMs("2026-12-01 10:00:00"), Date.UTC(2026, 11, 1, 10, 0, 0));
  assert.equal(parseUtcTimestampMs("2026-12-01T10:00:00"), Date.UTC(2026, 11, 1, 10, 0, 0));

  const store = await DisasterStore.create(emptySeed(), null);
  const olderDoc = await store.insertDocument({
    source_system: "dmc_sitrep",
    bulletin_type: "sitrep",
    source_url: "https://www.dmc.gov.lk/sitrep-older.pdf",
    content_hash: "sitrep-older-hash",
    issued_at: "2099-12-01 11:00:00",
    expires_at: "2099-12-03 11:00:00",
    headline_summary: "Older situation report",
    headline_summary_si: null,
    headline_summary_ta: null,
  });
  await store.insertAlert({
    document_id: olderDoc.id,
    source_system: "dmc_sitrep",
    admin_level: "district",
    province_pcode: "LK1",
    province_name: "Western",
    district_pcode: "LK11",
    district_name: "Colombo",
    ds_pcode: null,
    ds_name: null,
    hazard: "flood",
    severity: "low",
    native_level: "Situation Report",
    affected_families: 100,
    affected_persons: 400,
    deaths: 0,
    injured: 0,
    missing: 0,
    houses_fully_damaged: 0,
    houses_partially_damaged: 2,
    safety_centers: 1,
    rainfall_mm: null,
    water_level_m: null,
    reason: "Older count",
    source_snippet: "Colombo 100 400",
    verification_status: "verified",
  });

  // Deliberately format newer timestamp with ISO 'T' and no trailing 'Z' to verify UTC parsing
  const newerDoc = await store.insertDocument({
    source_system: "dmc_sitrep",
    bulletin_type: "sitrep",
    source_url: "https://www.dmc.gov.lk/sitrep-newer.pdf",
    content_hash: "sitrep-newer-hash",
    issued_at: "2099-12-01T12:00:00",
    expires_at: "2099-12-03T12:00:00",
    headline_summary: "Newer situation report",
    headline_summary_si: null,
    headline_summary_ta: null,
  });
  await store.insertAlert({
    document_id: newerDoc.id,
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
    native_level: "Situation Report",
    affected_families: 250,
    affected_persons: 950,
    deaths: 0,
    injured: 1,
    missing: 0,
    houses_fully_damaged: 1,
    houses_partially_damaged: 5,
    safety_centers: 2,
    rainfall_mm: null,
    water_level_m: null,
    reason: "Newer count",
    source_snippet: "Colombo 250 950",
    verification_status: "verified",
  });

  const app = createApp(store);
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    const summary = (await fetch(`${base}/v1/summary?include_sitrep=true`).then((r) => r.json())) as {
      sitrep_totals: { affected_families: number; affected_persons: number };
    };
    assert.equal(summary.sitrep_totals.affected_families, 250);
    assert.equal(summary.sitrep_totals.affected_persons, 950);

    const sitrep = (await fetch(`${base}/v1/situation-report`).then((r) => r.json())) as {
      totals: { affected_families: number; affected_persons: number };
    };
    assert.equal(sitrep.totals.affected_families, 250);
    assert.equal(sitrep.totals.affected_persons, 950);

    // Non-string query values in parseOptionalIntRange must be rejected with 400 + no-store
    for (const badUrl of [`${base}/v1/alerts?limit[foo]=5`, `${base}/v1/alerts?limit=1&limit=2`]) {
      const resp = await fetch(badUrl);
      assert.equal(resp.status, 400);
      assert.equal(resp.headers.get("cache-control"), "no-store");
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    store.close();
  }
});

test("frontend highlightJson highlights keys/strings accurately and escapes HTML", () => {
  const sample = {
    issued_at: "2026-12-07T10:00:00+05:30",
    flag: true,
    empty: null,
    count: 42,
    note: 'Level 2 "true" <img src=x onerror=alert(1)> & check',
  };

  for (const [fileName, helperName] of [
    ["frontend/landing.js", "escHtml"],
    ["frontend/map.js", "esc"],
  ] as const) {
    const src = fs.readFileSync(path.resolve(process.cwd(), fileName), "utf-8");
    const escMatch = src.match(new RegExp(`function ${helperName}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`));
    const hlMatch = src.match(/function highlightJson\([^)]*\) \{[\s\S]*?\n\}/);
    assert.ok(escMatch, `Expected ${helperName} in ${fileName}`);
    assert.ok(hlMatch, `Expected highlightJson in ${fileName}`);

    const context: Record<string, unknown> = {};
    vm.runInNewContext(`${escMatch[0]}\n${hlMatch[0]}\nthis.highlightJson = highlightJson;`, context);
    const html = (context.highlightJson as (obj: unknown) => string)(sample);

    assert.match(html, /<span class="hl-key">&quot;issued_at&quot;:<\/span>/);
    assert.match(html, /<span class="hl-str">&quot;2026-12-07T10:00:00\+05:30&quot;<\/span>/);
    assert.match(html, /<span class="hl-bool">true<\/span>/);
    assert.match(html, /<span class="hl-null">null<\/span>/);
    assert.match(html, /<span class="hl-num">42<\/span>/);
    // Inside string values, numbers and quoted booleans must NOT be wrapped as hl-num / hl-bool
    assert.equal(html.includes('<span class="hl-num">2026</span>'), false);
    assert.equal(html.includes('<span class="hl-num">2</span>'), false);
    assert.equal(html.includes("<img"), false);
    assert.equal(html.includes("&lt;img src=x onerror=alert(1)&gt; &amp; check"), true);
  }
});
