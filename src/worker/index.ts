/* eslint-disable no-console */
import { unzipSync } from 'fflate';
import { lookup as lookupMime } from 'mime-types';
import qrcode from 'qrcode-generator';
import { type Account, type AuthEnv, benefitsUrl, checkAccount, isSameOrigin, loginUrl, signOut } from './auth';
import { errorPage, notFoundPage } from './pages';

export interface Env extends AuthEnv {
  DECKS: R2Bucket;
  ASSETS: Fetcher;
}

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // ~10MB
const SLUG_PATTERN = /^[a-z][a-z0-9-]{1,31}$/;
const RESERVED_SLUGS = new Set(['api', 'd', 'upload', 'sign-in', 'decks', 'pricing', 'assets', 'www']);
const AGENT_DOCS: Record<string, string> = {
  '/llms.txt': 'text/plain; charset=UTF-8'
};

function contentTypeForAgentDoc(pathname: string): string | null {
  if (AGENT_DOCS[pathname]) return AGENT_DOCS[pathname];
  if (pathname === '/skills/slides.zip') return 'application/zip';
  if (/^\/slides-host\/[A-Za-z0-9._-]+$/.test(pathname)) {
    if (pathname.endsWith('.js')) return 'text/javascript; charset=UTF-8';
    if (pathname.endsWith('.css')) return 'text/css; charset=UTF-8';
    return null;
  }
  const m = pathname.match(/^\/skills\/slides\/([A-Za-z0-9._-]+)$/);
  if (!m) return null;
  const file = m[1];
  if (file.endsWith('.md')) return 'text/markdown; charset=UTF-8';
  if (file.endsWith('.mjs') || file.endsWith('.js')) return 'text/javascript; charset=UTF-8';
  if (file.endsWith('.json')) return 'application/json; charset=UTF-8';
  if (file.endsWith('.txt')) return 'text/plain; charset=UTF-8';
  if (file.endsWith('.zip')) return 'application/zip';
  return null;
}


type DeckMeta = {
  id: string;
  ownerUserId: string | null;
  createdAt: string;
  title: string | null;
  entry: string;
  slug: string | null;
  /** "fixed": imported from PowerPoint or Google Slides, keeps its shape (letterboxed) on every screen. */
  layout?: 'fixed' | null;
};

/** The site's own pages (the SPA's routes). Any other address that isn't a file gets the "can't be found" page. */
const SPA_ROUTES = new Set(['/', '/upload', '/decks', '/pricing']);

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    // Worker-first: handle API and dynamic deck serving; otherwise fall back to assets.
    if (url.pathname.startsWith('/api/')) {
      return handleApi(request, env);
    }
    try {
      // Sign-in happens at the Availabooks app; come back to the deck library afterward.
      if (url.pathname === '/sign-in' || url.pathname === '/sign-in/') {
        return Response.redirect(loginUrl(env, `${url.origin}/decks`), 302);
      }
      if (url.pathname === '/' || url.pathname.startsWith('/d/')) {
        const deckResp = await maybeServeDeck(request, env);
        if (deckResp) return deckResp;
      }
      const agentDoc = await maybeServeAgentDoc(request, env);
      if (agentDoc) return agentDoc;
      // Static files, and the SPA shell for its own routes. Assets answer any other address with the SPA
      // shell too (single-page-application fallback), which would be a blank page: send a real 404 instead.
      const asset = await env.ASSETS.fetch(request);
      const route = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, '') : url.pathname;
      const isShell = (asset.headers.get('content-type') || '').includes('text/html');
      if (isShell && !SPA_ROUTES.has(route)) return notFoundPage(request);
      return asset;
    } catch (err) {
      console.error('Page error', err);
      return errorPage(request);
    }
  }
} satisfies ExportedHandler<Env>;

