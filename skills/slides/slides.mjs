#!/usr/bin/env node
/**
 * Slides CLI — bundled with the skill at skills/slides/
 *
 *   node slides.mjs login
 *   node slides.mjs upload deck.html --slug my-talk
 *
 * Live: https://slides.availabooks.com/skills/slides/slides.mjs
 */

import { homedir } from "node:os";
import { mkdir, readFile, writeFile, chmod, unlink } from "node:fs/promises";
import { dirname, resolve, basename, extname } from "node:path";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { execFile } from "node:child_process";

const DEFAULT_HOST = "https://slides.availabooks.com";
/** The Availabooks account session cookie (Domain=availabooks.com). Must match the app's ACCOUNT_SESSION_COOKIE. */
const SESSION_COOKIE = "availabooks-session";
const SESSION_PATH =
  process.env.SLIDES_SESSION_FILE || `${homedir()}/.slides/session`;
const BROWSER_LOGIN_TIMEOUT_MS = 5 * 60 * 1000;

function usage() {
  return `Slides — publish HTML decks (Availabooks account required)

Usage:
  slides login [--host URL]
  slides upload <file> [--slug NAME] [--host URL]
  slides slug <deck-id> --slug NAME [--host URL]
  slides logout
  slides whoami [--host URL]

login opens your browser to Availabooks sign-in, then returns a session to
this CLI via http://127.0.0.1.

Environment:
  SLIDES_HOST          Default ${DEFAULT_HOST}
  SLIDES_SESSION       Session cookie value (or ${SESSION_COOKIE}=value) overriding the saved file
  SLIDES_SESSION_FILE  Session file (default ~/.slides/session)
`;
}

function host() {
  return (process.env.SLIDES_HOST || DEFAULT_HOST).replace(/\/$/, "");
}

function originFor(base) {
  try {
    return new URL(base).origin;
  } catch {
    return base;
  }
}

function die(message, code = 1) {
  console.error(message);
  process.exit(code);
}

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") {
      args.help = true;
    } else if (a.startsWith("--") && a.includes("=")) {
      const eq = a.indexOf("=");
      args[a.slice(2, eq)] = a.slice(eq + 1);
    } else if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("-")) {
        args[key] = next;
        i++;
      } else {
        args[key] = true;
      }
    } else {
      args._.push(a);
    }
  }
  return args;
}

/**
 * Calls `base` (the Slides host or the Availabooks app). Sends that host's Origin, since both refuse
 * writes from other origins. When the response carries a refreshed session cookie, saves it.
 * @param {string} base
 * @param {string} path
 * @param {RequestInit} [init]
 */
async function api(base, path, init = {}) {
  const headers = new Headers(init.headers || {});
  if (!headers.has("Origin")) {
    headers.set("Origin", originFor(base));
  }
  const res = await fetch(`${base}${path}`, { ...init, headers });
  const refreshed = sessionFromSetCookie(res.headers.getSetCookie());
  if (refreshed && !process.env.SLIDES_SESSION) {
    await saveSession(refreshed);
  }
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { error: text || `HTTP ${res.status}` };
  }
  return { res, json };
}

/**
 * The live session cookie value in Set-Cookie headers, skipping expirations (Max-Age=0).
 * @param {string[]} headers
 * @returns {string | null}
 */
function sessionFromSetCookie(headers) {
  for (const header of headers) {
    const str = String(header).trim();
    if (!str.startsWith(`${SESSION_COOKIE}=`) || /\bMax-Age=0\b/i.test(str)) continue;
    const value = str.split(";")[0].slice(SESSION_COOKIE.length + 1).trim();
    if (value) return value;
  }
  return null;
}

/**
 * A saved session: `availabooks-session=value` or a bare value.
 * @param {string} raw
 * @returns {string | null}
 */
function parseStoredSession(raw) {
  const line = raw.trim();
  if (!line) return null;
  if (line.startsWith(`${SESSION_COOKIE}=`)) {
    return line.slice(SESSION_COOKIE.length + 1) || null;
  }
  // Sessions saved by older versions of this CLI used other cookie names; they no longer work.
  return line.includes("=") ? null : line;
}

async function loadSession() {
  if (process.env.SLIDES_SESSION) {
    return parseStoredSession(process.env.SLIDES_SESSION);
  }
  try {
    return parseStoredSession(await readFile(SESSION_PATH, "utf8"));
  } catch {
    return null;
  }
}

