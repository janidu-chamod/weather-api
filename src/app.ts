import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import express, { type NextFunction, type Request, type Response } from "express";
import {
  getGeminiApiKey,
  getGeminiModel,
  getOpenrouterApiKey,
  getOpenrouterModel,
  ingestReport,
} from "./extractor.js";
import {
  distanceToGeometry,
  normalizeName,
  PLACE_ALIASES,
  pointInGeometry,
  resolvePlacesByName,
} from "./places.js";
import { pollOnce } from "./scraper.js";
import { DisasterStore, isDocActive } from "./store.js";
import { IngestReportRequestSchema, type Lang, type PlaceRecord } from "./types.js";

const LEVEL_RANK: Record<string, number> = { ds_division: 0, district: 1, province: 2 };

function parseLang(raw: unknown): Lang {
  if (raw === "si" || raw === "ta") return raw;
  return "en";
}

function parseBool(raw: unknown): boolean {
  if (typeof raw === "boolean") return raw;
  if (typeof raw !== "string") return false;
  return ["1", "true", "yes", "on"].includes(raw.trim().toLowerCase());
}

function xmlEscape(val: unknown): string {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function verifyIngestAuth(req: Request, res: Response, next: NextFunction) {
  const configuredToken = (process.env.INGEST_API_TOKEN || "").trim();
  if (!configuredToken) {
    return res.status(503).json({
      detail: "Ingestion HTTP endpoints are disabled until INGEST_API_TOKEN is configured on the server.",
    });
  }

  const authHeader = req.header("authorization") || "";
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return res.status(401).json({ detail: "Missing or invalid Bearer token." });
  }

  const providedHash = crypto.createHash("sha256").update(match[1].trim(), "utf-8").digest();
  const expectedHash = crypto.createHash("sha256").update(configuredToken, "utf-8").digest();
  if (!crypto.timingSafeEqual(providedHash, expectedHash)) {
    return res.status(401).json({ detail: "Invalid Bearer token." });
  }
  next();
}

export interface CreateAppOptions {
  frontendDir?: string;
  cacheDir?: string | null;
}

