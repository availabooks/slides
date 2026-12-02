Slides — Cloudflare Workers app
===============================

Host for AI‑made HTML/CSS/JS presentation decks, at https://slides.availabooks.com. Part of the AvailaBooks account ($5 a year), for students and instructors.

- Sign in with your **AvailaBooks account** (the same one as app.availabooks.com; Slides comes with it), then paste HTML, upload multiple files, or upload a zip to get a permanent public URL `/d/<id>/`
- Pick a custom slug like `/d/welcome/`
- Links never expire; owners can unpublish from "My decks"
- Anyone can view a published deck

Public source: https://github.com/availabooks/slides

For AI agents
-------------

Publish with the skill + CLI. An Availabooks account is required.

- Live skill: https://slides.availabooks.com/skills/slides/SKILL.md
- Live CLI (same package): https://slides.availabooks.com/skills/slides/slides.mjs
- Skill zip: https://slides.availabooks.com/skills/slides.zip
- Discovery file: https://slides.availabooks.com/llms.txt
- Source: `skills/slides/` (`SKILL.md` + `slides.mjs`)

```
curl -fsSL -o slides.mjs https://slides.availabooks.com/skills/slides/slides.mjs
node slides.mjs login
# finish sign-in in the browser, then:
node slides.mjs upload deck.html --slug my-talk
```

`login` opens the browser to Availabooks sign-in (the app's CLI sign-in flow, which needs an Availabooks email-and-password account). Pass `--host` for non-production; the share URL is on that host.

Sign-in
-------

Slides uses the same setup as `../inbox-hunt`:

- Availabooks sets its session cookie (`availabooks-session`) on `Domain=availabooks.com`, so the browser also sends it to `slides.availabooks.com`.
- `src/worker/auth.ts` forwards only that cookie to the app over a service binding (`APP` → `availabooks-pro`), calling `GET /api/auth/me/permissions`. The app answers with the account. If the app can't be reached, writes are refused (503).
- Publishing needs the app-wide **`use-slides`** permission, the way inbox-hunt needs `run-email-storm`. The app gives it to every paid-up AvailaBooks account, student or instructor (and to superusers); free Google accounts don't have it unless it's granted by hand (`node scripts/grant-permission.js <user id> use-slides --remote` in `../app`). Signed in without it: 403 with a link to `app.availabooks.com/benefits`, and the site says so. LMS (Voshi) sessions count as signed out.
- Because the cookie is `SameSite=None`, every non-GET `/api/*` request must come with this site's own `Origin`, so another website can't upload or unpublish from a signed-in browser.
- When the app refreshes an old session, the new cookie is passed back to the browser (or saved by the CLI).
- Signed-out visitors get links to `https://app.availabooks.com/login?next=…`, which returns them here. `/sign-in` redirects there too.
- Signing out (`POST /api/auth/logout`) signs out at the app, so it ends the Availabooks session everywhere.

Deploy the Availabooks app first: it provides `/api/auth/me/permissions`.

Production hosting
------------------

- Production URL (Availabooks account): https://slides.availabooks.com
- Lives under the Availabooks Cloudflare account.
- When accessed at `slides.availabooks.com`, API responses return absolute share links like `https://slides.availabooks.com/d/<id>/`. In local dev, links remain relative (`/d/<id>/`).

Stack
-----

- One Cloudflare Worker with Static Assets (NOT Pages)
- R2 only for files and metadata — no database
- Sign-in through the Availabooks app (service binding `APP`), no auth provider of its own
- TypeScript, npm
- Vite SPA in `web/` builds to `dist/`; Worker in `src/worker/`
- `wrangler.jsonc` sets `assets.directory = dist`, `compatibility_date: 2026-09-12`, `compatibility_flags: ["nodejs_compat"]`
- Custom domain is configured via Workers Routes/Custom Domains. `wrangler.jsonc` includes:
  - `routes: [{ "pattern": "slides.availabooks.com", "custom_domain": true }]`
  - `workers_dev: false` (the session cookie never reaches workers.dev, so nobody could sign in there)

R2 layout
---------

```
d/<deckId>/index.html
d/<deckId>/...assets...
d/<deckId>/_meta.json  { id, ownerUserId, createdAt, title, entry, slug }   ownerUserId = Availabooks account id
users/<userId>/decks/<deckId>  pointer for listing
slugs/<slug>  pointer to deckId (signed-in custom URLs only)
```

Getting started (local)
-----------------------

Prereqs:
- Node 18+ and npm
- Cloudflare `wrangler` (installed via devDependency)

1) Install deps and build the SPA
```
npm install
npm run build
```

