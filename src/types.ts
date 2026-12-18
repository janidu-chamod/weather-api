import { z } from "zod";

export type Lang = "en" | "si" | "ta";
export type AdminLevel = "province" | "district" | "ds_division" | "marine_zone" | "river_basin";
export type SourceSystem =
  | "dmc_sitrep"
  | "nbro_landslide"
  | "meteo_advisory"
  | "irrigation_hydrology"
  | "irrigation_flood"
  | "meteo_tsunami";
export type Severity = "high" | "low";

export const SourceSystemSchema = z.enum([
  "dmc_sitrep",
  "nbro_landslide",
  "meteo_advisory",
  "irrigation_hydrology",
  "irrigation_flood",
  "meteo_tsunami",
]);
export const AdminLevelSchema = z.preprocess((v) => {
  if (typeof v !== "string") return v;
  const norm = v.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (norm === "ds" || norm === "dsd" || norm === "ds_divisions" || norm === "divisional_secretariat") {
    return "ds_division";
  }
  if (norm === "districts") return "district";
  if (norm === "provinces") return "province";
  if (norm === "marine" || norm === "marine_zones" || norm === "sea_area" || norm === "sea_zone") {
    return "marine_zone";
  }
  if (
    norm === "river" ||
    norm === "basin" ||
    norm === "river_basins" ||
    norm === "sub_basin" ||
    norm === "river_sub_basin"
  ) {
    return "river_basin";
  }
  return norm;
}, z.enum(["province", "district", "ds_division", "marine_zone", "river_basin"]));
export const HazardSchema = z.preprocess((v) => {
  if (typeof v !== "string") return v;
  const norm = v.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (norm === "strong_winds" || norm === "high_wind" || norm === "high_winds") return "strong_wind";
  if (norm === "thunderstorm" || norm === "thunderstorms") return "lightning";
  if (norm === "heavy_rainfall") return "heavy_rain";
  if (
    norm === "earthquakes" ||
    norm === "earth_quake" ||
    norm === "earth_tremor" ||
    norm === "earth_tremors" ||
    norm === "tremor" ||
    norm === "tremors" ||
    norm === "seismic"
  ) {
    return "earthquake";
  }
  return norm;
}, z.enum([
  "flood",
  "landslide",
  "heavy_rain",
  "strong_wind",
  "lightning",
  "heat",
  "tsunami",
  "earthquake",
  "general_disaster",
]));
export const SeveritySchema = z.preprocess(
  (v) => (typeof v === "string" ? v.trim().toLowerCase() : v),
  z.enum(["high", "low"])
);

export const ExtractedAlertItemSchema = z.object({
  location_name: z.string().min(1),
  parent_district: z.string().nullable().optional().default(null),
  admin_level: AdminLevelSchema,
  hazard: HazardSchema,
  severity: SeveritySchema,
  native_level: z.string().min(1),
  reason: z.string().min(1),
  source_snippet: z.string().min(1),
  affected_families: z.number().int().nullable().optional().default(null),
  affected_persons: z.number().int().nullable().optional().default(null),
  deaths: z.number().int().nullable().optional().default(null),
  injured: z.number().int().nullable().optional().default(null),
  missing: z.number().int().nullable().optional().default(null),
  houses_fully_damaged: z.number().int().nullable().optional().default(null),
  houses_partially_damaged: z.number().int().nullable().optional().default(null),
  safety_centers: z.number().int().nullable().optional().default(null),
  rainfall_mm: z.number().nullable().optional().default(null),
  water_level_m: z.number().nullable().optional().default(null),
});

export type AlertKind = "early_warning" | "situation_report";
export type ReportCategory = "early_warning" | "situation_report" | "routine_forecast";

export const ReportCategorySchema = z.preprocess((v): ReportCategory | null => {
  if (typeof v !== "string") return null;
  const norm = v.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (
    norm === "situation_report" ||
    norm === "situation_summary" ||
    norm === "impact_summary" ||
    norm === "sitrep" ||
    norm === "drought_sitrep"
  ) {
    return "situation_report";
  }
  if (norm === "routine_forecast" || norm === "routine_summary" || norm === "general_forecast") {
    return "routine_forecast";
  }
  if (norm === "early_warning" || norm === "warning" || norm === "live_warning" || norm === "advisory") {
    return "early_warning";
  }
  return null;
}, z.enum(["early_warning", "situation_report", "routine_forecast"]).nullable());