export function createApp(store: DisasterStore, options: CreateAppOptions = {}) {
  const frontendDir = options.frontendDir ?? path.resolve(process.cwd(), "frontend");
  const cacheDir = options.cacheDir ?? null;
  const app = express();

  // Wildcard CORS for public read-only endpoints; restricted on protected ingestion routes
  app.use((req, res, next) => {
    if (!req.path.startsWith("/v1/ingest")) {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "*");
      if (req.method === "OPTIONS") {
        return res.sendStatus(204);
      }
    }
    next();
  });

  app.use(express.json({ limit: "2mb" }));

  if (fs.existsSync(frontendDir)) {
    app.use("/static", express.static(frontendDir));
  }

  app.get("/", (_req: Request, res: Response) => {
    const indexFile = path.join(frontendDir, "index.html");
    if (!fs.existsSync(indexFile)) {
      return res.json({ service: "Sri Lanka Disaster & Weather Alerts API", docs: "/docs" });
    }
    return res.sendFile(indexFile);
  });

  app.get("/openapi.json", (_req: Request, res: Response) => {
    const langParam = {
      name: "lang",
      in: "query",
      schema: { type: "string", enum: ["en", "si", "ta"], default: "en" },
      description: "Response language for hazard labels, severity labels, and localized summaries.",
    };
    const includeGeoParam = {
      name: "include_geo",
      in: "query",
      schema: { type: "boolean", default: false },
      description: "Include GeoJSON boundary geometry on each alert item.",
    };
    const includeExpiredParam = {
      name: "include_expired",
      in: "query",
      schema: { type: "boolean", default: false },
      description: "Include alerts from expired bulletins.",
    };
    const hazardEnum = [
      "flood",
      "landslide",
      "heavy_rain",
      "strong_wind",
      "lightning",
      "heat",
      "tsunami",
      "general_disaster",
    ];
    const sourceEnum = [
      "dmc_sitrep",
      "nbro_landslide",
      "meteo_advisory",
      "irrigation_hydrology",
      "irrigation_flood",
      "meteo_tsunami",
    ];
    const adminLevelEnum = ["province", "district", "ds_division"];

    res.json({
      openapi: "3.0.3",
      info: {
        title: "Sri Lanka Disaster & Weather Alerts API",
        version: "2.0.0",
        description:
          "Spatial REST API, OASIS CAP 1.2 XML feed, and automated DMC / NBRO / Meteorology Department ingestion pipeline backed by Node.js and SQLite.",
      },
      tags: [
        { name: "Health", description: "Liveness and dataset summary" },
        { name: "Alerts", description: "Spatial, filtered, GeoJSON, and CAP 1.2 alert feeds" },
        { name: "Summary & Events", description: "National impact KPIs and alert state transitions" },
        { name: "Places", description: "Sri Lanka Province, District, and DS Division lookup & geometries" },
        { name: "Diagnostics", description: "Scraper health and audit rejection logs" },
        { name: "Ingestion", description: "Protected feed polling and report ingestion endpoints" },
      ],
      components: {
        securitySchemes: {
          bearerAuth: {
            type: "http",
            scheme: "bearer",
            description: "Set INGEST_API_TOKEN on the server and pass Authorization: Bearer <token>.",
          },
        },
        schemas: {
          AlertMetrics: {
            type: "object",
            additionalProperties: false,
            properties: {
              affected_families: { type: "integer" },
              affected_persons: { type: "integer" },
              deaths: { type: "integer" },
              injured: { type: "integer" },
              missing: { type: "integer" },
              houses_fully_damaged: { type: "integer" },
              houses_partially_damaged: { type: "integer" },
              safety_centers: { type: "integer" },
              rainfall_mm: { type: "number" },
              water_level_m: { type: "number" },
            },
          },
          AlertItem: {
            type: "object",
            properties: {
              id: { type: "integer" },
              place: { type: "string" },
              admin_level: { type: "string", enum: adminLevelEnum },
              ds_division: { type: "string", nullable: true },
              district: { type: "string", nullable: true },
              province: { type: "string" },
              hazard: { type: "string", enum: hazardEnum },
              hazard_label: { type: "string" },
              severity: { type: "string", enum: ["high", "low"] },
              severity_label: { type: "string" },
              native_level: { type: "string", nullable: true },
              reason: { type: "string" },
              metrics: { $ref: "#/components/schemas/AlertMetrics" },
              source_system: { type: "string", enum: sourceEnum },
              bulletin_type: { type: "string" },
              headline_summary: { type: "string", nullable: true },
              source_url: { type: "string", nullable: true },
              source_snippet: { type: "string", nullable: true },
              verification_status: { type: "string" },
              issued_at: { type: "string" },
              expires_at: { type: "string", nullable: true },
            },
          },
          ErrorDetail: {
            type: "object",
            properties: {
              detail: { type: "string" },
            },
          },
          IngestReportRequest: {
            type: "object",
            required: ["source_system", "report"],
            properties: {
              source_system: { type: "string", enum: sourceEnum },
              source_url: { type: "string", nullable: true },
              bulletin_type: { type: "string", nullable: true },
              raw_text: { type: "string" },
              report: {
                type: "object",
                required: ["issued_at", "headline_summary", "alerts"],
                properties: {
                  issued_at: { type: "string", example: "2026-11-29 08:00" },
                  expires_at: { type: "string", nullable: true },
                  bulletin_type: { type: "string", nullable: true },
                  headline_summary: { type: "string" },
                  headline_summary_si: { type: "string", nullable: true },
                  headline_summary_ta: { type: "string", nullable: true },
                  alerts: {
                    type: "array",
                    items: {
                      type: "object",
                      required: [
                        "location_name",
                        "admin_level",
                        "hazard",
                        "severity",
                        "native_level",
                        "reason",
                        "source_snippet",
                      ],
                      properties: {
                        location_name: { type: "string" },
                        parent_district: { type: "string", nullable: true },
                        admin_level: { type: "string", enum: adminLevelEnum },
                        hazard: { type: "string", enum: hazardEnum },
                        severity: { type: "string", enum: ["high", "low"] },
                        native_level: { type: "string" },
                        reason: { type: "string" },
                        source_snippet: { type: "string" },
                        affected_families: { type: "integer", nullable: true },
                        affected_persons: { type: "integer", nullable: true },
                        deaths: { type: "integer", nullable: true },
                        injured: { type: "integer", nullable: true },
                        missing: { type: "integer", nullable: true },
                        houses_fully_damaged: { type: "integer", nullable: true },
                        houses_partially_damaged: { type: "integer", nullable: true },
                        safety_centers: { type: "integer", nullable: true },
                        rainfall_mm: { type: "number", nullable: true },
                        water_level_m: { type: "number", nullable: true },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      paths: {
        "/health": {
          get: {
            tags: ["Health"],
            summary: "Service & dataset health check",
            responses: {
              "200": { description: "Service health and active alert counts" },
            },
          },
        },
        "/v1/alerts": {
          get: {
            tags: ["Alerts"],
            summary: "Filter active or historical disaster alerts",
            parameters: [
              { name: "hazard", in: "query", schema: { type: "string", enum: hazardEnum } },
              { name: "severity", in: "query", schema: { type: "string", enum: ["high", "low"] } },
              { name: "source_system", in: "query", schema: { type: "string", enum: sourceEnum } },
              { name: "bulletin_type", in: "query", schema: { type: "string" } },
              { name: "admin_level", in: "query", schema: { type: "string", enum: adminLevelEnum } },
              {
                name: "verification_status",
                in: "query",
                schema: { type: "string", enum: ["verified", "unverified_snippet"] },
              },
              includeExpiredParam,
              includeGeoParam,
              langParam,
            ],
            responses: {
              "200": { description: "Filtered alerts payload" },
            },
          },
        },
        "/v1/alerts/all": {
          get: {
            tags: ["Alerts"],
            summary: "List all active high-severity warnings",
            parameters: [includeGeoParam, langParam],
            responses: {
              "200": { description: "Active high-severity alerts" },
            },
          },
        },
        "/v1/alerts/point": {
          get: {
            tags: ["Alerts"],
            summary: "Query active alerts at lat/lon coordinates",
            parameters: [
              {
                name: "lat",
                in: "query",
                required: true,
                schema: { type: "number", minimum: 5.8, maximum: 9.9, example: 6.9271 },
                description: "Latitude inside Sri Lanka (5.8–9.9).",
              },
              {
                name: "lon",
                in: "query",
                required: true,
                schema: { type: "number", minimum: 79.5, maximum: 82.0, example: 79.8612 },
                description: "Longitude inside Sri Lanka (79.5–82.0).",
              },
              langParam,
            ],
            responses: {
              "200": { description: "Resolved location and matching active alerts" },
              "400": { description: "Missing or out-of-bounds coordinates" },
              "404": { description: "Point outside land boundaries" },
            },
          },
        },
        "/v1/alerts/place": {
          get: {
            tags: ["Alerts"],
            summary: "Query active alerts by District or DS Division name",
            parameters: [
              {
                name: "name",
                in: "query",
                required: true,
                schema: { type: "string", minLength: 2, example: "Badulla" },
                description: "District or DS Division name (supports fuzzy matching and aliases).",
              },
              langParam,
            ],
            responses: {
              "200": { description: "Matched place(s) and active alerts" },
              "400": { description: "Name query too short" },
              "404": { description: "No matching District or DS Division" },
            },
          },
        },
        "/v1/alerts/province": {
          get: {
            tags: ["Alerts"],
            summary: "Query active alerts by Province name",
            parameters: [
              {
                name: "name",
                in: "query",
                required: true,
                schema: { type: "string", minLength: 2, example: "Western" },
              },
              includeGeoParam,
              langParam,
            ],
            responses: {
              "200": { description: "Matched province and active alerts" },
              "400": { description: "Name query too short" },
              "404": { description: "Unknown province" },
            },
          },
        },
        "/v1/alerts/geojson": {
          get: {
            tags: ["Alerts"],
            summary: "GeoJSON FeatureCollection of matching alerts",
            parameters: [
              { name: "hazard", in: "query", schema: { type: "string", enum: hazardEnum } },
              { name: "severity", in: "query", schema: { type: "string", enum: ["high", "low"] } },
              { name: "source_system", in: "query", schema: { type: "string", enum: sourceEnum } },
              includeExpiredParam,
              langParam,
            ],
            responses: {
              "200": { description: "GeoJSON FeatureCollection" },
            },
          },
        },
        "/v1/alerts/cap": {
          get: {
            tags: ["Alerts"],
            summary: "OASIS CAP 1.2 XML feed of active alerts",
            parameters: [
              { name: "severity", in: "query", schema: { type: "string", enum: ["high", "low"] } },
            ],
            responses: {
              "200": {
                description: "OASIS CAP 1.2 XML feed",
                content: { "application/xml": { schema: { type: "string" } } },
              },
            },
          },
        },
        "/v1/summary": {
          get: {
            tags: ["Summary & Events"],
            summary: "Aggregate national KPIs, hazard counts, and district breakdown",
            responses: {
              "200": { description: "National impact totals, hazard counts, source counts, and active documents" },
            },
          },
        },
        "/v1/places/search": {
          get: {
            tags: ["Places"],
            summary: "Fuzzy search Sri Lankan Provinces, Districts, and DS Divisions",
            parameters: [
              {
                name: "q",
                in: "query",
                required: true,
                schema: { type: "string", example: "Kandy" },
              },
              {
                name: "level",
                in: "query",
                schema: { type: "string", enum: adminLevelEnum },
              },
              {
                name: "limit",
                in: "query",
                schema: { type: "integer", minimum: 1, maximum: 50, default: 10 },
              },
            ],
            responses: {
              "200": { description: "Matching administrative places" },
              "400": { description: "Missing query parameter 'q'" },
            },
          },
        },
        "/v1/places/{p_code}/geometry": {
          get: {
            tags: ["Places"],
            summary: "GeoJSON boundary for a place p_code",
            parameters: [
              {
                name: "p_code",
                in: "path",
                required: true,
                schema: { type: "string", example: "LK81" },
              },
            ],
            responses: {
              "200": { description: "GeoJSON Feature with ETag caching headers" },
              "304": { description: "Not Modified (ETag matched)" },
              "404": { description: "Unknown place p_code" },
            },
          },
        },
        "/v1/status": {
          get: {
            tags: ["Diagnostics"],
            summary: "Feed scraper health & audit rejection diagnostics",
            responses: {
              "200": { description: "Source status metadata, active documents, and recent audit rejections" },
            },
          },
        },
        "/v1/events": {
          get: {
            tags: ["Summary & Events"],
            summary: "Recent alert state transitions",
            parameters: [
              {
                name: "limit",
                in: "query",
                schema: { type: "integer", minimum: 1, maximum: 200, default: 50 },
              },
            ],
            responses: {
              "200": { description: "Recent alert state transition events" },
            },
          },
        },
        "/v1/ingest/poll": {
          post: {
            tags: ["Ingestion"],
            summary: "Trigger a protected DMC/NBRO/Meteo feed poll cycle",
            security: [{ bearerAuth: [] }],
            responses: {
              "200": { description: "Feed poll results" },
              "401": { description: "Missing or invalid Bearer token" },
              "503": { description: "INGEST_API_TOKEN is not configured on the server" },
            },
          },
        },
        "/v1/ingest/report": {
          post: {
            tags: ["Ingestion"],
            summary: "Ingest a pre-extracted structured report JSON",
            security: [{ bearerAuth: [] }],
            requestBody: {
              required: true,
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/IngestReportRequest" },
                },
              },
            },
            responses: {
              "200": { description: "Ingestion status and inserted alert counts" },
              "400": { description: "Invalid report payload" },
              "401": { description: "Missing or invalid Bearer token" },
              "503": { description: "INGEST_API_TOKEN is not configured on the server" },
            },
          },
        },
      },
    });
  });

  app.get("/docs", (_req: Request, res: Response) => {
    res.type("html").send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Sri Lanka Disaster &amp; Weather Alerts API — Docs</title>
  <link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5/swagger-ui.css" />
  <style>body { margin: 0; background: #fafafa; }</style>
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="https://unpkg.com/swagger-ui-dist@5/swagger-ui-bundle.js"></script>
  <script>
    window.onload = () => {
      SwaggerUIBundle({ url: "/openapi.json", dom_id: "#swagger-ui" });
    };
  </script>
</body>
</html>`);
  });

  app.get("/health", (_req: Request, res: Response) => {
    const activeAlerts = store.alerts.filter((a) =>
      isDocActive(store.getDocumentById(a.document_id), false)
    ).length;
    res.json({
      status: "ok",
      alerts: store.alerts.length,
      active_alerts: activeAlerts,
      audit_rejected: store.getActiveAuditRejected(false).length,
    });
  });

  app.get("/v1/alerts/point", (req: Request, res: Response) => {
    const lat = Number(req.query.lat);
    const lon = Number(req.query.lon);
    const lang = parseLang(req.query.lang);

    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      return res
        .status(400)
        .json({ detail: "Both 'lat' and 'lon' numeric query parameters are required." });
    }
    if (!(lat >= 5.8 && lat <= 9.9 && lon >= 79.5 && lon <= 82.0)) {
      return res.status(400).json({
        detail: "Coordinates fall outside Sri Lanka's bounding box (lat 5.8–9.9, lon 79.5–82.0).",
      });
    }
    const dsPlaces = store.dsDivisions;
    if (!dsPlaces.length) {
      return res.status(503).json({ detail: "Spatial index not initialized." });
    }

    let matchedDs: PlaceRecord | null = null;
    for (const place of dsPlaces) {
      if (
        lon >= place.min_lon &&
        lon <= place.max_lon &&
        lat >= place.min_lat &&
        lat <= place.max_lat &&
        pointInGeometry(lon, lat, place.geometry)
      ) {
        matchedDs = place;
        break;
      }
    }

    if (!matchedDs) {
      const pad = 0.02;
      let bestDist = Infinity;
      for (const place of dsPlaces) {
        if (
          lon >= place.min_lon - pad &&
          lon <= place.max_lon + pad &&
          lat >= place.min_lat - pad &&
          lat <= place.max_lat + pad
        ) {
          const d = distanceToGeometry(lon, lat, place.geometry);
          if (d <= pad && d < bestDist) {
            bestDist = d;
            matchedDs = place;
          }
        }
      }
    }

    if (!matchedDs) {
      return res.status(404).json({ detail: "Point is in open water outside Sri Lanka land boundaries." });
    }

    const matchedRows = [];
    for (const a of store.alerts) {
      if (!isDocActive(store.getDocumentById(a.document_id), false)) continue;
      const matches =
        a.ds_pcode === matchedDs.p_code ||
        (a.admin_level === "district" && a.district_pcode === matchedDs.district_pcode) ||
        (a.admin_level === "province" && a.province_pcode === matchedDs.province_pcode);
      if (matches) {
        const joined = store.joinAlert(a);
        if (joined) matchedRows.push(joined);
      }
    }

    const alerts = store.formatAlerts(matchedRows, false, lang);
    return res.json({
      query: { type: "point", lat, lon },
      resolved_location: {
        ds_division: matchedDs.name_en,
        ds_pcode: matchedDs.p_code,
        district: matchedDs.district_name,
        district_pcode: matchedDs.district_pcode,
        province: matchedDs.province_name,
        province_pcode: matchedDs.province_pcode,
      },
      has_active_warning: alerts.length > 0,
      alert_count: alerts.length,
      alerts,
      meta: store.getMeta(),
    });
  });

  app.get("/v1/alerts/place", (req: Request, res: Response) => {
    const name = typeof req.query.name === "string" ? req.query.name.trim() : "";
    const lang = parseLang(req.query.lang);
    if (name.length < 2) {
      return res.status(400).json({ detail: "Query parameter 'name' must be at least 2 characters." });
    }

    const places = resolvePlacesByName(store.allPlaces, name, ["district", "ds_division"]);
    if (!places.length) {
      return res.status(404).json({
        detail: `Could not match '${name}' to a Sri Lankan District or DS Division.`,
      });
    }

    const seenIds = new Set<number>();
    const matchedRows = [];

    for (const place of places) {
      for (const a of store.alerts) {
        if (!isDocActive(store.getDocumentById(a.document_id), false)) continue;
        const matches =
          place.admin_level === "district"
            ? a.district_pcode === place.p_code ||
              (a.admin_level === "province" && a.province_pcode === place.province_pcode)
            : a.ds_pcode === place.p_code ||
              (a.admin_level === "district" && a.district_pcode === place.district_pcode) ||
              (a.admin_level === "province" && a.province_pcode === place.province_pcode);

        if (matches && !seenIds.has(a.id)) {
          seenIds.add(a.id);
          const joined = store.joinAlert(a);
          if (joined) matchedRows.push(joined);
        }
      }
    }

    const alerts = store.formatAlerts(matchedRows, false, lang);
    const primary = places[0];
    const payload: Record<string, unknown> = {
      query: { type: "place", name },
      resolved_location: {
        name: primary.name_en,
        admin_level: primary.admin_level,
        p_code: primary.p_code,
        district: primary.district_name,
        province: primary.province_name,
      },
      has_active_warning: alerts.length > 0,
      alert_count: alerts.length,
      alerts,
      meta: store.getMeta(),
    };

    if (places.length > 1) {
      payload.resolved_locations = places.map((p) => ({
        name: p.name_en,
        admin_level: p.admin_level,
        p_code: p.p_code,
        district: p.district_name,
        province: p.province_name,
      }));
    }

    return res.json(payload);
  });

  app.get("/v1/alerts/all", (req: Request, res: Response) => {
    const includeGeo = parseBool(req.query.include_geo);
    const lang = parseLang(req.query.lang);
    const rows = store.queryFilteredAlerts({ severity: "high", include_expired: false });
    const alerts = store.formatAlerts(rows, includeGeo, lang);
    res.json({
      query: { type: "all", severity_filter: "high" },
      alert_count: alerts.length,
      alerts,
      meta: store.getMeta(),
    });
  });

  app.get("/v1/alerts/province", (req: Request, res: Response) => {
    const name = typeof req.query.name === "string" ? req.query.name.trim() : "";
    const includeGeo = parseBool(req.query.include_geo);
    const lang = parseLang(req.query.lang);
    if (name.length < 2) {
      return res.status(400).json({ detail: "Query parameter 'name' must be at least 2 characters." });
    }

    const [province] = resolvePlacesByName(store.allPlaces, name, ["province"]);
    if (!province) {
      return res.status(404).json({ detail: `Could not match '${name}' to a Sri Lankan Province.` });
    }

    const rows = [];
    for (const a of store.alerts) {
      if (!isDocActive(store.getDocumentById(a.document_id), false)) continue;
      if (a.province_pcode === province.p_code) {
        const joined = store.joinAlert(a);
        if (joined) rows.push(joined);
      }
    }

    const alerts = store.formatAlerts(rows, includeGeo, lang);
    return res.json({
      query: { type: "province", name },
      resolved_province: {
        name: province.name_en,
        p_code: province.p_code,
      },
      has_active_warning: alerts.length > 0,
      alert_count: alerts.length,
      alerts,
      meta: store.getMeta(),
    });
  });

  app.get("/v1/alerts/geojson", (req: Request, res: Response) => {
    const hazard = typeof req.query.hazard === "string" && req.query.hazard ? req.query.hazard : undefined;
    const severity =
      typeof req.query.severity === "string" && req.query.severity ? req.query.severity : undefined;
    const sourceSystem =
      typeof req.query.source_system === "string" && req.query.source_system
        ? req.query.source_system
        : undefined;
    const includeExpired = parseBool(req.query.include_expired);
    const lang = parseLang(req.query.lang);

    const rows = store.queryFilteredAlerts({
      hazard,
      severity,
      source_system: sourceSystem,
      include_expired: includeExpired,
    });

    const alerts = store.formatAlerts(rows, true, lang);
    const features = [];
    for (const item of alerts) {
      const geom = item.geometry;
      delete item.geometry;
      if (!geom) continue;
      features.push({
        type: "Feature",
        id: item.id,
        geometry: geom,
        properties: item,
      });
    }

    res.json({
      type: "FeatureCollection",
      features,
      meta: store.getMeta(),
    });
  });

  app.get("/v1/alerts/cap", (req: Request, res: Response) => {
    const severity =
      typeof req.query.severity === "string" && req.query.severity ? req.query.severity : undefined;
    const rows = store.queryFilteredAlerts({ severity, include_expired: false });
    const alerts = store.formatAlerts(rows, false, "en");
    const sent = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
    const ns = "urn:oasis:names:tc:emergency:cap:1.2";

    const alertBlocks = alerts
      .map((item) => {
        const category = item.source_system === "meteo_advisory" ? "Met" : "Geo";
        const urgency = item.severity === "high" ? "Immediate" : "Expected";
        const sev = item.severity === "high" ? "Severe" : "Moderate";
        const certainty = item.source_system === "dmc_sitrep" ? "Observed" : "Likely";
        const expiresTag = item.expires_at ? `<expires>${xmlEscape(item.expires_at)}</expires>` : "";
        const areaDesc = [item.ds_division, item.district, item.province].filter(Boolean).join(", ");
        const headline = `${item.place}: ${item.hazard_label} (${item.native_level})`;
        return `<alert xmlns="${ns}">
        <identifier>lk-alert-${xmlEscape(item.id)}</identifier>
        <sender>${xmlEscape(item.source_system)}</sender>
        <sent>${xmlEscape(item.issued_at)}</sent>
        <status>Actual</status>
        <msgType>Alert</msgType>
        <scope>Public</scope>
        <info>
          <category>${category}</category>
          <event>${xmlEscape(item.hazard_label)}</event>
          <urgency>${urgency}</urgency>
          <severity>${sev}</severity>
          <certainty>${certainty}</certainty>
          ${expiresTag}
          <headline>${xmlEscape(headline)}</headline>
          <description>${xmlEscape(item.reason)}</description>
          <area><areaDesc>${xmlEscape(areaDesc)}</areaDesc></area>
        </info>
      </alert>`;
      })
      .join("");

    const xml = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="${ns}">
  <identifier>lk-dmc-weather-api</identifier>
  <sender>weather-api@dmc.lk.local</sender>
  <sent>${sent}</sent>
  <status>Actual</status>
  <msgType>Alert</msgType>
  ${alertBlocks}
</feed>`;

    res.type("application/xml").send(xml);
  });

  app.get("/v1/alerts", (req: Request, res: Response) => {
    const hazard = typeof req.query.hazard === "string" && req.query.hazard ? req.query.hazard : undefined;
    const severity =
      typeof req.query.severity === "string" && req.query.severity ? req.query.severity : undefined;
    const sourceSystem =
      typeof req.query.source_system === "string" && req.query.source_system
        ? req.query.source_system
        : undefined;
    const bulletinType =
      typeof req.query.bulletin_type === "string" && req.query.bulletin_type
        ? req.query.bulletin_type
        : undefined;
    const adminLevel =
      typeof req.query.admin_level === "string" && req.query.admin_level
        ? req.query.admin_level
        : undefined;
    const verificationStatus =
      typeof req.query.verification_status === "string" && req.query.verification_status
        ? req.query.verification_status
        : undefined;
    const includeExpired = parseBool(req.query.include_expired);
    const includeGeo = parseBool(req.query.include_geo);
    const lang = parseLang(req.query.lang);

    const rows = store.queryFilteredAlerts({
      hazard,
      severity,
      source_system: sourceSystem,
      bulletin_type: bulletinType,
      admin_level: adminLevel,
      verification_status: verificationStatus,
      include_expired: includeExpired,
    });

    const alerts = store.formatAlerts(rows, includeGeo, lang);
    res.json({
      query: {
        type: "filtered",
        hazard: hazard ?? null,
        severity: severity ?? null,
        source_system: sourceSystem ?? null,
        bulletin_type: bulletinType ?? null,
        admin_level: adminLevel ?? null,
        verification_status: verificationStatus ?? null,
        include_expired: includeExpired,
      },
      alert_count: alerts.length,
      alerts,
      meta: store.getMeta(),
    });
  });

  app.get("/v1/summary", (_req: Request, res: Response) => {
    const activeDocs = store.documents
      .filter((d) => isDocActive(d, false))
      .sort((a, b) => b.issued_at.localeCompare(a.issued_at))
      .map((d) => ({
        id: d.id,
        source_system: d.source_system,
        bulletin_type: d.bulletin_type,
        issued_at: d.issued_at,
        expires_at: d.expires_at,
        headline_summary: d.headline_summary,
        source_url: d.source_url,
      }));

    const activeAlerts = store.queryFilteredAlerts({ include_expired: false });

    const totals = {
      affected_families: 0,
      affected_persons: 0,
      deaths: 0,
      injured: 0,
      missing: 0,
      houses_fully_damaged: 0,
      houses_partially_damaged: 0,
      safety_centers: 0,
    };
    let highSeverityCount = 0;

    const hazardCounts: Record<string, { high: number; low: number; total: number }> = {};
    const sourceMap = new Map<string, { source_system: string; bulletin_type: string; cnt: number }>();
    const districtMap = new Map<
      string,
      {
        district: string;
        province: string;
        alert_count: number;
        high_count: number;
        affected_families: number;
        deaths: number;
      }
    >();

    for (const a of activeAlerts) {
      if (a.severity === "high") highSeverityCount += 1;
      totals.affected_families += a.affected_families ?? 0;
      totals.affected_persons += a.affected_persons ?? 0;
      totals.deaths += a.deaths ?? 0;
      totals.injured += a.injured ?? 0;
      totals.missing += a.missing ?? 0;
      totals.houses_fully_damaged += a.houses_fully_damaged ?? 0;
      totals.houses_partially_damaged += a.houses_partially_damaged ?? 0;
      totals.safety_centers += a.safety_centers ?? 0;

      const hBucket = (hazardCounts[a.hazard] ??= { high: 0, low: 0, total: 0 });
      hBucket[a.severity] += 1;
      hBucket.total += 1;

      const sKey = `${a.source_system}::${a.bulletin_type}`;
      const sEntry = sourceMap.get(sKey) ?? {
        source_system: a.source_system,
        bulletin_type: a.bulletin_type,
        cnt: 0,
      };
      sEntry.cnt += 1;
      sourceMap.set(sKey, sEntry);

      if (a.district_name) {
        const dKey = `${a.district_name}::${a.province_name}`;
        const dEntry = districtMap.get(dKey) ?? {
          district: a.district_name,
          province: a.province_name,
          alert_count: 0,
          high_count: 0,
          affected_families: 0,
          deaths: 0,
        };
        dEntry.alert_count += 1;
        if (a.severity === "high") dEntry.high_count += 1;
        dEntry.affected_families += a.affected_families ?? 0;
        dEntry.deaths += a.deaths ?? 0;
        districtMap.set(dKey, dEntry);
      }
    }

    const byDistrict = [...districtMap.values()].sort(
      (a, b) =>
        b.high_count - a.high_count ||
        b.affected_families - a.affected_families ||
        b.alert_count - a.alert_count
    );

    res.json({
      total_alerts: activeAlerts.length,
      high_severity_count: highSeverityCount,
      totals,
      by_hazard: hazardCounts,
      by_source: [...sourceMap.values()],
      by_district: byDistrict,
      active_documents: activeDocs,
      meta: store.getMeta(),
    });
  });

  app.get("/v1/places/search", (req: Request, res: Response) => {
    const q = typeof req.query.q === "string" ? req.query.q : "";
    const level = typeof req.query.level === "string" && req.query.level ? req.query.level : null;
    const limitRaw = Number(req.query.limit ?? 10);
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(50, Math.floor(limitRaw))) : 10;

    if (!q.trim()) {
      return res.status(400).json({ detail: "Query parameter 'q' is required." });
    }

    const normQ = normalizeName(q);
    if (!normQ) {
      return res.json({ query: q, results: [] });
    }

    const candidates = store.allPlaces.filter((p) => !level || p.admin_level === level);
    const aliasTargets = PLACE_ALIASES[normQ] || [];

    const exactOrPrefix: Array<[number, PlaceRecord]> = [];
    const substring: PlaceRecord[] = [];

    for (const p of candidates) {
      const pnorm = p.normalized_name;
      if (pnorm === normQ || aliasTargets.includes(pnorm)) {
        exactOrPrefix.push([0, p]);
      } else if (pnorm.startsWith(normQ)) {
        exactOrPrefix.push([1, p]);
      } else if (pnorm.includes(normQ)) {
        substring.push(p);
      }
    }

    exactOrPrefix.sort(
      (a, b) =>
        a[0] - b[0] ||
        (LEVEL_RANK[a[1].admin_level] ?? 9) - (LEVEL_RANK[b[1].admin_level] ?? 9) ||
        a[1].name_en.localeCompare(b[1].name_en)
    );
    substring.sort(
      (a, b) =>
        (LEVEL_RANK[a.admin_level] ?? 9) - (LEVEL_RANK[b.admin_level] ?? 9) ||
        a.name_en.localeCompare(b.name_en)
    );

    const combined: PlaceRecord[] = [...exactOrPrefix.map((pair) => pair[1]), ...substring];

    if (combined.length < limit) {
      const seen = new Set(combined.map((p) => p.p_code));
      const matchedExtra = resolvePlacesByName(
        candidates.filter((p) => !seen.has(p.p_code)),
        q,
        level ? [level as PlaceRecord["admin_level"]] : ["ds_division", "district", "province"],
        null,
        70
      );
      for (const extra of matchedExtra) {
        if (!seen.has(extra.p_code) && combined.length < limit) {
          combined.push(extra);
        }
      }
    }

    const results = combined.slice(0, limit).map((p) => ({
      p_code: p.p_code,
      name: p.name_en,
      admin_level: p.admin_level,
      district: p.district_name,
      province: p.province_name,
    }));

    return res.json({ query: q, results });
  });

  app.get("/v1/places/:p_code/geometry", (req: Request, res: Response) => {
    const pCode = String(req.params.p_code);
    const place = store.getPlaceByPcode(pCode);
    if (!place) {
      return res.status(404).json({ detail: `Unknown place p_code '${pCode}'.` });
    }

    const geomStr = JSON.stringify(place.geometry);
    const etag = `"${crypto.createHash("sha256").update(geomStr, "utf-8").digest("hex").slice(0, 16)}"`;
    if (req.header("if-none-match") === etag) {
      res.setHeader("ETag", etag);
      res.setHeader("Cache-Control", "public, max-age=86400");
      return res.sendStatus(304);
    }

    const feature = {
      type: "Feature",
      properties: {
        p_code: place.p_code,
        name: place.name_en,
        admin_level: place.admin_level,
        district: place.district_name,
        province: place.province_name,
      },
      geometry: place.geometry,
    };

    res.setHeader("ETag", etag);
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.setHeader("Content-Type", "application/geo+json");
    return res.send(JSON.stringify(feature));
  });

  app.get("/v1/status", (_req: Request, res: Response) => {
    const activeDocs = store.documents
      .filter((d) => isDocActive(d, false))
      .sort((a, b) => b.issued_at.localeCompare(a.issued_at))
      .map((d) => ({
        id: d.id,
        source_system: d.source_system,
        bulletin_type: d.bulletin_type,
        source_url: d.source_url,
        issued_at: d.issued_at,
        expires_at: d.expires_at,
        headline_summary: d.headline_summary,
      }));

    const activeRejected = store.getActiveAuditRejected(false);
    const rejectedRecent = activeRejected.slice(0, 20).map((r) => ({
      id: r.id,
      document_id: r.document_id,
      source_system: r.source_system,
      raw_location_name: r.raw_location_name,
      admin_level: r.admin_level,
      rejection_reason: r.rejection_reason,
      source_snippet: r.source_snippet,
    }));

    res.json({
      meta: {
        ...store.getMeta(),
        llm_providers: {
          mode: (process.env.LLM_PROVIDER || "auto").trim().toLowerCase() || "auto",
          openrouter: Boolean(getOpenrouterApiKey()),
          openrouter_model: getOpenrouterModel(),
          gemini: Boolean(getGeminiApiKey()),
          gemini_model: getGeminiModel(),
        },
      },
      active_documents: activeDocs,
      audit_rejected_count: activeRejected.length,
      audit_rejected_total: store.auditRejected.length,
      audit_rejected_recent: rejectedRecent,
    });
  });

  app.get("/v1/events", (req: Request, res: Response) => {
    const limitRaw = Number(req.query.limit ?? 50);
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(200, Math.floor(limitRaw))) : 50;
    const events = [...store.alertEvents].sort((a, b) => b.id - a.id).slice(0, limit);
    res.json({ event_count: events.length, events });
  });

  // Protected ingestion mutation routes
  app.post("/v1/ingest/poll", verifyIngestAuth, async (_req: Request, res: Response) => {
    try {
      const results = await pollOnce(store, { cacheDir });
      res.json({ status: "ok", feeds: results });
    } catch (err) {
      res.status(500).json({ detail: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/v1/ingest/report", verifyIngestAuth, async (req: Request, res: Response) => {
    const parsed = IngestReportRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        detail: "Invalid report payload.",
        issues: parsed.error.issues,
      });
    }
    try {
      const result = await ingestReport(store, {
        sourceSystem: parsed.data.source_system,
        sourceUrl: parsed.data.source_url ?? null,
        bulletinType: parsed.data.bulletin_type ?? null,
        rawText: parsed.data.raw_text,
        report: parsed.data.report,
        cacheDir,
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({ detail: err instanceof Error ? err.message : String(err) });
    }
  });

  return app;
}