async function handleApi(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  try {
    // The session cookie is SameSite=None: refuse writes started by other sites before doing anything.
    if (method !== 'GET' && method !== 'HEAD' && !isSameOrigin(request)) {
      return json({ error: 'Cross-site request refused' }, 403);
    }
    if (method === 'GET' && url.pathname === '/api/me') {
      return await handleMe(request, env);
    }
    const qrMatch = url.pathname.match(/^\/api\/qr\/([A-Za-z0-9_-]{2,48})\.svg$/);
    if ((method === 'GET' || method === 'HEAD') && qrMatch) {
      return deckQrCode(request, qrMatch[1]);
    }
    if (method === 'POST' && url.pathname === '/api/auth/logout') {
      const setCookies = await signOut(request, env);
      return withCookies(new Response(null, { status: 204 }), setCookies);
    }

    const auth = await checkAccount(request, env);
    if (!auth.ok) {
      if (auth.reason === 'unavailable') return json({ error: 'Sign-in is unavailable right now. Try again soon.' }, 503);
      if (auth.reason === 'forbidden') {
        return withCookies(
          json({ error: NO_SLIDES_MESSAGE, benefitsUrl: benefitsUrl(env) }, 403),
          auth.setCookies
        );
      }
      return json(
        { error: 'Sign in with your Availabooks account', loginUrl: loginUrl(env, `${url.origin}/upload`) },
        401
      );
    }
    return withCookies(await accountApi(request, env, url, method, auth.account), auth.setCookies);
  } catch (err: unknown) {
    if (err instanceof HttpError) {
      return json({ error: err.message }, err.status);
    }
    console.error('API error', err);
    return json({ error: 'Internal Server Error' }, 500);
  }
}

/** Routes that need a signed-in Availabooks account. */
async function accountApi(request: Request, env: Env, url: URL, method: string, account: Account): Promise<Response> {
  if (method === 'POST' && url.pathname === '/api/upload') {
    return await handleUpload(request, env, account);
  }
  if (method === 'GET' && url.pathname === '/api/decks') {
    return await handleListDecks(request, env, account);
  }
  const google = url.pathname.match(GOOGLE_EXPORT_PATH);
  if (method === 'GET' && google) {
    return await googleSlidesExport(google[1], google[2] as 'pdf' | 'pptx');
  }
  const deckMatch = url.pathname.match(/^\/api\/decks\/([^/]+)$/);
  if (deckMatch) {
    const id = deckMatch[1];
    if (method === 'DELETE') return await handleDeleteDeck(env, account, id);
    if (method === 'PATCH') return await handlePatchDeck(request, env, account, id);
  }
  return json({ error: 'Not found' }, 404);
}

const NO_SLIDES_MESSAGE =
  'Slides comes with an AvailaBooks account ($5 a year), for students and instructors. This account does not include it.';

/** `/api/import/google/<presentation id>.pdf|.pptx`: only ids, never URLs, so it can't fetch anything else. */
const GOOGLE_EXPORT_PATH = /^\/api\/import\/google\/([A-Za-z0-9_-]{20,128})\.(pdf|pptx)$/;
const GOOGLE_EXPORT_MAX_BYTES = 60 * 1024 * 1024;
const GOOGLE_EXPORT_TYPES = {
  pdf: 'application/pdf',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
} as const;

/**
 * A Google Slides deck's PDF (the slides) or .pptx (for its speaker notes), fetched for the importer, which
 * can't download from Google itself. Works for decks shared as "Anyone with the link"; Google answers anything
 * else with a sign-in page, which becomes a 403 that says how to share it.
 */
async function googleSlidesExport(id: string, format: 'pdf' | 'pptx'): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(`https://docs.google.com/presentation/d/${id}/export/${format}`, { redirect: 'follow' });
  } catch (err) {
    console.error(`Google Slides export (${format}) failed for ${id}`, err);
    return json({ error: "Couldn't reach Google Slides. Try again in a moment." }, 502);
  }
  const type = (res.headers.get('content-type') || '').toLowerCase();
  if (res.status === 404) {
    return json({ error: "That Google Slides deck wasn't found. Check the link." }, 404);
  }
  if (!res.ok || type.includes('text/html')) {
    return json(
      {
        error:
          "That Google Slides deck isn't shared. In Google Slides choose Share, set General access to \"Anyone with the link\", then try again. Or use File → Download → PDF and upload the PDF."
      },
      403
    );
  }
  const length = Number(res.headers.get('content-length') || 0);
  if (length > GOOGLE_EXPORT_MAX_BYTES) {
    return json({ error: 'That deck is too large to import.' }, 413);
  }
  const body = await res.arrayBuffer();
  if (body.byteLength > GOOGLE_EXPORT_MAX_BYTES) {
    return json({ error: 'That deck is too large to import.' }, 413);
  }
  return new Response(body, {
    headers: { 'Content-Type': GOOGLE_EXPORT_TYPES[format], 'Cache-Control': 'private, no-store' }
  });
}

