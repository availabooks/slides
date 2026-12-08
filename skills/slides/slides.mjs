#!/usr/bin/env node
/**
 * Slides CLI — bundled with the skill at skills/slides/
 *
 *   node slides.mjs login
 *   node slides.mjs upload deck.html --slug my-talk
 *   node slides.mjs upload ./my-deck/ --slug my-talk --replace
 *
 * Live: https://slides.availabooks.com/skills/slides/slides.mjs
 */

import { homedir } from "node:os";
import { mkdir, readFile, writeFile, chmod, unlink, readdir, stat } from "node:fs/promises";
import { dirname, resolve, basename, extname, relative, sep, join } from "node:path";
import { existsSync, statSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { execFile } from "node:child_process";

const DEFAULT_HOST = "https://slides.availabooks.com";
/** The Availabooks account session cookie (Domain=availabooks.com). Must match the app's ACCOUNT_SESSION_COOKIE. */
const SESSION_COOKIE = "availabooks-session";
const SESSION_PATH =
  process.env.SLIDES_SESSION_FILE || `${homedir()}/.slides/session`;
const BROWSER_LOGIN_TIMEOUT_MS = 5 * 60 * 1000;
/** Matches the host's upload limit. */
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

function usage() {
  return `Slides — publish HTML decks (Availabooks account required)

Usage:
  slides login [--host URL]
  slides upload <deck.html | folder | deck.zip> [--slug NAME] [--replace] [--host URL]
  slides list [--host URL]
  slides slug <deck-id> --slug NAME [--host URL]
  slides delete <deck-id> [--host URL]
  slides session
  slides logout
  slides whoami [--host URL]

login opens your browser to Availabooks sign-in, then returns a session to
this CLI via http://127.0.0.1.

upload:
  deck.html  Local images, CSS and JS it links to (relative paths) are sent too.
  folder     The whole folder is zipped and sent; it needs index.html (or one .html).
  --replace  With --slug: replace your own deck at that URL with this upload.

session prints the saved session value. Give it to an agent that can't open
a browser as SLIDES_SESSION. It is a password: share it only with that agent.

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

/** Flags that never take a value, so `--replace deck.html` keeps deck.html as the file. */
const BOOLEAN_FLAGS = new Set(["replace"]);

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
      if (!BOOLEAN_FLAGS.has(key) && next && !next.startsWith("-")) {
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
  } catch (err) {
    // No session file just means not signed in; anything else is worth knowing about.
    if (err?.code !== "ENOENT") console.error(`Could not read ${SESSION_PATH}: ${err?.message || err}`);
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
  } catch (err) {
    console.error(`Warning: could not make ${SESSION_PATH} private: ${err?.message || err}`);
  }
}

async function clearSession() {
  try {
    await unlink(SESSION_PATH);
  } catch (err) {
    if (err?.code !== "ENOENT") console.error(`Warning: could not remove ${SESSION_PATH}: ${err?.message || err}`);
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
    } catch (err) {
      console.error(`Sign-in callback failed: ${err?.message || err}`);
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
  if (res.status === 409) {
    return `${json?.error || "That URL is already taken"}. If it is your deck, add --replace to update it.`;
  }
  return json?.error || `${fallback} (${res.status}).`;
}

// ---------- Building the upload ----------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * A plain zip (deflate) of `entries`. No dependencies, so the CLI stays one file.
 * @param {Array<{ name: string; data: Buffer }>} entries
 */
function buildZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, "utf8");
    const packed = deflateRawSync(data);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, packed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + packed.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuf, end]);
}

function toZipPath(root, file) {
  return relative(root, file).split(sep).join("/");
}

/** Every file in `dir` (skipping dotfiles and node_modules). */
async function walkDir(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walkDir(full)));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

const REF_PATTERNS = [
  /\b(?:src|href|poster|data-src|data-background(?:-image)?)\s*=\s*["']([^"']+)["']/gi,
  /url\(\s*["']?([^"')]+?)["']?\s*\)/gi,
  /@import\s+["']([^"']+)["']/gi,
];

/** Local paths a page or stylesheet points to (no URLs, anchors or data:). */
function localRefs(text) {
  const refs = new Set();
  for (const re of REF_PATTERNS) {
    for (const m of text.matchAll(re)) {
      const raw = m[1].trim();
      if (!raw || /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(raw)) continue;
      refs.add(raw);
    }
  }
  return refs;
}

/**
 * An .html file plus the local files it links to (and that its CSS links to).
 * @returns {Promise<{ entries: Array<{ name: string; data: Buffer }>; warnings: string[] }>}
 */
async function collectPage(htmlPath) {
  const root = dirname(htmlPath);
  const warnings = [];
  const entries = [{ name: "index.html", data: await readFile(htmlPath) }];
  const seen = new Set([htmlPath]);
  const queue = [{ file: htmlPath, text: entries[0].data.toString("utf8") }];
  while (queue.length) {
    const { file, text } = queue.shift();
    for (const ref of localRefs(text)) {
      let path = ref.split(/[?#]/)[0];
      try {
        path = decodeURI(path);
      } catch (err) {
        warnings.push(`"${ref}" has a malformed %-escape (${err?.message || err}); looking for it as written.`);
      }
      if (!path) continue;
      if (path.startsWith("/")) {
        warnings.push(`"${ref}" starts with "/", so it won't load from the deck. Use a relative path.`);
        continue;
      }
      const target = resolve(dirname(file), path);
      if (seen.has(target)) continue;
      seen.add(target);
      const rel = relative(root, target);
      if (rel.startsWith("..")) {
        warnings.push(`"${ref}" is outside the deck's folder, so it won't be sent. Move it next to the deck.`);
        continue;
      }
      let info;
      try {
        info = statSync(target);
      } catch {
        warnings.push(`"${ref}" was not found next to the deck.`);
        continue;
      }
      if (!info.isFile()) continue;
      const data = await readFile(target);
      entries.push({ name: toZipPath(root, target), data });
      if (extname(target).toLowerCase() === ".css") {
        queue.push({ file: target, text: data.toString("utf8") });
      }
    }
  }
  return { entries, warnings };
}

