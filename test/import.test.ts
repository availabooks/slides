import { strToU8, zipSync } from 'fflate';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { buildDeckHtml, slideFileName } from '../web/src/import/buildDeck';
import { notesFromPptx } from '../web/src/import/pptxNotes';
import { cleanTitle } from '../web/src/import/pdf';
import { googleSlidesId } from '../web/src/import/runImport';
import worker, { type Env } from '../src/worker/index';

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

/** A small .pptx: slides listed out of file-name order, one hidden, notes with entities and line breaks. */
function fakePptx() {
  const slide = (hidden = false) =>
    `<?xml version="1.0"?><p:sld xmlns:p="p" xmlns:a="a"${hidden ? ' show="0"' : ''}><p:cSld/></p:sld>`;
  const notes = (paragraphs: string[]) =>
    `<p:notes xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>` +
    `<p:sp><p:nvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr></p:sp>` +
    `<p:sp><p:nvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:txBody>` +
    paragraphs.map((p) => `<a:p><a:r><a:t>${p}</a:t></a:r></a:p>`).join('') +
    `</p:txBody></p:sp>` +
    `<p:sp><p:nvSpPr><p:nvPr><p:ph type="sldNum"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>3</a:t></a:r></a:p></p:txBody></p:sp>` +
    `</p:spTree></p:cSld></p:notes>`;
  const rels = (entries: Array<[string, string, string]>) =>
    `<Relationships>${entries.map(([id, type, target]) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}"/>`).join('')}</Relationships>`;
  return zipSync({
    'ppt/presentation.xml': strToU8(
      `<p:presentation xmlns:p="p" xmlns:r="r"><p:sldIdLst><p:sldId id="256" r:id="rId3"/><p:sldId id="257" r:id="rId2"/><p:sldId id="258" r:id="rId4"/><p:sldId id="259" r:id="rId5"/></p:sldIdLst></p:presentation>`
    ),
    'ppt/_rels/presentation.xml.rels': strToU8(
      rels([['rId2', 'slide', 'slides/slide1.xml'], ['rId3', 'slide', 'slides/slide2.xml'], ['rId4', 'slide', 'slides/slide3.xml'], ['rId5', 'slide', 'slides/slide4.xml']])
    ),
    'ppt/slides/slide1.xml': strToU8(slide()),
    'ppt/slides/slide2.xml': strToU8(slide()),
    'ppt/slides/slide3.xml': strToU8(slide(true)),
    'ppt/slides/slide4.xml': strToU8(slide()),
    'ppt/slides/_rels/slide1.xml.rels': strToU8(rels([['rId1', 'notesSlide', '../notesSlides/notesSlide1.xml']])),
    'ppt/slides/_rels/slide2.xml.rels': strToU8(rels([['rId1', 'notesSlide', '../notesSlides/notesSlide2.xml']])),
    'ppt/slides/_rels/slide3.xml.rels': strToU8(rels([['rId1', 'notesSlide', '../notesSlides/notesSlide3.xml']])),
    'ppt/notesSlides/notesSlide1.xml': strToU8(notes(['Second in the deck', 'Q&amp;A &lt;after&gt;'])),
    'ppt/notesSlides/notesSlide2.xml': strToU8(notes(['', 'Welcome everyone', ''])),
    'ppt/notesSlides/notesSlide3.xml': strToU8(notes(['Hidden slide note'])),
  });
}

describe('speaker notes from a .pptx', () => {
  it('follows the presentation order, skips hidden slides, and leaves out the slide number', () => {
    expect(notesFromPptx(fakePptx())).toEqual([['Welcome everyone'], ['Second in the deck', 'Q&A <after>'], []]);
  });

  it('refuses a file that is not a presentation', () => {
    expect(() => notesFromPptx(zipSync({ 'word/document.xml': strToU8('<w/>') }))).toThrow(/not a PowerPoint/);
  });
});

describe('the imported deck', () => {
  const html = buildDeckHtml('Q3 <Review>', [
    { file: slideFileName(0, 'webp'), width: 1920, height: 1080, alt: 'Welcome & hello', notes: ['Say hi', 'Then <b>go</b>'] },
    { file: slideFileName(1, 'jpg'), width: 1920, height: 1080, alt: '', notes: [] },
  ]);

  it('keeps its shape (fixed layout, the slides\' aspect ratio) and works with the Slides runtime', () => {
    expect(html).toContain('<html lang="en" data-slides-fit="fixed" data-slides-aspect="1.7778">');
    expect(html).toContain('<div id="deck">');
    expect(html.match(/<section class="slide" data-slide-image>/g)).toHaveLength(2);
    expect(html).toContain('src="slide-01.webp"');
    expect(html).toContain('src="slide-02.jpg"');
  });

  it('escapes the title, alt text and notes, and puts notes where presenter view reads them', () => {
    expect(html).toContain('<title>Q3 &lt;Review&gt;</title>');
    expect(html).toContain('alt="Welcome &amp; hello"');
    expect(html).toContain('alt="Slide 2"');
    expect(html).toContain('<aside class="notes"><p>Say hi</p><p>Then &lt;b&gt;go&lt;/b&gt;</p></aside>');
  });
});

describe('Google Slides links', () => {
  it('finds the presentation id in the usual link shapes', () => {
    const id = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';
    expect(googleSlidesId(`https://docs.google.com/presentation/d/${id}/edit#slide=id.p`)).toBe(id);
    expect(googleSlidesId(`https://docs.google.com/presentation/u/1/d/${id}/edit?usp=sharing`)).toBe(id);
    expect(googleSlidesId(`https://docs.google.com/presentation/d/${id}`)).toBe(id);
    expect(googleSlidesId('https://evil.example/presentation/d/' + id)).toBeNull();
    expect(googleSlidesId('https://docs.google.com/document/d/' + id)).toBeNull();
  });
});

