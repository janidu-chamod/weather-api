import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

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
]);

export function isLegacyTamilNoiseToken(token: string): boolean {
  const trimmed = token.trim();
  if (!trimmed) return false;
  if (/^https?:\/\//i.test(trimmed) || trimmed.includes("@")) return false;
  // ASCII legacy Tamil (Bamini/TSCII) characteristically embeds ';' inside letters,
  // starts with `,` / `` ` `` / `$` before letters, or mixes internal uppercase consonants.
  if (/[a-zA-Z];[a-zA-Z]/.test(trimmed)) return true;
  if (/^[`$,][a-zA-Z]{2,}/.test(trimmed)) return true;
  if (/^[a-z]{1,4}[A-Z][a-zA-Z;,.']*;$/.test(trimmed)) return true;
  if (/[a-z][A-Z]{1,3}[a-z].*;/.test(trimmed)) return true;
  if (LEGACY_TAMIL_KNOWN.has(trimmed.toLowerCase())) return true;
  return false;
}

export function stripLegacyFontNoise(text: string): string {
  const tokens = text.split(/\s+/);
  const kept = tokens.filter((tok) => !isLegacyTamilNoiseToken(tok));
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
    if (currentTable.length >= 2 && multiCellCount >= 1) {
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

export async function extractPdfText(pdfBytes: Uint8Array | Buffer): Promise<string> {
  const data = pdfBytes instanceof Uint8Array ? new Uint8Array(pdfBytes) : new Uint8Array(pdfBytes);
  const loadingTask = getDocument({
    data,
    verbosity: 0,
    useSystemFonts: true,
    disableFontFace: true,
  });

  const doc = await loadingTask.promise;
  try {
    const pages: string[] = [];
    for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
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
      const tables = buildStructuredTablesBlock(rows);
      if (tables) {
        pages.push(`${plain}\n\n[STRUCTURED TABLES]\n${tables}`);
      } else if (plain) {
        pages.push(plain);
      }
    }
    return pages.join("\n--- PAGE BREAK ---\n").trim();
  } finally {
    await doc.cleanup();
  }
}
