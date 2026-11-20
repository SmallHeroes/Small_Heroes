import { describe, expect, it } from 'vitest';
import { PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import sharp from 'sharp';
import { buildEngineBookPdf } from '../book-pdf';

describe('book PDF right-to-left layout', () => {
  it('places Hebrew, wrapped text and a Latin-and-numeric paragraph against the same right edge', async () => {
    const image = await sharp({ create: { width: 1024, height: 1536, channels: 3, background: '#397a81' } }).png().toBuffer();
    const title = 'הסיפור שלי';
    const text = 'תמר הרטיבה את המפה בקצה ושחררה את הדף בלי לקרוע אותו. דיני הנהנה והחזירה לה את התמונה.\nABC 123.\nתודה.';
    const pages = Array.from({ length: 9 }, (_, pageNumber) => ({ pageNumber, text: pageNumber ? text : title, image }));
    const pdf = await PDFDocument.load(await buildEngineBookPdf(title, pages));
    const resources = pdf.getPage(1).node.Resources()!;
    const objects = resources.lookup(PDFName.of('XObject'), PDFDict);
    const textMasks: PDFRawStream[] = [];
    for (const ref of objects.values()) {
      const layer = pdf.context.lookup(ref);
      if (!(layer instanceof PDFRawStream)) continue;
      const mask = layer.dict.lookup(PDFName.of('SMask'));
      if (mask instanceof PDFRawStream) textMasks.push(mask);
    }
    expect(textMasks).toHaveLength(1);

    // The vector layout embeds a shaped text image. Only its alpha mask is sampled, so paper and illustration pixels cannot pass this test.
    const mask = textMasks[0];
    const width = mask.dict.lookup(PDFName.of('Width'), PDFNumber).asNumber();
    const alpha = decodePDFRawStream(mask).decode();
    expect(alpha.length % width).toBe(0);
    const lineRightEdges: number[] = [];
    let lineRight = -1;
    for (let offset = 0; offset < alpha.length; offset += width) {
      let right = width - 1;
      while (right >= 0 && alpha[offset + right] <= 90) right--;
      if (right >= 0) lineRight = Math.max(lineRight, right);
      else if (lineRight >= 0) {
        lineRightEdges.push(lineRight);
        lineRight = -1;
      }
    }
    if (lineRight >= 0) lineRightEdges.push(lineRight);
    expect(lineRightEdges.length).toBeGreaterThanOrEqual(4);
    expect(Math.max(...lineRightEdges) - Math.min(...lineRightEdges)).toBeLessThanOrEqual(6);
  });
});
