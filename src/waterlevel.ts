import { extractIssuedFromText, normalizeName, validityPeriodFromText } from "./places.js";
import type { ExtractedAlertItem, ExtractedReport } from "./types.js";

export interface RiverStationPlace {
  stationName: string;
  dsDivision: string;
  district: string;
}

export const RIVER_STATION_PLACES: Record<string, RiverStationPlace> = {
  nagalagamstreet: { stationName: "Nagalagam Street", dsDivision: "Colombo", district: "Colombo" },
  hanwella: { stationName: "Hanwella", dsDivision: "Seethawaka", district: "Colombo" },
  glencourse: { stationName: "Glencourse", dsDivision: "Dehiowita", district: "Kegalle" },
  kithulgala: { stationName: "Kithulgala", dsDivision: "Yatiyantota", district: "Kegalle" },
  kitulgala: { stationName: "Kithulgala", dsDivision: "Yatiyantota", district: "Kegalle" },
  holombuwa: { stationName: "Holombuwa", dsDivision: "Ruwanwella", district: "Kegalle" },
  deraniyagala: { stationName: "Deraniyagala", dsDivision: "Deraniyagala", district: "Kegalle" },
  norwood: { stationName: "Norwood", dsDivision: "Norwood", district: "Nuwara Eliya" },
  putupaula: { stationName: "Putupaula", dsDivision: "Dodangoda", district: "Kalutara" },
  ellagawa: { stationName: "Ellagawa", dsDivision: "Kiriella", district: "Ratnapura" },
  rathnapura: { stationName: "Rathnapura", dsDivision: "Ratnapura", district: "Ratnapura" },
  ratnapura: { stationName: "Rathnapura", dsDivision: "Ratnapura", district: "Ratnapura" },
  magura: { stationName: "Magura", dsDivision: "Bulathsinhala", district: "Kalutara" },
  kalawellawa: { stationName: "Kalawellawa (Millakanda)", dsDivision: "Palindanuwara", district: "Kalutara" },
  millakanda: { stationName: "Kalawellawa (Millakanda)", dsDivision: "Palindanuwara", district: "Kalutara" },
  kalawellawamillakanda: { stationName: "Kalawellawa (Millakanda)", dsDivision: "Palindanuwara", district: "Kalutara" },
  baddegama: { stationName: "Baddegama", dsDivision: "Baddegama", district: "Galle" },
  thawalama: { stationName: "Thawalama", dsDivision: "Thawalama", district: "Galle" },
  thalgahagoda: { stationName: "Thalgahagoda", dsDivision: "Malimbada", district: "Matara" },
  talgahagoda: { stationName: "Thalgahagoda", dsDivision: "Malimbada", district: "Matara" },
  panadugama: { stationName: "Panadugama", dsDivision: "Athuraliya", district: "Matara" },
  pitabeddara: { stationName: "Pitabeddara", dsDivision: "Pitabaddara", district: "Matara" },
  pitabaddara: { stationName: "Pitabaddara", dsDivision: "Pitabaddara", district: "Matara" },
  urawa: { stationName: "Urawa", dsDivision: "Kotapola", district: "Matara" },
  moraketiya: { stationName: "Moraketiya", dsDivision: "Embilipitiya", district: "Ratnapura" },
  thanamalwila: { stationName: "Thanamalwila", dsDivision: "Thanamalwila", district: "Monaragala" },
  tanamalwila: { stationName: "Thanamalwila", dsDivision: "Thanamalwila", district: "Monaragala" },
  wellawaya: { stationName: "Wellawaya", dsDivision: "Wellawaya", district: "Monaragala" },
  kudaoya: { stationName: "Kuda Oya", dsDivision: "Thanamalwila", district: "Monaragala" },
  katharagama: { stationName: "Katharagama", dsDivision: "Katharagama", district: "Monaragala" },
  kataragama: { stationName: "Katharagama", dsDivision: "Katharagama", district: "Monaragala" },
  nakkala: { stationName: "Nakkala", dsDivision: "Monaragala", district: "Monaragala" },
  siyambalanduwa: { stationName: "Siyambalanduwa", dsDivision: "Siyambalanduwa", district: "Monaragala" },
  padiyathalawa: { stationName: "Padiyathalawa", dsDivision: "Padiyathalawa", district: "Ampara" },
  manampitiya: { stationName: "Manampitiya", dsDivision: "Thamankaduwa", district: "Polonnaruwa" },
  weraganthota: { stationName: "Weraganthota", dsDivision: "Mahiyanganaya", district: "Badulla" },
  weragantota: { stationName: "Weraganthota", dsDivision: "Mahiyanganaya", district: "Badulla" },
  peradeniya: { stationName: "Peradeniya", dsDivision: "Gangawata Korale", district: "Kandy" },
  nawalapitiya: { stationName: "Nawalapitiya", dsDivision: "Pasbagekorale", district: "Kandy" },
  thaldena: { stationName: "Thaldena", dsDivision: "Kandeketiya", district: "Badulla" },
  horowpothana: { stationName: "Horowpothana", dsDivision: "Horowpathana", district: "Anuradhapura" },
  horowpathana: { stationName: "Horowpothana", dsDivision: "Horowpathana", district: "Anuradhapura" },
  yakawewa: { stationName: "Yaka Wewa", dsDivision: "Karuwalagaswewa", district: "Puttalam" },
  thanthirimale: { stationName: "Thanthirimale", dsDivision: "Mahawilachchiya", district: "Anuradhapura" },
  galgamuwa: { stationName: "Galgamuwa", dsDivision: "Galgamuwa", district: "Kurunegala" },
  moragaswewa: { stationName: "Moragaswewa", dsDivision: "Rasnayakapura", district: "Kurunegala" },
  badalgama: { stationName: "Badalgama", dsDivision: "Katana", district: "Gampaha" },
  giriulla: { stationName: "Giriulla", dsDivision: "Pannala", district: "Kurunegala" },
  dunamale: { stationName: "Dunamale", dsDivision: "Attanagalla", district: "Gampaha" },
};

