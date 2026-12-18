import assert from "node:assert/strict";
import test from "node:test";
import {
  DMC_FEEDS,
  assertAllowedDmcUrl,
  checkFeeds,
  extractPdfLinks,
  fetchDmcUrl,
  isGlobalQuotaOrKeyError,
  isImagePayload,
  isNonPdfAssetUrl,
  pollOnce,
  resolveBulletinType,
  selectUnseenBatch,
} from "../src/scraper.js";
import { DisasterStore } from "../src/store.js";
import type { SeedDataset } from "../src/types.js";

const SAMPLE_HTML = `
<html><body>
  <table class="mtable">
    <tr class="mhead"><th>Title</th><th>Date</th><th>Time</th><th>Download</th></tr>
    <tr>
      <td>Situation Report at 10:00 hrs on 2026-11-28</td>
      <td>2026-11-28</td>
      <td>10:00</td>
      <td><a href="/images/dmcreports/sitrep_en.pdf">Download</a></td>
    </tr>
    <tr>
      <td>Situation Report (Sinhala Language)</td>
      <td>2026-11-28</td>
      <td>10:00</td>
      <td><a href="/images/dmcreports/sitrep_si.pdf">Download</a></td>
    </tr>
    <tr>
      <td>Situation Report (Tamil)</td>
      <td>2026-11-28</td>
      <td>10:00</td>
      <td><a href="/images/dmcreports/sitrep_ta.pdf">Download</a></td>
    </tr>
    <tr>
      <td>Situation Report at 06:00 hrs on 2026-11-27</td>
      <td>2026-11-27</td>
      <td>06:00</td>
      <td><a href="/index.php?option=com_dmcreports&task=download&id=99">PDF</a></td>
    </tr>
  </table>
</body></html>
`;

async function makeEmptyStore() {
  const seed: SeedDataset = {
    places: [],
    documents: [],
    alerts: [],
    audit_rejected: [],
    system_status: [],
    alert_events: [],
  };
  return DisasterStore.create(seed, null);
}

test("extractPdfLinks filters non-English links and sorts newest first", () => {
  const items = extractPdfLinks(SAMPLE_HTML);
  assert.equal(items.length, 2);
  assert.equal(items[0].url, "https://www.dmc.gov.lk/images/dmcreports/sitrep_en.pdf");
  assert.equal(items[0].published_at, "2026-11-28T10:00:00");
  assert.equal(items[1].url, "https://www.dmc.gov.lk/index.php?option=com_dmcreports&task=download&id=99");
});

test("resolveBulletinType classifies mixed feeds accurately", () => {
  assert.equal(resolveBulletinType("dmc_sitrep", "Drought Situation Report"), "drought_sitrep");
  assert.equal(resolveBulletinType("meteo_advisory", "Advisory for Severe Lightning"), "thunderstorm_advisory");
  assert.equal(resolveBulletinType("meteo_advisory", "Warning for Heavy Rain Advisory"), "heavy_rain_advisory");
  assert.equal(resolveBulletinType("meteo_advisory", "Weather Forecast for Sea Areas"), "marine_advisory");
  assert.equal(
    resolveBulletinType("meteo_advisory", "SPECIAL WEATHER BULLETIN For Multi-day boats"),
    "marine_advisory"
  );
  assert.equal(
    resolveBulletinType(
      "meteo_advisory",
      "Weather Forecast",
      "https://www.dmc.gov.lk/images/dmcreports/Weather_forecast_for_Multiday_boats__1796349609.pdf"
    ),
    "marine_advisory"
  );
  assert.equal(resolveBulletinType("meteo_advisory", "General Weather Report"), "general_forecast");
  assert.equal(resolveBulletinType("irrigation_hydrology", "Water Level & Rainfall"), "water_level_report");
  assert.equal(
    resolveBulletinType("irrigation_flood", "Flood Warning for Kuda Ganga SubBasin"),
    "river_flood_warning"
  );
  assert.equal(
    resolveBulletinType("irrigation_flood", "Withdrawal of Flood warning"),
    "river_flood_withdrawal"
  );
  assert.equal(resolveBulletinType("meteo_tsunami", "NO TSUNAMI THREAT BULLETIN"), "tsunami_advisory");
});