/**
 * Who is signed in, whether they can publish (`canPublish`: the account has use-slides), and where to sign in
 * or read what an account includes (the CLI also reads `appOrigin` from here).
 */
async function handleMe(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const auth = await checkAccount(request, env);
  const signedIn = auth.ok || auth.reason === 'forbidden';
  const body = {
    authenticated: signedIn,
    canPublish: auth.ok,
    user: auth.ok || auth.reason === 'forbidden' ? auth.account : null,
    loginUrl: loginUrl(env, `${url.origin}/decks`),
    benefitsUrl: benefitsUrl(env),
    appOrigin: env.APP_ORIGIN,
    ...(!auth.ok && auth.reason === 'unavailable' ? { error: 'Sign-in is unavailable right now' } : {})
  };
  return withCookies(json(body), auth.ok || auth.reason === 'forbidden' ? auth.setCookies : []);
}

/**
 * A QR code (SVG) for one of this site's own deck links, `<origin>/d/<name>/`. The deck runtime shows it
 * on the first slide ("Follow along on your phone"). Only deck links on this host, so it can't be used
 * to make QR codes for arbitrary URLs.
 */
function deckQrCode(request: Request, name: string): Response {
  const qr = qrcode(0, 'M');
  qr.addData(deckUrlFor(request, name), 'Byte');
  qr.make();
  const svg = qr.createSvgTag({ cellSize: 8, margin: 2, scalable: true });
  return new Response(svg, {
    headers: { 'Content-Type': 'image/svg+xml; charset=UTF-8', 'Cache-Control': 'public, max-age=86400' }
  });
}

/** The absolute public link to a deck on this host (also on local dev, so phones can scan it). */
function deckUrlFor(request: Request, name: string): string {
  return `${new URL(request.url).origin}/d/${name}/`;
}

function withCookies(response: Response, setCookies: string[]): Response {
  if (!setCookies.length) return response;
  const headers = new Headers(response.headers);
  for (const c of setCookies) headers.append('set-cookie', c);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}


async function maybeServeDeck(request: Request, env: Env): Promise<Response | null> {
  const url = new URL(request.url);
  const m = url.pathname.match(/^\/d\/([A-Za-z0-9_-]{2,48})(?:\/(.*))?$/);
  if (!m) {
    return null;
  }
  const name = m[1];
  let rest = m[2] ?? '';
  if (rest === '' || rest === '/') {
    rest = 'index.html';
  }
  if (rest === '_meta.json' || rest.includes('..')) {
    return notFoundPage(request);
  }
  const storageId = await resolveDeckStorageId(env, name);
  if (!storageId) {
    return notFoundPage(request);
  }
  const key = `d/${storageId}/${rest}`;
  const obj = await env.DECKS.get(key);
  if (!obj) {
    return notFoundPage(request);
  }
  const ct = (obj.httpMetadata && (obj.httpMetadata as any).contentType) || contentTypeFor(rest);
  const headers = new Headers();
  if (ct) headers.set('Content-Type', ct);
  if (rest.endsWith('.html')) {
    headers.set('Cache-Control', 'no-cache');
    const bytes = await obj.arrayBuffer();
    const html = enhanceDeckHtml(new TextDecoder().decode(bytes));
    return new Response(html, { status: 200, headers });
  }
  headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  return new Response(obj.body, { status: 200, headers });
}

function formValueAsText(value: FormDataEntryValue | null): Promise<string> | string {
  if (!value) return '';
  if (typeof value === 'string') return value;
  return value.text();
}