export function isWaterLevelReportText(rawText: string): boolean {
  const lower = rawText.toLowerCase();
  return (
    lower.includes("gauging") &&
    lower.includes("alert") &&
    lower.includes("minor") &&
    lower.includes("major")
  );
}

type FloodStatus = "Normal" | "Alert" | "Minor Flood" | "Major Flood";

function parseFloatToken(cell: string): number | null {
  const cleaned = cell.trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(cleaned)) return null;
  const val = Number(cleaned);
  return Number.isFinite(val) ? val : null;
}

function dedupeRiverLabel(label: string): string {
  const words = label.trim().split(/\s+/);
  if (words.length >= 2 && words.length % 2 === 0) {
    const half = words.length / 2;
    const left = words.slice(0, half).join(" ");
    const right = words.slice(half).join(" ");
    if (left.toLowerCase() === right.toLowerCase()) {
      return left;
    }
  }
  return label.trim();
}

function resolveStationFromCells(leftCells: string[]): { station: RiverStationPlace; riverName: string } | null {
  const cleaned = leftCells
    .map((c) => c.trim())
    .filter((c) => c && !/^\(RB\s*\d+\)$/i.test(c));

  for (let i = cleaned.length - 1; i >= 0; i--) {
    const token = cleaned[i];
    const norm = normalizeName(token);
    if (norm && RIVER_STATION_PLACES[norm]) {
      const riverTokens = cleaned
        .filter((_, idx) => idx !== i)
        .filter(
          (t) =>
            !/^(?:river basin|tributory\/river)$/i.test(t) &&
            !/^\([^)]*\)$/.test(t) &&
            !/^-?\d+(?:\.\d+)?$/.test(t)
        );
      const rawRiver = riverTokens[riverTokens.length - 1] || RIVER_STATION_PLACES[norm].stationName;
      return { station: RIVER_STATION_PLACES[norm], riverName: dedupeRiverLabel(rawRiver) };
    }
    // Try last word(s) when River Basin + Tributory + Station collapsed into one cell
    const words = token.split(/\s+/);
    for (let w = 1; w <= Math.min(2, words.length); w++) {
      const tail = words.slice(-w).join(" ");
      const tailNorm = normalizeName(tail);
      if (tailNorm && RIVER_STATION_PLACES[tailNorm]) {
        const riverPart = words.slice(0, words.length - w).join(" ").trim();
        return {
          station: RIVER_STATION_PLACES[tailNorm],
          riverName: dedupeRiverLabel(riverPart || cleaned[0] || RIVER_STATION_PLACES[tailNorm].stationName),
        };
      }
    }
  }
  return null;
}