test("selectUnseenBatch prioritizes distinct bulletin types before repeats", () => {
  const unseen = [
    { title: "Weather Forecast", published_at: "2026-11-29T16:00:00", url: "https://www.dmc.gov.lk/f1.pdf" },
    { title: "Weather forecast", published_at: "2026-11-29T14:00:00", url: "https://www.dmc.gov.lk/f2.pdf" },
    { title: "Thunderstorms Report", published_at: "2026-11-29T12:00:00", url: "https://www.dmc.gov.lk/t1.pdf" },
    { title: "Heavy Rain advisory Report", published_at: "2026-11-28T12:00:00", url: "https://www.dmc.gov.lk/h1.pdf" },
  ];
  const selected = selectUnseenBatch("meteo_advisory", unseen, 2);
  assert.equal(selected.length, 2);
  assert.deepEqual(
    selected.map((s) => s.url),
    ["https://www.dmc.gov.lk/f1.pdf", "https://www.dmc.gov.lk/t1.pdf"]
  );

  // Hydrology keeps only the single newest snapshot per poll
  const hydroSelected = selectUnseenBatch("irrigation_hydrology", unseen, 5);
  assert.equal(hydroSelected.length, 1);
  assert.equal(hydroSelected[0].url, "https://www.dmc.gov.lk/f1.pdf");
});

test("assertAllowedDmcUrl enforces dmc.gov.lk host allowlist and HTTPS", () => {
  assert.equal(assertAllowedDmcUrl("https://www.dmc.gov.lk/test.pdf").hostname, "www.dmc.gov.lk");
  assert.throws(() => assertAllowedDmcUrl("https://evil.example.com/test.pdf"));
  assert.throws(() => assertAllowedDmcUrl("http://www.dmc.gov.lk/test.pdf"), /HTTPS/i);
  assert.throws(() => assertAllowedDmcUrl("http://127.0.0.1/test.pdf"));
  assert.throws(() => assertAllowedDmcUrl("file:///etc/passwd"));
});

test("checkFeeds and pollOnce handle ingestion order and degraded states", async () => {
  const store = await makeEmptyStore();

  const dryRun = await checkFeeds(store, {
    delayMs: 0,
    fetcher: async (url) => {
      if (url.includes("report_type_id=2")) {
        const meteoHtml = `
          <table class="mtable">
            <tr>
              <td>Advisory</td>
              <td>2026-11-29</td>
              <td>10:00</td>
              <td><a href="/images/dmcreports/Heavy_Rain_advisory_Report_2026.pdf">Download</a></td>
            </tr>
          </table>
        `;
        return { status: 200, text: meteoHtml, buffer: Buffer.from(meteoHtml) };
      }
      return {
        status: 200,
        text: SAMPLE_HTML,
        buffer: Buffer.from(SAMPLE_HTML),
      };
    },
  });
  assert.equal(dryRun.dmc_sitrep.found, 2);
  assert.equal(dryRun.dmc_sitrep.new.length, 2);
  assert.equal(dryRun.meteo_advisory.new[0]?.bulletin_type, "heavy_rain_advisory");

  const ingestedUrls: string[] = [];
  const pollResults = await pollOnce(store, {
    delayMs: 0,
    fetcher: async (url) => {
      if (url.includes("report_type_id=1")) {
        return { status: 200, text: SAMPLE_HTML, buffer: Buffer.from(SAMPLE_HTML) };
      }
      if (url.includes("report_type_id=2")) {
        return { status: 200, text: "<html><body></body></html>", buffer: Buffer.from("") };
      }
      if (url.includes("report_type_id=5")) {
        throw new Error("Upstream timeout");
      }
      const pdfBytes = Buffer.from("%PDF-1.4 mock pdf bytes");
      return { status: 200, text: "", buffer: pdfBytes };
    },
    ingester: async (_s, opts) => {
      ingestedUrls.push(opts.sourceUrl);
      return { status: "ingested", document_id: ingestedUrls.length };
    },
  });

  // Oldest first order for dmc_sitrep
  assert.deepEqual(ingestedUrls, [
    "https://www.dmc.gov.lk/index.php?option=com_dmcreports&task=download&id=99",
    "https://www.dmc.gov.lk/images/dmcreports/sitrep_en.pdf",
  ]);
  assert.equal(pollResults.length, 6);
  assert.equal(pollResults.find((r) => r.source_system === "dmc_sitrep")?.status, "live");
  assert.equal(pollResults.find((r) => r.source_system === "meteo_advisory")?.status, "degraded");
  assert.equal(pollResults.find((r) => r.source_system === "nbro_landslide")?.status, "degraded");
  assert.equal(pollResults.find((r) => r.source_system === "irrigation_hydrology")?.status, "degraded");
});

