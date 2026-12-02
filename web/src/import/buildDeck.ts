// The deck made from an imported PowerPoint or Google Slides (one image per slide, from its PDF).
// It keeps the original shape: `data-slides-fit="fixed"` tells the Slides runtime to letterbox it on any
// screen (phones included) instead of reflowing it like a deck made for the web.

export type ImportedSlide = {
  /** File name inside the deck, e.g. "slide-01.webp". */
  file: string;
  width: number;
  height: number;
  /** The slide's text, for screen readers and search. */
  alt: string;
  /** Speaker notes, one string per paragraph (shown only in presenter view). */
  notes: string[];
};

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export function slideFileName(index: number, ext: string): string {
  return `slide-${String(index + 1).padStart(2, '0')}.${ext}`;
}

export function buildDeckHtml(title: string, slides: ImportedSlide[]): string {
  const first = slides[0];
  const aspect = first ? (first.width / first.height).toFixed(4) : '1.7778';
  const sections = slides
    .map((s, i) => {
      const notes = s.notes.length
        ? `\n    <aside class="notes">${s.notes.map((p) => `<p>${escapeHtml(p)}</p>`).join('')}</aside>`
        : '';
      const alt = s.alt.trim() || `Slide ${i + 1}`;
      return `  <section class="slide" data-slide-image>
    <img src="${s.file}" width="${s.width}" height="${s.height}" alt="${escapeHtml(alt)}"${i === 0 ? '' : ' loading="lazy"'} />${notes}
  </section>`;
    })
    .join('\n');
  return `<!doctype html>
<html lang="en" data-slides-fit="fixed" data-slides-aspect="${aspect}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>
<style>
html, body { margin: 0; height: 100%; background: #111; }
#deck > .slide { display: flex; align-items: center; justify-content: center; height: 100vh; height: 100dvh; background: #111; }
#deck > .slide > img { display: block; width: 100%; height: 100%; object-fit: contain; }
aside.notes { display: none; }
</style>
</head>
<body>
<div id="deck">
${sections}
</div>
</body>
</html>
`;
}
