// Turns a PDF (PowerPoint "Save as PDF", or Google Slides' PDF export) into one image per page, in the browser.
// pdf.js is loaded only when someone imports, so the rest of the site stays small.

export type RenderedPage = { blob: Blob; ext: 'webp' | 'jpg'; width: number; height: number; text: string };
export type RenderedPdf = { title: string | null; pages: RenderedPage[] };

/** Uploads are capped at ~10MB in total; leave room for index.html. */
const BUDGET_BYTES = 9.3 * 1024 * 1024;
/** Tried in order until the whole deck fits the budget: sharpest first. */
const QUALITY_STEPS = [
  { width: 1920, quality: 0.86 },
  { width: 1600, quality: 0.8 },
  { width: 1280, quality: 0.74 },
  { width: 1024, quality: 0.68 },
];
const MAX_PAGES = 150;

type Progress = (done: number, total: number) => void;

async function loadPdfJs() {
  const [pdfjs, worker] = await Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  return pdfjs;
}

function canvasBlob(canvas: HTMLCanvasElement, quality: number): Promise<{ blob: Blob; ext: 'webp' | 'jpg' }> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (webp) => {
        // Browsers that can't encode WebP hand back a PNG: use JPEG there instead.
        if (webp && webp.type === 'image/webp') return resolve({ blob: webp, ext: 'webp' });
        canvas.toBlob((jpg) => (jpg ? resolve({ blob: jpg, ext: 'jpg' }) : reject(new Error('Could not draw a slide.'))), 'image/jpeg', quality);
      },
      'image/webp',
      quality
    );
  });
}

/**
 * The PDF's own title when it's a real one. Exporters often write placeholders ("PowerPoint Presentation",
 * "Microsoft PowerPoint - deck.pptx", a browser's "about:blank"); those give way to the file name.
 */
export function cleanTitle(raw: string): string | null {
  const title = raw
    .trim()
    .replace(/^Microsoft (?:PowerPoint|Word) - /i, '')
    .replace(/\.(pptx?|key|pdf)$/i, '')
    .trim();
  if (!title || /^(about:blank|untitled(?: presentation)?|powerpoint presentation|presentation\d*|slide \d+)$/i.test(title)) {
    return null;
  }
  return title;
}

export async function renderPdf(data: ArrayBuffer, onProgress?: Progress): Promise<RenderedPdf> {
  const pdfjs = await loadPdfJs();
  const task = pdfjs.getDocument({ data: new Uint8Array(data) });
  let doc;
  try {
    doc = await task.promise;
  } catch (err) {
    await task.destroy();
    throw new Error("That file couldn't be read as a PDF.", { cause: err });
  }
  try {
    if (doc.numPages > MAX_PAGES) throw new Error(`That PDF has ${doc.numPages} pages; the most a deck can have is ${MAX_PAGES}.`);
    const meta = await doc.getMetadata().catch(() => null);
    const info = (meta?.info ?? {}) as { Title?: unknown };
    const title = cleanTitle(typeof info.Title === 'string' ? info.Title : '');

    const texts: string[] = [];
    for (const step of QUALITY_STEPS) {
      const pages: RenderedPage[] = [];
      let total = 0;
      for (let n = 1; n <= doc.numPages; n++) {
        const page = await doc.getPage(n);
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: step.width / base.width });
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(viewport.width);
        canvas.height = Math.round(viewport.height);
        await page.render({ canvas, viewport }).promise;
        const { blob, ext } = await canvasBlob(canvas, step.quality);
        if (texts[n - 1] === undefined) {
          const content = await page.getTextContent().catch(() => null);
          const words = (content?.items ?? [])
            .map((item) => ('str' in item ? item.str : ''))
            .join(' ')
            .replace(/\s+/g, ' ')
            .trim();
          texts[n - 1] = words.length > 400 ? `${words.slice(0, 397)}…` : words;
        }
        pages.push({ blob, ext, width: canvas.width, height: canvas.height, text: texts[n - 1] });
        total += blob.size;
        page.cleanup();
        onProgress?.(n, doc.numPages);
        if (total > BUDGET_BYTES) break;
      }
      if (total <= BUDGET_BYTES && pages.length === doc.numPages) return { title, pages };
    }
    throw new Error('Those slides are too large to host even at reduced quality. Try a PDF with fewer pages or smaller images.');
  } finally {
    await task.destroy();
  }
}