export const ExtractedReportSchema = z.object({
  issued_at: z.string().min(1),
  expires_at: z.string().nullable().optional().default(null),
  bulletin_type: z.string().nullable().optional().default(null),
  report_category: ReportCategorySchema.optional().default(null),
  headline_summary: z.string().min(1),
  headline_summary_si: z.string().nullable().optional().default(null),
  headline_summary_ta: z.string().nullable().optional().default(null),
  alerts: z.array(ExtractedAlertItemSchema).max(1000),
});

export type ExtractedAlertItem = z.infer<typeof ExtractedAlertItemSchema>;
export type ExtractedReport = z.infer<typeof ExtractedReportSchema>;

export interface GeoJsonGeometry {
  type: "Polygon" | "MultiPolygon";
  coordinates: number[][][] | number[][][][];
}

export interface PlaceRecord {
  p_code: string;
  admin_level: AdminLevel;
  name_en: string;
  normalized_name: string;
  province_pcode: string;
  province_name: string;
  district_pcode: string | null;
  district_name: string | null;
  min_lon: number;
  min_lat: number;
  max_lon: number;
  max_lat: number;
  geometry: GeoJsonGeometry;
}

export interface DocumentRecord {
  id: number;
  source_system: string;
  bulletin_type: string;
  scope_key?: string | null;
  source_url: string | null;
  content_hash: string;
  issued_at: string;
  expires_at: string | null;
  is_superseded: number;
  headline_summary: string | null;
  headline_summary_si: string | null;
  headline_summary_ta: string | null;
}

export interface AlertRecord {
  id: number;
  document_id: number;
  source_system: string;
  admin_level: AdminLevel;
  province_pcode: string;
  province_name: string;
  district_pcode: string | null;
  district_name: string | null;
  ds_pcode: string | null;
  ds_name: string | null;
  hazard: string;
  severity: Severity;
  native_level: string | null;
  affected_families: number | null;
  affected_persons: number | null;
  deaths: number | null;
  injured: number | null;
  missing: number | null;
  houses_fully_damaged: number | null;
  houses_partially_damaged: number | null;
  safety_centers: number | null;
  rainfall_mm: number | null;
  water_level_m: number | null;
  reason: string;
  source_snippet: string | null;
  verification_status: string;
}

export interface AuditRejectedRecord {
  id: number;
  document_id: number;
  raw_location_name: string;
  admin_level: string;
  rejection_reason: string;
  source_snippet: string | null;
}

export interface SystemStatusRecord {
  source_system: string;
  last_checked_at: string | null;
  last_success_at: string | null;
  status: string;
  last_error: string | null;
}

export interface AlertEventRecord {
  id: number;
  document_id: number;
  source_system: string;
  bulletin_type: string;
  event_type: "new" | "escalated" | "deescalated" | "cleared" | string;
  admin_level: string;
  p_code: string;
  place_name: string;
  hazard: string;
  previous_severity: string | null;
  new_severity: string | null;
  created_at: string;
}

export interface SeenUrlRecord {
  url: string;
  document_id: number;
}

export interface FailedUrlRecord {
  url: string;
  attempts: number;
  last_error: string | null;
  next_retry_at: string;
}

export interface SeedDataset {
  places: PlaceRecord[];
  documents: DocumentRecord[];
  alerts: AlertRecord[];
  audit_rejected: AuditRejectedRecord[];
  system_status: SystemStatusRecord[];
  alert_events: AlertEventRecord[];
  seen_urls?: SeenUrlRecord[];
  failed_urls?: FailedUrlRecord[];
}

export interface JoinedAlert extends AlertRecord {
  issued_at: string;
  expires_at: string | null;
  bulletin_type: string;
  scope_key?: string | null;
  headline_summary: string | null;
  headline_summary_si: string | null;
  headline_summary_ta: string | null;
  source_url: string | null;
}