/**
 * The form for /api/upload from a .html file, a folder, or a .zip.
 * @param {string} filePath
 */
async function uploadForm(filePath) {
  const form = new FormData();
  const name = basename(filePath);
  const info = await stat(filePath);

  if (info.isDirectory()) {
    const files = await walkDir(filePath);
    const names = files.map((f) => toZipPath(filePath, f));
    const htmls = names.filter((n) => /\.html?$/i.test(n));
    if (!names.includes("index.html") && htmls.length !== 1) {
      die(`${filePath} needs an index.html at the top of the folder.`);
    }
    const entries = [];
    for (const f of files) entries.push({ name: toZipPath(filePath, f), data: await readFile(f) });
    const total = entries.reduce((n, e) => n + e.data.length, 0);
    if (total > MAX_UPLOAD_BYTES) die(`That folder is ${(total / 1048576).toFixed(1)}MB; the limit is about 10MB.`);
    form.set("mode", "zip");
    form.set("zip", new Blob([buildZip(entries)], { type: "application/zip" }), `${name || "deck"}.zip`);
    console.error(`Sending ${entries.length} file(s) from ${filePath}.`);
    return form;
  }

  const ext = extname(name).toLowerCase();
  if (ext === ".zip") {
    form.set("mode", "zip");
    form.set("zip", new Blob([new Uint8Array(await readFile(filePath))], { type: "application/zip" }), name);
    return form;
  }
  if (ext !== ".html" && ext !== ".htm") {
    die("Upload a .html file, the deck's folder, or a .zip of it (with index.html).");
  }

  const { entries, warnings } = await collectPage(filePath);
  for (const w of warnings) console.error(`Warning: ${w}`);
  if (entries.length === 1) {
    form.set("mode", "paste");
    form.set("html", entries[0].data.toString("utf8"));
    return form;
  }
  const total = entries.reduce((n, e) => n + e.data.length, 0);
  if (total > MAX_UPLOAD_BYTES) die(`The deck and its files are ${(total / 1048576).toFixed(1)}MB; the limit is about 10MB.`);
  form.set("mode", "zip");
  form.set("zip", new Blob([buildZip(entries)], { type: "application/zip" }), "deck.zip");
  console.error(`Sending the deck with ${entries.length - 1} linked file(s): ${entries.slice(1).map((e) => e.name).join(", ")}`);
  return form;
}

