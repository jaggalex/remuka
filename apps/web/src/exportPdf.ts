import { BRAND } from "@remo/brand";

/**
 * The PDF wrapper around JPEG pages (ADR-071, ADR-337).
 *
 * PDF has no dependency-free PNG embedding (it would need a Flate decoder), while a
 * JPEG can be an image XObject as-is. A board export is one page sized to its picture;
 * a deck is one page per slide with the page size passed explicitly, not derived from
 * the pixel size (ADR-337, BUILD-BRIEF §11). No fonts, so every viewer opens the file.
 */
export interface PdfPageImage {
  jpeg: Uint8Array;
  /** The picture's pixel size; only its aspect ratio matters for the page. */
  width: number;
  height: number;
  /** The page size in points; a deck page is the format halved (960 × 540, 720 × 540). */
  pageWidth: number;
  pageHeight: number;
}

/**
 * A minimal PDF around one JPEG, one page, the picture's aspect ratio.
 *
 * `creator` names the product in the document's Info dictionary (ADR-254 §4.1), so a
 * person who opens the file's properties sees «Remuka», not the code name.
 */
export function buildPdfFromJpeg(
  jpeg: Uint8Array,
  width: number,
  height: number,
  creator: string = BRAND.name.en,
): Blob {
  return buildPdfFromJpegPages(
    [
      {
        jpeg,
        width,
        height,
        pageWidth: Math.max(1, width / 2),
        pageHeight: Math.max(1, height / 2),
      },
    ],
    creator,
  );
}

/**
 * A minimal PDF around an ordered list of JPEG pages.
 *
 * Every page gets its own image XObject and content stream. The picture is fitted into
 * the page without stretching: the deck composes a page at the exact pixel size, so the
 * fit is 1:1, but an explicit page size from a caller can never distort a slide.
 */
export function buildPdfFromJpegPages(
  pages: readonly PdfPageImage[],
  creator: string = BRAND.name.en,
): Blob {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  let offset = 0;
  const offsets: number[] = [];

  const push = (text: string) => {
    const bytes = encoder.encode(text);
    chunks.push(bytes);
    offset += bytes.length;
  };
  const pushBytes = (bytes: Uint8Array) => {
    chunks.push(bytes);
    offset += bytes.length;
  };
  const object = (number: number, body: string) => {
    offsets[number] = offset;
    push(`${number} 0 obj\n${body}\nendobj\n`);
  };

  // PDF literal strings escape backslash and both parentheses.
  const info = String(creator).replace(/[\\()]/g, (character) => `\\${character}`);
  const count = pages.length;
  // Objects 1 and 2 are the catalog and the page tree; every page is three objects
  // (page, image, content); the Info dictionary closes the file.
  const infoObject = 3 + count * 3;

  push("%PDF-1.4\n");
  object(1, "<< /Type /Catalog /Pages 2 0 R >>");
  const kids = pages.map((_, index) => `${3 + index * 3} 0 R`).join(" ");
  object(2, `<< /Type /Pages /Kids [${kids}] /Count ${count} >>`);

  pages.forEach((page, index) => {
    const pageObject = 3 + index * 3;
    const imageObject = pageObject + 1;
    const contentObject = pageObject + 2;
    const pageWidth = Math.max(1, page.pageWidth);
    const pageHeight = Math.max(1, page.pageHeight);
    const imageWidth = Math.max(1, page.width);
    const imageHeight = Math.max(1, page.height);
    // Fit, not fill: a picture with another aspect ratio is centred with paper around
    // it instead of being stretched to the page.
    const fit = Math.min(pageWidth / imageWidth, pageHeight / imageHeight);
    const drawWidth = imageWidth * fit;
    const drawHeight = imageHeight * fit;
    const drawX = (pageWidth - drawWidth) / 2;
    const drawY = (pageHeight - drawHeight) / 2;

    object(
      pageObject,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth.toFixed(2)} ${pageHeight.toFixed(2)}] /Resources << /XObject << /Im0 ${imageObject} 0 R >> >> /Contents ${contentObject} 0 R >>`,
    );

    offsets[imageObject] = offset;
    push(
      `${imageObject} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${imageWidth} /Height ${imageHeight} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpeg.length} >>\nstream\n`,
    );
    pushBytes(page.jpeg);
    push("\nendstream\nendobj\n");

    const content = `q\n${drawWidth.toFixed(2)} 0 0 ${drawHeight.toFixed(2)} ${drawX.toFixed(2)} ${drawY.toFixed(2)} cm\n/Im0 Do\nQ\n`;
    object(contentObject, `<< /Length ${content.length} >>\nstream\n${content}endstream`);
  });

  object(infoObject, `<< /Creator (${info}) /Producer (${info}) >>`);

  const xref = offset;
  const size = infoObject + 1;
  push(`xref\n0 ${size}\n0000000000 65535 f \n`);
  for (let number = 1; number <= infoObject; number += 1) {
    push(`${String(offsets[number] ?? 0).padStart(10, "0")} 00000 n \n`);
  }
  push(`trailer\n<< /Size ${size} /Root 1 0 R /Info ${infoObject} 0 R >>\nstartxref\n${xref}\n%%EOF\n`);

  return new Blob(chunks as BlobPart[], { type: "application/pdf" });
}
