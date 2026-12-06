import { isLegacyTamilNoiseToken } from "./pdf.js";
import { resolvePlacesByName } from "./places.js";
import type { ExtractedAlertItem, PlaceRecord } from "./types.js";

export interface SitrepDistrictMetrics {
  districtPcode: string;
  districtName: string;
  affected_families: number;
  affected_persons: number;
  deaths: number;
  injured: number;
  missing: number;
  houses_fully_damaged: number;
  houses_partially_damaged: number;
  other_sme: number;
  other_critical_infra: number;
  safety_centers: number;
  safe_families: number;
  safe_persons: number;
  districtTotalLine: string;
  blockLines: string[];
}

const SITREP_IGNORED_WORDS = new Set([
  "flood",
  "floods",
  "high",
  "wind",
  "winds",
  "strong",
  "tree",
  "fallen",
  "heavy",
  "rain",
  "rains",
  "cutting",
  "failure",
  "landslide",
  "landslides",
  "lightning",
  "drought",
  "ds",
  "division",
  "divisions",
  "district",
  "total",
  "province",
  "uva",
  "western",
  "southern",
  "eastern",
  "central",
  "sabaragamuwa",
  "north",
  "northern",
  "northen",
  "remarks",
  "date",
  "commenced",
  "disaster",
]);

function extractDistrictCandidates(blockLines: string[]): string[] {
  const candidates: string[] = [];
  const seen = new Set<string>();
  const addCandidate = (value: string) => {
    const cleaned = value.trim();
    if (!cleaned || cleaned.length < 3) return;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push(cleaned);
  };

  for (const line of blockLines) {
    // Strip DS division phrases, landmark/road remarks, and dates before tokenizing English words
    const asciiOnly = line
      .replace(/[^\x20-\x7E]+/g, " ")
      .replace(/\b\d{4}[./-]\d{1,2}[./-]\d{1,2}(?:-\d{1,2})?\b/g, " ")
      .replace(/\b\d+\s+DS\s+Divisions?\b/gi, " ")
      .replace(/\b[A-Za-z]+\s+(?:Road|Rd\.?|Street|Bridge|Border|Town|Hospital|Camp|School|Junction)\b/gi, " ")
      .replace(/\b(?:North\s+Western|North\s+Central)\b/gi, " ");

    const rawTokens = asciiOnly
      .split(/[\s/,;|]+/)
      .map((t) => t.trim())
      .filter((t) => t && !isLegacyTamilNoiseToken(t));

    const words = rawTokens
      .map((t) => t.replace(/[^a-zA-Z-]/g, ""))
      .filter((w) => w.length >= 3 && !SITREP_IGNORED_WORDS.has(w.toLowerCase()));

    // Prefer exact two-word district phrases (e.g. "Nuwara Eliya") before single words
    for (let i = 0; i + 1 < words.length; i++) {
      addCandidate(`${words[i]} ${words[i + 1]}`);
    }
    for (const w of words) {
      addCandidate(w);
    }
  }

  return candidates;
}

function findDistrictInBlock(blockLines: string[], places: PlaceRecord[]): PlaceRecord | null {
  const candidates = extractDistrictCandidates(blockLines);
  for (const candidate of candidates) {
    const matches = resolvePlacesByName(places, candidate, ["district"], null, 88);
    if (matches.length === 1) {
      return matches[0];
    }
  }
  return null;
}

function parseTrailingIntegers(line: string, markerRegex: RegExp): number[] {
  const match = markerRegex.exec(line);
  if (!match) return [];
  const tail = line.slice(match.index + match[0].length);
  const tokens = tail.match(/(?:\b\d[\d,]*\b|(?<!\S)[-–—](?!\S))/g) || [];
  return tokens
    .map((tok) => (/^[-–—]$/.test(tok) ? 0 : Number.parseInt(tok.replace(/,/g, ""), 10)))
    .filter((n) => Number.isFinite(n) && n >= 0);
}