/**
 * @param {string} value
 */
async function saveSession(value) {
  await mkdir(dirname(SESSION_PATH), { recursive: true });
  await writeFile(SESSION_PATH, `${SESSION_COOKIE}=${value}\n`, {
    mode: 0o600,
  });
  try {
    await chmod(SESSION_PATH, 0o600);
  } catch {
    /* ignore */
  }
}

async function clearSession() {
  try {
    await unlink(SESSION_PATH);
  } catch {
    /* ignore */
  }
}

/**
 * Where to sign in for this Slides host: it reports the Availabooks app it trusts.
 * @param {string} base
 */
async function appOriginFor(base) {
  const { res, json } = await api(base, "/api/me");
  if (!res.ok || typeof json?.appOrigin !== "string") {
    die(json?.error || `Could not reach ${base} (${res.status}).`);
  }
  return json.appOrigin.replace(/\/$/, "");
}

async function ensureSession(base) {
  let session = await loadSession();
  if (session) return session;
  await browserLogin(base);
  session = await loadSession();
  if (!session) {
    die("Signed in, but no session was saved. Try login again.");
  }
  return session;
}

/**
 * @param {string} session
 */
function sessionHeaders(session) {
  return {
    Cookie: `${SESSION_COOKIE}=${session}`,
  };
}

/**
 * Opens `url` in the system browser when possible.
 * @param {string} url
 */
function openBrowser(url) {
  const platform = process.platform;
  if (platform === "darwin") {
    execFile("open", [url], () => {});
    return;
  }
  if (platform === "win32") {
    execFile("cmd", ["/c", "start", "", url], () => {});
    return;
  }
  execFile("xdg-open", [url], () => {});
}

/**
 * Browser login at the Availabooks app: local callback + its `/login` UI (the app's CLI sign-in flow).
 * @param {string} base
 */
async function browserLogin(base) {
  const appOrigin = await appOriginFor(base);
  const state = randomBytes(24).toString("base64url");

  /** @type {(value: { code: string; state: string }) => void} */
  let resolveCallback = () => {};
  const gotCallback = new Promise((resolve) => {
    resolveCallback = resolve;
  });

  const server = createServer((req, res) => {
    try {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      if (url.pathname !== "/callback") {
        res.writeHead(404, { "content-type": "text/plain" });
        res.end("Not found");
        return;
      }
      const code = url.searchParams.get("code") || "";
      const returnedState = url.searchParams.get("state") || "";
      if (!code || returnedState !== state) {
        res.writeHead(400, { "content-type": "text/plain" });
        res.end("Invalid callback. You can close this window.");
        return;
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(
        "<!doctype html><title>Signed in</title><p>Signed in to Availabooks Slides CLI. You can close this window.</p>",
      );
      resolveCallback({ code, state: returnedState });
    } catch {
      res.writeHead(500, { "content-type": "text/plain" });
      res.end("Callback error");
    }
  });

  const port = await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("Could not bind local login callback."));
        return;
      }
      resolve(address.port);
    });
  });

  const redirectUri = `http://127.0.0.1:${port}/callback`;
  const loginUrl = `${appOrigin}/api/auth/cli/login?${new URLSearchParams({
    redirect_uri: redirectUri,
    state,
  }).toString()}`;

  console.error("Opening browser to sign in…");
  console.error(`If nothing opens, visit:\n  ${loginUrl}`);
  openBrowser(loginUrl);

  const timeout = setTimeout(() => {
    server.close();
    die("Timed out waiting for browser sign-in. Run slides login again.");
  }, BROWSER_LOGIN_TIMEOUT_MS);

  try {
    const callback = await gotCallback;
    clearTimeout(timeout);
    server.close();

    const { res, json } = await api(appOrigin, "/api/auth/cli/exchange", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        code: callback.code,
        state: callback.state,
      }),
    });
    if (!res.ok || json?.cookie?.name !== SESSION_COOKIE || !json?.cookie?.value) {
      die(json?.error || "Could not finish browser sign-in.");
    }
    await saveSession(String(json.cookie.value));
  } finally {
    clearTimeout(timeout);
    server.close();
  }
}