function classifyStatus(
  rawRemarks: string,
  currentLevel: number | null,
  alertLvl: number,
  minorLvl: number,
  majorLvl: number
): FloodStatus {
  const lower = rawRemarks.toLowerCase();
  if (lower.includes("major flood") || lower.includes("major")) return "Major Flood";
  if (lower.includes("minor flood") || lower.includes("minor")) return "Minor Flood";
  if (lower.includes("alert")) return "Alert";
  if (lower.includes("normal")) return "Normal";

  if (currentLevel !== null) {
    if (currentLevel >= majorLvl) return "Major Flood";
    if (currentLevel >= minorLvl) return "Minor Flood";
    if (currentLevel >= alertLvl) return "Alert";
  }
  return "Normal";
}

function formatSnippet(cells: string[]): string {
  const parts = cells.map((c) => c.trim()).filter(Boolean);
  return parts.join(" | ");
}

function isStationDataRow(cells: string[]): boolean {
  const uIdx = cells.findIndex((c) => c === "m" || c === "ft");
  if (uIdx < 0) return false;
  const right = cells.slice(uIdx + 1).filter((c) => c !== "");
  let numCount = 0;
  for (const tok of right) {
    if (parseFloatToken(tok) === null) break;
    numCount += 1;
    if (numCount >= 3) return true;
  }
  return false;
}

function getHydrologyNeighborTokens(rawLine: string): string[] {
  if (!rawLine.includes("|")) return [];
  const cells = rawLine.split("|").map((c) => c.trim());
  if (isStationDataRow(cells)) return [];
  const nonEmpty = cells.filter(Boolean);
  if (!nonEmpty.length) return [];
  const joined = nonEmpty.join(" ");
  if (
    /\b(?:gauging\s+station|alert\s+level|minor\s+flood|major\s+flood|water\s+level|remarks|rainfall|date\s*:|time\s*:|river\s+basin|tributory)\b/i.test(
      joined
    )
  ) {
    return [];
  }
  return nonEmpty.filter((tok) => parseFloatToken(tok) === null);
}