2) Configure local R2 and required bindings

Wrangler will create a preview R2 bucket automatically for `dev`. Production uses `deckdrop-decks`; preview uses `deckdrop-decks-dev` (see `wrangler.jsonc`).

3) Run locally, next to the Availabooks app

Sign-in depends on the Availabooks session cookie, which browsers send only to `*.availabooks.com` over HTTPS. Locally, both Workers run on `local.availabooks.com` (public DNS points it at `127.0.0.1`) on different ports; cookies ignore ports, so the app's cookie reaches Slides too.

| | Address | Start it with |
|---|---|---|
| Availabooks app | https://local.availabooks.com:2732 | `cd ../app && npm run dev` |
| Slides | https://local.availabooks.com:2734 | `npm run build && npm run dev` |

Slides' startup table should show `env.APP (availabooks-pro) … [connected]`. Sign-in checks then go to your **local** app and its local accounts. Use "AvailaBooks account" (email and password) on the local sign-in page; for Google, run `npm run dev -- --tunnel` with `npm run dev:tunnel` in `../app`.

To use the CLI against local dev, trust the mkcert CA in Node: `NODE_EXTRA_CA_CERTS="$(mkcert -CAROOT)/rootCA.pem" node skills/slides/slides.mjs login --host https://local.availabooks.com:2734`.

The Worker handles:
  - `GET /d/:id` and `GET /d/:id/*` — serve from R2 (never `_meta.json`), public. Custom slugs like `/d/welcome/` resolve via `slugs/<slug>`. HTML decks get a viewport tag if missing plus `/slides-host/` runtime (swipe, `#n` hashes, thumbnail picker, presenter view, follow-along QR code) when the markup uses `.slide` / `#deck`.
  - `GET /api/me` — `{ authenticated, canPublish, user, loginUrl, benefitsUrl, appOrigin }`
  - `GET /api/qr/<name>.svg` — QR code for this host's `/d/<name>/` link (public; used on the first slide)
  - `POST /api/upload` — multipart (paste|files|zip), optional `slug`, ~10MB limit. Signed in.
  - `GET /api/decks` — list for the signed‑in account
  - `PATCH /api/decks/:id` `{ slug }` — owner only; set or clear a custom URL
  - `DELETE /api/decks/:id` — owner only
  - `POST /api/auth/logout` — signs out at the app
  - `GET /sign-in` — redirects to Availabooks sign-in
  - Any other address that isn't one of the site's pages (`/`, `/upload`, `/decks`, `/pricing`) or files, and any missing deck or deck file: a 404 page, "Sorry, this page can't be found. It may have been moved or deleted, or you may have the wrong address." (`src/worker/pages.ts`). An unexpected error shows a friendly 500 page.

Tests: `npm test` (sign-in gate, origin check, ownership, cookie refresh).

Deploy
------

Pushing (or merging) to `main` on https://github.com/availabooks/slides deploys production at https://slides.availabooks.com. The workflow is `.github/workflows/deploy.yml`: install, `npm run build`, then `wrangler deploy` via `cloudflare/wrangler-action`.

GitHub Actions needs these repository (or org) secrets — same names as `availabooks/app`:

- `CLOUDFLARE_API_TOKEN` — token with **Edit Cloudflare Workers** on the Availabooks account
- `CLOUDFLARE_ACCOUNT_ID` — `0bfdb544606ce71a8c67be03fabd48ee`

