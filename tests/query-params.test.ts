import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { createApp, ROUTE_QUERY_PARAMS } from "../src/app.js";
import { DisasterStore } from "../src/store.js";
import type { SeedDataset } from "../src/types.js";

// Every route serves the same resource regardless of anything outside its
// documented parameters, so unknown names must be rejected instead of ignored.
// tests also pin ROUTE_QUERY_PARAMS to /openapi.json so the allow-list cannot
// drift away from the published contract.
const seed: SeedDataset = {
  places: [],
  documents: [],
  alerts: [],
  audit_rejected: [],
  system_status: [],
  alert_events: [],
};

async function withServer(fn: (baseUrl: string) => Promise<void>) {
  const store = await DisasterStore.create(seed, null);
  const app = createApp(store);
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    const { port } = server.address() as AddressInfo;
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
}

test("undocumented query parameters are rejected with 400", async () => {
  await withServer(async (base) => {
    const cases: Array<[string, string]> = [
      [`/v1/alerts?utm_source=evil`, "utm_source"],
      [`/v1/summary?lng=en`, "lng"],
      [`/v1/alerts/point?lat=6.9&lon=79.8&foo=1`, "foo"],
      [`/v1/alerts/1?include_geo=true&nope=1`, "nope"],
      [`/v1/places/LK1/geometry?cb=123`, "cb"],
      [`/openapi.json?lang=en`, "lang"],
      [`/health?verbose=1`, "verbose"],
    ];
    for (const [path, name] of cases) {
      const res = await fetch(`${base}${path}`);
      assert.equal(res.status, 400, `${path} should be rejected`);
      const body = (await res.json()) as { detail?: string };
      assert.match(body.detail ?? "", new RegExp(name));
      assert.match(body.detail ?? "", /Unknown query parameter/);
      // Rejections must never be cached by the CDN.
      assert.equal(res.headers.get("cache-control"), "no-store");
    }
  });
});

test("documented query parameters are still accepted", async () => {
  await withServer(async (base) => {
    const urls = [
      "/v1/alerts?lang=si&limit=1",
      "/v1/summary?include_unverified=true",
      "/v1/alerts/point?lat=6.9271&lon=79.8612&lang=en",
      "/v1/alerts/place?name=Colombo",
      "/v1/alerts/province?name=Western&include_geo=true",
      "/v1/alerts/geojson?hazard=landslide&severity=high",
      "/v1/alerts/cap?source_system=nbro_landslide",
      "/v1/documents?limit=5&include_superseded=true",
      "/v1/events?limit=5",
      "/v1/places/search?q=col&level=district&limit=5",
      "/v1/places/LK1/geometry",
      "/v1/status?lang=ta",
      "/openapi.json",
      "/health",
    ];
    for (const url of urls) {
      const res = await fetch(`${base}${url}`);
      assert.notEqual(res.status, 400, `${url} must not be rejected as an unknown parameter`);
    }
  });
});

test("the Vercel-injected path capture is accepted only when it matches the URL", async () => {
  await withServer(async (base) => {
    // Vercel rewrites /v1/:path* to /api with the capture as ?path=...
    const accepted = [
      "/v1/summary?path=summary&lang=si",
      "/v1/alerts?path=alerts&limit=1",
      "/v1/alerts/point?path=alerts/point&lat=6.9271&lon=79.8612",
      "/v1/places/LK1/geometry?path=places/LK1/geometry",
      "/v1/alerts/point?path=alerts&path=point&lat=6.9271&lon=79.8612",
    ];
    for (const url of accepted) {
      const res = await fetch(`${base}${url}`);
      assert.notEqual(res.status, 400, `${url} must accept the path capture`);
    }

    const rejected = [
      "/v1/summary?path=evil",
      "/v1/summary?path=alerts",
      "/v1/summary?path=summary&path=evil",
      "/v1/summary?path=",
    ];
    for (const url of rejected) {
      const res = await fetch(`${base}${url}`);
      assert.equal(res.status, 400, `${url} must reject a path capture that does not match`);
      const body = (await res.json()) as { detail?: string };
      assert.match(body.detail ?? "", /path/);
    }
  });
});

test("query allow-list matches /openapi.json exactly", async () => {
  await withServer(async (base) => {
    const spec = (await fetch(`${base}/openapi.json`).then((r) => r.json())) as {
      paths: Record<string, Record<string, { parameters?: Array<{ name: string; in?: string }> }>>;
    };

    const documented = new Map<string, Set<string>>();
    for (const [route, operations] of Object.entries(spec.paths)) {
      const params = new Set<string>();
      for (const operation of Object.values(operations)) {
        for (const param of operation.parameters ?? []) {
          if (param.in === "query") params.add(param.name);
        }
      }
      documented.set(route, params);
    }

    const allowed = new Map<string, Set<string>>(
      Object.entries(ROUTE_QUERY_PARAMS).map(([route, params]) => [route, new Set(params)])
    );

    assert.deepEqual(
      [...allowed.keys()].sort(),
      [...documented.keys()].sort(),
      "ROUTE_QUERY_PARAMS and /openapi.json must document the same paths"
    );

    for (const [route, params] of allowed) {
      assert.deepEqual(
        [...params].sort(),
        [...(documented.get(route) ?? new Set<string>())].sort(),
        `query allow-list for ${route} must match /openapi.json`
      );
    }
  });
});