export function parseWaterLevelReport(rawText: string): ExtractedReport | null {
  if (!isWaterLevelReportText(rawText)) return null;

  const tableSection = rawText.includes("[STRUCTURED TABLES]")
    ? rawText.split("[STRUCTURED TABLES]").slice(1).join("\n")
    : rawText;

  const lines = tableSection.split("\n");
  let parsedStations = 0;
  const alerts: ExtractedAlertItem[] = [];
  const highlights: string[] = [];
  const seenStationDs = new Set<string>();

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const rawLine = lines[lineIdx];
    if (!rawLine.includes("|")) continue;
    const cells = rawLine.split("|").map((c) => c.trim());
    const unitIdx = cells.findIndex((c) => c === "m" || c === "ft");
    if (unitIdx < 0) continue;

    const rightCells = cells.slice(unitIdx + 1).filter((c) => c !== "");

    // First 3 cells after unit are Alert, Minor Flood, Major Flood levels
    const thresholds: number[] = [];
    let cursor = 0;
    while (cursor < rightCells.length && thresholds.length < 3) {
      const val = parseFloatToken(rightCells[cursor]);
      if (val === null) break;
      thresholds.push(val);
      cursor += 1;
    }
    if (thresholds.length < 3) continue;

    const directLeft = cells.slice(0, unitIdx);
    let resolved = directLeft.length > 0 ? resolveStationFromCells(directLeft) : null;
    let snippetCells = cells;

    if (!resolved) {
      const prevTokens = lineIdx > 0 ? getHydrologyNeighborTokens(lines[lineIdx - 1]) : [];
      const nextTokens = lineIdx + 1 < lines.length ? getHydrologyNeighborTokens(lines[lineIdx + 1]) : [];
      const neighborTokens = [...prevTokens, ...nextTokens];
      if (neighborTokens.length > 0) {
        resolved =
          resolveStationFromCells([...prevTokens, ...directLeft, ...nextTokens]) ||
          resolveStationFromCells([...directLeft, neighborTokens.join(" ")]);
        if (resolved) {
          snippetCells = [...prevTokens, ...cells, ...nextTokens];
        }
      }
    }

    if (!resolved) {
      console.warn(`[waterlevel] Unmatched gauging station row: ${rawLine.trim()}`);
      continue;
    }

    parsedStations += 1;
    const [alertLvl, minorLvl, majorLvl] = thresholds;
    const unit = cells[unitIdx];

    // Next up to 2 readings: level at T-1 and current level (each can be numeric or "-")
    const readings: Array<number | null> = [];
    while (cursor < rightCells.length && readings.length < 2) {
      const tok = rightCells[cursor];
      if (tok === "-") {
        readings.push(null);
        cursor += 1;
      } else {
        const val = parseFloatToken(tok);
        if (val === null) break;
        readings.push(val);
        cursor += 1;
      }
    }

    const currentLevel = readings[1] ?? readings[0] ?? null;
    if (currentLevel === null) continue;

    const remaining = rightCells.slice(cursor);
    let rainfallMm: number | null = null;
    if (remaining.length > 0) {
      const maybeRf = parseFloatToken(remaining[remaining.length - 1]);
      if (maybeRf !== null) {
        rainfallMm = maybeRf;
        remaining.pop();
      }
    }

    const remarksAndTrend = remaining.join(" ").trim();
    const status = classifyStatus(remarksAndTrend, currentLevel, alertLvl, minorLvl, majorLvl);
    if (status === "Normal") continue;

    const trendMatch = remarksAndTrend.match(/\b(Rising|Falling|Steady)\b/i);
    const trend = trendMatch ? trendMatch[1] : null;

    const waterLevelMeters =
      unit === "ft" ? Math.round(currentLevel * 0.3048 * 100) / 100 : Math.round(currentLevel * 100) / 100;
    const relevantThreshold =
      status === "Major Flood" ? majorLvl : status === "Minor Flood" ? minorLvl : alertLvl;

    const dedupeKey = `${resolved.station.dsDivision}::${resolved.station.stationName}`;
    if (seenStationDs.has(dedupeKey)) continue;
    seenStationDs.add(dedupeKey);

    const readingText =
      unit === "ft" ? `${currentLevel.toFixed(2)} ft (${waterLevelMeters.toFixed(2)} m)` : `${waterLevelMeters.toFixed(2)} m`;
    const trendSuffix = trend ? `, ${trend}` : "";
    const reason = `${resolved.station.stationName} gauging station (${resolved.riverName}) reached ${status} level at ${readingText}${trendSuffix} (threshold ${relevantThreshold.toFixed(2)} ${unit}).`;

    alerts.push({
      location_name: resolved.station.dsDivision,
      parent_district: resolved.station.district,
      admin_level: "ds_division",
      hazard: "flood",
      severity: status === "Alert" ? "low" : "high",
      native_level: status,
      reason,
      source_snippet: formatSnippet(snippetCells),
      affected_families: null,
      affected_persons: null,
      deaths: null,
      injured: null,
      missing: null,
      houses_fully_damaged: null,
      houses_partially_damaged: null,
      safety_centers: null,
      rainfall_mm: rainfallMm,
      water_level_m: waterLevelMeters,
    });
    highlights.push(`${resolved.station.stationName} (${resolved.riverName}: ${status}, ${readingText})`);
  }

  if (parsedStations < 5) {
    return null;
  }

  const issuedAt = extractIssuedFromText(rawText) || new Date().toISOString().slice(0, 19).replace("T", " ");
  const normalCount = Math.max(0, parsedStations - alerts.length);
  const headline_summary =
    alerts.length > 0
      ? `Hydrology water level report: ${alerts.length} station(s) above threshold — ${highlights.join("; ")}; ${normalCount} other monitored stations normal.`
      : `Hydrology water level report: all ${parsedStations} monitored river gauging stations are within normal levels.`;

  return {
    issued_at: issuedAt,
    expires_at: null,
    bulletin_type: "water_level_report",
    headline_summary,
    headline_summary_si: null,
    headline_summary_ta: null,
    alerts,
  };
}