test("pollOnce short-circuits remaining feeds on global quota error", async () => {
  const store = await makeEmptyStore();
  let ingestCalls = 0;

  const results = await pollOnce(store, {
    delayMs: 0,
    fetcher: async (url) => {
      if (url.includes("report_type_id=")) {
        return { status: 200, text: SAMPLE_HTML, buffer: Buffer.from(SAMPLE_HTML) };
      }
      return { status: 200, text: "", buffer: Buffer.from("%PDF-1.4 mock") };
    },
    ingester: async () => {
      ingestCalls += 1;
      throw new Error('HTTP 429: {"error":{"message":"Rate limit exceeded: free-models-per-day"}}');
    },
  });

  assert.equal(ingestCalls, 1);
  assert.equal(results.length, 6);
  for (const r of results) {
    assert.equal(r.status, "degraded");
    assert.match(r.error || "", /429 free-models-per-day/);
  }
});

test("fetchDmcUrl rejects disallowed hosts immediately without retrying", async () => {
  let sleepCalls = 0;
  await assert.rejects(
    () =>
      fetchDmcUrl("https://example.com/report.pdf", async () => {
        sleepCalls += 1;
      }),
    /Disallowed host/
  );
  assert.equal(sleepCalls, 0);
});

test("scraper handles multi-anchor rows, single-digit AM/PM times, non-marine special bulletins, and multi-basin flood batches", () => {
  const html = `
    <table class="mtable">
      <tr class="mhead"><td>Title</td><td>Date</td><td>Time</td><td>Download</td></tr>
      <tr>
        <td><a href="/index.php?option=com_content&id=42">Special Weather Bulletin No. 03</a></td>
        <td>2026-11-30</td>
        <td>9:30 AM</td>
        <td><a href="/images/dmcreports/Special_Weather_Bulletin_03.pdf">Download</a></td>
      </tr>
      <tr>
        <td>Flood Warning Message - Kelani Ganga</td>
        <td>2026-11-30</td>
        <td>8:05 hrs</td>
        <td><a href="/images/dmcreports/Kelani_Flood.pdf">PDF</a></td>
      </tr>
    </table>
  `;
  const items = extractPdfLinks(html);
  assert.equal(items.length, 2);
  assert.equal(items[0].published_at, "2026-11-30T09:30:00");
  assert.match(items[0].url, /Special_Weather_Bulletin_03\.pdf$/);
  assert.equal(items[1].published_at, "2026-11-30T08:05:00");

  // Bare "Special Weather Bulletin" should defer classification to PDF content instead of forcing marine_advisory
  assert.equal(resolveBulletinType("meteo_advisory", "Special Weather Bulletin No. 03"), null);

  // irrigation_flood can batch up to maxNew (e.g. 4 independent river basins) instead of capping at 2
  const floodItems = [1, 2, 3, 4].map((n) => ({
    title: `Flood Warning Message Basin ${n}`,
    published_at: `2026-11-30T0${n}:00:00`,
    url: `https://www.dmc.gov.lk/images/dmcreports/basin_${n}.pdf`,
  }));
  const batch = selectUnseenBatch("irrigation_flood", floodItems, 4);
  assert.equal(batch.length, 4);
});

