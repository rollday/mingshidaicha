import html2canvas from 'html2canvas-pro';
import { reportPdfFromCanvas } from './report-pdf-document.ts';

const padding = 16;
// Keep the bitmap within the canvas limits of mobile browsers as well.
const maxPixels = 12_000_000;
const maxSide = 16_384;

export async function captureReportPdf(report: HTMLElement): Promise<Blob> {
  await report.ownerDocument.fonts.ready;
  const reportWidth = report.offsetWidth;
  const reportHeight = report.offsetHeight;
  if (!reportWidth || !reportHeight) throw new Error('Report is not visible');

  const widthWithPadding = reportWidth + padding * 2;
  const heightWithPadding = reportHeight + padding * 2;
  const scale = Math.min(
    2,
    Math.sqrt(maxPixels / (widthWithPadding * heightWithPadding)),
    maxSide / Math.max(widthWithPadding, heightWithPadding),
  );
  let cssWidth = 0;
  let cssHeight = 0;
  const canvas = await html2canvas(report, {
    backgroundColor: getComputedStyle(report.ownerDocument.body).backgroundColor,
    logging: false,
    scale,
    ignoreElements: (element) => report.contains(element) && element.matches('[data-report-pdf-exclude], button'),
    onclone: (_document, copy) => {
      // Keep the current responsive layout and remove the entrance animation from the snapshot.
      copy.style.animation = 'none';
      copy.style.boxSizing = 'content-box';
      copy.style.width = `${reportWidth}px`;
      copy.style.maxWidth = 'none';
      copy.style.padding = `${padding}px`;
      for (const details of copy.querySelectorAll('details')) {
        const summary = details.querySelector<HTMLElement>(':scope > summary');
        if (!summary) continue;
        if (!details.open) {
          for (const child of [...details.childNodes]) {
            if (child !== summary) child.remove();
          }
        }
        // The canvas renderer treats native disclosure markers as numbered list markers.
        summary.style.display = 'block';
        const marker = copy.ownerDocument.createElement('span');
        marker.style.marginRight = '0.45em';
        marker.textContent = details.open ? '▾' : '▸';
        summary.prepend(marker);
      }
      const bounds = copy.getBoundingClientRect();
      cssWidth = Math.ceil(bounds.width);
      cssHeight = Math.ceil(bounds.height);
    },
  });
  try {
    return await reportPdfFromCanvas(canvas, cssWidth, cssHeight);
  } finally {
    canvas.width = canvas.height = 0;
  }
}
