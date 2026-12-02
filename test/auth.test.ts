import { beforeEach, describe, expect, it, vi } from 'vitest';

import { checkAccount, isSameOrigin, sessionCookieHeader } from '../src/worker/auth';
import worker, { type Env } from '../src/worker/index';

const ORIGIN = 'https://slides.availabooks.com';
const APP_ORIGIN = 'https://app.availabooks.com';
const SESSION = 'availabooks-session=acct.good';
const DECK_HTML = '<!doctype html><html><head><title>My talk</title></head><body><p>hi</p></body></html>';

type AppReply = { status: number; body?: unknown; headers?: Headers } | 'throw';

const samReply: AppReply = {
  status: 200,
  body: { user: { id: 'user_sam', email: 'sam@example.org', firstName: 'Sam', lastName: 'Slide' }, permissions: ['use-slides'] },
};

/** A signed-in account without Slides (a free Google account, or an unpaid one). */
const noSlidesReply: AppReply = {
  status: 200,
  body: { user: { id: 'user_gus', email: 'gus@example.org', firstName: 'Gus', lastName: null }, permissions: ['create-course'] },
};

/** Just enough of R2 for the deck routes. */
function fakeR2() {
  const store = new Map<string, { body: string | Uint8Array; contentType?: string }>();
  const object = (key: string) => {
    const hit = store.get(key);
    if (!hit) return null;
    const bytes = typeof hit.body === 'string' ? new TextEncoder().encode(hit.body) : hit.body;
    return {
      key,
      httpMetadata: { contentType: hit.contentType },
      body: new Response(bytes as unknown as BodyInit).body,
      text: async () => new TextDecoder().decode(bytes),
      arrayBuffer: async () => bytes.slice().buffer,
    };
  };
  return {
    store,
    async get(key: string) {
      return object(key);
    },
    async head(key: string) {
      return store.has(key) ? { key } : null;
    },
    async put(key: string, body: string | ArrayBuffer | Uint8Array, opts?: { httpMetadata?: { contentType?: string } }) {
      const value = typeof body === 'string' ? body : new Uint8Array(body as ArrayBuffer);
      store.set(key, { body: value, contentType: opts?.httpMetadata?.contentType });
    },
    async delete(keys: string | string[]) {
      for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k);
    },
    async list({ prefix }: { prefix: string }) {
      return { objects: [...store.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })), truncated: false };
    },
  };
}

function makeEnv(reply: AppReply) {
  const appFetch = vi.fn(async (_req: Request) => {
    if (reply === 'throw') throw new Error('network down');
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
      status: reply.status,
      headers: reply.headers,
    });
  });
  const decks = fakeR2();
  const assets = vi.fn(async () => new Response('<!doctype html><div id="root"></div>', { headers: { 'content-type': 'text/html' } }));
  const env = { APP: { fetch: appFetch }, APP_ORIGIN, DECKS: decks, ASSETS: { fetch: assets } } as unknown as Env;
  return { env, appFetch, decks };
}

function req(path: string, init: RequestInit & { cookie?: string | null; origin?: string | null } = {}) {
  const headers = new Headers(init.headers);
  if (init.cookie !== null) headers.set('cookie', init.cookie ?? SESSION);
  if (init.origin) headers.set('origin', init.origin);
  return new Request(`${ORIGIN}${path}`, { ...init, headers });
}

function uploadReq(fields: Record<string, string>, init: { cookie?: string | null; origin?: string | null } = {}) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  return req('/api/upload', { method: 'POST', body: form, origin: ORIGIN, ...init });
}

describe('sessionCookieHeader', () => {
  it('forwards only the Availabooks session cookie', () => {
    expect(sessionCookieHeader('theme=dark; availabooks-session=acct.abc; _ga=123')).toBe('availabooks-session=acct.abc');
    expect(sessionCookieHeader('ai_slides_session=old')).toBeNull();
    expect(sessionCookieHeader('availabooks-session=')).toBeNull();
    expect(sessionCookieHeader(null)).toBeNull();
  });
});

