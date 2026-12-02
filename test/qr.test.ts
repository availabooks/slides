import qrcode from 'qrcode-generator';
import { describe, expect, it, vi } from 'vitest';

import worker, { type Env } from '../src/worker/index';

const ORIGIN = 'https://slides.availabooks.com';

function makeEnv() {
  const appFetch = vi.fn();
  return { env: { APP: { fetch: appFetch }, APP_ORIGIN: 'https://app.availabooks.com' } as unknown as Env, appFetch };
}

function expectedSvg(url: string) {
  const qr = qrcode(0, 'M');
  qr.addData(url, 'Byte');
  qr.make();
  return qr.createSvgTag({ cellSize: 8, margin: 2, scalable: true });
}

describe('GET /api/qr/<name>.svg', () => {
  it("encodes this host's public link to the deck, without signing in", async () => {
    const { env, appFetch } = makeEnv();
    const res = await worker.fetch(new Request(`${ORIGIN}/api/qr/my-talk.svg`), env);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/svg+xml; charset=UTF-8');
    expect(await res.text()).toBe(expectedSvg(`${ORIGIN}/d/my-talk/`));
    expect(appFetch).not.toHaveBeenCalled();
  });

  it('uses the local origin in dev, so a phone scans the deck you are looking at', async () => {
    const local = 'https://local.availabooks.com:2734';
    const res = await worker.fetch(new Request(`${local}/api/qr/YhtLgrE4gitf.svg`), makeEnv().env);
    expect(await res.text()).toBe(expectedSvg(`${local}/d/YhtLgrE4gitf/`));
  });

  it('only makes codes for deck names, not arbitrary URLs', async () => {
    const { env } = makeEnv();
    for (const path of ['/api/qr/a.svg', '/api/qr/evil.example%2Fx.svg', '/api/qr/..%2F..%2Fx.svg', '/api/qr/my-talk']) {
      const res = await worker.fetch(new Request(`${ORIGIN}${path}`), env);
      expect(res.status).not.toBe(200);
    }
  });
});
