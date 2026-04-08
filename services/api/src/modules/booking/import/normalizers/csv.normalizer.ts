/*
 * CSV normalizer — converts a raw CSV string into a 2D array of cells plus
 * a header row.
 *
 * MVP scope: handles standard RFC 4180 CSV with double-quote escaping and
 * embedded commas inside quoted fields. Supports both \n and \r\n line
 * endings. Empty trailing line is ignored.
 *
 * Anything more exotic (semicolon delimiters, BOM stripping, custom quote
 * chars) is intentionally out of scope — uploaded files that need that
 * should fall back to the paste-text normalizer with a Haiku extraction.
 */

export interface NormalizedCsv {
  headers: string[];
  rows: string[][];
  /** All cells flattened — useful for the LLM extractor when headers are unreliable. */
  rawText: string;
}

export function normalizeCsv(input: string): NormalizedCsv {
  const trimmed = input.replace(/^\uFEFF/, '');
  const cells = parseCsvCells(trimmed);
  if (cells.length === 0) {
    return { headers: [], rows: [], rawText: trimmed };
  }
  const [headerRow, ...rest] = cells;
  const headers = headerRow.map((h) => h.trim());
  const rows = rest.filter((row) => row.some((cell) => cell.trim().length > 0));
  return { headers, rows, rawText: trimmed };
}

/**
 * Minimal RFC 4180 CSV parser. Handles:
 *   - Quoted fields containing commas, quotes (escaped as ""), and newlines
 *   - \n and \r\n line endings
 *   - Empty fields
 */
function parseCsvCells(input: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  let i = 0;

  while (i < input.length) {
    const ch = input[i];

    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      cell += ch;
      i += 1;
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
      i += 1;
      continue;
    }
    if (ch === ',') {
      row.push(cell);
      cell = '';
      i += 1;
      continue;
    }
    if (ch === '\n' || ch === '\r') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      // Skip a paired \n after \r
      if (ch === '\r' && input[i + 1] === '\n') i += 2;
      else i += 1;
      continue;
    }
    cell += ch;
    i += 1;
  }

  // Final cell / row
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}