// ---------- Commands ----------

async function listDecks(base, session) {
  const { res, json } = await api(base, "/api/decks", { headers: sessionHeaders(session) });
  if (!res.ok) die(failure(res, json, "Could not list decks"));
  return Array.isArray(json) ? json : [];
}

async function setSlug(base, session, deckId, slug) {
  return api(base, `/api/decks/${encodeURIComponent(deckId)}`, {
    method: "PATCH",
    headers: { ...sessionHeaders(session), "content-type": "application/json" },
    body: JSON.stringify({ slug }),
  });
}

async function deleteDeck(base, session, deckId) {
  return api(base, `/api/decks/${encodeURIComponent(deckId)}`, {
    method: "DELETE",
    headers: sessionHeaders(session),
  });
}

async function cmdUpload(base, args) {
  const fileArg = args._[1];
  if (!fileArg) die("Usage: slides upload <deck.html | folder | deck.zip> [--slug NAME] [--replace]");

  const filePath = resolve(fileArg);
  if (!existsSync(filePath)) die(`File not found: ${filePath}`);

  const slug = typeof args.slug === "string" ? args.slug : null;
  const replace = Boolean(args.replace);
  if (replace && !slug) die("--replace needs --slug NAME: the URL whose deck you're replacing.");

  const form = await uploadForm(filePath);
  const session = await ensureSession(base);

  // --replace: find your deck at that URL first, upload the new one without a URL, then move the URL over.
  const old = replace ? (await listDecks(base, session)).find((d) => d.slug === slug) : null;
  if (slug && !old) form.set("slug", slug);

  const { res, json } = await api(base, "/api/upload", {
    method: "POST",
    headers: sessionHeaders(session),
    body: form,
  });
  if (!res.ok) die(failure(res, json, "Upload failed"));
  if (!old) {
    console.log(publicUrl(base, json));
    return;
  }

  const cleared = await setSlug(base, session, old.id, null);
  if (!cleared.res.ok) {
    await deleteDeck(base, session, json.id);
    die(failure(cleared.res, cleared.json, "Could not replace the deck"));
  }
  const moved = await setSlug(base, session, json.id, slug);
  if (!moved.res.ok) {
    await setSlug(base, session, old.id, slug);
    await deleteDeck(base, session, json.id);
    die(failure(moved.res, moved.json, "Could not replace the deck"));
  }
  const removed = await deleteDeck(base, session, old.id);
  if (!removed.res.ok) {
    console.error(`Replaced, but the old copy (${old.id}) could not be removed. Delete it with: slides delete ${old.id}`);
  }
  console.log(publicUrl(base, moved.json));
}

async function cmdList(base) {
  const session = await ensureSession(base);
  const decks = await listDecks(base, session);
  if (decks.length === 0) {
    console.log("No decks yet.");
    return;
  }
  decks.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  for (const d of decks) {
    console.log(`${d.id}\t${publicUrl(base, d)}\t${d.title || "(untitled)"}`);
  }
}

async function cmdDelete(base, args) {
  const deckId = args._[1];
  if (!deckId) die("Usage: slides delete <deck-id>");
  const session = await ensureSession(base);
  const { res, json } = await deleteDeck(base, session, deckId);
  if (!res.ok) die(failure(res, json, "Could not delete the deck"));
  console.log("Deleted.");
}

async function cmdSession() {
  const session = await loadSession();
  if (!session) die("Not signed in. Run: slides login");
  console.error("This is your sign-in. Treat it like a password.");
  console.log(session);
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
    case "list":
      await cmdList(base);
      break;
    case "delete":
      await cmdDelete(base, args);
      break;
    case "session":
      await cmdSession();
      break;
    default:
      die(`Unknown command: ${cmd}\n\n${usage()}`);
  }
}

main().catch((err) => {
  die(err instanceof Error ? err.message : String(err));
});
