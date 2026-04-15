import { promises as fs } from 'fs';
import { resolve } from 'path';
import { normalizePdf, PdfHasNoTextError } from '../normalizers/pdf.normalizer';

describe('normalizePdf', () => {
  const fixturesDir = resolve(__dirname, 'fixtures');

  it('extracts plain text from a simple single-page PDF', async () => {
    const buffer = await fs.readFile(resolve(fixturesDir, 'sample-booking.pdf'));
    const result = await normalizePdf(buffer);

    expect(result.pageCount).toBeGreaterThanOrEqual(1);
    expect(result.rawText).toContain('Sarah Smith');
    expect(result.rawText).toContain('haircut');
    expect(result.rawText).toContain('Thursday 2pm');
    // Page markers like "-- 1 of 1 --" must be stripped
    expect(result.rawText).not.toMatch(/-- \d+ of \d+ --/);
    expect(result.approxTokens).toBeGreaterThan(0);
  });

  it('rejects an empty buffer', async () => {
    await expect(normalizePdf(Buffer.alloc(0))).rejects.toThrow('PDF buffer is empty');
  });

  it('throws PdfHasNoTextError for a PDF with no text layer', async () => {
    // A header-only PDF with an empty page and no /Contents stream → pdf-parse
    // yields an empty text string, which we map to PdfHasNoTextError so the
    // caller can fall back to OCR.
    const header = '%PDF-1.4\n';
    const objs = [
      '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
      '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
      '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj\n',
    ];
    let pos = Buffer.byteLength(header);
    const offsets = [0];
    for (const o of objs) {
      offsets.push(pos);
      pos += Buffer.byteLength(o);
    }
    let xref = 'xref\n0 4\n0000000000 65535 f \n';
    for (let i = 1; i <= 3; i++) xref += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
    const trailer = `trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${pos}\n%%EOF\n`;
    const pdf = Buffer.concat([
      Buffer.from(header),
      ...objs.map((o) => Buffer.from(o)),
      Buffer.from(xref),
      Buffer.from(trailer),
    ]);

    await expect(normalizePdf(pdf)).rejects.toBeInstanceOf(PdfHasNoTextError);
  });
});