async function cmdLogin(base) {
  await clearSession();
  await browserLogin(base);
  const session = await loadSession();
  if (!session) die("Signed in, but no session was saved.");
  const { json } = await api(base, "/api/me", {
    headers: sessionHeaders(session),
  });
  if (json?.authenticated && json?.user?.email) {
    console.log(`Signed in as ${json.user.email}.`);
    return;
  }
  console.log("Signed in.");
}

async function cmdWhoami(base) {
  const session = await loadSession();
  if (!session) die("Not signed in. Run: slides login");
  const { json } = await api(base, "/api/me", {
    headers: sessionHeaders(session),
  });
  if (!json?.authenticated || !json?.user) {
    die(json?.error || "Session expired. Run: slides login");
  }
  console.log(json.user.email || json.user.name || "signed in");
}

async function cmdLogout() {
  await clearSession();
  console.log("Signed out.");
}

/**
 * Explains a failed call, pointing to `slides login` when the session is missing or expired.
 * @param {Response} res
 * @param {any} json
 * @param {string} fallback
 */
function failure(res, json, fallback) {
  if (res.status === 401) {
    return "Not signed in, or your session expired. Run: slides login";
  }
  if (res.status === 403 && json?.benefitsUrl) {
    return `${json.error}\nSee ${json.benefitsUrl}`;
  }
  return json?.error || `${fallback} (${res.status}).`;
}

async function cmdUpload(base, args) {
  const fileArg = args._[1];
  if (!fileArg) die("Usage: slides upload <file> [--slug NAME]");

  const filePath = resolve(fileArg);
  if (!existsSync(filePath)) die(`File not found: ${filePath}`);

  const slug = typeof args.slug === "string" ? args.slug : null;
  const session = await ensureSession(base);

  const buf = await readFile(filePath);
  const name = basename(filePath);
  const ext = extname(name).toLowerCase();
  const form = new FormData();

  if (ext === ".zip") {
    form.set("mode", "zip");
    form.set(
      "zip",
      new Blob([new Uint8Array(buf)], { type: "application/zip" }),
      name,
    );
  } else if (ext === ".html" || ext === ".htm") {
    form.set("mode", "paste");
    form.set("html", buf.toString("utf8"));
  } else {
    die("Upload a .html file or a .zip of the deck (must include index.html).");
  }

  if (slug) form.set("slug", slug);

  const { res, json } = await api(base, "/api/upload", {
    method: "POST",
    headers: sessionHeaders(session),
    body: form,
  });

  if (!res.ok) {
    die(failure(res, json, "Upload failed"));
  }

  console.log(publicUrl(base, json));
}

async function cmdSlug(base, args) {
  const deckId = args._[1];
  const slug = typeof args.slug === "string" ? args.slug : args._[2];
  if (!deckId || !slug) die("Usage: slides slug <deck-id> --slug NAME");

  const session = await ensureSession(base);
  const { res, json } = await api(
    base,
    `/api/decks/${encodeURIComponent(deckId)}`,
    {
      method: "PATCH",
      headers: {
        ...sessionHeaders(session),
        "content-type": "application/json",
      },
      body: JSON.stringify({ slug }),
    },
  );
  if (!res.ok) {
    die(failure(res, json, "Could not set URL"));
  }
  console.log(publicUrl(base, json));
}

function publicUrl(base, json) {
  const raw = json?.url;
  if (typeof raw === "string" && raw.startsWith("http")) return raw;
  if (typeof raw === "string" && raw.startsWith("/")) return `${base}${raw}`;
  const name = json?.slug || json?.id;
  if (!name) die("Upload succeeded but the host did not return a URL.");
  return `${base}/d/${name}/`;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || args._.length === 0) {
    console.log(usage());
    process.exit(args.help || args._.length === 0 ? 0 : 1);
  }

  const base =
    typeof args.host === "string" ? args.host.replace(/\/$/, "") : host();
  const cmd = args._[0];

  switch (cmd) {
    case "upload":
      await cmdUpload(base, args);
      break;
    case "login":
      await cmdLogin(base);
      break;
    case "logout":
      await cmdLogout();
      break;
    case "whoami":
      await cmdWhoami(base);
      break;
    case "slug":
      await cmdSlug(base, args);
      break;
    default:
      die(`Unknown command: ${cmd}\n\n${usage()}`);
  }
}

main().catch((err) => {
  die(err instanceof Error ? err.message : String(err));
});
