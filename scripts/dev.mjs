// Local dev next to the Availabooks app, so sign-in works with real cookies.
//
//   app:    https://local.availabooks.com:2732   (cd ../app && npm run dev)
//   slides: https://local.availabooks.com:2734   (npm run dev)
//
// Signing in: by default you're sent to the local app's /login. Use "AvailaBooks account" (email and password)
// there; Google may refuse local.availabooks.com. To sign in with Google, pass --tunnel: sign-in then happens at
// https://dev.availabooks.com, the app's Cloudflare tunnel to the same local app (cd ../app && npm run dev:tunnel).
// Either way the session cookie is set on Domain=availabooks.com and lands in the local database.
//
// local.availabooks.com resolves to 127.0.0.1 (public DNS). The app sets its session cookie on
// Domain=availabooks.com, and cookies ignore ports, so the browser sends it here too. Both use the
// app's mkcert certificate. The APP service binding finds the app's `wrangler dev` automatically.
// Run `npm run build` first: the site is served from dist/.

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const HOST = 'local.availabooks.com';
const PORT = '2734';
const useTunnel = process.argv.includes('--tunnel');
// Only for sign-in links: the APP service binding always reaches the local app directly.
const APP_ORIGIN = useTunnel ? 'https://dev.availabooks.com' : 'https://local.availabooks.com:2732';
const certDir = join(homedir(), '.local', 'share', 'live-server-certs');
const cert = join(certDir, 'cert.pem');
const key = join(certDir, 'key.pem');

if (!existsSync(cert) || !existsSync(key)) {
  console.error(
    `No local HTTPS certificate at ${certDir}.\n` +
      'Make one with mkcert (the same one the app uses):\n' +
      `  mkcert -cert-file "${cert}" -key-file "${key}" localhost local.availabooks.com dev.availabooks.com 127.0.0.1`,
  );
  process.exit(1);
}

const args = [
  'wrangler',
  'dev',
  '--local',
  '--ip',
  HOST,
  '--port',
  PORT,
  '--local-protocol=https',
  '--https-cert-path',
  cert,
  '--https-key-path',
  key,
  // Without this, wrangler dev rewrites request URLs to the production route (slides.availabooks.com),
  // which breaks sign-in return links and the same-origin check on uploads.
  '--local-upstream',
  `${HOST}:${PORT}`,
  '--upstream-protocol',
  'https',
  '--var',
  `APP_ORIGIN:${APP_ORIGIN}`,
];

console.log(
  `\nSlides: https://${HOST}:${PORT}\n` +
    `Needs the app running (cd ../app && npm run dev)${useTunnel ? ' and its tunnel (npm run dev:tunnel)' : ''}. Sign-in happens at ${APP_ORIGIN}.\n`,
);

const child = spawn('npx', args, { stdio: 'inherit', shell: process.platform === 'win32' });
child.on('exit', (code) => process.exit(code ?? 0));
