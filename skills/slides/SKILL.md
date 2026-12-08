---
name: slides
description: Publish HTML/CSS/JS presentation decks to Availabooks Slides (slides.availabooks.com). Use when hosting, uploading, sharing, or publishing Reveal.js, impress.js, or any self-contained HTML slides. Requires an Availabooks account. This skill includes a zero-dependency Node CLI (slides.mjs).
---

# Slides — host an HTML deck

**Slides** (`https://slides.availabooks.com`) hosts AI-made HTML/CSS/JS presentation decks. There is no on-site generator. You build the HTML, sign in with an Availabooks account, then upload and get a permanent public URL.

Live skill: `https://slides.availabooks.com/skills/slides/SKILL.md`
CLI (same package): `https://slides.availabooks.com/skills/slides/slides.mjs`
Zip of this folder: `https://slides.availabooks.com/skills/slides.zip`
Discovery: `https://slides.availabooks.com/llms.txt`

This skill **is** the package. The folder contains:

| File | Purpose |
| --- | --- |
| `SKILL.md` | This document |
| `slides.mjs` | Node 18+ CLI (no npm dependencies) |
| `package.json` | Optional `bin` so `npx slides` works from this folder |

Download the zip and unpack it — you get a `slides/` directory with those files. Drop that folder into your agent's skill path. If this skill is already on disk, run `node slides.mjs` from this directory.

## When to use this

Use this skill whenever the user wants to:

- Share a slide deck, talk, or demo as a link
- Host Reveal.js, impress.js, or a hand-written HTML presentation
- Publish HTML/CSS/JS slides without GitHub Pages, Netlify, or a zip attachment
- Choose a **custom URL** like `/d/my-talk/`

Do **not** invent other endpoints. Call only `slides.availabooks.com` for decks and `app.availabooks.com` for sign-in (or a `--host` the user gave).

## Auth required

Every upload needs an AvailaBooks account session (the `availabooks-session` cookie, the same one app.availabooks.com uses). Slides comes with an AvailaBooks account ($5 a year), for students and instructors; a free Google account doesn't include it.

```bash
curl -fsSL -o slides.mjs https://slides.availabooks.com/skills/slides/slides.mjs
node slides.mjs login
# finish sign-in in the browser, then:
node slides.mjs upload deck.html --slug my-talk
```

What `slides login` does:

1. Asks the Slides host which Availabooks app it trusts (`GET /api/me` → `appOrigin`)
2. Starts a temporary `http://127.0.0.1:<port>/callback` server
3. Opens the system browser to that app's `/api/auth/cli/login`, which shows Availabooks sign-in
4. After sign-in, the app redirects to the localhost callback with a short-lived code
5. The CLI exchanges the code at the app for the session cookie and saves it to `~/.slides/session`

Tell the user to finish signing in in the browser. Never invent passwords or codes. Browser CLI sign-in needs an Availabooks (email and password) account; the browser page explains what to do otherwise.

### Agents that can't open a browser

`slides login` needs a browser on the same machine (it waits on `127.0.0.1`). If you run in a cloud sandbox, a container, or anywhere the user can't click a browser window you opened, don't run `login`. Instead ask the user to do this on their own computer and give you the result:

```bash
node slides.mjs login     # signs in in their browser
node slides.mjs session   # prints the session value
```

Then set it for every command: `SLIDES_SESSION=<value> node slides.mjs upload …`. The value is a password: don't print it back, write it into the deck, or save it anywhere the user didn't ask for. If a command says the session expired, ask the user for a fresh one.

### Host / share URL

Default host is `https://slides.availabooks.com`. Pass `--host` (or set `SLIDES_HOST`) for local/staging, e.g. `--host https://local.availabooks.com:2734`. The share URL the CLI prints is for **that same host**. A deck uploaded locally is not on production.

## Upload

Use the CLI. It handles the session, the `Origin` header, linked files and replacing.

```bash
node slides.mjs upload deck.html                       # one page
node slides.mjs upload ./my-deck/                      # a folder with index.html
node slides.mjs upload deck.html --slug my-talk        # custom URL /d/my-talk/
node slides.mjs upload deck.html --slug my-talk --replace   # update your deck at /d/my-talk/
```

It prints the share URL on stdout. Give the user that URL exactly.

### Images, CSS and JS files

A deck is served from its own folder, `/d/<name>/`. Anything it loads must either be inlined, be a full `https://` URL (a CDN), or be uploaded with it at the same relative path.

- `upload deck.html` also sends the local files the page links to by relative path (`img/chart.png`, `style.css`, and the `url(…)`s inside that CSS). It warns about links it can't send. Fix every warning before you give the user the URL:
  - **not found**: the file isn't where the link says.
  - **starts with "/"**: `/img/x.png` points at the site root, not the deck. Write `img/x.png`.
  - **outside the deck's folder**: `../x.png` can't be sent. Move the file next to the deck.
- `upload ./folder/` sends the whole folder (skipping dotfiles and `node_modules`). It needs `index.html` at the top (or exactly one `.html` file).
- Files loaded only from JavaScript (`fetch("data.json")`) aren't detected from a single `.html`. Upload the folder instead.

### Updating a deck

Uploading again always makes a **new** deck. Uploading again with the same `--slug` fails with 409 "That URL is already taken", even if it's your own deck. To update a deck at its URL, add `--replace`:

```bash
node slides.mjs upload deck.html --slug my-talk --replace
```