test("failed_urls backoff skips repeatedly failing PDFs and isGlobalQuotaOrKeyError catches Gemini RESOURCE_EXHAUSTED", async () => {
  assert.equal(isGlobalQuotaOrKeyError(new Error("429 RESOURCE_EXHAUSTED: quota limit reached")), true);
  assert.equal(isGlobalQuotaOrKeyError(new Error("API key not valid. Please pass a valid API key.")), true);
  assert.equal(isGlobalQuotaOrKeyError(new Error("OpenRouter HTTP 402 Payment Required")), true);
  assert.equal(isGlobalQuotaOrKeyError(new Error("Malformed PDF stream")), false);

  const store = await makeEmptyStore();
  let ingestCalls = 0;

  // Poll 1: PDF fails with a non-quota parse error -> recorded in failed_urls
  await pollOnce(store, {
    delayMs: 0,
    maxNewPerFeed: 1,
    fetcher: async (url) => {
      if (url.includes("report_type_id=1")) {
        return { status: 200, text: SAMPLE_HTML, buffer: Buffer.from(SAMPLE_HTML) };
      }
      if (url.includes("report_type_id=")) {
        return { status: 200, text: "<html><body></body></html>", buffer: Buffer.from("") };
      }
      return { status: 200, text: "", buffer: Buffer.from("%PDF-1.4 mock") };
    },
    ingester: async () => {
      ingestCalls += 1;
      throw new Error("Corrupted PDF table");
    },
  });
  assert.equal(ingestCalls, 1);
  const failedUrls = await store.getFailedUrls();
  assert.equal(failedUrls.length, 1);
  const failedUrl = failedUrls[0].url;
  assert.equal(await store.isUrlInBackoff(failedUrl), true);

  // Poll 2 immediately after: failing URL is in backoff, so only the other unseen PDF is tried
  const secondAttemptUrls: string[] = [];
  await pollOnce(store, {
    delayMs: 0,
    maxNewPerFeed: 2,
    fetcher: async (url) => {
      if (url.includes("report_type_id=1")) {
        return { status: 200, text: SAMPLE_HTML, buffer: Buffer.from(SAMPLE_HTML) };
      }
      if (url.includes("report_type_id=")) {
        return { status: 200, text: "<html><body></body></html>", buffer: Buffer.from("") };
      }
      return { status: 200, text: "", buffer: Buffer.from("%PDF-1.4 mock") };
    },
    ingester: async (_s, opts) => {
      secondAttemptUrls.push(opts.sourceUrl || "");
      return { status: "ingested", document_id: 1, alerts_inserted: 0 };
    },
  });
  assert.equal(secondAttemptUrls.includes(failedUrl), false);
  assert.equal(secondAttemptUrls.length, 1);

  // Global Gemini RESOURCE_EXHAUSTED error aborts remaining feeds and does NOT put the URL into failed_urls backoff
  const store2 = await makeEmptyStore();
  let callsOnStore2 = 0;
  const results = await pollOnce(store2, {
    delayMs: 0,
    maxNewPerFeed: 1,
    fetcher: async (url) => {
      if (url.includes("report_type_id=")) {
        return { status: 200, text: SAMPLE_HTML, buffer: Buffer.from(SAMPLE_HTML) };
      }
      return { status: 200, text: "", buffer: Buffer.from("%PDF-1.4 mock") };
    },
    ingester: async () => {
      callsOnStore2 += 1;
      throw new Error("GoogleGenAIError: 429 RESOURCE_EXHAUSTED");
    },
  });
  assert.equal(callsOnStore2, 1);
  assert.equal(results.length, 6);
  assert.equal((await store2.getFailedUrls()).length, 0);
});