export function extractSitrepDistrictTotals(
  rawText: string,
  places: PlaceRecord[]
): Map<string, SitrepDistrictMetrics> {
  const result = new Map<string, SitrepDistrictMetrics>();
  if (!rawText || !/District Total\b/i.test(rawText)) {
    return result;
  }

  const pages = rawText.split(/\n?--- PAGE BREAK ---\n?/);
  const lines: string[] = [];
  for (const page of pages) {
    const plain = page.split("[STRUCTURED TABLES]")[0] || page;
    for (const line of plain.split("\n")) {
      const trimmed = line.trim();
      if (trimmed) lines.push(trimmed);
    }
  }

  let blockLines: string[] = [];
  const headerResetRe =
    /^(?:Situation Report|Administrative purview|Affected\s+Houses|Damages to\s+critical|No\.\s+of Safety|Province\s+District)/i;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/Province Total\b|GRAND TOTAL\b/i.test(line) || headerResetRe.test(line)) {
      blockLines = [];
      continue;
    }

    if (/District Total\b/i.test(line)) {
      let nums = parseTrailingIntegers(line, /\/?\s*District Total\b/i);
      let districtTotalLine = line;
      if (nums.length < 12 && i + 1 < lines.length) {
        const nextLine = lines[i + 1];
        if (
          !/District Total\b|Province Total\b|GRAND TOTAL\b/i.test(nextLine) &&
          !headerResetRe.test(nextLine)
        ) {
          const nextNums = parseTrailingIntegers(nextLine, /^/);
          if (nums.length + nextNums.length === 12) {
            nums = [...nums, ...nextNums];
            districtTotalLine = `${line} ${nextLine}`;
            i += 1;
          }
        }
      }
      if (nums.length === 12) {
        const district = findDistrictInBlock(blockLines, places);
        if (district) {
          result.set(district.p_code, {
            districtPcode: district.p_code,
            districtName: district.name_en,
            affected_families: nums[0],
            affected_persons: nums[1],
            deaths: nums[2],
            injured: nums[3],
            missing: nums[4],
            houses_fully_damaged: nums[5],
            houses_partially_damaged: nums[6],
            other_sme: nums[7],
            other_critical_infra: nums[8],
            safety_centers: nums[9],
            safe_families: nums[10],
            safe_persons: nums[11],
            districtTotalLine,
            blockLines: [...blockLines],
          });
        }
      }
      blockLines = [];
      continue;
    }

    blockLines.push(line);
  }

  return result;
}

export interface ReconcilableStagedAlert {
  place: PlaceRecord;
  item: ExtractedAlertItem;
  verificationStatus: "verified" | "unverified_snippet";
}

function inferSitrepHazardFromBlock(
  blockLines: string[],
  rawText: string
): { hazard: ExtractedAlertItem["hazard"]; nativeLevel: string; reason: string } {
  const blockText = blockLines.join(" ");
  const lower = blockText.toLowerCase();
  const dsMatch = blockText.match(/\b(\d+\s+DS\s+Divisions?)\b/i);
  const dsLabel = dsMatch ? dsMatch[1] : null;

  let hazard: ExtractedAlertItem["hazard"] = "general_disaster";
  let hazardDesc = "disaster";
  if (/\bdrought\b/i.test(lower) || (/\bdrought\s+situation\s+report\b/i.test(rawText) && !/\bflood|wind|landslide|rain\b/i.test(lower))) {
    hazard = "general_disaster";
    hazardDesc = "Drought";
  } else if (/\bfloods?\b|\binundat/i.test(lower)) {
    hazard = "flood";
    hazardDesc = "Flood";
  } else if (/\blandslides?\b|\bcutting\s+failure\b|\brock\s*fall\b|\bslope\b/i.test(lower)) {
    hazard = "landslide";
    hazardDesc = "Landslide / Cutting Failure";
  } else if (/\blightning\b|\bthunder/i.test(lower)) {
    hazard = "lightning";
    hazardDesc = "Lightning";
  } else if (/\b(?:high|strong)\s+winds?\b|\bwind\b|\btree\s+fallen\b/i.test(lower)) {
    hazard = "strong_wind";
    hazardDesc = "High Wind";
  } else if (/\bheavy\s+rains?\b|\brainfall\b|\brain\b/i.test(lower)) {
    hazard = "heavy_rain";
    hazardDesc = "Heavy Rain";
  }

  return {
    hazard,
    nativeLevel: dsLabel ? `${hazardDesc} (${dsLabel})` : hazardDesc,
    reason: dsLabel
      ? `${hazardDesc} impacts reported across ${dsLabel} in DMC Situation Report.`
      : `${hazardDesc} impacts reported in DMC Situation Report.`,
  };
}

