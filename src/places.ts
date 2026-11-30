import type { AdminLevel, GeoJsonGeometry, Lang, PlaceRecord } from "./types.js";

export const SL_OFFSET_MINUTES = 330; // Asia/Colombo +05:30

export const PLACE_ALIASES: Record<string, string[]> = {
  kotmale: ["kothmaleeast", "kothmalewest"],
  kothmale: ["kothmaleeast", "kothmalewest"],
  panduwasnuwara: ["panduwasnuwaraeast", "panduwasnuwarawest"],
  rathnapura: ["ratnapura"],
  killinochchi: ["kilinochchi"],
  mulaitivu: ["mullaitivu"],
  thumpane: ["tumpane"],
  udadumbara: ["ududumbara"],
  udapalata: ["udapalatha"],
  patadumbara: ["pathadumbara"],
  patahewaheta: ["pathahewaheta"],
  ambangamuwakorale: ["ambagamuwakorale"],
  mundala: ["mundel"],
  tanamalwila: ["thanamalwila"],
  wiraketiya: ["weeraketiya"],
  weke: ["dompe"],
  rajangane: ["rajanganaya"],
  anuradhapuranewtown: ["nuwaragampalathaeast"],
  kaluthara: ["kalutara"],
  pujapitiya: ["poojapitiya"],
  mahawa: ["maho"],
  ridigama: ["rideegama"],
  katupota: ["bamunakotuwa"],
  katupotha: ["bamunakotuwa"],
};

export const DS_CAPITAL_ALIASES: Record<string, string[]> = {
  kandy: ["gangawatakorale"],
  galle: ["galle4gravets"],
  matara: ["matarafourgravets"],
};

export const BULLETIN_TYPES = [
  "sitrep",
  "drought_sitrep",
  "landslide_ew",
  "general_forecast",
  "heavy_rain_advisory",
  "thunderstorm_advisory",
  "marine_advisory",
  "water_level_report",
  "river_flood_warning",
  "river_flood_withdrawal",
  "tsunami_advisory",
  "advisory",
] as const;

export const HAZARD_LABELS: Record<Lang, Record<string, string>> = {
  en: {
    flood: "Flood",
    landslide: "Landslide",
    heavy_rain: "Heavy Rain",
    strong_wind: "Strong Wind",
    lightning: "Severe Lightning",
    heat: "Extreme Heat",
    tsunami: "Tsunami",
    general_disaster: "Disaster Alert",
  },
  si: {
    flood: "ගංවතුර",
    landslide: "නායයෑම්",
    heavy_rain: "තද වැසි",
    strong_wind: "තද සුළං",
    lightning: "ප්‍රබල අකුණු",
    heat: "අධික උෂ්ණත්වය",
    tsunami: "සුනාමි",
    general_disaster: "ආපදා නිවේදනය",
  },
  ta: {
    flood: "வெள்ளம்",
    landslide: "மண்சரிவு",
    heavy_rain: "கனமழை",
    strong_wind: "பலத்த காற்று",
    lightning: "கடும் மின்னல்",
    heat: "அதிக வெப்பம்",
    tsunami: "சுனாமி",
    general_disaster: "பேரிடர் எச்சரிக்கை",
  },
};

export const SEVERITY_LABELS: Record<Lang, Record<string, string>> = {
  en: { high: "High", low: "Low / Advisory" },
  si: { high: "ඉහළ අවදානම", low: "අඩු / අවධානය" },
  ta: { high: "உயர் எச்சரிக்கை", low: "குறைந்த / ஆலோசனை" },
};