/** Critical host CSS inlined so slideshow chrome works before external CSS arrives. */
const SLIDES_HOST_CRITICAL_CSS =
  'html.slides-host-on,html.slides-host-on body{height:100%;margin:0;overflow:hidden}' +
  'html.slides-host-on .slides-host-root{position:relative;height:100%;height:100dvh;overflow:hidden}' +
  'html.slides-host-on .slides-host-root>[data-slides-host-slide]:not(.slides-host-active){display:none!important}' +
  'html.slides-host-on .slides-host-root>[data-slides-host-slide].slides-host-active{display:flex!important;flex-direction:column;position:absolute;inset:0;overflow:auto;-webkit-overflow-scrolling:touch;box-sizing:border-box}' +
  '.slides-host-nav{position:fixed;bottom:max(1.15rem,env(safe-area-inset-bottom));left:50%;transform:translateX(-50%);display:flex;gap:.45rem;z-index:40;background:rgba(15,23,42,.88);padding:.35rem;border-radius:999px}' +
  '.slides-host-nav button{border:0;background:transparent;color:#f8fafc;font:inherit;font-weight:600;min-width:2.75rem;min-height:2.5rem;padding:.4rem .85rem;border-radius:999px;cursor:pointer}' +
  '.slides-host-hint{position:fixed;bottom:max(1.35rem,env(safe-area-inset-bottom));left:max(1.1rem,env(safe-area-inset-left));z-index:39;margin:0;font:.78rem/1.3 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:rgba(100,116,139,.95);pointer-events:none}' +
  '.slides-host-num{position:fixed;bottom:max(1.3rem,env(safe-area-inset-bottom));right:max(1.1rem,env(safe-area-inset-right));z-index:41;border:0;background:rgba(248,250,252,.88);font:600 .85rem/1 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-variant-numeric:tabular-nums;color:#334155;cursor:pointer;min-height:2.5rem;padding:.4rem .7rem;border-radius:8px}' +
  '.slides-host-picker{position:fixed;inset:0;z-index:50;display:none}' +
  '.slides-host-picker.open{display:flex}' +
  'aside.notes,.speaker-notes,[data-speaker-notes]{display:none!important}' +
  'html.slides-host-presenter-mode .slides-host-root{display:none!important}';

