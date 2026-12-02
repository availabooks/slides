// Builds the upload for an imported PowerPoint or Google Slides deck: one image per slide (from its PDF),
// speaker notes from its .pptx when there is one, and an index.html that keeps the slides' shape.

import { buildDeckHtml, slideFileName, type ImportedSlide } from './buildDeck';
import { notesFromPptx, type SlideNotes } from './pptxNotes';
import { renderPdf } from './pdf';

export type ImportSource =
  | { kind: 'file'; pdf: File | null; pptx: File | null }
  | { kind: 'google'; url: string };

export type ImportResult = {
  form: FormData;
  slides: number;
  /** null: no .pptx to read notes from. false: there was one, but its slides didn't line up with the PDF's. */
  notesMatched: boolean | null;
};

/** The presentation id in a Google Slides link (…/presentation/d/<id>/edit…), or null. */
export function googleSlidesId(url: string): string | null {
  const m = url.trim().match(/^https:\/\/docs\.google\.com\/presentation\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]{20,128})(?:[/?#]|$)/);
  return m ? m[1] : null;
}

async function errorFrom(res: Response, fallback: string): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error?: string } | null;
  return body?.error || fallback;
}

function baseName(name: string): string {
  return name.replace(/\.[^.]+$/, '').trim();
}

export async function buildImport(source: ImportSource, onStatus: (text: string) => void): Promise<ImportResult> {
  let pdf: ArrayBuffer;
  let pptx: Uint8Array | null = null;
  let fallbackTitle = 'Imported slides';

  if (source.kind === 'google') {
    const id = googleSlidesId(source.url);
    if (!id) throw new Error('Paste the link to a Google Slides deck (it starts with https://docs.google.com/presentation/d/).');
    onStatus('Getting your slides from Google Slides…');
    const pdfRes = await fetch(`/api/import/google/${id}.pdf`, { credentials: 'include' });
    if (!pdfRes.ok) throw new Error(await errorFrom(pdfRes, `Google Slides didn't send the deck (${pdfRes.status}).`));
    pdf = await pdfRes.arrayBuffer();
    onStatus('Getting your speaker notes…');
    const pptxRes = await fetch(`/api/import/google/${id}.pptx`, { credentials: 'include' }).catch(() => null);
    if (pptxRes?.ok) pptx = new Uint8Array(await pptxRes.arrayBuffer());
  } else {
    if (!source.pdf) {
      throw new Error(
        source.pptx
          ? 'Add the PDF of your slides too. In PowerPoint, choose File → Save As (or Export) → PDF. The .pptx is used only for speaker notes.'
          : 'Choose the PDF of your slides.'
      );
    }
    pdf = await source.pdf.arrayBuffer();
    if (source.pptx) pptx = new Uint8Array(await source.pptx.arrayBuffer());
    fallbackTitle = baseName(source.pdf.name) || fallbackTitle;
  }

  onStatus('Reading your slides…');
  const rendered = await renderPdf(pdf, (done, total) => onStatus(`Drawing slide ${done} of ${total}…`));

  let notes: SlideNotes | null = null;
  let notesMatched: boolean | null = null;
  if (pptx) {
    try {
      notes = notesFromPptx(pptx);
      notesMatched = notes.length === rendered.pages.length;
      if (!notesMatched) notes = null;
    } catch (err) {
      if (source.kind === 'file') throw err;
      notesMatched = false;
    }
  }

  const slides: ImportedSlide[] = rendered.pages.map((page, i) => ({
    file: slideFileName(i, page.ext),
    width: page.width,
    height: page.height,
    alt: page.text,
    notes: notes?.[i] ?? []
  }));
  const title = rendered.title || fallbackTitle;
  const form = new FormData();
  form.set('mode', 'files');
  form.set('layout', 'fixed');
  form.append('files', new File([buildDeckHtml(title, slides)], 'index.html', { type: 'text/html' }));
  rendered.pages.forEach((page, i) => {
    form.append('files', new File([page.blob], slides[i].file, { type: page.blob.type }));
  });
  return { form, slides: slides.length, notesMatched };
}