test("irrigation_hydrology classifies misfiled river flood bulletins and selectUnseenBatch keeps 1 water_level plus misfiled flood warnings", async () => {
  const nilwalaUrl =
    "https://www.dmc.gov.lk/images/dmcreports/Flood_warning_for_Nilwala_River_Basin_-_NO_01_(2026__1796565030.pdf";
  assert.equal(
    resolveBulletinType("irrigation_hydrology", "Flood warning for Nilwala River Basin", nilwalaUrl),
    "river_flood_warning"
  );
  assert.equal(
    resolveBulletinType("irrigation_hydrology", "Withdrawal of Flood warning for Nilwala River"),
    "river_flood_withdrawal"
  );
  assert.equal(
    resolveBulletinType("irrigation_hydrology", "Water Level & Rainfall Report"),
    "water_level_report"
  );

  const mixedHydro = [
    {
      title: "Water Level Report 12:30",
      published_at: "2026-12-01T12:30:00",
      url: "https://www.dmc.gov.lk/wl_2.pdf",
    },
    {
      title: "Flood warning for Nilwala River Basin",
      published_at: "2026-12-01T10:00:00",
      url: nilwalaUrl,
    },
    {
      title: "Water Level Report 06:30",
      published_at: "2026-12-01T06:30:00",
      url: "https://www.dmc.gov.lk/wl_1.pdf",
    },
  ];
  const selected = selectUnseenBatch("irrigation_hydrology", mixedHydro, 5);
  assert.deepEqual(
    selected.map((s) => s.url),
    ["https://www.dmc.gov.lk/wl_2.pdf", nilwalaUrl]
  );

  // Scoped sources option restricts checkFeeds and pollOnce to requested feeds only
  const store = await makeEmptyStore();
  const checkedUrls: string[] = [];
  const dry = await checkFeeds(store, {
    delayMs: 0,
    sources: ["dmc_sitrep"],
    fetcher: async (url) => {
      checkedUrls.push(url);
      return { status: 200, text: SAMPLE_HTML, buffer: Buffer.from(SAMPLE_HTML) };
    },
  });
  assert.deepEqual(Object.keys(dry), ["dmc_sitrep"]);
  assert.equal(checkedUrls.length, 1);

  const polled = await pollOnce(store, {
    delayMs: 0,
    sources: ["nbro_landslide"],
    fetcher: async () => ({ status: 200, text: "<html><body></body></html>", buffer: Buffer.from("") }),
  });
  assert.equal(polled.length, 1);
  assert.equal(polled[0].source_system, "nbro_landslide");
});

test("extractPdfLinks skips image uploads and pollOnce handles extensionless image payloads without degrading feed", async () => {
  assert.equal(isNonPdfAssetUrl("/images/dmcreports/Water_level_&_Rainfall_2026__1796660687.jpg"), true);
  assert.equal(isNonPdfAssetUrl("/images/dmcreports/report.PNG?v=1"), true);
  assert.equal(isNonPdfAssetUrl("/images/dmcreports/Water_level_&_Rainfall_2026__1796671515.pdf"), false);
  assert.equal(isNonPdfAssetUrl("/index.php?option=com_dmcreports&task=download&id=99"), false);

  const jpegBuf = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  const pngBuf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
  assert.equal(isImagePayload(jpegBuf), true);
  assert.equal(isImagePayload(pngBuf), true);
  assert.equal(isImagePayload(Buffer.from("<html>error</html>")), false);

  const htmlWithJpg = `
    <table class="mtable">
      <tr class="mhead"><th>Title</th><th>Date</th><th>Time</th><th>Download</th></tr>
      <tr>
        <td>water level</td>
        <td>2026-12-07</td>
        <td>21:30</td>
        <td><a href="/images/dmcreports/Water_level_&_Rainfall_2026__1796660687.jpg">Download</a></td>
      </tr>
      <tr>
        <td>Water Level</td>
        <td>2026-12-07</td>
        <td>18:30</td>
        <td><a href="/images/dmcreports/Water_level_&_Rainfall_2026__1796649049.pdf">Download</a></td>
      </tr>
    </table>
  `;
  const items = extractPdfLinks(htmlWithJpg);
  assert.equal(items.length, 1);
  assert.match(items[0].url, /1796649049\.pdf$/);

  const store = await makeEmptyStore();
  const extensionlessImageFeed = `
    <table class="mtable">
      <tr class="mhead"><th>Title</th><th>Date</th><th>Time</th><th>Download</th></tr>
      <tr>
        <td>water level</td>
        <td>2026-12-07</td>
        <td>21:30</td>
        <td><a href="/index.php?option=com_dmcreports&task=download&id=404">Download</a></td>
      </tr>
    </table>
  `;
  const results = await pollOnce(store, {
    delayMs: 0,
    sources: ["irrigation_hydrology"],
    fetcher: async (url) => {
      if (url.includes("report_type_id=6")) {
        return { status: 200, text: extensionlessImageFeed, buffer: Buffer.from(extensionlessImageFeed) };
      }
      return { status: 200, text: "", buffer: jpegBuf };
    },
  });
  assert.equal(results.length, 1);
  assert.equal(results[0].status, "live");
  assert.equal(results[0].skipped, 1);
  assert.equal(results[0].error, null);
  assert.equal(
    await store.isUrlInBackoff("https://www.dmc.gov.lk/index.php?option=com_dmcreports&task=download&id=404"),
    true
  );
});

