import type { Express, Request, Response } from "express";
import { toIsoSlst, type DisasterStore } from "./store.js";
import type { Lang } from "./types.js";

export interface AlertFilterQuery {
  hazard?: string;
  severity?: string;
  source_system?: string;
  bulletin_type?: string;
  admin_level?: string;
  include_expired: boolean;
  include_unverified: boolean;
  include_sitrep: boolean;
  lang: Lang;
}

function xmlEscape(val: unknown): string {
  // XML 1.0 valid chars: #x9 | #xA | #xD | [#x20-#xD7FF] | [#xE000-#xFFFD] | [#x10000-#x10FFFF]
  // Strip control chars outside the allowed set first, then escape XML specials.
  return String(val ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function toCapIsoTimestamp(ts: unknown): string {
  const raw = String(ts ?? "").trim();
  if (!raw) return "";
  return toIsoSlst(raw) ?? raw;
}

function capParameter(name: string, value: unknown): string {
  return `    <parameter>
      <valueName>${xmlEscape(name)}</valueName>
      <value>${xmlEscape(value)}</value>
    </parameter>`;
}

function capPolygonsFromGeometry(geometry: unknown): string[] {
  if (!geometry || typeof geometry !== "object") return [];
  const geom = geometry as { type?: unknown; coordinates?: unknown };
  const rings: unknown[] = [];
  if (geom.type === "Polygon" && Array.isArray(geom.coordinates)) {
    rings.push((geom.coordinates as unknown[])[0]);
  } else if (geom.type === "MultiPolygon" && Array.isArray(geom.coordinates)) {
    for (const poly of geom.coordinates as unknown[]) {
      if (Array.isArray(poly)) rings.push(poly[0]);
    }
  }
  const polygons: string[] = [];
  for (const ring of rings) {
    if (!Array.isArray(ring)) continue;
    const pairs: string[] = [];
    for (const point of ring) {
      if (!Array.isArray(point)) continue;
      const lon = Number(point[0]);
      const lat = Number(point[1]);
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
      pairs.push(`${lat.toFixed(5)},${lon.toFixed(5)}`);
    }
    if (pairs.length < 3) continue;
    // CAP 1.2 requires at least 4 coordinate pairs and a closed ring (first === last).
    if (pairs[0] !== pairs[pairs.length - 1]) pairs.push(pairs[0]);
    if (pairs.length >= 4) polygons.push(pairs.join(" "));
  }
  return polygons;
}

export function registerCapRoutes(
  app: Express,
  store: DisasterStore,
  parseAlertFilters: (query: Request["query"]) => { value?: AlertFilterQuery; error?: string }
): void {
  app.get("/v1/alerts/cap", async (req: Request, res: Response) => {
    const parsed = parseAlertFilters(req.query);
    if (parsed.error || !parsed.value) {
      return res.status(400).json({ detail: parsed.error || "Invalid query parameters." });
    }
    const {
      hazard,
      severity,
      source_system,
      bulletin_type,
      admin_level,
      include_expired,
      include_unverified,
      include_sitrep,
      lang,
    } = parsed.value;

    const rows = await store.queryFilteredAlerts({
      hazard,
      severity,
      source_system,
      bulletin_type,
      admin_level,
      include_expired,
      include_unverified,
      include_sitrep,
    });
    const alerts = store.formatAlerts(rows, true, lang);
    const sent = toIsoSlst(new Date())!;
    const ns = "urn:oasis:names:tc:emergency:cap:1.2";
    const capSender = (process.env.CAP_SENDER || "unofficial@weather-api.local").trim();

    const infoBlocks = alerts
      .map((item) => {
        const category =
          item.source_system === "meteo_advisory" ||
          item.source_system === "irrigation_hydrology" ||
          item.source_system === "irrigation_flood" ||
          item.hazard === "flood"
            ? "Met"
            : "Geo";
        const isSituationReport = item.alert_kind === "situation_report";
        const isObservedEvent =
          isSituationReport ||
          item.source_system === "dmc_sitrep" ||
          item.hazard === "earthquake" ||
          item.bulletin_type === "earthquake_bulletin";
        const urgency = item.severity === "high" ? "Immediate" : "Expected";
        const sev = item.severity === "high" ? "Severe" : "Moderate";
        const certainty = isObservedEvent ? "Observed" : "Likely";
        const effectiveIso = toCapIsoTimestamp(item.issued_at);
        const effectiveTag = effectiveIso ? `<effective>${xmlEscape(effectiveIso)}</effective>` : "";
        const expiresTag = item.expires_at
          ? `<expires>${xmlEscape(toCapIsoTimestamp(item.expires_at))}</expires>`
          : "";
        const webTag = item.source_url ? `<web>${xmlEscape(item.source_url)}</web>` : "";
        const areaDescParts = [
          item.ds_division || item.river_basin || item.marine_zone,
          item.ds_division && item.river_basin ? `${item.river_basin} Basin` : null,
          item.district,
          item.province,
        ].filter(Boolean);
        const areaDesc = areaDescParts.join(", ") || String(item.place || "Sri Lanka");
        const polygonTags = capPolygonsFromGeometry(item.geometry)
          .map((polygon) => `\n      <polygon>${xmlEscape(polygon)}</polygon>`)
          .join("");
        const headline = item.native_level
          ? `${item.place}: ${item.hazard_label} (${item.native_level})`
          : `${item.place}: ${item.hazard_label}`;
        const metrics =
          item.metrics && typeof item.metrics === "object"
            ? (item.metrics as Record<string, unknown>)
            : {};
        const metricParameters = Object.entries(metrics)
          .filter(([, value]) => value !== null && value !== undefined)
          .map(([name, value]) => capParameter(name, value));
        const metadataParameters = [
          capParameter("alert_id", `lk-alert-${item.id}`),
          capParameter("source_system", item.source_system),
          capParameter("alert_kind", item.alert_kind),
          capParameter("bulletin_type", item.bulletin_type),
          capParameter("hazard", item.hazard),
          capParameter("admin_level", item.admin_level),
          ...(item.native_level ? [capParameter("native_level", item.native_level)] : []),
          ...(item.verification_status
            ? [capParameter("verification_status", item.verification_status)]
            : []),
          ...metricParameters,
          capParameter("unofficial_extraction", "true"),
        ].join("\n");

        return `
  <info>
    <language>${xmlEscape(lang)}</language>
    <category>${category}</category>
    <event>${xmlEscape(item.hazard_label)}</event>
    <urgency>${urgency}</urgency>
    <severity>${sev}</severity>
    <certainty>${certainty}</certainty>
    ${effectiveTag}
    ${expiresTag}
    <senderName>${xmlEscape(`Unofficial Weather API (extracted from ${item.source_system})`)}</senderName>
    <headline>${xmlEscape(headline)}</headline>
    <description>${xmlEscape(item.reason || item.headline_summary || "")}</description>
    ${webTag}
${metadataParameters}
    <area>
      <areaDesc>${xmlEscape(areaDesc)}</areaDesc>${polygonTags}
    </area>
  </info>`;
      })
      .join("");

    const xml = `<?xml version="1.0" encoding="utf-8"?>
<alert xmlns="${ns}">
  <identifier>lk-weather-api-${sent.replace(/[^0-9A-Za-z-]/g, "")}</identifier>
  <sender>${xmlEscape(capSender)}</sender>
  <sent>${sent}</sent>
  <status>Draft</status>
  <msgType>Alert</msgType>
  <scope>Public</scope>
  <note>Unofficial automated extraction from public Sri Lanka DMC, NBRO, Department of Meteorology, Irrigation Department, and GSMB bulletins. Not an official government alert feed.</note>${infoBlocks}
</alert>`;

    res.type("application/xml").send(xml);
  });
}
