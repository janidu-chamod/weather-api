import {
  CANONICAL_DISTRICTS,
  detectEarthquakeBulletin,
  distanceToGeometry,
  expandRiverBasinTargets,
  extractIssuedFromText,
  normalizeName,
  parseReportTimestamp,
  pointInGeometry,
  resolvePlacesByName,
  toUtcTimestamp,
  validityPeriodFromText,
} from "./places.js";
import type { ExtractedAlertItem, ExtractedReport, PlaceRecord } from "./types.js";

const RIVER_BASIN_CANONICAL_NAMES: Record<string, string> = {
  kelaniganga: "Kelani Ganga",
  kudaganga: "Kuda Ganga",
  kaluganga: "Kalu Ganga",
  ginganga: "Gin Ganga",
  nilwalaganga: "Nilwala Ganga",
  walaweganga: "Walawe Ganga",
  mahaweliganga: "Mahaweli Ganga",
  attanagaluoya: "Attanagalu Oya",
  mahaoya: "Maha Oya",
  deduruoya: "Deduru Oya",
  kalaoya: "Kala Oya",
  malwathuoya: "Malwathu Oya",
  yanoya: "Yan Oya",
  maoya: "Ma Oya",
  mioya: "Mi Oya",
  maduruoya: "Maduru Oya",
  galoya: "Gal Oya",
  mundeniaru: "Mundeni Aru",
  kirindioya: "Kirindi Oya",
  menikganga: "Menik Ganga",
  kumbukkanoya: "Kumbukkan Oya",
  hedaoya: "Heda Oya",
  bentharaganga: "Benthara Ganga",
  modaragamaru: "Modaragam Aru",
  kanagarayanaru: "Kanagarayan Aru",
  thiruppumoddaiaru: "Thiruppu Moddai Aru",
  navakiriaru: "Navakiri Aru",
  urubokuoya: "Uruboku Oya",
  bolgoda: "Bolgoda",
};

function resolveRiverBasinFromCells(
  leftCells: string[]
): { basinName: string; stationLabel: string } | null {
  const cleaned = leftCells
    .map((c) => c.trim())
    .filter((c) => c && !/^\(RB\s*\d+\)$/i.test(c) && !/^-?\d+(?:\.\d+)?$/.test(c));
  if (!cleaned.length) return null;

  let matchedNorm: string | null = null;
  let basinCellIdx = -1;
  const joinedTargets = expandRiverBasinTargets(cleaned.join(" "));
  if (joinedTargets?.length && RIVER_BASIN_CANONICAL_NAMES[joinedTargets[0]]) {
    matchedNorm = joinedTargets[0];
    basinCellIdx = cleaned.findIndex((c) => expandRiverBasinTargets(c)?.includes(matchedNorm!));
  }
  if (!matchedNorm) {
    for (let i = 0; i < cleaned.length; i++) {
      const targets = expandRiverBasinTargets(cleaned[i]);
      if (targets?.length && RIVER_BASIN_CANONICAL_NAMES[targets[0]]) {
        matchedNorm = targets[0];
        basinCellIdx = i;
        break;
      }
    }
  }
  if (!matchedNorm) return null;

  const nonBasinCells = cleaned
    .filter((_, idx) => idx !== basinCellIdx)
    .filter((c) => !/^(?:river basin|tributory\/river)$/i.test(c) && !/^\([^)]*\)$/.test(c));
  const stationLabel = dedupeRiverLabel(
    nonBasinCells[nonBasinCells.length - 1] || RIVER_BASIN_CANONICAL_NAMES[matchedNorm]
  );
  return {
    basinName: RIVER_BASIN_CANONICAL_NAMES[matchedNorm],
    stationLabel,
  };
}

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

function parseUnitToken(cell: string): "m" | "ft" | null {
  const cleaned = cell.trim().toLowerCase();
  if (cleaned === "m" || cleaned === "m." || cleaned === "m msl") return "m";
  if (cleaned === "ft" || cleaned === "ft." || cleaned === "ft msl") return "ft";
  return null;
}

function isMissingReadingToken(tok: string): boolean {
  return /^(?:-|–|—|--|nr|n\/a|na)$/i.test(tok.trim());
}