function enhanceDeckHtml(html: string): string {
  if (/\/slides-host\/slides-host\.js/i.test(html)) return html;
  const needsViewport = !/<meta[^>]+name=["']viewport["']/i.test(html);
  // Put host assets in <head> so CSS is discovered before the deck body paints.
  // Late </body> injection caused a first-load FOUC: all slides stacked, nav at page end.
  const hostTags =
    `<style data-slides-host-critical>${SLIDES_HOST_CRITICAL_CSS}</style>\n` +
    '<link rel="stylesheet" href="/slides-host/slides-host.css" />\n' +
    '<script src="/slides-host/slides-host.js" defer></script>\n';
  const headInject =
    (needsViewport ? '<meta name="viewport" content="width=device-width, initial-scale=1" />\n' : '') +
    hostTags;
  if (/<head[^>]*>/i.test(html)) {
    return html.replace(/<head([^>]*)>/i, `<head$1>\n${headInject}`);
  }
  if (/<\/body>/i.test(html)) {
    return html.replace(/<\/body>/i, `${hostTags}</body>`);
  }
  if (/<\/html>/i.test(html)) {
    return html.replace(/<\/html>/i, `${hostTags}</html>`);
  }
  return `${html}\n${hostTags}`;
}

async function handleUpload(request: Request, env: Env, account: Account): Promise<Response> {
  const form = await request.formData();
  const mode = String(form.get('mode') || '').toLowerCase();
  const ownerUserId = account.id;
  const requestedSlug = String(form.get('slug') || '').trim();
  let slug: string | null = null;
  if (requestedSlug) {
    const parsed = parseSlug(requestedSlug);
    if (!parsed.ok) return json({ error: parsed.error }, 400);
    slug = parsed.slug;
  }
  const nowIso = new Date().toISOString();
  const deckId = generateId();
  if (slug && (await isSlugTaken(env, slug, deckId))) {
    return json({ error: 'That URL is already taken' }, 409);
  }
  const prefix = `d/${deckId}/`;
  const toPut: Array<{ key: string; body: ArrayBuffer | Uint8Array | string; contentType: string }> = [];

  let totalBytes = 0;
  const addFile = (keyRel: string, bytes: ArrayBuffer | Uint8Array | string, contentType: string) => {
    if (keyRel === '_meta.json') return; // never allow
    const key = prefix + keyRel;
    let size = 0;
    if (typeof bytes === 'string') {
      size = new TextEncoder().encode(bytes).byteLength;
    } else if (bytes instanceof ArrayBuffer) {
      size = bytes.byteLength;
    } else {
      size = bytes.byteLength;
    }
    totalBytes += size;
    if (totalBytes > MAX_UPLOAD_BYTES) {
      throw new HttpError(413, 'Upload too large (max ~10MB)');
    }
    toPut.push({ key, body: bytes, contentType });
  };

  if (mode === 'paste') {
    const html = await formValueAsText(form.get('html'));
    if (!html.trim()) return json({ error: 'Missing html' }, 400);
    addFile('index.html', html, 'text/html; charset=UTF-8');
  } else if (mode === 'files') {
    const files = form.getAll('files').filter(Boolean) as File[];
    if (files.length === 0) return json({ error: 'No files' }, 400);
    // Check for index.html; if exactly one .html file, rename to index.html
    let hasIndex = files.some((f) => f.name.toLowerCase() === 'index.html');
    if (!hasIndex && files.length === 1 && files[0].name.toLowerCase().endsWith('.html')) {
      const f = files[0];
      const buf = await f.arrayBuffer();
      addFile('index.html', buf, 'text/html; charset=UTF-8');
      hasIndex = true;
    } else {
      for (const f of files) {
        const name = sanitizeRelPath(f.name);
        if (!name) continue;
        const buf = await f.arrayBuffer();
        addFile(name, buf, contentTypeFor(name));
      }
    }
    if (!hasIndex) return json({ error: 'Missing index.html' }, 400);
  } else if (mode === 'zip') {
    const z = form.get('zip');
    if (!(z instanceof File)) return json({ error: 'Missing zip' }, 400);
    const zipBytes = new Uint8Array(await z.arrayBuffer());
    // Extract
    let files: Record<string, Uint8Array>;
    try {
      files = unzipSync(zipBytes);
    } catch (err) {
      console.warn('Upload: invalid zip', err);
      return json({ error: 'Invalid zip' }, 400);
    }
    const rels: string[] = [];
    for (const [name, data] of Object.entries(files)) {
      // fflate returns also directory entries with empty data; skip them
      if (!data || data.byteLength === 0) continue;
      const rel = sanitizeRelPath(name);
      if (!rel) continue;
      addFile(rel, data, contentTypeFor(rel));
      rels.push(rel);
    }
    // Ensure index.html
    if (!rels.some((r) => r.toLowerCase() === 'index.html')) {
      // If exactly one html file, rename to index.html
      const htmls = rels.filter((r) => r.toLowerCase().endsWith('.html'));
      if (htmls.length === 1) {
        const only = htmls[0];
        const found = toPut.find((p) => p.key === prefix + only);
        if (found) {
          // duplicate as index.html
          addFile('index.html', found.body as Uint8Array, 'text/html; charset=UTF-8');
        }
      } else {
        return json({ error: 'Missing index.html' }, 400);
      }
    }
  } else {
    return json({ error: 'Invalid mode' }, 400);
  }

  // Write files to R2
  for (const f of toPut) {
    await env.DECKS.put(f.key, f.body as any, {
      httpMetadata: { contentType: f.contentType }
    });
  }

  // Compute title from index.html
  let title: string | null = null;
  const indexItem = toPut.find((p) => p.key.endsWith('/index.html'));
  if (indexItem) {
    const htmlStr =
      typeof indexItem.body === 'string'
        ? indexItem.body
        : new TextDecoder().decode(indexItem.body as ArrayBuffer | Uint8Array);
    title = extractTitle(htmlStr);
  }

  // Write metadata and user pointer
  const meta: DeckMeta = {
    id: deckId,
    ownerUserId,
    createdAt: nowIso,
    title: title ?? null,
    entry: 'index.html',
    slug,
    layout: String(form.get('layout') || '') === 'fixed' ? 'fixed' : null
  };
  await env.DECKS.put(prefix + '_meta.json', JSON.stringify(meta), {
    httpMetadata: { contentType: 'application/json; charset=UTF-8' }
  });
  await env.DECKS.put(`users/${ownerUserId}/decks/${deckId}`, nowIso, {
    httpMetadata: { contentType: 'text/plain; charset=UTF-8' }
  });
  if (slug) {
    await env.DECKS.put(`slugs/${slug}`, deckId, {
      httpMetadata: { contentType: 'text/plain; charset=UTF-8' }
    });
  }
  const url = shareUrlFor(request, slug || deckId);
  return json({ id: deckId, slug, url }, 201);
}

async function handleListDecks(request: Request, env: Env, account: Account): Promise<Response> {
  const prefix = `users/${account.id}/decks/`;
  const listed = await env.DECKS.list({ prefix });
  const deckIds = listed.objects.map((o) => o.key.substring(prefix.length));
  const decks: Array<{
    id: string;
    slug: string | null;
    url: string;
    title: string | null;
    createdAt: string;
    layout: 'fixed' | null;
  }> = [];
  for (const id of deckIds) {
    const meta = await readDeckMeta(env, id);
    const slug = meta?.slug ?? null;
    decks.push({
      id,
      slug,
      url: shareUrlFor(request, slug || id),
      title: meta?.title ?? null,
      createdAt: meta?.createdAt ?? '',
      layout: meta?.layout ?? null
    });
  }
  return json(decks);
}

async function handleDeleteDeck(env: Env, account: Account, deckId: string): Promise<Response> {
  const metaObj = await env.DECKS.get(`d/${deckId}/_meta.json`);
  if (!metaObj) return json({ error: 'Not found' }, 404);
  const meta = JSON.parse(await metaObj.text()) as DeckMeta;
  if (meta.ownerUserId !== account.id) return json({ error: 'Forbidden' }, 403);
  if (meta.slug) {
    await env.DECKS.delete(`slugs/${meta.slug}`);
  }
  // Delete all objects under the deck prefix
  let cursor: string | undefined;
  const prefix = `d/${deckId}/`;
  while (true) {
    const page = await env.DECKS.list({ prefix, cursor });
    if (page.objects.length > 0) {
      await env.DECKS.delete(page.objects.map((o) => o.key));
    }
    // @ts-ignore cursor is present when truncated in Workers runtime
    if (!page.truncated) break;
    // @ts-ignore cursor is present when truncated in Workers runtime
    cursor = page.cursor;
  }
  // Remove pointer
  await env.DECKS.delete(`users/${account.id}/decks/${deckId}`);
  return new Response(null, { status: 204 });
}

async function handlePatchDeck(request: Request, env: Env, account: Account, deckId: string): Promise<Response> {
  const meta = await readDeckMeta(env, deckId);
  if (!meta) return json({ error: 'Not found' }, 404);
  if (meta.ownerUserId !== account.id) return json({ error: 'Forbidden' }, 403);
  const body = (await request.json().catch(() => ({}))) as { slug?: string | null };
  const raw = body.slug;
  let nextSlug: string | null = null;
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = parseSlug(raw);
    if (!parsed.ok) return json({ error: parsed.error }, 400);
    nextSlug = parsed.slug;
    if (await isSlugTaken(env, nextSlug, deckId)) {
      return json({ error: 'That URL is already taken' }, 409);
    }
  }
  if (meta.slug && meta.slug !== nextSlug) {
    await env.DECKS.delete(`slugs/${meta.slug}`);
  }
  if (nextSlug) {
    await env.DECKS.put(`slugs/${nextSlug}`, deckId, {
      httpMetadata: { contentType: 'text/plain; charset=UTF-8' }
    });
  }
  const updated: DeckMeta = { ...meta, slug: nextSlug };
  await env.DECKS.put(`d/${deckId}/_meta.json`, JSON.stringify(updated), {
    httpMetadata: { contentType: 'application/json; charset=UTF-8' }
  });
  return json({
    id: deckId,
    slug: nextSlug,
    url: shareUrlFor(request, nextSlug || deckId),
    title: meta.title,
    createdAt: meta.createdAt
  });
}