test("irrigation_hydrology uses limit=20, separates 48h flood cutoff from 24h water-level cutoff, and routes misfiled flood warnings to irrigation_flood", async () => {
  const hydroFeed = DMC_FEEDS.find((f) => f.source_system === "irrigation_hydrology");
  const floodFeed = DMC_FEEDS.find((f) => f.source_system === "irrigation_flood");
  assert.ok(hydroFeed && hydroFeed.url.includes("limit=20"));
  assert.ok(floodFeed && floodFeed.url.includes("limit=10"));

  const store = await makeEmptyStore();
  // Existing recent water-level report at 2026-12-09 13:00 UTC (18:30 SLST)
  await store.insertDocument({
    source_system: "irrigation_hydrology",
    bulletin_type: "water_level_report",
    source_url: "https://www.dmc.gov.lk/images/dmcreports/Water_level_latest.pdf",
    content_hash: "wl-latest-hash",
    issued_at: "2026-12-09 13:00:00",
    expires_at: "2026-12-09 19:00:00",
    headline_summary: "Latest water level report",
    headline_summary_si: null,
    headline_summary_ta: null,
  });

  // Feed page contains:
  // - 1 older water-level report (30h old -> skipped by 24h water-level cutoff)
  // - 1 misfiled river flood warning (36h old -> KEPT because flood cutoff is separate & 48h, and routed to irrigation_flood)
  const mixedFeedHtml = `
    <table class="mtable">
      <tr class="mhead"><th>Title</th><th>Date</th><th>Time</th><th>Download</th></tr>
      <tr>
        <td>Water Level Report</td>
        <td>2026-12-08</td>
        <td>12:30</td>
        <td><a href="/images/dmcreports/Water_level_old_30h.pdf">Download</a></td>
      </tr>
      <tr>
        <td>Flood Warning for Mahaweli River - RED</td>
        <td>2026-12-08</td>
        <td>06:30</td>
        <td><a href="/images/dmcreports/Flood_Warning_Mahaweli_36h.pdf">Download</a></td>
      </tr>
    </table>
  `;

  const ingested: Array<{ sourceSystem: string; bulletinType: string | null; sourceUrl: string }> = [];
  await pollOnce(store, {
    delayMs: 0,
    sources: ["irrigation_hydrology"],
    fetcher: async (url) => {
      if (url.includes("report_type_id=6")) {
        return { status: 200, text: mixedFeedHtml, buffer: Buffer.from(mixedFeedHtml) };
      }
      return { status: 200, text: "", buffer: Buffer.from("%PDF-1.4 mock") };
    },
    ingester: async (_s, opts) => {
      ingested.push({
        sourceSystem: opts.sourceSystem,
        bulletinType: opts.bulletinType,
        sourceUrl: opts.sourceUrl,
      });
      return { status: "ingested", document_id: 2, alerts_inserted: 1 };
    },
  });

  assert.equal(ingested.length, 1);
  assert.equal(ingested[0].sourceSystem, "irrigation_flood");
  assert.equal(ingested[0].bulletinType, "river_flood_warning");
  assert.match(ingested[0].sourceUrl, /Flood_Warning_Mahaweli_36h\.pdf$/);
});