describe('GET /api/import/google/<id>.pdf|.pptx', () => {
  const ORIGIN = 'https://slides.availabooks.com';
  const ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';

  afterEach(() => vi.unstubAllGlobals());

  function env(permissions = ['use-slides']) {
    return {
      APP: {
        fetch: vi.fn(async () =>
          Response.json({ user: { id: 'user_sam', email: 'sam@example.org' }, permissions })
        ),
      },
      APP_ORIGIN: 'https://app.availabooks.com',
    } as unknown as Env;
  }

  const get = (path: string, e: Env) =>
    worker.fetch(new Request(`${ORIGIN}${path}`, { headers: { cookie: 'availabooks-session=acct.good' } }), e);

  it("fetches only Google's export for that id, and hands back the file", async () => {
    const fetchMock = vi.fn(async () => new Response('%PDF-1.7', { headers: { 'content-type': 'application/pdf' } }));
    vi.stubGlobal('fetch', fetchMock);
    const res = await get(`/api/import/google/${ID}.pdf`, env());
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(await res.text()).toBe('%PDF-1.7');
    expect(fetchMock).toHaveBeenCalledWith(`https://docs.google.com/presentation/d/${ID}/export/pdf`, { redirect: 'follow' });
  });

  it("explains how to share a deck Google won't hand over", async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>Sign in</html>', { headers: { 'content-type': 'text/html' } })));
    const res = await get(`/api/import/google/${ID}.pptx`, env());
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toContain('Anyone with the link');
  });

  it('needs Slides, and never fetches anything but an id', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect((await get(`/api/import/google/${ID}.pdf`, env([]))).status).toBe(403);
    for (const bad of ['/api/import/google/short.pdf', `/api/import/google/${ID}.exe`, '/api/import/google/evil.example%2Fx.pdf']) {
      expect((await get(bad, env())).status).toBe(404);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('deck titles from the PDF', () => {
  it('keeps real titles and drops exporter placeholders (the file name is used instead)', () => {
    expect(cleanTitle('Quarterly review')).toBe('Quarterly review');
    expect(cleanTitle('Microsoft PowerPoint - Q3 plan.pptx')).toBe('Q3 plan');
    for (const junk of ['', 'about:blank', 'PowerPoint Presentation', 'Untitled presentation', 'Presentation1']) {
      expect(cleanTitle(junk)).toBeNull();
    }
  });
});
