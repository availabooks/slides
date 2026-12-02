// Speaker notes from a .pptx (PowerPoint, or Google Slides' .pptx export), in slide order.
// Plain string work, no DOMParser, so it runs in the browser and in tests alike.

import { strFromU8, unzipSync } from 'fflate';

/** One entry per slide that a PDF export includes (hidden slides are skipped): that slide's note paragraphs. */
export type SlideNotes = string[][];

function decodeXml(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function attr(tag: string, name: string): string | null {
  const m = tag.match(new RegExp(`\\s${name}="([^"]*)"`));
  return m ? m[1] : null;
}

/** Relationship id → target path, resolved against the folder of the part that owns the .rels file. */
function readRels(files: Record<string, Uint8Array>, relsPath: string, baseDir: string): Map<string, { type: string; target: string }> {
  const out = new Map<string, { type: string; target: string }>();
  const raw = files[relsPath];
  if (!raw) return out;
  for (const tag of strFromU8(raw).match(/<Relationship\b[^>]*>/g) ?? []) {
    const id = attr(tag, 'Id');
    const target = attr(tag, 'Target');
    if (!id || !target) continue;
    out.set(id, { type: attr(tag, 'Type') ?? '', target: resolvePath(baseDir, target) });
  }
  return out;
}

function resolvePath(baseDir: string, target: string): string {
  const parts = (target.startsWith('/') ? target.slice(1) : `${baseDir}/${target}`).split('/');
  const out: string[] = [];
  for (const p of parts) {
    if (p === '..') out.pop();
    else if (p && p !== '.') out.push(p);
  }
  return out.join('/');
}

/** Paragraphs of the notes text box (the `body` placeholder), without the slide number or the slide picture. */
function notesParagraphs(xml: string): string[] {
  for (const shape of xml.match(/<p:sp\b[\s\S]*?<\/p:sp>/g) ?? []) {
    const ph = shape.match(/<p:ph\b[^>]*>/);
    if (!ph || attr(ph[0], 'type') !== 'body') continue;
    const paragraphs = (shape.match(/<a:p\b[\s\S]*?<\/a:p>|<a:p\s*\/>/g) ?? []).map((p) =>
      decodeXml(
        (p.match(/<a:t>[\s\S]*?<\/a:t>|<a:t\s[^>]*>[\s\S]*?<\/a:t>|<a:br\s*\/>/g) ?? [])
          .map((piece) => (piece.startsWith('<a:br') ? '\n' : piece.replace(/^<a:t[^>]*>|<\/a:t>$/g, '')))
          .join('')
      ).trim()
    );
    // Keep inner blank lines as paragraph breaks, drop leading and trailing empties.
    while (paragraphs.length && !paragraphs[0]) paragraphs.shift();
    while (paragraphs.length && !paragraphs[paragraphs.length - 1]) paragraphs.pop();
    return paragraphs.filter((p, i, all) => p || (i > 0 && all[i - 1]));
  }
  return [];
}

/**
 * Notes for each shown slide, in presentation order. Hidden slides (`show="0"`) are left out, because
 * PowerPoint's PDF export leaves them out too. Throws when the file isn't a presentation.
 */
export function notesFromPptx(bytes: Uint8Array): SlideNotes {
  const files = unzipSync(bytes);
  const presentation = files['ppt/presentation.xml'];
  if (!presentation) throw new Error('That file is not a PowerPoint presentation (.pptx).');
  const presRels = readRels(files, 'ppt/_rels/presentation.xml.rels', 'ppt');
  const order = (strFromU8(presentation).match(/<p:sldId\b[^>]*>/g) ?? [])
    .map((tag) => attr(tag, 'r:id'))
    .filter((id): id is string => !!id);

  const out: SlideNotes = [];
  for (const rid of order) {
    const slidePath = presRels.get(rid)?.target;
    if (!slidePath || !files[slidePath]) continue;
    const slideXml = strFromU8(files[slidePath]);
    const root = slideXml.match(/<p:sld\b[^>]*>/);
    if (root && attr(root[0], 'show') === '0') continue;
    const dir = slidePath.slice(0, slidePath.lastIndexOf('/'));
    const name = slidePath.slice(slidePath.lastIndexOf('/') + 1);
    const rels = readRels(files, `${dir}/_rels/${name}.rels`, dir);
    const notesPath = [...rels.values()].find((r) => r.type.endsWith('/notesSlide'))?.target;
    out.push(notesPath && files[notesPath] ? notesParagraphs(strFromU8(files[notesPath])) : []);
  }
  return out;
}