That uploads the new version, moves `/d/my-talk/` to it and deletes the old one. The URL stays the same. If the deck has no custom URL (only `/d/<id>/`), you can't keep that URL: upload again, give the user the new URL, and `slides delete <old-id>` if they want the old one gone. When you make a deck you expect to revise, give it a `--slug` the first time.

### HTTP API

Only when the CLI can't run (no Node 18+):

```bash
curl -sS -X POST https://slides.availabooks.com/api/upload \
  -H "Origin: https://slides.availabooks.com" \
  -H "Cookie: availabooks-session=$SESSION" \
  -F mode=paste \
  -F html=@deck.html \
  -F slug=my-talk
```

`Origin` must be the Slides host: writes from any other origin are refused. `$SESSION` is the saved session value (the part after `availabooks-session=` in `~/.slides/session`).

Success (201): `{ "id", "slug", "url" }`. Give the user `url` (example `https://slides.availabooks.com/d/<id>/`).

Modes: `paste` (field `html`), `files` (repeat field `files`, include `index.html`), `zip` (field `zip`). Max ~10MB.

Custom slugs: `^[a-z][a-z0-9-]{1,31}$`. Reserved: `api`, `d`, `upload`, `sign-in`, `decks`, `pricing`, `assets`, `www`.

### Managing decks

- `GET /api/decks` — your decks
- `PATCH /api/decks/<id>` `{ "slug": "new-name" }` (or `null` to clear) — owner only
- `DELETE /api/decks/<id>` — unpublish, owner only

Same `Cookie` and `Origin` headers as upload. To replace a deck over HTTP: upload the new version without `slug`, `PATCH` the old deck's slug to `null`, `PATCH` the new deck's slug to the name, then `DELETE` the old deck.

### Failures

| Status | Meaning |
| --- | --- |
| 400 | Missing `html` / files / zip, invalid `mode`, invalid `slug`, or no `index.html` |
| 401 | Not signed in, or the session expired (run `slides login`) |
| 403 | Wrong `Origin`, not the deck owner, or the account doesn't include Slides (the reply has `benefitsUrl`; tell the user, don't retry) |
| 409 | Custom slug already taken: by your own deck (use `--replace`) or someone else's (pick another slug) |
| 413 | Upload larger than ~10MB |
| 503 | Sign-in is unavailable right now; try again |

## How decks are shown

Any HTML page works: the host serves it as is. On top of that, the host adds its own slideshow controls when it finds the slides:

| Deck markup | What happens |
| --- | --- |
| `#deck > .slide`, `.deck > .slide`, `[data-slides] > .slide`, `#deck > section`, `.deck > section`, or 2+ sibling `.slide` elements | Host runtime: one slide at a time, arrow keys, swipe on phones, `#n` links, thumbnail jumper, speaker notes, presenter view, QR code |
| Reveal.js (`.reveal .slides`) or impress.js (`#impress`) | Left alone: the framework's own controls, `#/n` links and overview |
| Anything else | Shown as a normal page, no host controls |

When you write a deck from scratch, use `<main id="deck">` with one `<section class="slide">` per slide. Don't add your own next/previous buttons, slide counter or keyboard handling: the host adds them, and yours will clash. To turn the host runtime off entirely, add `data-slides-host="off"` to `<html>`.

## Speaker notes, presenter view and the QR code

The host runtime (above) adds:

- **Speaker notes.** Put them inside the slide as `<aside class="notes">…</aside>` (HTML allowed), or as a `data-notes="…"` attribute on the slide. `.speaker-notes` and `[data-speaker-notes]` also work. Notes are never shown to the audience. Write notes whenever the user wants talking points.
- **Presenter view.** Only for the presenter: the audience view has no presenter button. On **My decks**, **Present** opens presenter view in a new tab (current slide large, previous and next under it, notes on the right, a timer you can pause and reset, which survives a refresh, and an "All slides" grid) and turns the current tab into the slideshow. Moving in either tab moves the other (same browser). Presenter view is also at `/d/<name>/?presenter=1`.
- **Follow-along QR code** on the first slide, bottom right: "Follow along on your phone", linking to the deck. To turn it off, add `data-slides-qr="off"` to `<html>`.

```html
<section class="slide">
  <h1>Why it matters</h1>
  <aside class="notes"><p>Start with the customer story. Pause for questions.</p></aside>
</section>
```

## PowerPoint and Google Slides

To host an existing PowerPoint or Google Slides deck, send the user to **Upload → PowerPoint / Google Slides** on slides.availabooks.com (the CLI can't convert them). PowerPoint: upload the PDF export, plus the `.pptx` to keep speaker notes. Google Slides: paste a link shared as "Anyone with the link". Imported decks keep their original shape, so on phones they show letterboxed rather than reflowed.

## Deck viewing

Published decks are public at `https://slides.availabooks.com/d/<id-or-slug>/`. No auth required to view.

## CLI

```bash
node slides.mjs login
node slides.mjs whoami
node slides.mjs session                 # print the session value for SLIDES_SESSION
node slides.mjs upload deck.html
node slides.mjs upload ./my-deck/
node slides.mjs upload deck.html --slug my-talk
node slides.mjs upload deck.html --slug my-talk --replace
node slides.mjs upload deck.html --slug my-talk --host https://local.availabooks.com:2734
node slides.mjs list                    # your decks: id, URL, title
node slides.mjs slug <deck-id> --slug new-name
node slides.mjs delete <deck-id>
node slides.mjs logout
```

Environment: `SLIDES_HOST` (default `https://slides.availabooks.com`), `SLIDES_SESSION` (session value, or `availabooks-session=value`), `SLIDES_SESSION_FILE`.

Do not invent other publish APIs.
