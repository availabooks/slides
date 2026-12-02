import { describe, expect, it, vi } from 'vitest';

import worker, { type Env } from '../src/worker/index';

const ORIGIN = 'https://slides.availabooks.com';
const SHELL = '<!doctype html><div id="root"></div>';
const MESSAGE = 'It may have been moved or deleted, or you may have the wrong address.';

/** Assets like Workers Static Assets with SPA fallback: real files by path, the shell for anything else. */
function makeEnv(opts: { decks?: Record<string, string>; assetsThrow?: boolean } = {}) {
  const files: Record<string, { body: string; type: string }> = {
    '/assets/app.js': { body: 'console.log(1)', type: 'text/javascript' },
    '/favicon.png': { body: 'png', type: 'image/png' },
  };
  const decks = opts.decks ?? {};
  const env = {
    APP: { fetch: vi.fn() },
    APP_ORIGIN: 'https://app.availabooks.com',
    ASSETS: {
      fetch: vi.fn(async (req: Request) => {
        if (opts.assetsThrow) throw new Error('assets down');
        const file = files[new URL(req.url).pathname];
        return file
          ? new Response(file.body, { headers: { 'content-type': file.type } })
          : new Response(SHELL, { headers: { 'content-type': 'text/html' } });
      }),
    },
    DECKS: {
      async get(key: string) {
        const body = decks[key];
        return body === undefined ? null : { httpMetadata: {}, text: async () => body, arrayBuffer: async () => new TextEncoder().encode(body).buffer, body };
      },
      async head(key: string) {
        return key in decks ? { key } : null;
      },
    },
  } as unknown as Env;
  return env;
}

const get = (path: string, env: Env, method = 'GET') => worker.fetch(new Request(`${ORIGIN}${path}`, { method }), env);

async function expectNotFoundPage(res: Response) {
  expect(res.status).toBe(404);
  expect(res.headers.get('content-type')).toBe('text/html; charset=UTF-8');
  const html = await res.text();
  expect(html).toContain("Sorry, this page can't be found");
  expect(html).toContain(MESSAGE);
  expect(html).toContain('href="/"');
}

describe('pages that do not exist', () => {
  it('unknown addresses get the "can\'t be found" page with a 404, not a blank app', async () => {
    const env = makeEnv();
    for (const path of ['/whatever', '/upload/extra', '/d/x', '/sign-up', '/index.html']) {
      await expectNotFoundPage(await get(path, env));
    }
  });

  it('missing decks and missing files inside a deck get it too', async () => {
    const env = makeEnv({ decks: { 'd/abc123/index.html': '<h1>Deck</h1>' } });
    await expectNotFoundPage(await get('/d/nope-nope/', env));
    await expectNotFoundPage(await get('/d/abc123/missing.png', env));
    await expectNotFoundPage(await get('/d/abc123/_meta.json', env));
    const ok = await get('/d/abc123/', env);
    expect(ok.status).toBe(200);
    expect(await ok.text()).toContain('<h1>Deck</h1>');
  });

  it("the site's own pages and files still work", async () => {
    const env = makeEnv();
    for (const path of ['/', '/upload', '/decks', '/pricing', '/decks/']) {
      const res = await get(path, env);
      expect(res.status, path).toBe(200);
      expect(await res.text()).toBe(SHELL);
    }
    expect(await (await get('/assets/app.js', env)).text()).toBe('console.log(1)');
    expect((await get('/favicon.png', env)).status).toBe(200);
  });

  it('answers HEAD with the status and no body', async () => {
    const res = await get('/nowhere', makeEnv(), 'HEAD');
    expect(res.status).toBe(404);
    expect(await res.text()).toBe('');
  });

  it('API addresses keep answering JSON', async () => {
    const res = await worker.fetch(new Request(`${ORIGIN}/api/qr/a.svg`), makeEnv());
    expect(res.headers.get('content-type')).not.toContain('text/html');
  });

  it('an unexpected error shows a friendly page instead of crashing', async () => {
    const res = await get('/pricing', makeEnv({ assetsThrow: true }));
    expect(res.status).toBe(500);
    const html = await res.text();
    expect(html).toContain('Sorry, something went wrong');
    expect(html).toContain('href="/"');
  });
});