export function parseNoTsunamiBulletin(rawText: string): ExtractedReport | null {
  const lower = rawText.toLowerCase();
  const hasNoThreat =
    lower.includes("no tsunami threat") ||
    (lower.includes("color : white") && lower.includes("declared safe"));
  if (!hasNoThreat || /\btsunami\s+warning\b/i.test(rawText)) {
    return null;
  }

  const issuedAt = extractIssuedFromText(rawText) || new Date().toISOString().slice(0, 19).replace("T", " ");
  const magMatch = rawText.match(/Magnitude\s*\|\s*(?:\|\s*)*([0-9]+(?:\.[0-9]+)?)/i) ||
    rawText.match(/Magnitude\s*[:-]?\s*([0-9]+(?:\.[0-9]+)?)/i);
  const magSuffix = magMatch ? ` (Magnitude ${magMatch[1]} earthquake)` : "";

  return {
    issued_at: issuedAt,
    expires_at: null,
    bulletin_type: "tsunami_advisory",
    headline_summary: `No tsunami threat to Sri Lanka at present${magSuffix}; coastal areas declared safe.`,
    headline_summary_si: null,
    headline_summary_ta: null,
    alerts: [],
  };
}

export function parseFloodWithdrawalBulletin(rawText: string, sourceUrl = ""): ExtractedReport | null {
  const haystack = `${sourceUrl} ${rawText}`.toLowerCase();
  const hasWithdrawPhrase =
    haystack.includes("withdraw") || rawText.includes("ගංවතුර අනතුරු ඇඟවීම් ඉවත් කිරීම");
  const isActiveColorWarning = /colour\s*[–\-:]+\s*(?:red|amber)/i.test(rawText);
  if (!hasWithdrawPhrase || isActiveColorWarning) {
    return null;
  }
  const issuedAt = extractIssuedFromText(rawText) || new Date().toISOString().slice(0, 19).replace("T", " ");
  return {
    issued_at: issuedAt,
    expires_at: null,
    bulletin_type: "river_flood_withdrawal",
    headline_summary: "Irrigation Department flood warning withdrawn as river water levels returned to normal.",
    headline_summary_si: null,
    headline_summary_ta: null,
    alerts: [],
  };
}

const SUBBASIN_PLACES: Array<{
  pattern: RegExp;
  location_name: string;
  parent_district: string;
  admin_level: "district" | "ds_division";
  label: string;
}> = [
  {
    pattern: /\bkuda\s*ganga\b/i,
    location_name: "Palindanuwara",
    parent_district: "Kalutara",
    admin_level: "ds_division",
    label: "Kuda Ganga Sub Basin of Kalu River",
  },
];

export function parseSubBasinFloodNotice(rawText: string): ExtractedReport | null {
  if (!/flood\s+warning\s+message/i.test(rawText)) return null;
  // When the bulletin explicitly names DS divisions (e.g. Bulathsinhala, Madurawala, Palindanuwara),
  // let the Irrigation Flood LLM extractor capture all listed DS divisions instead of collapsing to one.
  if (/(?:Divisional|District)\s+Secretariat\s+Divisions?/i.test(rawText)) {
    return null;
  }
  const colourMatch = rawText.match(/Colour\s*[–\-:]+\s*(Red|Amber|Minor|Major)/i);
  const severity = colourMatch && /red|major/i.test(colourMatch[1]) ? "high" : "low";
  const nativeLevel = colourMatch ? `Colour – ${colourMatch[1]}` : "Flood Warning";

  const matchedBasin = SUBBASIN_PLACES.find((b) => b.pattern.test(rawText));
  if (!matchedBasin) return null;

  const issuedAt = extractIssuedFromText(rawText) || new Date().toISOString().slice(0, 19).replace("T", " ");
  const [, expiresAt] = validityPeriodFromText(rawText);
  const snippet = rawText.includes(matchedBasin.label) ? matchedBasin.label : "Flood Warning Message";

  return {
    issued_at: issuedAt,
    expires_at: expiresAt,
    bulletin_type: "river_flood_warning",
    headline_summary: `Irrigation Department ${nativeLevel} flood warning for ${matchedBasin.label}.`,
    headline_summary_si: null,
    headline_summary_ta: null,
    alerts: [
      {
        location_name: matchedBasin.location_name,
        parent_district: matchedBasin.parent_district,
        admin_level: matchedBasin.admin_level,
        hazard: "flood",
        severity,
        native_level: nativeLevel,
        reason: `Flood warning issued/extended for ${matchedBasin.label}. Residents and motorists advised to exercise caution.`,
        source_snippet: snippet,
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
  };
}
