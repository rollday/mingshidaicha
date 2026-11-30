import { PDFDocument } from 'pdf-lib';

/** CSS pixels are 1/96 inch; PDF points are 1/72 inch. */
const CSS_PX_TO_POINTS = 72 / 96;
const MAX_PDF_PAGE_SIDE_POINTS = 14_400;
const PDF_MIME_TYPE = 'application/pdf';

function canvasPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob((blob) => {
        if (!blob) {
          reject(new Error('无法从报告截图生成 PNG 图片。'));
          return;
        }
        resolve(blob);
      }, 'image/png');
    } catch (error) {
      reject(error instanceof Error ? error : new Error('无法从报告截图生成 PNG 图片。'));
    }
  });
}

function canvasStrip(canvas: HTMLCanvasElement, sourceY: number, sourceHeight: number): HTMLCanvasElement {
  const strip = canvas.ownerDocument.createElement('canvas');
  strip.width = canvas.width;
  strip.height = sourceHeight;
  const context = strip.getContext('2d');
  if (!context) throw new Error('无法创建报告 PDF 的分页画布。');
  context.drawImage(
    canvas,
    0,
    sourceY,
    canvas.width,
    sourceHeight,
    0,
    0,
    canvas.width,
    sourceHeight,
  );
  return strip;
}

/**
 * Build a lossless PNG-backed PDF from the complete report screenshot.
 * Page width and the single-page height come directly from the CSS report size.
 * Tall reports are split into consecutive, full-width source strips whose page
 * heights are the same CSS-proportional share in points.
 */
export async function reportPdfFromCanvas(
  canvas: HTMLCanvasElement,
  cssWidth: number,
  cssHeight: number,
): Promise<Blob> {
  if (!Number.isFinite(cssWidth) || cssWidth <= 0 || !Number.isFinite(cssHeight) || cssHeight <= 0) {
    throw new RangeError('报告截图的 CSS 尺寸必须为正数。');
  }
  if (!Number.isFinite(canvas.width) || canvas.width <= 0 || !Number.isFinite(canvas.height) || canvas.height <= 0) {
    throw new RangeError('报告截图的像素尺寸必须为正数。');
  }

  const pageWidthPoints = cssWidth * CSS_PX_TO_POINTS;
  const totalHeightPoints = cssHeight * CSS_PX_TO_POINTS;
  if (pageWidthPoints > MAX_PDF_PAGE_SIDE_POINTS) {
    throw new RangeError('报告宽度超过 PDF 页面尺寸上限，无法在不裁切的情况下生成。');
  }

  const pdf = await PDFDocument.create();
  const addPngPage = async (png: Blob, pageHeightPoints: number) => {
    const image = await pdf.embedPng(await png.arrayBuffer());
    const page = pdf.addPage([pageWidthPoints, pageHeightPoints]);
    page.drawImage(image, {
      x: 0,
      y: 0,
      width: pageWidthPoints,
      height: pageHeightPoints,
    });
  };

  if (totalHeightPoints <= MAX_PDF_PAGE_SIDE_POINTS) {
    await addPngPage(await canvasPngBlob(canvas), totalHeightPoints);
  } else {
    const pointsPerSourcePixel = totalHeightPoints / canvas.height;
    const rowsPerPage = Math.floor(MAX_PDF_PAGE_SIDE_POINTS / pointsPerSourcePixel);
    if (rowsPerPage < 1) {
      throw new RangeError('报告截图分辨率不足，无法在不超出 PDF 页面高度上限的情况下分页。');
    }

    for (let sourceY = 0; sourceY < canvas.height; sourceY += rowsPerPage) {
      const sourceHeight = Math.min(rowsPerPage, canvas.height - sourceY);
      const pageHeightPoints = Math.min(MAX_PDF_PAGE_SIDE_POINTS, sourceHeight * pointsPerSourcePixel);
      const strip = canvasStrip(canvas, sourceY, sourceHeight);
      try {
        await addPngPage(await canvasPngBlob(strip), pageHeightPoints);
      } finally {
        strip.width = strip.height = 0;
      }
    }
  }

  const pdfBytes = await pdf.save();
  const pdfBuffer = new ArrayBuffer(pdfBytes.byteLength);
  new Uint8Array(pdfBuffer).set(pdfBytes);
  return new Blob([pdfBuffer], { type: PDF_MIME_TYPE });
}