describe('checkAccount', () => {
  it('treats no cookie as signed out without calling the app', async () => {
    const { env, appFetch } = makeEnv(samReply);
    expect(await checkAccount(req('/', { cookie: null }), env)).toEqual({ ok: false, reason: 'signed-out' });
    expect(appFetch).not.toHaveBeenCalled();
  });

  it('asks the app about the account, sending only the session cookie', async () => {
    const { env, appFetch } = makeEnv(samReply);
    const result = await checkAccount(req('/', { cookie: `x=1; ${SESSION}` }), env);
    expect(result).toEqual({ ok: true, account: { id: 'user_sam', email: 'sam@example.org', name: 'Sam Slide' }, setCookies: [] });
    const sent = appFetch.mock.calls[0][0] as Request;
    expect(sent.url).toBe(`${APP_ORIGIN}/api/auth/me/permissions`);
    expect(sent.headers.get('cookie')).toBe(SESSION);
  });

  it('needs the use-slides permission', async () => {
    const { env } = makeEnv(noSlidesReply);
    expect(await checkAccount(req('/'), env)).toEqual({
      ok: false,
      reason: 'forbidden',
      account: { id: 'user_gus', email: 'gus@example.org', name: 'Gus' },
      setCookies: [],
    });
  });

  it('treats 401 and 403 (an LMS session) from the app as signed out', async () => {
    for (const status of [401, 403]) {
      const { env } = makeEnv({ status, body: { error: 'x' } });
      expect(await checkAccount(req('/'), env)).toEqual({ ok: false, reason: 'signed-out' });
    }
  });

  it('fails closed when the app errors or is unreachable', async () => {
    const noPermissionsList = { status: 200, body: { user: { id: 'u', email: 'a@b.org' } } };
    for (const reply of [{ status: 500 }, { status: 200, body: { nope: true } }, noPermissionsList, 'throw'] as AppReply[]) {
      const { env } = makeEnv(reply);
      expect(await checkAccount(req('/'), env)).toEqual({ ok: false, reason: 'unavailable' });
    }
  });
});

describe('isSameOrigin', () => {
  it('requires an Origin header matching this site', () => {
    expect(isSameOrigin(req('/api/upload', { origin: ORIGIN }))).toBe(true);
    expect(isSameOrigin(req('/api/upload', { origin: 'https://evil.example' }))).toBe(false);
    expect(isSameOrigin(req('/api/upload', { origin: APP_ORIGIN }))).toBe(false);
    expect(isSameOrigin(req('/api/upload'))).toBe(false);
  });
});

