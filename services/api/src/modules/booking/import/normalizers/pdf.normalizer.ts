/*
 * PDF normalizer — extracts plain text from a PDF buffer using pdf-parse.
 *
 * Output shape mirrors paste-text.normalizer: we return a `rawText` string
 * that the Haiku extractor consumes. Multi-page PDFs are concatenated with
 * a form-feed separator so the extractor has a light structural hint.
 *
 * Image-only PDFs (scans with no embedded text layer) are rejected with a
 * clear error — the caller (SmartImportService) decides whether to fall
 * back to the image OCR path. We deliberately do not render pages to
 * images here to keep this module dependency-light; pdfjs + canvas is a
 * big install for a rare edge case.
 */

import { PDFParse } from 'pdf-parse';

export interface NormalizedPdf {
  rawText: string;
  /** Number of pages in the source document. */
  pageCount: number;
  /** Approximate token count for cost-tracking — 1 token ≈ 4 characters. */
  approxTokens: number;
}

export class PdfHasNoTextError extends Error {
  constructor(message = 'PDF contains no extractable text layer') {
    super(message);
    this.name = 'PdfHasNoTextError';
  }
}

/**
 * The v2 pdf-parse API returns a `getText` result with a `text` string,
 * a `total` page count, and extra metadata lines (e.g. '-- N of M --')
 * between pages. We strip those page markers so the Haiku extractor sees
 * only actual document content.
 */
const PDF_PAGE_MARKER_RE = /^-- \d+ of \d+ --$/gm;

export async function normalizePdf(buffer: Buffer): Promise<NormalizedPdf> {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error('PDF buffer is empty');
  }

  const parser = new PDFParse({ data: buffer });
  const parsed = await parser.getText();

  const rawText = (parsed.text ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(PDF_PAGE_MARKER_RE, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (rawText.length === 0) {
    throw new PdfHasNoTextError();
  }

  const pageCount =
    (parsed as { total?: number; pages?: unknown }).total ??
    (Array.isArray((parsed as { pages?: unknown }).pages)
      ? (parsed as { pages: unknown[] }).pages.length
      : 0);

  return {
    rawText,
    pageCount,
    approxTokens: Math.ceil(rawText.length / 4),
  };
}