test("meteo_tsunami separates earthquake_bulletin from tsunami_advisory across classification, batching, and 24h recency cutoff", async () => {
  assert.equal(
    resolveBulletinType(
      "meteo_tsunami",
      "Earth Tremor",
      "https://www.dmc.gov.lk/images/dmcreports/Local_M_2__1797435482.pdf"
    ),
    "earthquake_bulletin"
  );
  assert.equal(
    resolveBulletinType(
      "meteo_tsunami",
      "Earthquake Bulletin",
      "https://www.dmc.gov.lk/images/dmcreports/EQ_2026.pdf"
    ),
    "earthquake_bulletin"
  );
  assert.equal(
    resolveBulletinType(
      "meteo_tsunami",
      "Tsunami Bulletin No 01 - No Threat",
      "https://www.dmc.gov.lk/images/dmcreports/TB_No_Threat.pdf"
    ),
    "tsunami_advisory"
  );
  assert.equal(
    resolveBulletinType(
      "meteo_tsunami",
      "Tsunami Bulletin - Earthquake 6.5",
      "https://www.dmc.gov.lk/images/dmcreports/TB_EQ_2026.pdf"
    ),
    "tsunami_advisory"
  );

  const unseenMixed = [
    {
      title: "Earth Tremor",
      url: "https://www.dmc.gov.lk/images/dmcreports/Local_M_2__1797435482.pdf",
      published_at: "2026-12-16 19:35",
    },
    {
      title: "Tsunami Bulletin - No Threat",
      url: "https://www.dmc.gov.lk/images/dmcreports/TB_01.pdf",
      published_at: "2026-12-16 18:00",
    },
    {
      title: "Earth Tremor Older",
      url: "https://www.dmc.gov.lk/images/dmcreports/Local_M_2__older.pdf",
      published_at: "2026-12-15 10:00",
    },
  ];
  const batched = selectUnseenBatch("meteo_tsunami", unseenMixed, 5);
  assert.equal(batched.length, 2);
  assert.deepEqual(
    batched.map((b) => b.url),
    [
      "https://www.dmc.gov.lk/images/dmcreports/Local_M_2__1797435482.pdf",
      "https://www.dmc.gov.lk/images/dmcreports/TB_01.pdf",
    ]
  );

  const store = await makeEmptyStore();
  // Seed a newer tsunami_advisory from 2026-12-17, with no prior earthquake_bulletin:
  // an earthquake_bulletin from 2026-12-15 (>24h older than tsunami) must NOT be skipped by tsunami's timestamp.
  await store.insertDocument({
    source_system: "meteo_tsunami",
    bulletin_type: "tsunami_advisory",
    source_url: "https://www.dmc.gov.lk/images/dmcreports/TB_latest.pdf",
    content_hash: "tb-latest-hash",
    issued_at: "2026-12-17 12:00:00",
    expires_at: "2026-12-18 12:00:00",
    headline_summary: "No tsunami threat",
    headline_summary_si: null,
    headline_summary_ta: null,
  });

  const tsunamiHtml = `
    <table class="mtable">
      <tr class="mhead"><th>Title</th><th>Date</th><th>Time</th><th>Download</th></tr>
      <tr>
        <td>Earth Tremor in Badulla</td>
        <td>2026-12-15</td>
        <td>10:00</td>
        <td><a href="/images/dmcreports/Local_M_2__1797435482.pdf">Download</a></td>
      </tr>
      <tr>
        <td>Tsunami Bulletin - No Threat Old</td>
        <td>2026-12-15</td>
        <td>09:00</td>
        <td><a href="/images/dmcreports/TB_old.pdf">Download</a></td>
      </tr>
    </table>
  `;
  const ingested: Array<{ bulletinType: string | null; sourceUrl: string }> = [];
  await pollOnce(store, {
    delayMs: 0,
    sources: ["meteo_tsunami"],
    fetcher: async (url) => {
      if (url.includes("report_type_id=7")) {
        return { status: 200, text: tsunamiHtml, buffer: Buffer.from(tsunamiHtml) };
      }
      return { status: 200, text: "", buffer: Buffer.from("%PDF-1.4 mock") };
    },
    ingester: async (_s, opts) => {
      ingested.push({ bulletinType: opts.bulletinType, sourceUrl: opts.sourceUrl });
      return { status: "ingested", document_id: 2, alerts_inserted: 1 };
    },
  });

  assert.equal(ingested.length, 1);
  assert.equal(ingested[0].bulletinType, "earthquake_bulletin");
  assert.match(ingested[0].sourceUrl, /Local_M_2__1797435482\.pdf$/);
});

