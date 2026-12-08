// Sign-in through the Availabooks app, the same way inbox-hunt (hunt.availabooks.com) does it.
//
// People sign in at app.availabooks.com. The session cookie is set on Domain=availabooks.com, so it also
// reaches slides.availabooks.com. We forward only that cookie to the app (over the APP service binding)
// and ask which account it belongs to and what it may do. Publishing needs the app-wide `use-slides`
// permission, which comes with every paid-up AvailaBooks account (student or instructor); LMS (Voshi)
// sessions count as signed out.

export const SESSION_COOKIE = 'availabooks-session';
/** The app-wide permission Slides needs (GET /api/auth/me/permissions). */
export const SLIDES_PERMISSION = 'use-slides';

export type AuthEnv = {
  /** Private link to the Availabooks app Worker (availabooks-pro). */
  APP: Fetcher;
  /** Where people sign in, e.g. https://app.availabooks.com. */
  APP_ORIGIN: string;
};

export type Account = { id: string; email: string; name: string };

export type AuthResult =
  /** `setCookies`: a refreshed session cookie from the app, to pass on to the client. */
  | { ok: true; account: Account; setCookies: string[] }
  | { ok: false; reason: 'signed-out' }
  /** Signed in, but the account doesn't have Slides (a free Google account, or unpaid). */
  | { ok: false; reason: 'forbidden'; account: Account; setCookies: string[] }
  | { ok: false; reason: 'unavailable' };

/** Just the session cookie(s) from a Cookie header, so nothing else about the visitor is forwarded. */
export function sessionCookieHeader(cookieHeader: string | null): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader
    .split(';')
    .map((p) => p.trim())
    .filter((p) => p.startsWith(`${SESSION_COOKIE}=`) && p.length > SESSION_COOKIE.length + 1);
  return parts.length ? parts.join('; ') : null;
}

export async function checkAccount(request: Request, env: AuthEnv): Promise<AuthResult> {
  const cookie = sessionCookieHeader(request.headers.get('cookie'));
  if (!cookie) return { ok: false, reason: 'signed-out' };

  let response: Response;
  try {
    response = await env.APP.fetch(
      new Request(`${env.APP_ORIGIN}/api/auth/me/permissions`, { headers: { cookie, accept: 'application/json' } })
    );
  } catch (err) {
    console.error('Account check: could not reach the app', err);
    return { ok: false, reason: 'unavailable' };
  }
  // 401: no valid session. 403: an LMS (Voshi) session, which isn't an Availabooks account.
  if (response.status === 401 || response.status === 403) return { ok: false, reason: 'signed-out' };
  if (!response.ok) return { ok: false, reason: 'unavailable' };

  const body = (await response.json().catch(() => null)) as {
    user?: { id?: string; email?: string; firstName?: string | null; lastName?: string | null };
    permissions?: unknown;
  } | null;
  const user = body?.user;
  if (!user?.id || !Array.isArray(body?.permissions)) return { ok: false, reason: 'unavailable' };

  const email = user.email ?? '';
  const name = [user.firstName, user.lastName].filter(Boolean).join(' ').trim() || email || user.id;
  // Signed sessions slide forward: when one is old, the app answers with a fresh cookie (Domain=availabooks.com).
  // Pass it on, or someone who only uses Slides would be signed out when the old one expires.
  const setCookies = refreshedSessionCookies(response);
  const account = { id: user.id, email, name };
  if (!body.permissions.includes(SLIDES_PERMISSION)) return { ok: false, reason: 'forbidden', account, setCookies };
  return { ok: true, account, setCookies };
}

/** Signs out at the app (which clears the shared cookie), passing its Set-Cookie headers back. */
export async function signOut(request: Request, env: AuthEnv): Promise<string[]> {
  const cookie = sessionCookieHeader(request.headers.get('cookie'));
  if (!cookie) return [];
  try {
    const response = await env.APP.fetch(
      new Request(`${env.APP_ORIGIN}/api/auth/logout`, {
        method: 'POST',
        // The app checks the Origin of sign-outs. Ours is an *.availabooks.com origin the app trusts,
        // and only requests that already passed isSameOrigin get here.
        headers: { cookie, accept: 'application/json', origin: new URL(request.url).origin },
      })
    );
    return refreshedSessionCookies(response);
  } catch (err) {
    console.error('Session refresh: could not reach the app', err);
    return [];
  }
}

function refreshedSessionCookies(response: Response): string[] {
  return response.headers.getSetCookie().filter((c) => c.startsWith(`${SESSION_COOKIE}=`));
}

/** The app's page on what an account includes (Slides comes with an AvailaBooks account). */
export function benefitsUrl(env: AuthEnv): string {
  return `${env.APP_ORIGIN}/benefits`;
}

/** Availabooks sign-in, coming back to `returnTo` afterward (the app accepts any *.availabooks.com address). */
export function loginUrl(env: AuthEnv, returnTo: string): string {
  return `${env.APP_ORIGIN}/login?next=${encodeURIComponent(returnTo)}`;
}

/**
 * The session cookie is SameSite=None, so a browser sends it even on requests started by other sites.
 * Anything that changes state must come from our own pages (or the CLI, which sends our Origin).
 */
export function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get('origin');
  return origin !== null && origin === new URL(request.url).origin;
}
