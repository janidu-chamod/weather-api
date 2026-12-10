import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

// A malicious or corrupt PDF can declare a very large page count. Bound the
// amount of parsing work performed per document.
const MAX_PDF_PAGES = 200;

export interface TextRun {
  text: string;
  x: number;
  y: number;
  width: number;
}

export interface VisualRow {
  y: number;
  cells: Array<{ x: number; endX: number; text: string }>;
  plain: string;
}

const LEGACY_TAMIL_KNOWN = new Set([
  "njd;",
  "fpof;f",
  "cth",
  "khfhzk",
  "khfhzk;",
  "kz;rhpt",
  "mdu;j;jk",
  "fdjpahd",
  "jp.kiy",
  "rld;",
]);

function isEnglishSemicolonList(token: string): boolean {
  const parts = token.split(";");
  if (parts.length < 2) return false;
  return parts.every((raw, idx) => {
    const cleaned = idx === parts.length - 1 ? raw.replace(/[.,:)]+$/, "") : raw;
    if (cleaned.length < 3) return false;
    if (!/^(?:[A-Z][a-z-]+|[a-z-]+|[A-Z]{2,})$/.test(cleaned)) return false;
    return /[aeiouy]/i.test(cleaned);
  });
}

export function isLegacyTamilNoiseToken(token: string): boolean {
  const trimmed = token.trim();
  if (!trimmed) return false;
  if (/^https?:\/\//i.test(trimmed) || trimmed.includes("@")) return false;
  // ASCII legacy Tamil (Bamini/TSCII) characteristically embeds ';' inside letters,
  // starts with `,` / `` ` `` / `$` before letters, or mixes internal uppercase consonants.
  if (/[a-zA-Z];[a-zA-Z]/.test(trimmed) && !isEnglishSemicolonList(trimmed)) return true;
  if (/^[`$][a-zA-Z]{2,}/.test(trimmed)) return true;
  if (/^,[a-z]{2,}/.test(trimmed)) return true;
  if (/^[a-z]{1,4}[A-Z][a-zA-Z;,.']*;$/.test(trimmed)) return true;
  if (/[a-z][A-Z]{1,3}[a-z].*;/.test(trimmed)) return true;
  if (LEGACY_TAMIL_KNOWN.has(trimmed.toLowerCase())) return true;
  return false;
}

const LEGACY_SINHALA_KNOWN = new Set([
  "wxlh",
  "oskh",
  "jpf",
  "ckj",
  "vdj",
  "fomd",
]);

export function isLegacySinhalaNoiseToken(token: string): boolean {
  const trimmed = token.trim();
  if (!trimmed) return false;
  if (/^https?:\/\//i.test(trimmed) || trimmed.includes("@")) return false;
  // FM-Abhaya / DL-Manel legacy Sinhala ASCII encoding embeds Latin-1 diacritics/symbols
  // (`ß`, `¾`, `ï`, `³`, `•`, `œ`), leading `*` / `;` / `³` / `^`, or punctuation inside words.
  if (/[ß¾ï³•œæø]/.test(trimmed)) return true;
  // Preserve NBRO newly-added DS division markers such as "*Ratnapura", "*Ella,", "*Uda-Palatha"
  if (/^[*][A-Z][a-zA-Z-]+[,;.]?$/.test(trimmed)) return false;
  if (/^[*³;^<][a-zA-Z0-9=.,;:'"&()-]+$/.test(trimmed)) return true;
  if (/[a-zA-Z][!<^][a-zA-Z0-9]/.test(trimmed)) return true;
  if (/[a-z]&[a-z0-9]/.test(trimmed)) return true;
  if (/^[a-z]{1,3}\.[a-z]{1,2}$/i.test(trimmed) && !/^(?:a\.m|p\.m|no\.|mr\.|ms\.|dr\.|rs\.|vs\.|st\.|e\.g|i\.e)$/i.test(trimmed)) {
    return true;
  }
  if (LEGACY_SINHALA_KNOWN.has(trimmed.toLowerCase())) return true;
  return false;
}

export function stripLegacyFontNoise(text: string): string {
  const tokens = text.split(/\s+/);
  const kept = tokens.filter((tok) => !isLegacyTamilNoiseToken(tok) && !isLegacySinhalaNoiseToken(tok));
  return kept.join(" ").replace(/\s+/g, " ").trim();
}

export function groupRunsIntoRows(runs: TextRun[]): VisualRow[] {
  const nonEmpty = runs.filter((r) => r.text.trim().length > 0);
  if (!nonEmpty.length) return [];

  // Sort top-to-bottom (descending y in PDF coordinates), then left-to-right
  nonEmpty.sort((a, b) => b.y - a.y || a.x - b.x);

  const rowGroups: TextRun[][] = [];
  for (const run of nonEmpty) {
    const lastGroup = rowGroups[rowGroups.length - 1];
    if (lastGroup && Math.abs(lastGroup[0].y - run.y) <= 3.5) {
      lastGroup.push(run);
    } else {
      rowGroups.push([run]);
    }
  }

  const visualRows: VisualRow[] = [];
  for (const group of rowGroups) {
    group.sort((a, b) => a.x - b.x);
    const avgY = group.reduce((sum, r) => sum + r.y, 0) / group.length;

    const cells: Array<{ x: number; endX: number; text: string }> = [];
    for (const run of group) {
      const cleaned = stripLegacyFontNoise(run.text.replace(/\s+/g, " ").trim());
      if (!cleaned) continue;
      const prev = cells[cells.length - 1];
      const gap = prev ? run.x - prev.endX : Infinity;
      if (prev && gap <= 10) {
        prev.text = `${prev.text}${gap > 1.5 ? " " : ""}${cleaned}`.trim();
        prev.endX = Math.max(prev.endX, run.x + run.width);
      } else {
        cells.push({
          x: run.x,
          endX: run.x + run.width,
          text: cleaned,
        });
      }
    }

    if (!cells.length) continue;
    const plain = cells.map((c) => c.text).join(" ").trim();
    if (!plain) continue;
    visualRows.push({ y: avgY, cells, plain });
  }
  return visualRows;
}

function isNumericCellText(text: string): boolean {
  return /^-?\d[\d,.]*(?:%)?$/.test(text.trim());
}

function clusterColumnAnchors(rows: VisualRow[]): number[] {
  const multiCellRows = rows.filter((r) => r.cells.length >= 2);
  // If a table has numeric data rows, prefer them so wide/stacked multi-line headers
  // don't bridge adjacent narrow numeric columns (e.g. SitRep Houses Fully vs Partially).
  const numericDataRows = multiCellRows.filter(
    (r) => r.cells.filter((c) => isNumericCellText(c.text)).length >= 3
  );
  const anchorSource =
    numericDataRows.length >= 2
      ? numericDataRows
      : multiCellRows.length >= 2
        ? multiCellRows
        : rows;

  const spans: Array<{ minX: number; maxEndX: number; anchorX: number; isNum: boolean }> = [];
  const allCells = anchorSource
    .flatMap((r) => r.cells)
    .sort((a, b) => a.x - b.x || a.endX - b.endX);

  for (const cell of allCells) {
    const isNum = isNumericCellText(cell.text);
    let matched = false;
    for (const span of spans) {
      if (isNum && span.isNum) {
        // Right-aligned numeric columns keep a tight endX even as digits grow,
        // while narrow adjacent numeric columns stay distinct when spans don't overlap.
        const overlap = Math.min(span.maxEndX, cell.endX) >= Math.max(span.minX, cell.x) - 2;
        const closeEnd = Math.abs(span.maxEndX - cell.endX) <= 6;
        if (overlap || closeEnd) {
          span.minX = Math.min(span.minX, cell.x);
          span.maxEndX = Math.max(span.maxEndX, cell.endX);
          span.anchorX = Math.round((span.minX + span.maxEndX) / 2);
          matched = true;
          break;
        }
      } else if (!isNum && !span.isNum) {
        if (Math.abs(cell.x - span.minX) <= 18) {
          span.minX = Math.min(span.minX, cell.x);
          span.maxEndX = Math.max(span.maxEndX, cell.endX);
          span.anchorX = span.minX;
          matched = true;
          break;
        }
      }
    }
    if (!matched) {
      spans.push({
        minX: cell.x,
        maxEndX: cell.endX,
        anchorX: isNum ? Math.round((cell.x + cell.endX) / 2) : cell.x,
        isNum,
      });
    }
  }

  return spans.map((s) => s.anchorX).sort((a, b) => a - b);
}

const TABLE_STOP_RE =
  /^(?:note:|special note:|areas and places|specially:|warning description|damage expected|recommended actions|impact matrix|matrix description|www\.|https?:)/i;

function isContinuationCell(row: VisualRow, currentTable: VisualRow[]): boolean {
  if (row.cells.length !== 1 || !currentTable.length) return false;
  const cell = row.cells[0];
  if (TABLE_STOP_RE.test(cell.text)) return false;

  const anchors = clusterColumnAnchors(currentTable);
  if (anchors.length < 2) return false;

  const minAnchor = anchors[0];
  const width = Math.max(0, cell.endX - cell.x);
  // Full-width prose paragraphs start at left margin and span across multiple columns
  if (cell.x <= minAnchor + 8 && width > 240) {
    return false;
  }
  // Accept wrapped/sparse cells aligned near any table column or inside column 2+
  return cell.x >= minAnchor + 25 || anchors.some((a) => Math.abs(cell.x - a) <= 28);
}

export function buildStructuredTablesBlock(rows: VisualRow[]): string {
  const blocks: string[] = [];
  let currentTable: VisualRow[] = [];

  const flushTable = () => {
    const multiCellCount = currentTable.filter((r) => r.cells.length >= 2).length;
    if (currentTable.length >= 2 && multiCellCount >= 2) {
      const anchors = clusterColumnAnchors(currentTable);
      if (anchors.length >= 2) {
        const lines: string[] = [];
        for (const row of currentTable) {
          const cols = new Array<string>(anchors.length).fill("");
          let minAllowedIdx = 0;
          for (const cell of row.cells) {
            const isNum = isNumericCellText(cell.text);
            const targetX = isNum ? (cell.x + cell.endX) / 2 : cell.x;
            let bestIdx = minAllowedIdx;
            let bestDist = Infinity;
            for (let i = minAllowedIdx; i < anchors.length; i++) {
              const dist = Math.abs(targetX - anchors[i]);
              if (dist < bestDist) {
                bestDist = dist;
                bestIdx = i;
              }
            }
            if (cols[bestIdx] && isNum && isNumericCellText(cols[bestIdx]) && bestIdx + 1 < anchors.length) {
              bestIdx += 1;
            }
            cols[bestIdx] = cols[bestIdx] ? `${cols[bestIdx]} ${cell.text}` : cell.text;
            if (isNum) {
              minAllowedIdx = Math.min(anchors.length - 1, bestIdx + 1);
            }
          }
          if (cols.some((c) => c.length > 0)) {
            lines.push(cols.map((c) => c.trim()).join(" | "));
          }
        }
        if (lines.length >= 2) {
          blocks.push(lines.join("\n"));
        }
      }
    }
    currentTable = [];
  };

  for (const row of rows) {
    const prev = currentTable[currentTable.length - 1];
    const verticalClose = !prev || Math.abs(prev.y - row.y) <= 32;
    if (row.cells.length >= 2 && verticalClose) {
      currentTable.push(row);
    } else if (row.cells.length >= 2) {
      flushTable();
      currentTable.push(row);
    } else if (verticalClose && isContinuationCell(row, currentTable)) {
      currentTable.push(row);
    } else {
      flushTable();
    }
  }
  flushTable();

  return blocks.join("\n\n");
}

export interface NbroColumnBounds {
  bDistL1: number;
  bL1L2: number;
  bL2L3: number;
}

export interface NbroContinuationContext {
  bounds: NbroColumnBounds;
  carryoverDistrict: string | null;
}

export interface NbroExtractionResult {
  table: string;
  bounds: NbroColumnBounds;
  ended: boolean;
  carryoverDistrict: string | null;
}

export function extractNbroTableWithBounds(
  runs: TextRun[],
  inherited?: NbroContinuationContext | null
): NbroExtractionResult | null {
  const cleanRuns = runs
    .map((r) => ({ ...r, text: stripLegacyFontNoise(r.text.replace(/\s+/g, " ").trim()) }))
    .filter((r) => r.text.length > 0);

  const l1 = cleanRuns.find((r) => /^Level\s*1\b/i.test(r.text));
  const l2 = cleanRuns.find((r) => /^Level\s*2\b/i.test(r.text));
  const l3 = cleanRuns.find((r) => /^Level\s*3\b/i.test(r.text));
  const distHdr = cleanRuns.find((r) => /^District$/i.test(r.text));

  const hasFullHeaders = Boolean(l1 && l2 && l3 && distHdr);
  if (!hasFullHeaders && !inherited) return null;

  let bounds: NbroColumnBounds;
  let headerY: number;

  if (hasFullHeaders && l1 && l2 && l3 && distHdr) {
    headerY = Math.min(distHdr.y, l1.y, l2.y, l3.y);
    bounds = {
      bDistL1: Math.min(l1.x - 12, distHdr.x + distHdr.width + 12),
      bL1L2: Math.min(l2.x - 12, l1.x + l1.width + 25),
      bL2L3: Math.min(l3.x - 12, l2.x + l2.width + 15),
    };
  } else if (inherited) {
    const pageText = cleanRuns.map((r) => r.text).join(" ");
    const hasRiskContinuationSignal = /divisional secretariat|surrounding areas|\bdsd\b|\ball\s+dss?\b/i.test(
      pageText
    );
    if (!hasRiskContinuationSignal) return null;
    bounds = inherited.bounds;
    const topAnchor = cleanRuns
      .filter((r) => /^(?:Locations for Potential Risk|Previous Message ID)/i.test(r.text))
      .sort((a, b) => a.y - b.y)[0];
    headerY = topAnchor ? topAnchor.y - 2 : Infinity;
  } else {
    return null;
  }

  const stopRun = cleanRuns
    .filter((r) => r.y < headerY - 10 && /^(?:Note:|Special Note:|Areas and places|Issued by\b)/i.test(r.text))
    .sort((a, b) => b.y - a.y)[0];
  const minY = stopRun ? stopRun.y + 2 : -Infinity;

  const bodyRuns = cleanRuns
    .filter((r) => r.y < headerY - 4 && r.y > minY)
    .sort((a, b) => b.y - a.y || a.x - b.x);
  if (!bodyRuns.length) return null;

  // Group into visual rows with tight y tolerance
  const visualRows: Array<{ y: number; dist: string[]; l1: string[]; l2: string[]; l3: string[] }> = [];
  for (const run of bodyRuns) {
    let row = visualRows.find((vr) => Math.abs(vr.y - run.y) <= 4);
    if (!row) {
      row = { y: run.y, dist: [], l1: [], l2: [], l3: [] };
      visualRows.push(row);
    }
    if (run.x < bounds.bDistL1) row.dist.push(run.text);
    else if (run.x < bounds.bL1L2) row.l1.push(run.text);
    else if (run.x < bounds.bL2L3) row.l2.push(run.text);
    else row.l3.push(run.text);
  }

  // Merge multi-line cells belonging to each district block.
  // Note: NBRO centers the District name vertically inside its multi-line cell, so
  // Level 1/2/3 DS lines often start ABOVE the District y-coordinate and each populated
  // column independently ends with "Divisional Secretariat Division(s) (DSD) and surrounding areas."
  // at different vertical positions depending on how many DS divisions are listed in that column.
  const DSD_BOILERPLATE_ONLY_RE =
    /^Divisional\s+Secretariat\s+Division\(?s?\)?\s*(?:\(DSD\))?\s*(?:and\s+)?surrounding\s+areas\.?$/i;
  const SURROUNDING_END_RE = /surrounding\s+areas\.?$/i;

  const districtRows: Array<{ dist: string; l1: string; l2: string; l3: string }> = [];
  let active = { dist: [] as string[], l1: [] as string[], l2: [] as string[], l3: [] as string[] };
  let colEnded = { l1: false, l2: false, l3: false };
  let lastDistY: number | null = null;
  let seenDistrictOnPage = false;
  let lastFinishedWithSurrounding = false;

  const allPopulatedColumnsEnded = (): boolean => {
    const populatedCount =
      (active.l1.length > 0 ? 1 : 0) +
      (active.l2.length > 0 ? 1 : 0) +
      (active.l3.length > 0 ? 1 : 0);
    if (populatedCount === 0) return false;
    return (
      (active.l1.length === 0 || colEnded.l1) &&
      (active.l2.length === 0 || colEnded.l2) &&
      (active.l3.length === 0 || colEnded.l3)
    );
  };

  const isPureBoilerplate = (text: string): boolean => !text || DSD_BOILERPLATE_ONLY_RE.test(text);

  const flushDistrict = (endedWithSurrounding: boolean) => {
    const distText = active.dist.join(" ").replace(/\s+/g, " ").trim();
    const l1Text = active.l1.join(" ").replace(/\s+/g, " ").trim();
    const l2Text = active.l2.join(" ").replace(/\s+/g, " ").trim();
    const l3Text = active.l3.join(" ").replace(/\s+/g, " ").trim();
    const hasSubstantiveCell =
      !isPureBoilerplate(l1Text) || !isPureBoilerplate(l2Text) || !isPureBoilerplate(l3Text);
    if (distText && distText.length <= 40 && (l1Text || l2Text || l3Text) && hasSubstantiveCell) {
      districtRows.push({ dist: distText, l1: l1Text, l2: l2Text, l3: l3Text });
    }
    active = { dist: [], l1: [], l2: [], l3: [] };
    colEnded = { l1: false, l2: false, l3: false };
    lastDistY = null;
    lastFinishedWithSurrounding = endedWithSurrounding;
  };

  for (const vr of visualRows) {
    const rowPlain = [...vr.dist, ...vr.l1, ...vr.l2, ...vr.l3].join(" ").trim();
    if (
      !hasFullHeaders &&
      /^(?:Page\s+\d+|LANDSLIDE EARLY WARNING|National Building Research|Date\s*:|Time\s*:|Message ID\b)/i.test(
        rowPlain
      )
    ) {
      continue;
    }

    const dText = vr.dist.join(" ").trim();
    const l1Chunk = vr.l1.join(" ").trim();
    const l2Chunk = vr.l2.join(" ").trim();
    const l3Chunk = vr.l3.join(" ").trim();

    // If a column in the current district already terminated with "surrounding areas." and new
    // text arrives in that same column, the previous district row has ended (e.g. a sibling column
    // used "All DSs" without a "surrounding areas." footer).
    if (
      active.dist.length > 0 &&
      ((l1Chunk && colEnded.l1) || (l2Chunk && colEnded.l2) || (l3Chunk && colEnded.l3))
    ) {
      flushDistrict(true);
    }

    if (dText) {
      seenDistrictOnPage = true;
      if (
        active.dist.length > 0 &&
        lastDistY !== null &&
        Math.abs(lastDistY - vr.y) > 20 &&
        (active.l1.length || active.l2.length || active.l3.length)
      ) {
        flushDistrict(false);
      }
      active.dist.push(dText);
      lastDistY = vr.y;
    } else if (!hasFullHeaders && !seenDistrictOnPage && active.dist.length === 0 && inherited?.carryoverDistrict) {
      if (l1Chunk || l2Chunk || l3Chunk) {
        active.dist.push(inherited.carryoverDistrict);
        seenDistrictOnPage = true;
      }
    }

    if (l1Chunk) {
      active.l1.push(l1Chunk);
      if (SURROUNDING_END_RE.test(l1Chunk)) colEnded.l1 = true;
    }
    if (l2Chunk) {
      active.l2.push(l2Chunk);
      if (SURROUNDING_END_RE.test(l2Chunk)) colEnded.l2 = true;
    }
    if (l3Chunk) {
      active.l3.push(l3Chunk);
      if (SURROUNDING_END_RE.test(l3Chunk)) colEnded.l3 = true;
    }

    if (active.dist.length > 0 && allPopulatedColumnsEnded()) {
      flushDistrict(true);
    }
  }

  let carryoverDistrict: string | null = null;
  if (active.dist.length > 0 || active.l1.length > 0 || active.l2.length > 0 || active.l3.length > 0) {
    const activeDistName = active.dist.join(" ").replace(/\s+/g, " ").trim();
    if (activeDistName && !stopRun && !allPopulatedColumnsEnded()) {
      carryoverDistrict = activeDistName;
    }
    flushDistrict(allPopulatedColumnsEnded());
  } else if (lastFinishedWithSurrounding) {
    carryoverDistrict = null;
  }

  if (!districtRows.length) return null;

  const lines = ["District | Level 1 (Yellow) | Level 2 (Amber) | Level 3 (Red)"];
  for (const r of districtRows) {
    lines.push(`${r.dist} | ${r.l1 || "-"} | ${r.l2 || "-"} | ${r.l3 || "-"}`);
  }
  return {
    table: lines.join("\n"),
    bounds,
    ended: Boolean(stopRun),
    carryoverDistrict,
  };
}

export function extractNbroColumnsFromRuns(runs: TextRun[]): string | null {
  return extractNbroTableWithBounds(runs)?.table ?? null;
}

export async function extractPdfText(pdfBytes: Uint8Array | Buffer): Promise<string> {
  const data = new Uint8Array(pdfBytes);
  const loadingTask = getDocument({
    data,
    verbosity: 0,
    useSystemFonts: true,
    disableFontFace: true,
  });

  let doc: Awaited<typeof loadingTask.promise> | null = null;
  try {
    doc = await loadingTask.promise;
    const pages: string[] = [];
    let nbroContext: NbroContinuationContext | null = null;

    for (let pageNum = 1; pageNum <= Math.min(doc.numPages, MAX_PDF_PAGES); pageNum++) {
      const page = await doc.getPage(pageNum);
      const content = await page.getTextContent();
      const runs: TextRun[] = [];
      for (const item of content.items) {
        if (!("str" in item) || typeof item.str !== "string") continue;
        const transform = Array.isArray(item.transform) ? item.transform : [1, 0, 0, 1, 0, 0];
        runs.push({
          text: item.str,
          x: Number(transform[4]) || 0,
          y: Number(transform[5]) || 0,
          width: Number(item.width) || 0,
        });
      }

      const rows = groupRunsIntoRows(runs);
      const plain = rows.map((r) => r.plain).filter(Boolean).join("\n").trim();
      const nbroResult = extractNbroTableWithBounds(runs, nbroContext);
      if (nbroResult) {
        nbroContext = nbroResult.ended
          ? null
          : { bounds: nbroResult.bounds, carryoverDistrict: nbroResult.carryoverDistrict };
      } else if (nbroContext && /^(?:Note:|Special Note:|Issued by\b)/im.test(plain)) {
        nbroContext = null;
      }

      const tables = nbroResult?.table ?? buildStructuredTablesBlock(rows);
      if (tables) {
        pages.push(`${plain}\n\n[STRUCTURED TABLES]\n${tables}`);
      } else if (plain) {
        pages.push(plain);
      }
    }
    if (doc.numPages > MAX_PDF_PAGES) {
      pages.push(`[TRUNCATED AT ${MAX_PDF_PAGES} PAGES]`);
    }
    return pages.join("\n--- PAGE BREAK ---\n").trim();
  } finally {
    if (doc) {
      await doc.cleanup();
    }
    await loadingTask.destroy();
  }
}
