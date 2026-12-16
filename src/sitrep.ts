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
  commenced_date: string | null;
  ds_divisions_count: number | null;
  ds_divisions_label: string | null;
  remarks: string | null;
  districtTotalLine: string;
  blockLines: string[];
}

export interface ParsedSitrepTotals {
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

export function parseSitrepDistrictTotalSnippet(
  snippet: string | null | undefined
): ParsedSitrepTotals | null {
  if (!snippet || !/District Total\b/i.test(snippet)) return null;
  const nums = parseTrailingIntegers(snippet, /\/?\s*District Total\b/i);
  if (nums.length !== 12) return null;
  return {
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
  };
}

export function extractCommencedDateFromBlock(blockLines: string[]): string | null {
  const joined = blockLines.join(" ");
  const match = joined.match(/\b(20\d{2})[./-](\d{1,2})[./-](\d{1,2})(?:-\d{1,2})?\b/);
  if (!match) return null;
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `${match[1]}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function extractDsCountFromBlock(blockLines: string[]): {
  count: number | null;
  label: string | null;
} {
  const match = blockLines.join(" ").match(/\b(\d+)\s+(DS\s+Divisions?)\b/i);
  if (!match) return { count: null, label: null };
  const count = Number.parseInt(match[1], 10);
  return {
    count: Number.isFinite(count) ? count : null,
    label: `${match[1]} ${match[2].replace(/\s+/g, " ")}`,
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const REMARKS_BOILERPLATE_RE =
  /^(?:flood|heavy\s+rain|high\s+wind|strong\s+wind|landslide(?:\s+risk)?|cutting\s+failure|lightning|drought|risk|rain|wind|province|northern|northen|north\s+central|north\s+western|eastern|central|western|southern|uva|sabaragamuwa|ds\s+divisions?|rathnapura|ratnapura)$/i;

export function extractRemarksFromBlock(
  blockLines: string[],
  districtName: string
): string | null {
  const districtRe = new RegExp(`\\b${escapeRegExp(districtName)}\\b`, "gi");
  const candidates: string[] = [];

  for (const rawLine of blockLines) {
    let cleaned = rawLine
      .replace(/[^\x20-\x7E]+/g, " ")
      .replace(districtRe, " ")
      .replace(/\b20\d{2}[./-]\d{1,2}[./-]\d{1,2}(?:-\d{1,2})?\b/g, " ")
      .replace(/\b\d+\s+DS\s+Divisions?\b/gi, " ")
      .replace(
        /\b(?:Flood|Heavy\s+Rain|High\s+Wind|Strong\s+Wind|Landslide\s+Risk|Landslide|Cutting\s+Failure|Lightning|Drought)\b/gi,
        " "
      )
      .replace(
        /\b(?:North\s+Central|North\s+Western|Sabaragamuwa|Northern|Northen|Western|Southern|Eastern|Central|Uva)\b/gi,
        " "
      )
      .replace(/\s+/g, " ")
      .trim();

    if (!cleaned) continue;

    // Drop legacy Bamini Tamil tokens and standalone numeric table columns
    const tokens = cleaned
      .split(/\s+/)
      .filter((tok) => {
        if (!tok) return false;
        if (/^[/\\|]+$/.test(tok)) return false;
        if (/^\d[\d,]*$/.test(tok)) return false;
        if (isLegacyTamilNoiseToken(tok)) return false;
        return true;
      });

    cleaned = tokens.join(" ").replace(/^[,/;:\s-]+|[,/;:\s-]+$/g, "").trim();
    if (!cleaned || cleaned.length < 10) continue;
    if (REMARKS_BOILERPLATE_RE.test(cleaned)) continue;

    // Require at least 3 genuine lowercase-containing words so stray abbreviations or row labels don't leak
    const alphaWords = cleaned.match(/[A-Za-z]{2,}/g) || [];
    const descriptiveWords = alphaWords.filter((w) => /[a-z]/.test(w));
    if (alphaWords.length >= 3 && descriptiveWords.length >= 2) {
      candidates.push(cleaned);
    }
  }

  if (!candidates.length) return null;
  const joined = [...new Set(candidates)].join("; ").replace(/\s+/g, " ").trim();
  return joined.length > 200 ? `${joined.slice(0, 197).trimEnd()}...` : joined;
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
          const dsInfo = extractDsCountFromBlock(blockLines);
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
            commenced_date: extractCommencedDateFromBlock(blockLines),
            ds_divisions_count: dsInfo.count,
            ds_divisions_label: dsInfo.label,
            remarks: extractRemarksFromBlock(blockLines, district.name_en),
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
): { hazard: ExtractedAlertItem["hazard"]; hazardDesc: string; nativeLevel: string; reason: string } {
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
    hazardDesc,
    nativeLevel: dsLabel ? `${hazardDesc} (${dsLabel})` : hazardDesc,
    reason: dsLabel
      ? `${hazardDesc} impacts reported across ${dsLabel} in DMC Situation Report.`
      : `${hazardDesc} impacts reported in DMC Situation Report.`,
  };
}

export function buildSitrepReason(params: {
  hazardDesc?: string;
  dsLabel?: string | null;
  commencedDate?: string | null;
  safetyCenters?: number | null;
  safeFamilies?: number | null;
  safePersons?: number | null;
  remarks?: string | null;
  existingReason?: string | null;
}): string {
  const parts: string[] = [];
  const existing = (params.existingReason || "").trim();
  const sincePart = params.commencedDate ? `since ${params.commencedDate}` : null;
  const dsPart = params.dsLabel ? `across ${params.dsLabel}` : null;
  const headerBits = ["Cumulative DMC Situation Report", sincePart, dsPart].filter(Boolean).join(" ");

  if (existing && /cumulative dmc situation report/i.test(existing)) {
    return existing;
  }

  const baseDesc = existing
    ? existing.replace(/\.$/, "")
    : `${params.hazardDesc || "Disaster"} impacts reported`;

  const scopeNote = params.dsLabel
    ? "district-level summary — individual DS divisions not listed by DMC"
    : "district-level impact summary";

  parts.push(`${headerBits} (${scopeNote}): ${baseDesc}.`);

  const sc = params.safetyCenters ?? 0;
  const sf = params.safeFamilies ?? 0;
  const sp = params.safePersons ?? 0;
  if (sc > 0 && (sf > 0 || sp > 0)) {
    const alreadyMentionsSafe =
      existing && new RegExp(`\\b${sf}\\s*famil`, "i").test(existing) && new RegExp(`\\b${sp}\\s*person`, "i").test(existing);
    if (!alreadyMentionsSafe) {
      parts.push(`Safety centers: ${sc} (${sf} families, ${sp} persons).`);
    }
  }

  if (params.remarks) {
    const normExisting = existing.toLowerCase();
    if (!normExisting.includes(params.remarks.toLowerCase().slice(0, 20))) {
      parts.push(`Remarks: ${params.remarks}.`);
    }
  }

  return parts.join(" ");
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
      const reason = buildSitrepReason({
        hazardDesc: inferred.hazardDesc,
        dsLabel: metrics.ds_divisions_label,
        commencedDate: metrics.commenced_date,
        safetyCenters: metrics.safety_centers,
        safeFamilies: metrics.safe_families,
        safePersons: metrics.safe_persons,
        remarks: metrics.remarks,
      });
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
          reason,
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
    const enrichedReason = buildSitrepReason({
      hazardDesc: inferred.hazardDesc,
      dsLabel: metrics.ds_divisions_label,
      commencedDate: metrics.commenced_date,
      safetyCenters: metrics.safety_centers,
      safeFamilies: metrics.safe_families,
      safePersons: metrics.safe_persons,
      remarks: metrics.remarks,
      existingReason: target.item.reason,
    });
    target.item = {
      ...target.item,
      severity: deterministicSeverity,
      native_level: isPlaceholderSitrepNativeLevel(target.item.native_level)
        ? inferred.nativeLevel
        : target.item.native_level,
      reason: enrichedReason,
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