function json(body: any, status = 200, headers?: HeadersInit): Response {
  const h = new Headers(headers);
  if (!h.has('Content-Type')) h.set('Content-Type', 'application/json; charset=UTF-8');
  return new Response(JSON.stringify(body, null, 2), { status, headers: h });
}
async function maybeServeAgentDoc(request: Request, env: Env): Promise<Response | null> {
  if (request.method.toUpperCase() !== 'GET') return null;
  const pathname = new URL(request.url).pathname;
  const contentType = contentTypeForAgentDoc(pathname);
  if (!contentType) return null;
  const asset = await env.ASSETS.fetch(request);
  const assetType = asset.headers.get('content-type') || '';
  if (!asset.ok || assetType.includes('text/html')) {
    return new Response('Not found', {
      status: 404,
      headers: {
        'Content-Type': 'text/plain; charset=UTF-8',
        'Access-Control-Allow-Origin': '*'
      }
    });
  }
  const headers = new Headers(asset.headers);
  headers.set('Content-Type', contentType);
  headers.set('Cache-Control', 'public, max-age=300');
  headers.set('Access-Control-Allow-Origin', '*');
  if (contentType === 'application/zip') {
    headers.set('Content-Disposition', 'attachment; filename="slides.zip"');
  }
  return new Response(asset.body, { status: 200, headers });
}
function contentTypeFor(name: string): string {
  const ct = lookupMime(name) || 'application/octet-stream';
  if (ct === 'text/html') return 'text/html; charset=UTF-8';
  if (ct.startsWith('text/')) return `${ct}; charset=UTF-8`;
  return ct;
}