describe('routes', () => {
  let env: Env, appFetch: ReturnType<typeof vi.fn>, decks: ReturnType<typeof fakeR2>;

  beforeEach(() => {
    ({ env, appFetch, decks } = makeEnv(samReply));
  });

  it('sends /sign-in to Availabooks sign-in, coming back to the deck library', async () => {
    const res = await worker.fetch(req('/sign-in', { cookie: null }), env);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(`${APP_ORIGIN}/login?next=${encodeURIComponent(`${ORIGIN}/decks`)}`);
  });

  it('reports who is signed in, and where to sign in', async () => {
    const signedIn = (await (await worker.fetch(req('/api/me'), env)).json()) as Record<string, unknown>;
    expect(signedIn).toMatchObject({
      authenticated: true,
      canPublish: true,
      user: { id: 'user_sam', email: 'sam@example.org', name: 'Sam Slide' },
      appOrigin: APP_ORIGIN,
    });
    const signedOut = (await (await worker.fetch(req('/api/me', { cookie: null }), env)).json()) as Record<string, unknown>;
    expect(signedOut).toMatchObject({ authenticated: false, user: null, appOrigin: APP_ORIGIN });
    expect(signedOut.loginUrl).toBe(`${APP_ORIGIN}/login?next=${encodeURIComponent(`${ORIGIN}/decks`)}`);
  });

  it('refuses cross-site and Origin-less writes before checking anything', async () => {
    for (const origin of ['https://evil.example', null]) {
      const res = await worker.fetch(uploadReq({ mode: 'paste', html: DECK_HTML }, { origin }), env);
      expect(res.status).toBe(403);
      const del = await worker.fetch(req('/api/decks/abc', { method: 'DELETE', origin }), env);
      expect(del.status).toBe(403);
    }
    expect(appFetch).not.toHaveBeenCalled();
    expect(decks.store.size).toBe(0);
  });

  it('answers signed-out uploads with 401 and a sign-in link, storing nothing', async () => {
    ({ env, decks } = makeEnv({ status: 401 }));
    const res = await worker.fetch(uploadReq({ mode: 'paste', html: DECK_HTML }), env);
    expect(res.status).toBe(401);
    expect(((await res.json()) as { loginUrl: string }).loginUrl).toContain(`${APP_ORIGIN}/login?next=`);
    expect(decks.store.size).toBe(0);
  });

  it("refuses accounts without Slides with 403 and a link to what an account includes, storing nothing", async () => {
    ({ env, decks } = makeEnv(noSlidesReply));
    const res = await worker.fetch(uploadReq({ mode: 'paste', html: DECK_HTML }), env);
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: string; benefitsUrl: string };
    expect(body.benefitsUrl).toBe(`${APP_ORIGIN}/benefits`);
    expect(body.error).toContain('AvailaBooks account');
    expect(decks.store.size).toBe(0);
    expect((await worker.fetch(req('/api/decks'), env)).status).toBe(403);
  });

  it('tells the site a signed-in account without Slides can\'t publish', async () => {
    ({ env } = makeEnv(noSlidesReply));
    const me = (await (await worker.fetch(req('/api/me'), env)).json()) as Record<string, unknown>;
    expect(me).toMatchObject({
      authenticated: true,
      canPublish: false,
      user: { id: 'user_gus', email: 'gus@example.org' },
      benefitsUrl: `${APP_ORIGIN}/benefits`,
    });
  });

  it('answers 503 when the app is unreachable', async () => {
    ({ env } = makeEnv('throw'));
    expect((await worker.fetch(req('/api/decks'), env)).status).toBe(503);
  });

  it('uploads a deck owned by the Availabooks account, then lists it', async () => {
    const res = await worker.fetch(uploadReq({ mode: 'paste', html: DECK_HTML, slug: 'my-talk' }), env);
    expect(res.status).toBe(201);
    const { id, url } = (await res.json()) as { id: string; url: string };
    expect(url).toBe(`${ORIGIN}/d/my-talk/`);
    const meta = JSON.parse((await (await decks.get(`d/${id}/_meta.json`))!.text()) as string);
    expect(meta.ownerUserId).toBe('user_sam');
    expect(decks.store.has(`users/user_sam/decks/${id}`)).toBe(true);

    const list = (await (await worker.fetch(req('/api/decks'), env)).json()) as Array<{ id: string; title: string }>;
    expect(list).toEqual([expect.objectContaining({ id, title: 'My talk', slug: 'my-talk' })]);
  });

  it('serves published decks to anyone without asking the app', async () => {
    await worker.fetch(uploadReq({ mode: 'paste', html: DECK_HTML, slug: 'my-talk' }), env);
    appFetch.mockClear();
    const res = await worker.fetch(req('/d/my-talk/', { cookie: null }), env);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('My talk');
    expect(appFetch).not.toHaveBeenCalled();
  });

  it("lets only the owner rename or unpublish a deck", async () => {
    const { id } = (await (await worker.fetch(uploadReq({ mode: 'paste', html: DECK_HTML }), env)).json()) as { id: string };
    const other = makeEnv({ status: 200, body: { user: { id: 'user_rae', email: 'rae@example.org' }, permissions: ['use-slides'] } });
    const otherEnv = { ...other.env, DECKS: decks } as unknown as Env;

    const patch = { method: 'PATCH', origin: ORIGIN, body: JSON.stringify({ slug: 'stolen' }) };
    expect((await worker.fetch(req(`/api/decks/${id}`, patch), otherEnv)).status).toBe(403);
    expect((await worker.fetch(req(`/api/decks/${id}`, { method: 'DELETE', origin: ORIGIN }), otherEnv)).status).toBe(403);

    expect((await worker.fetch(req(`/api/decks/${id}`, patch), env)).status).toBe(200);
    expect((await worker.fetch(req(`/api/decks/${id}`, { method: 'DELETE', origin: ORIGIN }), env)).status).toBe(204);
    expect([...decks.store.keys()]).toEqual([]);
  });

  it("passes on the app's refreshed session cookie, and nothing else it sets", async () => {
    const fresh = 'availabooks-session=abs1.fresh; Domain=availabooks.com; Path=/; HttpOnly; Secure; SameSite=None; Partitioned';
    const headers = new Headers();
    headers.append('set-cookie', fresh);
    headers.append('set-cookie', 'other=1; Path=/');
    ({ env } = makeEnv({ status: 200, body: (samReply as { body: unknown }).body, headers }));
    for (const path of ['/api/me', '/api/decks']) {
      const res = await worker.fetch(req(path), env);
      expect(res.status).toBe(200);
      expect(res.headers.getSetCookie()).toEqual([fresh]);
    }
  });

  it('signs out at the app and passes its cleared cookie back', async () => {
    const cleared = 'availabooks-session=; Domain=availabooks.com; Path=/; Max-Age=0';
    const headers = new Headers({ 'set-cookie': cleared });
    ({ env, appFetch } = makeEnv({ status: 200, body: { status: 'signed_out' }, headers }));
    const res = await worker.fetch(req('/api/auth/logout', { method: 'POST', origin: ORIGIN }), env);
    expect(res.status).toBe(204);
    expect(res.headers.getSetCookie()).toEqual([cleared]);
    const sent = appFetch.mock.calls[0][0] as Request;
    expect(sent.url).toBe(`${APP_ORIGIN}/api/auth/logout`);
    expect(sent.method).toBe('POST');
    expect(sent.headers.get('cookie')).toBe(SESSION);
    expect(sent.headers.get('origin')).toBe(ORIGIN);
  });
});