First-time account setup (once):
```
wrangler r2 bucket create deckdrop-decks
```

Manual deploy from a laptop:
```
npm run build
npx wrangler deploy
```

Attach the custom domain
------------------------

- Preferred (Dashboard): Cloudflare Dashboard → Workers & Pages → select this Worker → Custom Domains → Add → `slides.availabooks.com`. This creates the route and DNS record in the Availabooks zone.
- Alternative: `wrangler.jsonc` already attaches the hostname as a Workers custom domain:
  ```
  "routes": [{ "pattern": "slides.availabooks.com", "custom_domain": true }]
  ```
  `wrangler deploy` creates the custom domain in the Availabooks zone. The zone `availabooks.com` must already exist in that account.

Notes
-----

- Deck IDs are short URL‑safe strings. Owners can unpublish (delete) decks they own.
- The Worker runs first and falls back to static assets; the SPA uses client‑side routing with single‑page‑application fallback for unknown paths.

Presenter view and QR code
--------------------------

Both live in the deck runtime (`src/runtime/slides-host.js` + `.css`), so they work for every deck the runtime takes over (`#deck > .slide`, `.deck > section`, …; not Reveal.js or impress.js decks, which bring their own).

- **Presenter view:** the audience view has no way into it. **Present** on My decks opens `/d/<name>/?presenter=1#1` in a new tab and turns the current tab into the slideshow (browsers allow one new tab per click; if even that's blocked, the current tab shows presenter view and its **Open slideshow** button opens the audience tab). Layout: the current slide large on the left with previous and next under it, speaker notes on the right (about a third of the width), a timer with Pause and Reset (kept per tab in sessionStorage, so a refresh keeps it) and an "All slides" grid. The two tabs stay on the same slide over a `BroadcastChannel` named after the deck path, so it works in the same browser (e.g. presenter tab on the laptop screen, audience tab on the projector). A freshly opened presenter tab asks the audience tab where it is and follows it.
- **Speaker notes:** `<aside class="notes">` (Reveal.js convention), `.speaker-notes`, `[data-speaker-notes]`, or `data-notes="…"` on the slide. They're always hidden on the audience view.
- **QR code:** on the first slide only, bottom right, about an eighth of the screen, "Follow along on your phone". It encodes `<origin>/d/<name>/` (served as SVG by `/api/qr/<name>.svg`). Hidden on phone-width screens. Turn it off per deck with `<html data-slides-qr="off">`.

Importing PowerPoint and Google Slides
--------------------------------------

Upload → **PowerPoint / Google Slides** turns an existing deck into a hosted one, in the browser (`web/src/import/`):

- **PowerPoint:** the person uploads the PDF (File → Save As / Export → PDF) and, optionally, the `.pptx` for its speaker notes. A Worker can't render `.pptx`, so the PDF is the source of the pictures.
- **Google Slides:** the person pastes a share link (General access: "Anyone with the link"). `GET /api/import/google/<id>.pdf|.pptx` (signed in, `use-slides`) fetches Google's exports for that id only, never an arbitrary URL; a deck that isn't shared gets a 403 that says how to share it.
- pdf.js (loaded only on import) draws each page as a WebP (JPEG where WebP can't be encoded), stepping the size and quality down until the deck fits the ~10MB upload limit. Each page's text becomes the image's alt text. Notes come from the `.pptx` (`pptxNotes.ts`, hidden slides skipped like the PDF export does); if the slide counts still differ, notes are left out and the page says so.
- The deck is a normal deck (`index.html` + `slide-NN.webp`, uploaded with `mode=files`), marked `<html data-slides-fit="fixed" data-slides-aspect="…">` and `_meta.json` `layout: "fixed"`. The runtime then keeps each slide's shape on every screen, letterboxed on phones, and sizes previews to that shape. The Upload page warns that such decks won't adapt to phones the way web decks do (they still look fine).
- The CLI doesn't import (it has no PDF renderer); use the Upload page.