function sanitizeRelPath(name: string): string {
  const clean = name.replace(/\\/g, '/');
  const parts = clean.split('/').filter((p) => p && p !== '.' && p !== '..');
  const rel = parts.join('/');
  if (!rel) return '';
  if (rel.startsWith('_meta.json')) return '';
  return rel;
}

function extractTitle(html: string): string | null {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (!m) return null;
  const t = m[1].trim();
  return t || null;
}

function generateId(): string {
  const bytes = new Uint8Array(9);
  crypto.getRandomValues(bytes);
  return base64Url(bytes);
}

function base64Url(bytes: Uint8Array | ArrayBuffer): string {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  // @ts-ignore - btoa expects string; use from char codes
  const bin = String.fromCharCode(...b);
  const base64 = btoa(bin);
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}
class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function shareUrlFor(request: Request, name: string): string {
  const host = new URL(request.url).hostname.toLowerCase();
  if (host === 'slides.availabooks.com') {
    return `https://slides.availabooks.com/d/${name}/`;
  }
  return `/d/${name}/`;
}

async function resolveDeckStorageId(env: Env, name: string): Promise<string | null> {
  const direct = await env.DECKS.head(`d/${name}/index.html`);
  if (direct) return name;
  const pointer = await env.DECKS.get(`slugs/${name.toLowerCase()}`);
  if (!pointer) return null;
  const id = (await pointer.text()).trim();
  return id || null;
}

async function readDeckMeta(env: Env, deckId: string): Promise<DeckMeta | null> {
  const obj = await env.DECKS.get(`d/${deckId}/_meta.json`);
  if (!obj) return null;
  try {
    const parsed = JSON.parse(await obj.text()) as DeckMeta;
    return {
      id: parsed.id || deckId,
      ownerUserId: parsed.ownerUserId ?? null,
      createdAt: parsed.createdAt ?? '',
      title: parsed.title ?? null,
      entry: parsed.entry || 'index.html',
      slug: parsed.slug ?? null,
      layout: parsed.layout === 'fixed' ? 'fixed' : null
    };
  } catch (err) {
    console.error(`Deck ${deckId}: unreadable _meta.json`, err);
    return null;
  }
}

function parseSlug(raw: string): { ok: true; slug: string } | { ok: false; error: string } {
  const slug = raw.trim().toLowerCase();
  if (!SLUG_PATTERN.test(slug)) {
    return {
      ok: false,
      error: 'Use 2–32 characters: start with a letter, then letters, numbers, or hyphens'
    };
  }
  if (RESERVED_SLUGS.has(slug)) {
    return { ok: false, error: 'That URL is reserved' };
  }
  return { ok: true, slug };
}

async function isSlugTaken(env: Env, slug: string, exceptDeckId: string): Promise<boolean> {
  const pointer = await env.DECKS.get(`slugs/${slug}`);
  if (pointer) {
    const owner = (await pointer.text()).trim();
    if (owner && owner !== exceptDeckId) return true;
  }
  if (slug !== exceptDeckId) {
    const existing = await env.DECKS.head(`d/${slug}/_meta.json`);
    if (existing) return true;
  }
  return false;
}