export function computeSitrepSeverity(metrics: {
  deaths?: number | null;
  missing?: number | null;
  houses_fully_damaged?: number | null;
  safety_centers?: number | null;
}): "high" | "low" {
  return (metrics.deaths ?? 0) > 0 ||
    (metrics.missing ?? 0) > 0 ||
    (metrics.houses_fully_damaged ?? 0) > 0 ||
    (metrics.safety_centers ?? 0) > 0
    ? "high"
    : "low";
}

function isPlaceholderSitrepNativeLevel(nativeLevel: string | null | undefined): boolean {
  const cleaned = (nativeLevel || "").trim();
  if (!cleaned) return true;
  return /^\/?\s*(?:district|province|grand)\s+total\b/i.test(cleaned);
}

export function reconcileSitrepAlerts(
  stagedAlerts: ReconcilableStagedAlert[],
  rawText: string,
  places: PlaceRecord[]
): number {
  const districtTotals = extractSitrepDistrictTotals(rawText, places);
  if (!districtTotals.size) return 0;

  const districtPlaceByPcode = new Map<string, PlaceRecord>();
  for (const p of places) {
    if (p.admin_level === "district") {
      districtPlaceByPcode.set(p.p_code, p);
    }
  }

  const byDistrict = new Map<string, ReconcilableStagedAlert[]>();
  for (const entry of stagedAlerts) {
    if (entry.item.admin_level !== "district" || !entry.place.district_pcode) continue;
    const list = byDistrict.get(entry.place.district_pcode) ?? [];
    list.push(entry);
    byDistrict.set(entry.place.district_pcode, list);
  }

  let reconciledCount = 0;
  for (const [districtPcode, metrics] of districtTotals.entries()) {
    const deterministicSeverity = computeSitrepSeverity(metrics);
    const inferred = inferSitrepHazardFromBlock(metrics.blockLines, rawText);
    const entries = byDistrict.get(districtPcode);
    if (!entries || entries.length === 0) {
      // Deterministically create a district alert from the District Total table even if the LLM omitted it
      const place = districtPlaceByPcode.get(districtPcode);
      if (!place) continue;
      stagedAlerts.push({
        place,
        verificationStatus: "verified",
        item: {
          location_name: place.name_en,
          parent_district: null,
          admin_level: "district",
          hazard: inferred.hazard,
          severity: deterministicSeverity,
          native_level: inferred.nativeLevel,
          reason: inferred.reason,
          source_snippet: metrics.districtTotalLine,
          affected_families: metrics.affected_families,
          affected_persons: metrics.affected_persons,
          deaths: metrics.deaths,
          injured: metrics.injured,
          missing: metrics.missing,
          houses_fully_damaged: metrics.houses_fully_damaged,
          houses_partially_damaged: metrics.houses_partially_damaged,
          safety_centers: metrics.safety_centers,
          rainfall_mm: null,
          water_level_m: null,
        },
      });
      reconciledCount += 1;
      continue;
    }

    const target = entries[0];
    target.item = {
      ...target.item,
      severity: deterministicSeverity,
      native_level: isPlaceholderSitrepNativeLevel(target.item.native_level)
        ? inferred.nativeLevel
        : target.item.native_level,
      affected_families: metrics.affected_families,
      affected_persons: metrics.affected_persons,
      deaths: metrics.deaths,
      injured: metrics.injured,
      missing: metrics.missing,
      houses_fully_damaged: metrics.houses_fully_damaged,
      houses_partially_damaged: metrics.houses_partially_damaged,
      safety_centers: metrics.safety_centers,
      source_snippet: metrics.districtTotalLine,
    };
    target.verificationStatus = "verified";

    // Avoid double-counting district totals if an LLM split one district across multiple hazard rows
    for (let i = 1; i < entries.length; i++) {
      entries[i].item = {
        ...entries[i].item,
        severity: deterministicSeverity,
        native_level: isPlaceholderSitrepNativeLevel(entries[i].item.native_level)
          ? inferred.nativeLevel
          : entries[i].item.native_level,
        affected_families: null,
        affected_persons: null,
        deaths: null,
        injured: null,
        missing: null,
        houses_fully_damaged: null,
        houses_partially_damaged: null,
        safety_centers: null,
      };
    }
    reconciledCount += 1;
  }

  return reconciledCount;
}