function dedupeRiverLabel(label: string): string {
  const trimmed = label.trim();
  if (!trimmed) return "";
  // Collapse glued duplicate labels produced by PDF merged cells (e.g. "Kelani GangaKelani Ganga", "Yan OyaYan Oya")
  if (trimmed.length >= 6 && trimmed.length % 2 === 0) {
    const mid = trimmed.length / 2;
    const leftHalf = trimmed.slice(0, mid);
    const rightHalf = trimmed.slice(mid);
    if (leftHalf.toLowerCase() === rightHalf.toLowerCase()) {
      return leftHalf.trim();
    }
  }
  const words = trimmed.split(/\s+/);
  if (words.length >= 2 && words.length % 2 === 0) {
    const half = words.length / 2;
    const left = words.slice(0, half).join(" ");
    const right = words.slice(half).join(" ");
    if (left.toLowerCase() === right.toLowerCase()) {
      return left;
    }
  }
  return trimmed;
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

function isReadingOrMissingToken(tok: string): boolean {
  return parseFloatToken(tok) !== null || isMissingReadingToken(tok);
}

function isStationDataRow(cells: string[]): boolean {
  const uIdx = cells.findIndex((c) => parseUnitToken(c) !== null);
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

const PLAIN_STATION_ROW_RE =
  /^(.*?)\s+(m(?:\s+msl)?|ft(?:\s+msl)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(.+)$/i;

function isHydrologyHeaderText(joined: string): boolean {
  return /\b(?:gauging\s+station|alert\s+level|minor\s+flood|major\s+flood|water\s+level|remarks|rainfall|date\s*:|time\s*:|river\s+basin|tributory|prepared\s+by|checked\s+by|director\s*\()\b/i.test(
    joined
  );
}

function getHydrologyNeighborTokens(rawLine: string): string[] {
  if (!rawLine.includes("|")) return [];
  const cells = rawLine.split("|").map((c) => c.trim());
  if (isStationDataRow(cells)) return [];
  const nonEmpty = cells.filter(Boolean);
  if (!nonEmpty.length) return [];
  const joined = nonEmpty.join(" ");
  if (isHydrologyHeaderText(joined)) {
    return [];
  }
  return nonEmpty.filter((tok) => parseFloatToken(tok) === null);
}

function getPlainNeighborTokens(rawLine: string): string[] {
  const trimmed = rawLine.trim();
  if (!trimmed || trimmed.includes("|") || PLAIN_STATION_ROW_RE.test(trimmed)) return [];
  if (/^\(RB\s*\d+\)$/i.test(trimmed) || isHydrologyHeaderText(trimmed)) return [];
  if (parseFloatToken(trimmed) !== null) return [];
  return [trimmed];
}

interface ParsedStationMeasurement {
  unit: "m" | "ft";
  alertLvl: number;
  minorLvl: number;
  majorLvl: number;
  currentLevel: number | null;
  rainfallMm: number | null;
  remarksAndTrend: string;
}

function parseStationRightCells(
  unit: "m" | "ft",
  rawRight: string[]
): ParsedStationMeasurement | null {
  // First 3 numeric cells after unit are Alert, Minor Flood, Major Flood levels
  const thresholds: number[] = [];
  let cursor = 0;
  while (cursor < rawRight.length && thresholds.length < 3) {
    const tok = rawRight[cursor];
    if (tok === "") {
      cursor += 1;
      continue;
    }
    const val = parseFloatToken(tok);
    if (val === null) break;
    thresholds.push(val);
    cursor += 1;
  }
  if (thresholds.length < 3) return null;

  const [alertLvl, minorLvl, majorLvl] = thresholds;
  const tail = rawRight.slice(cursor);
  const nonEmpty = tail
    .map((tok, idx) => ({ tok, idx }))
    .filter((entry) => entry.tok !== "");

  // Peel trailing rainfall token from the right when it follows remarks/status,
  // follows 2+ reading tokens, or sits across 2+ blank Remarks/Trend columns.
  let rainfallMm: number | null = null;
  let bodyTokens = nonEmpty.map((entry) => entry.tok);
  if (nonEmpty.length >= 2) {
    const last = nonEmpty[nonEmpty.length - 1];
    const prev = nonEmpty[nonEmpty.length - 2];
    const hasNonReadingBeforeLast = nonEmpty
      .slice(0, -1)
      .some((entry) => !isReadingOrMissingToken(entry.tok));
    const emptyGapBeforeLast = last.idx - prev.idx - 1;
    if (
      isReadingOrMissingToken(last.tok) &&
      (hasNonReadingBeforeLast || nonEmpty.length >= 3 || emptyGapBeforeLast >= 2)
    ) {
      rainfallMm = parseFloatToken(last.tok);
      bodyTokens = nonEmpty.slice(0, -1).map((entry) => entry.tok);
    }
  }

  // Up to 2 hourly readings (T-1 and latest) — skip PDF spacer columns so latest is never shifted out
  const readings: Array<number | null> = [];
  let bodyCursor = 0;
  while (bodyCursor < bodyTokens.length && readings.length < 2) {
    const tok = bodyTokens[bodyCursor];
    if (!isReadingOrMissingToken(tok)) break;
    readings.push(parseFloatToken(tok));
    bodyCursor += 1;
  }

  const currentLevel = readings[1] ?? readings[0] ?? null;
  const remarksAndTrend = bodyTokens.slice(bodyCursor).join(" ").trim();

  return {
    unit,
    alertLvl,
    minorLvl,
    majorLvl,
    currentLevel,
    rainfallMm,
    remarksAndTrend,
  };
}

function parsePlainStationRow(
  rawLine: string
): { directLeft: string[]; measurement: ParsedStationMeasurement; rawSnippet: string } | null {
  const trimmed = rawLine.trim();
  if (!trimmed || trimmed.includes("|")) return null;
  const match = trimmed.match(PLAIN_STATION_ROW_RE);
  if (!match) return null;

  const [, leftRaw, unitRaw, alertStr, minorStr, majorStr, tailRaw] = match;
  const unit = parseUnitToken(unitRaw);
  if (!unit) return null;

  const tailTokens = tailRaw.trim().split(/\s+/).filter(Boolean);
  // Normalize multi-word status labels so token counts stay consistent
  const rawRight = [alertStr, minorStr, majorStr, ...tailTokens];
  const measurement = parseStationRightCells(unit, rawRight);
  if (!measurement) return null;

  return {
    directLeft: leftRaw.trim() ? [leftRaw.trim()] : [],
    measurement,
    rawSnippet: trimmed,
  };
}

interface ExtractedStationCandidate {
  directLeft: string[];
  getNeighbors: () => { prev: string[]; next: string[] };
  measurement: ParsedStationMeasurement;
  snippetCells: string[];
  rawLine: string;
}

function collectStructuredTableCandidates(tableSection: string): ExtractedStationCandidate[] {
  const lines = tableSection.split("\n");
  const candidates: ExtractedStationCandidate[] = [];

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const rawLine = lines[lineIdx];
    if (!rawLine.includes("|")) continue;
    const cells = rawLine.split("|").map((c) => c.trim());
    const unitIdx = cells.findIndex((c) => parseUnitToken(c) !== null);
    if (unitIdx < 0) continue;
    const unit = parseUnitToken(cells[unitIdx])!;
    const measurement = parseStationRightCells(unit, cells.slice(unitIdx + 1));
    if (!measurement) continue;

    let cachedNeighbors: { prev: string[]; next: string[] } | null = null;
    candidates.push({
      directLeft: cells.slice(0, unitIdx),
      getNeighbors: () => {
        if (!cachedNeighbors) {
          cachedNeighbors = {
            prev: lineIdx > 0 ? getHydrologyNeighborTokens(lines[lineIdx - 1]) : [],
            next: lineIdx + 1 < lines.length ? getHydrologyNeighborTokens(lines[lineIdx + 1]) : [],
          };
        }
        return cachedNeighbors;
      },
      measurement,
      snippetCells: cells,
      rawLine,
    });
  }

  return candidates;
}

function collectPlainTextCandidates(plainSection: string): ExtractedStationCandidate[] {
  const lines = plainSection.split("\n");
  const candidates: ExtractedStationCandidate[] = [];

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const rawLine = lines[lineIdx];
    const parsed = parsePlainStationRow(rawLine);
    if (!parsed) continue;

    let cachedNeighbors: { prev: string[]; next: string[] } | null = null;
    candidates.push({
      directLeft: parsed.directLeft,
      getNeighbors: () => {
        if (!cachedNeighbors) {
          cachedNeighbors = {
            prev: lineIdx > 0 ? getPlainNeighborTokens(lines[lineIdx - 1]) : [],
            next: lineIdx + 1 < lines.length ? getPlainNeighborTokens(lines[lineIdx + 1]) : [],
          };
        }
        return cachedNeighbors;
      },
      measurement: parsed.measurement,
      snippetCells: [parsed.rawSnippet],
      rawLine,
    });
  }

  return candidates;
}

export function parseWaterLevelReport(rawText: string): ExtractedReport | null {
  if (!isWaterLevelReportText(rawText)) return null;

  const hasStructuredTables = rawText.includes("[STRUCTURED TABLES]");
  const tableSection = hasStructuredTables
    ? rawText.split("[STRUCTURED TABLES]").slice(1).join("\n")
    : "";
  const plainSection = hasStructuredTables
    ? rawText.split("[STRUCTURED TABLES]")[0]
    : rawText;

  // Parse [STRUCTURED TABLES] first, then merge any stations dropped by PDF table extraction from plain text
  const candidates: ExtractedStationCandidate[] = [
    ...(hasStructuredTables ? collectStructuredTableCandidates(tableSection) : []),
    ...collectPlainTextCandidates(plainSection),
  ];

  let parsedStations = 0;
  const alerts: ExtractedAlertItem[] = [];
  const highlights: string[] = [];
  const seenAllStations = new Set<string>();

  for (const candidate of candidates) {
    const { directLeft, getNeighbors, measurement, rawLine } = candidate;
    const { unit, alertLvl, minorLvl, majorLvl, currentLevel, rainfallMm, remarksAndTrend } = measurement;
    const status = classifyStatus(remarksAndTrend, currentLevel, alertLvl, minorLvl, majorLvl);
    const severity: "high" | "low" = status === "Major Flood" ? "high" : "low";

    let resolved = directLeft.length > 0 ? resolveStationFromCells(directLeft) : null;
    let snippetCells = candidate.snippetCells;

    if (!resolved) {
      const { prev: prevTokens, next: nextTokens } = getNeighbors();
      const neighborTokens = [...prevTokens, ...nextTokens];
      if (neighborTokens.length > 0) {
        resolved =
          resolveStationFromCells([...prevTokens, ...directLeft, ...nextTokens]) ||
          resolveStationFromCells([...directLeft, neighborTokens.join(" ")]);
        if (resolved) {
          snippetCells = [...prevTokens, ...candidate.snippetCells, ...nextTokens];
        }
      }
    }

    let riverFallback: { basinName: string; stationLabel: string } | null = null;
    if (!resolved) {
      riverFallback = resolveRiverBasinFromCells(directLeft);
      if (!riverFallback) {
        const { prev: prevTokens, next: nextTokens } = getNeighbors();
        const neighborTokens = [...prevTokens, ...nextTokens];
        if (neighborTokens.length > 0) {
          riverFallback = resolveRiverBasinFromCells([...prevTokens, ...directLeft, ...nextTokens]);
          if (riverFallback) {
            snippetCells = [...prevTokens, ...candidate.snippetCells, ...nextTokens];
          }
        }
      }
    }

    if (!resolved && !riverFallback) {
      if (status === "Normal") {
        console.warn(`[waterlevel] Unmatched Normal gauging station row: ${rawLine.trim()}`);
        continue;
      }
      // Never silently drop an unmatched station that is at Alert / Minor Flood / Major Flood:
      // emit it with its raw label so ingestReport records it in audit_rejected (and triggers
      // the quality guard if no matched alerts exist) instead of falsely reporting all stations normal.
      const { prev: prevTokens, next: nextTokens } = getNeighbors();
      const candidateLabels = [...prevTokens, ...directLeft, ...nextTokens]
        .map((c) => c.trim())
        .filter((c) => c && !/^\(RB\s*\d+\)$/i.test(c) && !/^-?\d+(?:\.\d+)?$/.test(c));
      const rawStationLabel = candidateLabels[candidateLabels.length - 1] || "Unknown Gauging Station";
      const unmappedKey = `unmapped::${normalizeName(rawStationLabel) || rawStationLabel.toLowerCase()}`;
      if (seenAllStations.has(unmappedKey)) continue;
      seenAllStations.add(unmappedKey);

      const unmatchedSnippetCells =
        directLeft.some((c) => c.trim()) ? candidate.snippetCells : [...prevTokens, ...candidate.snippetCells, ...nextTokens];
      const waterLevelMeters =
        currentLevel === null
          ? null
          : unit === "ft"
            ? Math.round(currentLevel * 0.3048 * 100) / 100
            : Math.round(currentLevel * 100) / 100;
      const relevantThreshold =
        status === "Major Flood" ? majorLvl : status === "Minor Flood" ? minorLvl : alertLvl;
      const readingText =
        currentLevel === null
          ? "level unavailable"
          : unit === "ft"
            ? `${currentLevel.toFixed(2)} ft (${waterLevelMeters!.toFixed(2)} m)`
            : `${waterLevelMeters!.toFixed(2)} m`;
      const trendMatch = remarksAndTrend.match(/\b(Rising|Falling|Steady)\b/i);
      const trendSuffix = trendMatch ? `, ${trendMatch[1]}` : "";
      console.warn(`[waterlevel] Unmatched non-Normal (${status}) gauging station row: ${rawLine.trim()}`);
      parsedStations += 1;
      alerts.push({
        location_name: rawStationLabel,
        parent_district: null,
        admin_level: "ds_division",
        hazard: "flood",
        severity,
        native_level: status,
        reason: `Unmapped gauging station '${rawStationLabel}' reached ${status} level at ${readingText}${trendSuffix} (threshold ${relevantThreshold.toFixed(2)} ${unit}).`,
        source_snippet: formatSnippet(unmatchedSnippetCells),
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
      highlights.push(`${rawStationLabel} (unmapped: ${status}, ${readingText})`);
      continue;
    }

    const dedupeKey = resolved
      ? `${resolved.station.dsDivision}::${resolved.station.stationName}`
      : `basin::${riverFallback!.basinName}::${riverFallback!.stationLabel}`;
    if (seenAllStations.has(dedupeKey)) continue;
    seenAllStations.add(dedupeKey);

    parsedStations += 1;
    if (currentLevel === null) continue;
    if (status === "Normal") continue;

    const trendMatch = remarksAndTrend.match(/\b(Rising|Falling|Steady)\b/i);
    const trend = trendMatch ? trendMatch[1] : null;

    const waterLevelMeters =
      unit === "ft" ? Math.round(currentLevel * 0.3048 * 100) / 100 : Math.round(currentLevel * 100) / 100;
    const relevantThreshold =
      status === "Major Flood" ? majorLvl : status === "Minor Flood" ? minorLvl : alertLvl;

    const readingText =
      unit === "ft" ? `${currentLevel.toFixed(2)} ft (${waterLevelMeters.toFixed(2)} m)` : `${waterLevelMeters.toFixed(2)} m`;
    const trendSuffix = trend ? `, ${trend}` : "";

    if (resolved) {
      const reason = `${resolved.station.stationName} gauging station (${resolved.riverName}) reached ${status} level at ${readingText}${trendSuffix} (threshold ${relevantThreshold.toFixed(2)} ${unit}).`;
      alerts.push({
        location_name: resolved.station.dsDivision,
        parent_district: resolved.station.district,
        admin_level: "ds_division",
        hazard: "flood",
        severity,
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
    } else if (riverFallback) {
      const stationDisplay =
        riverFallback.stationLabel !== riverFallback.basinName
          ? `${riverFallback.stationLabel} gauging station (${riverFallback.basinName})`
          : `${riverFallback.basinName} gauging station`;
      const reason = `${stationDisplay} reached ${status} level at ${readingText}${trendSuffix} (threshold ${relevantThreshold.toFixed(2)} ${unit}).`;
      alerts.push({
        location_name: riverFallback.basinName,
        parent_district: null,
        admin_level: "river_basin",
        hazard: "flood",
        severity,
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
      highlights.push(`${riverFallback.stationLabel} (${riverFallback.basinName}: ${status}, ${readingText})`);
    }
  }

  if (parsedStations < 5) {
    return null;
  }

  const issuedAt = extractIssuedFromText(rawText);
  if (!issuedAt) {
    return null;
  }
  const normalCount = Math.max(0, parsedStations - alerts.length);
  const headline_summary =
    alerts.length > 0
      ? `Hydrology water level report: ${alerts.length} station(s) above threshold — ${highlights.join("; ")}; ${normalCount} other monitored stations normal.`
      : `Hydrology water level report: all ${parsedStations} monitored river gauging stations are within normal levels.`;
  const headline_summary_si =
    alerts.length > 0
      ? `වාරිමාර්ග ජල මට්ටම් වාර්තාව: ගංගා මිනුම් මධ්‍යස්ථාන ${alerts.length}ක් අනතුරු ඇඟවීමේ මට්ටමට ඉහළින් පවතී; අනෙකුත් මධ්‍යස්ථාන ${normalCount} සාමාන්‍ය මට්ටමේ පවතී.`
      : `වාරිමාර්ග ජල මට්ටම් වාර්තාව: නිරීක්ෂණය කරන ලද ගංගා මිනුම් මධ්‍යස්ථාන ${parsedStations}ම සාමාන්‍ය මට්ටමේ පවතී.`;
  const headline_summary_ta =
    alerts.length > 0
      ? `நீர்ப்பாசன நீர்மட்ட அறிக்கை: ${alerts.length} ஆற்று அளவீட்டு நிலையங்கள் எச்சரிக்கை மட்டத்திற்கு மேல் உள்ளன; ஏனைய ${normalCount} நிலையங்கள் சாதாரண நிலையில் உள்ளன.`
      : `நீர்ப்பாசன நீர்மட்ட அறிக்கை: கண்காணிக்கப்படும் அனைத்து ${parsedStations} ஆற்று அளவீட்டு நிலையங்களும் சாதாரண நிலையில் உள்ளன.`;

  return {
    issued_at: issuedAt,
    expires_at: null,
    bulletin_type: "water_level_report",
    report_category: alerts.length > 0 ? "early_warning" : "routine_forecast",
    headline_summary,
    headline_summary_si,
    headline_summary_ta,
    alerts,
  };
}

export function parseNoTsunamiBulletin(rawText: string): ExtractedReport | null {
  const lower = rawText.toLowerCase();
  const hasNoThreat =
    lower.includes("no tsunami threat") ||
    (/colou?r\s*[:–—\-]+\s*white/i.test(rawText) && lower.includes("declared safe"));
  if (
    !hasNoThreat ||
    /\btsunami\s+(?:warning|watch)\b/i.test(rawText) ||
    /colou?r\s*[:–—\-]+\s*(?:red|amber)/i.test(rawText)
  ) {
    return null;
  }

  const issuedAt = extractIssuedFromText(rawText);
  if (!issuedAt) {
    return null;
  }
  const magMatch = rawText.match(/Magnitude\s*\|\s*(?:\|\s*)*([0-9]+(?:\.[0-9]+)?)/i) ||
    rawText.match(/Magnitude\s*[:-]?\s*([0-9]+(?:\.[0-9]+)?)/i);
  const magSuffix = magMatch ? ` (Magnitude ${magMatch[1]} earthquake)` : "";
  const magSuffixSi = magMatch ? ` (රික්ටර් මාපක ${magMatch[1]} භූමිකම්පාව)` : "";
  const magSuffixTa = magMatch ? ` (ரிக்டர் அளவு ${magMatch[1]} நிலநடுக்கம்)` : "";

  return {
    issued_at: issuedAt,
    expires_at: null,
    bulletin_type: "tsunami_advisory",
    report_category: "routine_forecast",
    headline_summary: `No tsunami threat to Sri Lanka at present${magSuffix}; coastal areas declared safe.`,
    headline_summary_si: `දැනට ශ්‍රී ලංකාවට සුනාමි අවදානමක් නොමැත${magSuffixSi}; වෙරළබඩ ප්‍රදේශ ආරක්ෂිත බව ප්‍රකාශ කර ඇත.`,
    headline_summary_ta: `தற்போது இலங்கைக்கு சுனாமி அச்சுறுத்தல் இல்லை${magSuffixTa}; கரையோரப் பகுதிகள் பாதுகாப்பானவை என அறிவிக்கப்பட்டுள்ளன.`,
    alerts: [],
  };
}

export function extractAllLatLonsFromText(text: string): Array<{ lat: number; lon: number }> {
  const latSlices = text.match(
    /\bLatitude\b[\s\S]*?(?=\b(?:Longitude|Origin\s+Time|Magnitude|Depth|Location|Parameters|Geological|---)\b|\n|$)/gi
  );
  const lonSlices = text.match(
    /\bLongitude\b[\s\S]*?(?=\b(?:Latitude|Origin\s+Time|Magnitude|Depth|Location|Parameters|Geological|---)\b|\n|$)/gi
  );
  if (!latSlices?.length || !lonSlices?.length) return [];

  const lats: number[] = [];
  for (const slice of latSlices) {
    for (const m of slice.matchAll(/(\d{1,2}(?:\.\d+)?)\s*°?\s*([NS])\b/gi)) {
      const val = Number.parseFloat(m[1]);
      if (Number.isFinite(val) && val >= 0 && val <= 90) {
        lats.push(m[2].toUpperCase() === "S" ? -val : val);
      }
    }
  }

  const lons: number[] = [];
  for (const slice of lonSlices) {
    for (const m of slice.matchAll(/(\d{1,3}(?:\.\d+)?)\s*°?\s*([EW])\b/gi)) {
      const val = Number.parseFloat(m[1]);
      if (Number.isFinite(val) && val >= 0 && val <= 180) {
        lons.push(m[2].toUpperCase() === "W" ? -val : val);
      }
    }
  }

  const pairs: Array<{ lat: number; lon: number }> = [];
  const count = Math.min(lats.length, lons.length);
  for (let i = 0; i < count; i++) {
    pairs.push({ lat: lats[i], lon: lons[i] });
  }
  return pairs;
}

export function extractLatLonFromText(text: string): { lat: number; lon: number } | null {
  return extractAllLatLonsFromText(text)[0] ?? null;
}

export function resolveEarthquakePlaceFromCoords(
  lat: number,
  lon: number,
  allPlaces: PlaceRecord[]
): PlaceRecord | null {
  if (!allPlaces.length) return null;
  if (lat < 5.5 || lat > 10.2 || lon < 79.2 || lon > 82.2) {
    return null;
  }

  const dsPlaces = allPlaces.filter((p) => p.admin_level === "ds_division");
  for (const place of dsPlaces) {
    if (
      lon >= place.min_lon &&
      lon <= place.max_lon &&
      lat >= place.min_lat &&
      lat <= place.max_lat &&
      pointInGeometry(lon, lat, place.geometry)
    ) {
      return place;
    }
  }

  const nearPad = 0.05;
  let nearestDs: PlaceRecord | null = null;
  let nearestDist = Infinity;
  for (const place of dsPlaces) {
    if (
      lon >= place.min_lon - nearPad &&
      lon <= place.max_lon + nearPad &&
      lat >= place.min_lat - nearPad &&
      lat <= place.max_lat + nearPad
    ) {
      const d = distanceToGeometry(lon, lat, place.geometry);
      if (d <= nearPad && d < nearestDist) {
        nearestDist = d;
        nearestDs = place;
      }
    }
  }
  if (nearestDs) return nearestDs;

  for (const place of allPlaces) {
    if (place.admin_level !== "district") continue;
    if (
      lon >= place.min_lon &&
      lon <= place.max_lon &&
      lat >= place.min_lat &&
      lat <= place.max_lat &&
      pointInGeometry(lon, lat, place.geometry)
    ) {
      return place;
    }
  }
  return null;
}

interface ParsedEarthquakeEvent {
  locationText: string;
  magnitude: number;
  magStr: string;
  depthKm: number | null;
  coords: { lat: number; lon: number } | null;
  originUtc: string | null;
  snippet: string;
}

function cleanGsmbLocationText(raw: string): string {
  return raw
    .replace(/^M\s*\d+(?:\.\d+)?\s*[–—-]\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

function formatGsmbNativeLevel(magnitude: number, magStr: string, depthKm: number | null): string {
  const depthPart = depthKm !== null ? `Depth ${depthKm} km` : null;
  if (magnitude >= 5.0) {
    return depthPart ? `M ${magStr} (Red · ${depthPart})` : `M ${magStr} (Red)`;
  }
  if (magnitude >= 4.0) {
    return depthPart ? `M ${magStr} (Amber · ${depthPart})` : `M ${magStr} (Amber)`;
  }
  return depthPart ? `M ${magStr} (${depthPart})` : `M ${magStr}`;
}

function fallbackResolveEarthquakePlace(
  locationText: string,
  allPlaces?: PlaceRecord[]
): { location_name: string; parent_district: string | null; admin_level: "district" | "ds_division" } | null {
  for (const district of CANONICAL_DISTRICTS) {
    const escaped = district.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`\\b${escaped}\\b`, "i").test(locationText)) {
      return { location_name: district, parent_district: district, admin_level: "district" };
    }
  }
  if (allPlaces?.length) {
    const tokens = locationText
      .replace(/\b(?:around|near|from|area|km|approximately|approx)\b/gi, " ")
      .split(/[-–—,/|]+|\s+/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 3);
    for (const token of tokens) {
      const matched = resolvePlacesByName(allPlaces, token, ["ds_division", "district"]);
      if (matched.length > 0) {
        const best = matched[0];
        return {
          location_name: best.name_en,
          parent_district: best.district_name,
          admin_level: best.admin_level === "ds_division" ? "ds_division" : "district",
        };
      }
    }
  }
  return null;
}

export function parseGsmbEarthquakeBulletin(
  rawText: string,
  allPlaces?: PlaceRecord[]
): ExtractedReport | null {
  if (!detectEarthquakeBulletin(null, "", rawText)) return null;

  const plainSection = rawText.split("[STRUCTURED TABLES]")[0] || rawText;
  const blocks = plainSection
    .split(/(?=\bLocation(?:\s*\||\s*[:-]|\s+[A-Z0-9]))/i)
    .filter((chunk) => /\bLocation\b/i.test(chunk) && /\bMagnitude\b/i.test(chunk));

  const parseBlock = (block: string): ParsedEarthquakeEvent | null => {
    const locMatch = block.match(/Location(?:\s*\|\s*|\s*[:-]?\s*)([^\n]+)/i);
    if (!locMatch) return null;
    const magMatch = block.match(/Magnitude(?:\s*\|\s*|\s*[:-]?\s*)(?:Around\s+)?(\d+(?:\.\d+)?)\s*M0?\b/i);
    if (!magMatch) return null;
    const magnitude = Number.parseFloat(magMatch[1]);
    if (!Number.isFinite(magnitude) || magnitude <= 0 || magnitude >= 10) return null;

    const depthMatch = block.match(/Depth(?:\s*\(km\))?(?:\s*\|\s*|\s*[:-]?\s*)(\d+(?:\.\d+)?)\s*km(?:\s*\+\/-\s*\d+\s*km0?)?/i);
    const depthKm = depthMatch ? Number.parseFloat(depthMatch[1]) : null;
    const latMatch = block.match(/Latitude(?:\s*\|\s*|\s*[:-]?\s*)(\d{1,2}(?:\.\d+)?)\s*°?\s*([NS])(?:\s*\+\/-\s*\d+\s*km0?)?/i);
    const lonMatch = block.match(/Longitude(?:\s*\|\s*|\s*[:-]?\s*)(\d{1,3}(?:\.\d+)?)\s*°?\s*([EW])(?:\s*\+\/-\s*\d+\s*km0?)?/i);
    const coords = extractLatLonFromText(block);

    let originUtc: string | null = null;
    const utcMatch =
      block.match(
        /Origin\s+Time(?:\s*\|\s*|\s*[:-]?\s*)(\d{4}[-./]\d{1,2}[-./]\d{1,2})\s+(\d{1,2}[:.]\d{2}(?:[:.]\d{2})?)\s*\(?UTC\)?/i
      ) ||
      block.match(/(\d{4}[-./]\d{1,2}[-./]\d{1,2})\s+(\d{1,2}[:.]\d{2}(?:[:.]\d{2})?)\s*\(?UTC\)?/i);
    if (utcMatch) {
      const dateIso = utcMatch[1].replace(/[./]/g, "-");
      const timeIso = utcMatch[2].replace(/\./g, ":");
      originUtc = toUtcTimestamp(`${dateIso}T${timeIso}Z`);
    } else {
      const anyOrigin = block.match(/Origin\s+Time(?:\s*\|\s*|\s*[:-]?\s*)([^\n]+)/i);
      if (anyOrigin) {
        originUtc = parseReportTimestamp(anyOrigin[1]);
      }
    }

    const fieldEnds = [locMatch, magMatch, depthMatch, latMatch, lonMatch, utcMatch]
      .filter((m): m is RegExpMatchArray => Boolean(m && m.index !== undefined))
      .map((m) => (m.index ?? 0) + m[0].length);
    const maxFieldEnd = fieldEnds.length > 0 ? Math.max(...fieldEnds) : block.length;
    const snippet = block.slice(0, Math.min(480, maxFieldEnd)).trim();
    return {
      locationText: cleanGsmbLocationText(locMatch[1]),
      magnitude,
      magStr: magMatch[1],
      depthKm,
      coords,
      originUtc,
      snippet,
    };
  };

  let events = blocks.map(parseBlock).filter((e): e is ParsedEarthquakeEvent => e !== null);
  const tableSearchStart = rawText.includes("[STRUCTURED TABLES]")
    ? rawText.indexOf("[STRUCTURED TABLES]")
    : 0;
  const pipeLines: Array<{ line: string; cells: string[]; startIdx: number; endIdx: number }> = [];
  let cursor = tableSearchStart;
  for (const rawLine of rawText.slice(tableSearchStart).split("\n")) {
    const startIdx = rawText.indexOf(rawLine, cursor);
    const endIdx = (startIdx === -1 ? cursor : startIdx) + rawLine.length;
    cursor = endIdx;
    const trimmedLine = rawLine.trim();
    if (trimmedLine.includes("|")) {
      const cells = trimmedLine.split("|").map((c) => c.trim());
      pipeLines.push({ line: trimmedLine, cells, startIdx: Math.max(0, startIdx), endIdx });
    }
  }
  const findRowCells = (
    labelRe: RegExp
  ): { line: string; cells: string[]; startIdx: number; endIdx: number } | null => {
    for (const row of pipeLines) {
      if (row.cells.length >= 3 && labelRe.test(row.cells[0])) {
        return row;
      }
    }
    return null;
  };
  const magRow = findRowCells(/^Magnitude\b/i);
  if (magRow && events.length <= 1) {
    const locRow = findRowCells(/^Location\b/i);
    const utcRow = findRowCells(/^Origin\s+Time\b/i);
    const depthRow = findRowCells(/^Depth\b/i);
    const latRow = findRowCells(/^Latitude\b/i);
    const lonRow = findRowCells(/^Longitude\b/i);
    const anchorRows = [locRow, magRow, depthRow, latRow, lonRow].filter(
      (r): r is { line: string; cells: string[]; startIdx: number; endIdx: number } => Boolean(r)
    );
    const blockStart = Math.min(...anchorRows.map((r) => r.startIdx));
    const blockEnd = Math.max(...anchorRows.map((r) => r.endIdx));
    const contiguousSlice =
      blockEnd > blockStart && blockEnd - blockStart <= 500
        ? rawText.slice(blockStart, blockEnd).trim()
        : [latRow?.line, lonRow?.line, magRow.line, locRow?.line]
            .filter(Boolean)
            .join("\n")
            .slice(0, 480)
            .trim();

    const colEvents: ParsedEarthquakeEvent[] = [];
    for (let col = 1; col < magRow.cells.length; col++) {
      const magM = magRow.cells[col]?.match(/(?:Around\s+)?(\d+(?:\.\d+)?)\s*M0?\b/i);
      if (!magM) continue;
      const magnitude = Number.parseFloat(magM[1]);
      if (!Number.isFinite(magnitude) || magnitude <= 0 || magnitude >= 10) continue;
      const locCell = locRow?.cells[col] || locRow?.cells[1] || "";
      if (!locCell) continue;
      const depthM = depthRow?.cells[col]?.match(/(\d+(?:\.\d+)?)\s*km\b/i);
      const depthKm = depthM ? Number.parseFloat(depthM[1]) : null;
      const latStr = latRow?.cells[col] || "";
      const lonStr = lonRow?.cells[col] || "";
      const coords =
        latStr && lonStr
          ? extractLatLonFromText(`Latitude ${latStr} Longitude ${lonStr}`)
          : extractLatLonFromText(rawText);
      const utcText = utcRow?.cells[col] || "";
      const utcM = utcText.match(/(\d{4}[-./]\d{1,2}[-./]\d{1,2})\s+(\d{1,2}[:.]\d{2}(?:[:.]\d{2})?)\s*\(?UTC\)?/i);
      const originUtc = utcM
        ? toUtcTimestamp(`${utcM[1].replace(/[./]/g, "-")}T${utcM[2].replace(/\./g, ":")}Z`)
        : parseReportTimestamp(utcText);
      colEvents.push({
        locationText: cleanGsmbLocationText(locCell),
        magnitude,
        magStr: magM[1],
        depthKm,
        coords,
        originUtc,
        snippet: contiguousSlice,
      });
    }
    if (colEvents.length > events.length) {
      events = colEvents;
    }
  }
  if (!events.length && /\bLocation\b/i.test(rawText) && /\bMagnitude\b/i.test(rawText)) {
    const single = parseBlock(rawText.slice(Math.max(0, rawText.search(/\bLocation\b/i))));
    if (single) events = [single];
  }
  if (!events.length) return null;

  let latestOriginUtc: string | null = null;
  for (const ev of events) {
    if (ev.originUtc && (!latestOriginUtc || ev.originUtc > latestOriginUtc)) {
      latestOriginUtc = ev.originUtc;
    }
  }
  const issuedAt = latestOriginUtc || extractIssuedFromText(rawText);
  if (!issuedAt) return null;
  const [, expiresAt] = validityPeriodFromText(rawText);

  type PlaceGroup = {
    location_name: string;
    parent_district: string | null;
    admin_level: "district" | "ds_division";
    peak: ParsedEarthquakeEvent;
    count: number;
  };
  const groups = new Map<string, PlaceGroup>();

  for (const ev of events) {
    const resolved =
      ev.coords && allPlaces?.length
        ? resolveEarthquakePlaceFromCoords(ev.coords.lat, ev.coords.lon, allPlaces)
        : null;
    const fallback = resolved ? null : fallbackResolveEarthquakePlace(ev.locationText, allPlaces);
    const target = resolved
      ? {
          location_name: resolved.name_en,
          parent_district: resolved.district_name,
          admin_level: resolved.admin_level === "ds_division" ? ("ds_division" as const) : ("district" as const),
        }
      : fallback;
    if (!target) continue;

    const key = `${normalizeName(target.location_name)}:${normalizeName(target.parent_district || "")}:${target.admin_level}`;
    const existing = groups.get(key);
    if (!existing) {
      groups.set(key, { ...target, peak: ev, count: 1 });
    } else {
      existing.count += 1;
      if (ev.magnitude > existing.peak.magnitude) {
        existing.peak = ev;
      }
    }
  }

  const alerts: ExtractedAlertItem[] = [];
  for (const group of groups.values()) {
    const ev = group.peak;
    const severity = ev.magnitude >= 5.0 ? "high" : "low";
    const nativeLevel = formatGsmbNativeLevel(ev.magnitude, ev.magStr, ev.depthKm);
    const coordStr = ev.coords
      ? `${Math.abs(ev.coords.lat).toFixed(2)}°${ev.coords.lat >= 0 ? "N" : "S"}, ${Math.abs(ev.coords.lon).toFixed(2)}°${ev.coords.lon >= 0 ? "E" : "W"}`
      : null;
    const detailParts = [
      ev.locationText,
      coordStr,
      ev.depthKm !== null ? `depth ${ev.depthKm} km` : null,
      group.count > 1 ? `${group.count} tremors recorded, peak M ${ev.magStr}` : null,
    ].filter(Boolean);
    alerts.push({
      location_name: group.location_name,
      parent_district: group.parent_district,
      admin_level: group.admin_level,
      hazard: "earthquake",
      severity,
      native_level: nativeLevel,
      reason: `GSMB recorded a Magnitude ${ev.magStr} earthquake tremor (${detailParts.join("; ")}). Residents advised to remain vigilant.`,
      source_snippet: ev.snippet,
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
    });
  }

  if (!alerts.length) return null;

  const peakEvent = [...events].sort((a, b) => b.magnitude - a.magnitude)[0];
  const depthHeadline = peakEvent.depthKm !== null ? `, depth ${peakEvent.depthKm} km` : "";
  const countHeadline =
    events.length > 1 ? `${events.length} earthquake tremors` : "earthquake tremor";

  return {
    issued_at: issuedAt,
    expires_at: expiresAt,
    bulletin_type: "earthquake_bulletin",
    report_category: "early_warning",
    headline_summary: `GSMB seismic bulletin: ${countHeadline} reported near ${peakEvent.locationText} (peak Magnitude ${peakEvent.magStr} M${depthHeadline}).`,
    headline_summary_si: `භූ විද්‍යා සමීක්ෂණ හා පතල් කාර්යාංශය (GSMB): ${peakEvent.locationText} ආසන්නයේ රික්ටර් මාපක ${peakEvent.magStr} ක භූමිකම්පාවක්${events.length > 1 ? ` (භූ කම්පන ${events.length}ක්)` : ""} වාර්තා වී ඇත.`,
    headline_summary_ta: `புவிச்சரிதவியல் அளவை மற்றும் சுரங்கப் பணியகம் (GSMB): ${peakEvent.locationText} அருகே ரிக்டர் அளவில் ${peakEvent.magStr} நிலநடுக்கம்${events.length > 1 ? ` (${events.length} அதிர்வுகள்)` : ""} பதிவாகியுள்ளது.`,
    alerts,
  };
}

export function parseFloodWithdrawalBulletin(rawText: string, sourceUrl = ""): ExtractedReport | null {
  const haystack = `${sourceUrl} ${rawText}`.toLowerCase();
  const hasWithdrawPhrase =
    /\b(?:withdrawal\s+of\s+(?:the\s+)?flood|flood\s+warning\s+(?:message\s+)?(?:is\s+)?(?:hereby\s+)?withdrawn|cancel(?:lation|led)\s+of\s+flood|flood\s+warning\s+cancel(?:led|lation)|withdrawing\s+(?:the\s+)?flood\s+warning)\b/i.test(
      haystack
    ) ||
    /withdraw/i.test(sourceUrl) ||
    rawText.includes("ගංවතුර අනතුරු ඇඟවීම් ඉවත් කිරීම");
  const isActiveColorWarning = /colou?r\s*[–—\-:]+\s*(?:red|amber)/i.test(rawText);
  if (!hasWithdrawPhrase || isActiveColorWarning) {
    return null;
  }
  const issuedAt = extractIssuedFromText(rawText);
  if (!issuedAt) {
    return null;
  }
  return {
    issued_at: issuedAt,
    expires_at: null,
    bulletin_type: "river_flood_withdrawal",
    report_category: "early_warning",
    headline_summary: "Irrigation Department flood warning withdrawn as river water levels returned to normal.",
    headline_summary_si: "ගංගා ජල මට්ටම් සාමාන්‍ය තත්ත්වයට පත්වීම හේතුවෙන් වාරිමාර්ග දෙපාර්තමේන්තුවේ ගංවතුර අනතුරු ඇඟවීම ඉවත් කර ඇත.",
    headline_summary_ta: "ஆறுகளின் நீர்மட்டம் சாதாரண நிலைக்குத் திரும்பியதால் நீர்ப்பாசனத் திணைக்களத்தின் வெள்ள எச்சரிக்கை வாபஸ் பெறப்பட்டுள்ளது.",
    alerts: [],
  };
}

const SUBBASIN_PLACES: Array<{
  pattern: RegExp;
  location_name: string;
  parent_district: string | null;
  admin_level: "district" | "ds_division" | "river_basin";
  label: string;
}> = [
  {
    pattern: /\bkuda\s*ganga\b/i,
    location_name: "Kuda Ganga",
    parent_district: null,
    admin_level: "river_basin",
    label: "Kuda Ganga Sub Basin of Kalu River",
  },
  {
    pattern: /\bkelani\s*(?:ganga|river)\b|\bgurugoda\s*oya\b|\bseethawaka\s*ganga\b/i,
    location_name: "Kelani Ganga",
    parent_district: null,
    admin_level: "river_basin",
    label: "Kelani Ganga Basin",
  },
  {
    pattern: /\bkalu\s*(?:ganga|river)\b/i,
    location_name: "Kalu Ganga",
    parent_district: null,
    admin_level: "river_basin",
    label: "Kalu Ganga Basin",
  },
  {
    pattern: /\bgin\s*(?:ganga|river)\b/i,
    location_name: "Gin Ganga",
    parent_district: null,
    admin_level: "river_basin",
    label: "Gin Ganga Basin",
  },
  {
    pattern: /\bnilwala\s*(?:ganga|river)\b/i,
    location_name: "Nilwala Ganga",
    parent_district: null,
    admin_level: "river_basin",
    label: "Nilwala Ganga Basin",
  },
  {
    pattern: /\bwalawe\s*(?:ganga|river)\b/i,
    location_name: "Walawe Ganga",
    parent_district: null,
    admin_level: "river_basin",
    label: "Walawe Ganga Basin",
  },
  {
    pattern: /\bmahaweli\s*(?:ganga|river)\b/i,
    location_name: "Mahaweli Ganga",
    parent_district: null,
    admin_level: "river_basin",
    label: "Mahaweli Ganga Basin",
  },
  {
    pattern: /\ba(?:thth|tt?)anagall?u\s*oya\b/i,
    location_name: "Attanagalu Oya",
    parent_district: null,
    admin_level: "river_basin",
    label: "Attanagalu Oya Basin",
  },
  {
    pattern: /\bmaha\s*oya\b/i,
    location_name: "Maha Oya",
    parent_district: null,
    admin_level: "river_basin",
    label: "Maha Oya Basin",
  },
  {
    pattern: /\bd[ea]duru\s*oya\b/i,
    location_name: "Deduru Oya",
    parent_district: null,
    admin_level: "river_basin",
    label: "Deduru Oya Basin",
  },
  {
    pattern: /\bmalwathu\s*oya\b|\baruvi\s*aru\b/i,
    location_name: "Malwathu Oya",
    parent_district: null,
    admin_level: "river_basin",
    label: "Malwathu Oya Basin",
  },
  {
    pattern: /\bkala\s*oya\b/i,
    location_name: "Kala Oya",
    parent_district: null,
    admin_level: "river_basin",
    label: "Kala Oya Basin",
  },
  {
    pattern: /\byan\s*oya\b/i,
    location_name: "Yan Oya",
    parent_district: null,
    admin_level: "river_basin",
    label: "Yan Oya Basin",
  },
  {
    pattern: /\bma\s*oya\b/i,
    location_name: "Ma Oya",
    parent_district: null,
    admin_level: "river_basin",
    label: "Ma Oya Basin",
  },
  {
    pattern: /\bmee?\s*oya\b/i,
    location_name: "Mi Oya",
    parent_district: null,
    admin_level: "river_basin",
    label: "Mi Oya Basin",
  },
  {
    pattern: /\bmaduru\s*oya\b/i,
    location_name: "Maduru Oya",
    parent_district: null,
    admin_level: "river_basin",
    label: "Maduru Oya Basin",
  },
  {
    pattern: /\bgal\s*oya\b/i,
    location_name: "Gal Oya",
    parent_district: null,
    admin_level: "river_basin",
    label: "Gal Oya Basin",
  },
  {
    pattern: /\bmundeni\s*aru\b/i,
    location_name: "Mundeni Aru",
    parent_district: null,
    admin_level: "river_basin",
    label: "Mundeni Aru Basin",
  },
  {
    pattern: /\bkirindi\s*oya\b/i,
    location_name: "Kirindi Oya",
    parent_district: null,
    admin_level: "river_basin",
    label: "Kirindi Oya Basin",
  },
  {
    pattern: /\bmenik\s*(?:ganga|river)\b/i,
    location_name: "Menik Ganga",
    parent_district: null,
    admin_level: "river_basin",
    label: "Menik Ganga Basin",
  },
  {
    pattern: /\bkum?bukkan\s*oya\b/i,
    location_name: "Kumbukkan Oya",
    parent_district: null,
    admin_level: "river_basin",
    label: "Kumbukkan Oya Basin",
  },
  {
    pattern: /\bheda\s*oya\b/i,
    location_name: "Heda Oya",
    parent_district: null,
    admin_level: "river_basin",
    label: "Heda Oya Basin",
  },
  {
    pattern: /\bbenth?ara\s*ganga\b|\bbentota\s*(?:ganga|river)\b/i,
    location_name: "Benthara Ganga",
    parent_district: null,
    admin_level: "river_basin",
    label: "Benthara Ganga Basin",
  },
  {
    pattern: /\burubokk?[au]\s*(?:oya|ganga)\b/i,
    location_name: "Uruboku Oya",
    parent_district: null,
    admin_level: "river_basin",
    label: "Uruboku Oya Basin",
  },
  {
    pattern: /\bmodaragam\s*aru\b/i,
    location_name: "Modaragam Aru",
    parent_district: null,
    admin_level: "river_basin",
    label: "Modaragam Aru Basin",
  },
  {
    pattern: /\bkanagarayan\s*aru\b/i,
    location_name: "Kanagarayan Aru",
    parent_district: null,
    admin_level: "river_basin",
    label: "Kanagarayan Aru Basin",
  },
  {
    pattern: /\bthiruppu\s*moddai\s*aru\b/i,
    location_name: "Thiruppu Moddai Aru",
    parent_district: null,
    admin_level: "river_basin",
    label: "Thiruppu Moddai Aru Basin",
  },
  {
    pattern: /\bnavakiri\s*aru\b/i,
    location_name: "Navakiri Aru",
    parent_district: null,
    admin_level: "river_basin",
    label: "Navakiri Aru Basin",
  },
  {
    pattern: /\bbolgoda(?:\s+lake)?\b/i,
    location_name: "Bolgoda",
    parent_district: null,
    admin_level: "river_basin",
    label: "Bolgoda Basin",
  },
];

export function parseSubBasinFloodNotice(rawText: string): ExtractedReport | null {
  if (!/flood\s+warning\s+message/i.test(rawText)) return null;
  // When the bulletin explicitly names DS divisions (e.g. Bulathsinhala, Madurawala, Palindanuwara),
  // let the Irrigation Flood LLM extractor capture all listed DS divisions instead of collapsing to one.
  if (/(?:Divisional|District)\s+Secretariat\s+Divisions?/i.test(rawText)) {
    return null;
  }
  const colourMatch = rawText.match(/colou?r\s*[–—\-:]+\s*(red|amber|minor|major)/i);
  const levelMatch = rawText.match(/\b(major|minor)\s+flood\b/i);
  const severity =
    (colourMatch && /red|major/i.test(colourMatch[1])) ||
    (!colourMatch && levelMatch && /major/i.test(levelMatch[1]))
      ? "high"
      : "low";
  const nativeLevel = colourMatch
    ? `Colour – ${colourMatch[1]}`
    : levelMatch
      ? `${levelMatch[1].charAt(0).toUpperCase()}${levelMatch[1].slice(1).toLowerCase()} Flood`
      : "Flood Warning";

  const matchedBasins = SUBBASIN_PLACES.filter((b) => b.pattern.test(rawText));
  const hasKuda = matchedBasins.some((b) => b.location_name === "Kuda Ganga");
  const filteredBasins = hasKuda
    ? matchedBasins.filter(
        (b) =>
          b.location_name !== "Kalu Ganga" ||
          /\bkalu\s*(?:ganga|river)\b/i.test(
            rawText.replace(/kuda\s*ganga\s+sub[\s-]*basin\s+of\s+(?:the\s+)?kalu\s*(?:river|ganga)/gi, "")
          )
      )
    : matchedBasins;
  if (!filteredBasins.length) return null;

  const issuedAt = extractIssuedFromText(rawText);
  if (!issuedAt) return null;
  const [, expiresAt] = validityPeriodFromText(rawText);
  const lines = rawText.split("\n");
  const labels = filteredBasins.map((b) => b.label).join(", ");

  return {
    issued_at: issuedAt,
    expires_at: expiresAt,
    bulletin_type: "river_flood_warning",
    report_category: "early_warning",
    headline_summary: `Irrigation Department ${nativeLevel} flood warning for ${labels}.`,
    headline_summary_si: `${labels} සඳහා වාරිමාර්ග දෙපාර්තමේන්තුව විසින් ගංවතුර අනතුරු ඇඟවීමක් (${nativeLevel}) නිකුත් කර ඇත.`,
    headline_summary_ta: `${labels} பகுதிக்கு நீர்ப்பாசனத் திணைக்களம் வெள்ள எச்சரிக்கை (${nativeLevel}) விடுத்துள்ளது.`,
    alerts: filteredBasins.map((basin) => {
      const matchedLine = lines.find((line) => basin.pattern.test(line))?.trim();
      const snippet = rawText.includes(basin.label)
        ? basin.label
        : matchedLine && matchedLine.length >= 6
          ? matchedLine
          : "Flood Warning Message";
      return {
        location_name: basin.location_name,
        parent_district: basin.parent_district,
        admin_level: basin.admin_level,
        hazard: "flood",
        severity,
        native_level: nativeLevel,
        reason: `Flood warning issued/extended for ${basin.label}. Residents and motorists advised to exercise caution.`,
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
      };
    }),
  };
}