export function normalizeName(name: string): string {
  const withoutParens = name.replace(/\(.*?\)/g, "");
  const withoutTrailingDigits = withoutParens.replace(/\s+\d+$/, "");
  return withoutTrailingDigits.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function formatUtcTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ` +
    `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`
  );
}

const MONTHS: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

function parseTimeToken(rawTime: string | undefined): { hour: number; minute: number; second: number } | null {
  if (!rawTime || !rawTime.trim()) return { hour: 0, minute: 0, second: 0 };
  const cleaned = rawTime
    .trim()
    .toLowerCase()
    .replace(/\s*(?:hrs?|hours?)\.?$/i, "")
    .trim();

  // "04.00 p.m.", "11:48 am", "12.00 noon"
  const ampm = cleaned.match(/^(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?\s*(a\.?m\.?|p\.?m\.?|noon|midnight)$/i);
  if (ampm) {
    let hour = Number(ampm[1]);
    const minute = Number(ampm[2]);
    const second = Number(ampm[3] || "0");
    const mer = ampm[4].replace(/\./g, "").toLowerCase();
    if (mer === "pm" && hour < 12) hour += 12;
    if (mer === "am" && hour === 12) hour = 0;
    if (mer === "midnight") hour = 0;
    return { hour, minute, second };
  }

  // "1000" (e.g. from "1000hrs")
  const compact = cleaned.match(/^(\d{2})(\d{2})$/);
  if (compact) {
    return { hour: Number(compact[1]), minute: Number(compact[2]), second: 0 };
  }

  const hms = cleaned.match(/^(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?$/);
  if (hms) {
    return { hour: Number(hms[1]), minute: Number(hms[2]), second: Number(hms[3] || "0") };
  }
  return null;
}

function slLocalToUtcDate(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0
): Date | null {
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return null;
  }
  const ms = Date.UTC(year, month - 1, day, hour, minute, second);
  return new Date(ms - SL_OFFSET_MINUTES * 60_000);
}

function parseNaiveParts(raw: string): Date | null {
  // ISO-like YYYY-MM-DD, YYYY/MM/DD, YYYY.MM.DD [ HH:MM[:SS]]
  let m = raw.match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})(?:[T\s](.+))?$/);
  if (m) {
    const [, y, mo, d, t] = m;
    const parsedTime = parseTimeToken(t);
    if (!parsedTime) return null;
    return slLocalToUtcDate(Number(y), Number(mo), Number(d), parsedTime.hour, parsedTime.minute, parsedTime.second);
  }
  // DD-MM-YYYY or DD.MM.YYYY or DD/MM/YYYY [time]
  m = raw.match(/^(\d{1,2})[-./](\d{1,2})[-./](\d{4})(?:[\s,]+(.+))?$/);
  if (m) {
    const [, d, mo, y, t] = m;
    const parsedTime = parseTimeToken(t);
    if (!parsedTime) return null;
    return slLocalToUtcDate(Number(y), Number(mo), Number(d), parsedTime.hour, parsedTime.minute, parsedTime.second);
  }
  // "29 November 2026 [11:48 am]" or "22 of September 2026" or "28th November 2026 [at 1000hrs]" or "30-Nov-2026"
  m = raw.match(
    /^(\d{1,2})(?:st|nd|rd|th)?(?:\s+of)?[\s-]+([A-Za-z]+)[\s,-]+(\d{4})(?:(?:\s+at|\s*,|\s+)(.+))?$/i
  );
  if (m) {
    const [, d, monName, y, t] = m;
    const mo = MONTHS[monName.toLowerCase()];
    if (!mo) return null;
    const parsedTime = parseTimeToken(t);
    if (!parsedTime) return null;
    return slLocalToUtcDate(Number(y), mo, Number(d), parsedTime.hour, parsedTime.minute, parsedTime.second);
  }
  return null;
}

export function toUtcTimestamp(value: string | null | undefined): string | null {
  if (!value || !value.trim()) return null;
  const raw = value.trim();

  // Explicit timezone offset or Z (avoid mistaking "-2026" in "30-Nov-2026" for a UTC offset)
  if (/(?:Z|(?<=\d|\s)[+-](?:0\d|1[0-4]):?[0-5]\d)$/i.test(raw)) {
    const normalized = raw.endsWith("Z") || raw.endsWith("z") ? `${raw.slice(0, -1)}+00:00` : raw;
    const ms = Date.parse(normalized);
    if (!Number.isNaN(ms)) {
      return formatUtcTimestamp(new Date(ms));
    }
  }

  const parsedNaive = parseNaiveParts(raw);
  if (parsedNaive && !Number.isNaN(parsedNaive.getTime())) {
    return formatUtcTimestamp(parsedNaive);
  }

  return raw;
}

const TIME_TOKEN_RE = String.raw`(?:\d{1,2}[:.]\d{2}(?:[:.]\d{2})?\s*(?:a\.?m\.?|p\.?m\.?|hrs?|hours?)?|\d{4}\s*(?:hrs?|hours?))`;
const DATE_TOKEN_RE = String.raw`(?:\d{1,2}[-./]\d{1,2}[-./]\d{4}|\d{1,2}(?:st|nd|rd|th)?(?:\s+of)?[\s-]+[A-Za-z]+[\s,-]+\d{4}|\d{4}[-./]\d{1,2}[-./]\d{1,2})`;
const PHRASE_DATETIME_RE = new RegExp(
  `(?:(${TIME_TOKEN_RE})\\s*(?:on|at)\\s+)?(${DATE_TOKEN_RE})(?:\\s*(?:at|,|\\s)\\s*(${TIME_TOKEN_RE}))?`,
  "i"
);
const COMMA_DATETIME_RE = /(\d{1,2}[-./]\d{1,2}[-./]\d{4})\s*,\s*(\d{1,2}[:.]\d{2}(?::\d{2})?(?:\s*(?:a\.?m\.?|p\.?m\.?))?)/i;
const VALIDITY_RE = /Validity\s+Period\s*:\s*From\s+([^\n]+?)\s+To\s+([^\n]+)/i;
const VALID_TILL_RE = /Valid\s+(?:till|until)\s+([^\n]+)/i;
const METEO_TABLE_DATES_RE =
  /Issued at\s+Valid From\s+Valid Until\s+Bulletin No[^\n]*\n([^\n]+)\n([^\n]+)/i;

export function parseReportTimestamp(value: string | null | undefined): string | null {
  if (!value || !value.trim()) return null;
  let raw = value.replace(/\s+/g, " ").trim();

  const commaMatch = raw.match(COMMA_DATETIME_RE);
  if (commaMatch) {
    raw = `${commaMatch[1]} ${commaMatch[2]}`;
  } else {
    const phraseMatch = raw.match(PHRASE_DATETIME_RE);
    if (phraseMatch && !/^\d{4}[-./]\d{1,2}[-./]\d{1,2}[T\s]/.test(raw)) {
      const timePart = phraseMatch[1] || phraseMatch[3] || "00:00";
      raw = `${phraseMatch[2]} ${timePart}`;
    } else {
      raw = raw.replace(/\s*(?:hrs?|hours?)\.?$/i, "").replace(/,+$/, "").trim();
    }
  }

  const result = toUtcTimestamp(raw);
  if (result && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(result)) {
    return result;
  }
  return null;
}

export function validityPeriodFromText(rawText: string): [string | null, string | null] {
  const match = rawText.match(VALIDITY_RE);
  if (match) {
    return [parseReportTimestamp(match[1]), parseReportTimestamp(match[2])];
  }

  // Meteo LLA/HRA/LSA 3-column header: Issued at | Valid From | Valid Until | Bulletin No
  const meteoMatch = rawText.match(METEO_TABLE_DATES_RE);
  if (meteoMatch) {
    const dateMatches = meteoMatch[1].match(new RegExp(DATE_TOKEN_RE, "gi")) || [];
    const timeMatches = meteoMatch[2].match(new RegExp(TIME_TOKEN_RE, "gi")) || [];
    if (dateMatches.length >= 3) {
      const issued = parseReportTimestamp(`${dateMatches[0]} ${timeMatches[0] || "00:00"}`);
      const validUntil = parseReportTimestamp(
        `${dateMatches[2]} ${timeMatches[2] || timeMatches[timeMatches.length - 1] || "23:59"}`
      );
      return [issued, validUntil];
    }
  }

  const validTillMatch = rawText.match(VALID_TILL_RE);
  if (validTillMatch) {
    return [null, parseReportTimestamp(validTillMatch[1])];
  }

  return [null, null];
}

export function extractIssuedFromText(rawText: string): string | null {
  const [tableIssued] = validityPeriodFromText(rawText);
  const sitrepMatch = rawText.match(/Date\s+(\d{1,2}(?:st|nd|rd|th)?\s+[A-Za-z]+\s+\d{4}\s+at\s+\d{4}\s*hrs)/i);
  if (sitrepMatch) {
    const parsed = parseReportTimestamp(sitrepMatch[1]);
    if (parsed) return parsed;
  }
  const hydroMatch = rawText.match(
    /DATE\s*:\s*(\d{1,2}[-\s]+[A-Za-z]+[-\s]+\d{4})[\s|]{1,40}TIME\s*:\s*(\d{1,2}[:.]\d{2}\s*(?:a\.?m\.?|p\.?m\.?))/i
  );
  if (hydroMatch) {
    const parsed = parseReportTimestamp(`${hydroMatch[1]} ${hydroMatch[2]}`);
    if (parsed) return parsed;
  }
  const irrigationMatch = rawText.match(
    /\bDate\s+(\d{4}[./-]\d{1,2}[./-]\d{1,2})[\s\S]{0,160}?Time\s*[:-]+\s*(\d{1,2}[:.]\d{2}(?:[:.]\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)?)/i
  );
  if (irrigationMatch) {
    const parsed = parseReportTimestamp(`${irrigationMatch[1]} ${irrigationMatch[2]}`);
    if (parsed) return parsed;
  }
  const issuedAtMatch = rawText.match(/Issued\s+at\s*[:\-]?\s*([^\n]+)/i);
  if (issuedAtMatch && !issuedAtMatch[1].toLowerCase().includes("valid from")) {
    const parsed = parseReportTimestamp(issuedAtMatch[1]);
    if (parsed) return parsed;
  }
  const nbroIssuedMatch = rawText.match(/([^\n]+)\n\s*Date and time issued/i);
  if (nbroIssuedMatch) {
    const parsed = parseReportTimestamp(nbroIssuedMatch[1]);
    if (parsed) return parsed;
  }
  const plainIsoDateMatch = rawText.match(/\bDate\s+(\d{4}[./-]\d{1,2}[./-]\d{1,2})\b/);
  if (plainIsoDateMatch) {
    const parsed = parseReportTimestamp(plainIsoDateMatch[1]);
    if (parsed) return parsed;
  }
  return tableIssued;
}

export function inferBulletinType(
  sourceSystem: string,
  sourceUrl: string | null = null,
  headline = "",
  rawText = ""
): string {
  if (sourceSystem === "dmc_sitrep") {
    const h = `${sourceUrl || ""} ${headline} ${rawText.slice(0, 1500)}`.toLowerCase();
    return h.includes("drought") ? "drought_sitrep" : "sitrep";
  }
  if (sourceSystem === "nbro_landslide") return "landslide_ew";
  if (sourceSystem === "irrigation_hydrology") return "water_level_report";
  if (sourceSystem === "meteo_tsunami") return "tsunami_advisory";
  if (sourceSystem === "irrigation_flood") {
    const h = `${sourceUrl || ""} ${headline} ${rawText.slice(0, 2000)}`.toLowerCase();
    return h.includes("withdraw") ? "river_flood_withdrawal" : "river_flood_warning";
  }

  const fullLower = `${sourceUrl || ""} ${headline} ${rawText}`.toLowerCase();
  const head = `${sourceUrl || ""} ${headline} ${rawText.slice(0, 3500)}`.toLowerCase();
  const hasHeavyRainMarker =
    head.includes("heavy_rain_advisory") ||
    head.includes("heavy rain advisory") ||
    head.includes("warning for heavy rain") ||
    fullLower.includes("heavy falls above");

  // Prioritize deterministic computer-generated Meteo bulletin markers
  if (
    fullLower.includes("lsa/") ||
    fullLower.includes("multi-day boats") ||
    fullLower.includes("deep_sea_areas") ||
    fullLower.includes("deep sea areas") ||
    fullLower.includes("naval and fishing") ||
    fullLower.includes("deep depression") ||
    fullLower.includes("cyclonic storm")
  ) {
    return "marine_advisory";
  }
  if (
    fullLower.includes("general weather forecast") ||
    fullLower.includes("weather_report") ||
    fullLower.includes("weather forecast for ")
  ) {
    return "general_forecast";
  }
  if (hasHeavyRainMarker) {
    return "heavy_rain_advisory";
  }
  if (
    fullLower.includes("lla26") ||
    fullLower.includes("lla/") ||
    head.includes("thunderstorm_advisory") ||
    head.includes("severe_lightning") ||
    (fullLower.includes("natural hazards early warning centre") && fullLower.includes("lightning"))
  ) {
    return "thunderstorm_advisory";
  }
  if (head.includes("weather forecast")) {
    return "general_forecast";
  }
  if (head.includes("thunderstorm") || head.includes("lightning")) {
    return "thunderstorm_advisory";
  }
  if (head.includes("sea area") || head.includes("fishermen")) {
    return "marine_advisory";
  }
  return "advisory";
}

// --- Pure-JS Fuzzy Matching ---
function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = new Array<number>(n + 1);
  let curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[n];
}

function similarityRatio(a: string, b: string): number {
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 100;
  return ((maxLen - levenshtein(a, b)) / maxLen) * 100;
}

function partialRatio(shorter: string, longer: string): number {
  if (shorter.length === 0) return 0;
  if (shorter.length > longer.length) return partialRatio(longer, shorter);
  if (longer.includes(shorter)) return 100;
  let best = 0;
  const win = shorter.length;
  for (let i = 0; i <= longer.length - win; i++) {
    const score = similarityRatio(shorter, longer.slice(i, i + win));
    if (score > best) best = score;
  }
  return best;
}

export function fuzzyScore(query: string, candidate: string): number {
  if (!query || !candidate) return 0;
  if (query === candidate) return 100;
  const base = similarityRatio(query, candidate);
  const minLen = Math.min(query.length, candidate.length);
  const maxLen = Math.max(query.length, candidate.length);
  if (maxLen / Math.max(1, minLen) >= 1.5) {
    return Math.max(base, partialRatio(query, candidate) * 0.9);
  }
  return base;
}

export function resolvePlacesByName(
  allPlaces: PlaceRecord[],
  name: string,
  allowedLevels: AdminLevel[],
  parentDistrict: string | null = null,
  fuzzyCutoff = 80
): PlaceRecord[] {
  const normTarget = normalizeName(name);
  if (!normTarget) return [];

  let candidates = allPlaces.filter((p) => allowedLevels.includes(p.admin_level));

  if (allowedLevels.length === 1 && allowedLevels[0] === "ds_division" && parentDistrict) {
    const normParent = normalizeName(parentDistrict);
    const scoped = candidates.filter(
      (p) => p.district_name && normalizeName(p.district_name) === normParent
    );
    if (scoped.length > 0) {
      candidates = scoped;
    }
  }

  for (const level of allowedLevels) {
    for (const p of candidates) {
      if (p.admin_level === level && p.normalized_name === normTarget) {
        return [p];
      }
    }
  }

  let aliasTargets = PLACE_ALIASES[normTarget];
  if (!aliasTargets && allowedLevels.includes("ds_division") && !allowedLevels.includes("district")) {
    aliasTargets = DS_CAPITAL_ALIASES[normTarget];
  }
  if (aliasTargets) {
    const matched = candidates.filter((p) => aliasTargets.includes(p.normalized_name));
    if (matched.length > 0) return matched;
  }

  let bestScore = -1;
  let bestPlace: PlaceRecord | null = null;
  for (const p of candidates) {
    const score = fuzzyScore(normTarget, p.normalized_name);
    if (score > bestScore) {
      bestScore = score;
      bestPlace = p;
    }
  }

  if (bestPlace && bestScore >= fuzzyCutoff) {
    return [bestPlace];
  }
  return [];
}

// --- Pure-JS Spatial Geometry ---
function pointInRing(lon: number, lat: number, ring: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersect =
      yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-18) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointInPolygonCoords(lon: number, lat: number, rings: number[][][]): boolean {
  if (!rings.length || !pointInRing(lon, lat, rings[0])) return false;
  for (let i = 1; i < rings.length; i++) {
    if (pointInRing(lon, lat, rings[i])) return false;
  }
  return true;
}

export function pointInGeometry(lon: number, lat: number, geom: GeoJsonGeometry): boolean {
  if (geom.type === "Polygon") {
    return pointInPolygonCoords(lon, lat, geom.coordinates as number[][][]);
  }
  if (geom.type === "MultiPolygon") {
    for (const poly of geom.coordinates as number[][][][]) {
      if (pointInPolygonCoords(lon, lat, poly)) return true;
    }
  }
  return false;
}

function pointToSegmentDist(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  if (dx === 0 && dy === 0) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

export function distanceToGeometry(lon: number, lat: number, geom: GeoJsonGeometry): number {
  let minDist = Infinity;
  const polygons =
    geom.type === "Polygon"
      ? [geom.coordinates as number[][][]]
      : (geom.coordinates as number[][][][]);
  for (const poly of polygons) {
    for (const ring of poly) {
      for (let i = 0; i < ring.length - 1; i++) {
        const d = pointToSegmentDist(
          lon,
          lat,
          ring[i][0],
          ring[i][1],
          ring[i + 1][0],
          ring[i + 1][1]
        );
        if (d < minDist) minDist = d;
      }
    }
  }
  return minDist;
}
