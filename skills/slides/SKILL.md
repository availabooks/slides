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

### Host / share URL

Default host is `https://slides.availabooks.com`. Pass `--host` (or set `SLIDES_HOST`) for local/staging, e.g. `--host https://local.availabooks.com:2734`. The share URL the CLI prints is for **that same host**. A deck uploaded locally is not on production.

## Upload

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

Same `Cookie` and `Origin` headers as upload.

### Failures

| Status | Meaning |
| --- | --- |
| 400 | Missing `html` / files / zip, invalid `mode`, invalid `slug`, or no `index.html` |
| 401 | Not signed in, or the session expired (run `slides login`) |
| 403 | Wrong `Origin`, not the deck owner, or the account doesn't include Slides (the reply has `benefitsUrl`; tell the user, don't retry) |
| 409 | Custom slug already taken |
| 413 | Upload larger than ~10MB |
| 503 | Sign-in is unavailable right now; try again |

## Speaker notes, presenter view and the QR code

Decks that use `#deck > .slide` (or `.deck > section`) get the host runtime. It adds:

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
node slides.mjs upload deck.html
node slides.mjs upload deck.html --slug my-talk
node slides.mjs upload deck.html --slug my-talk --host https://local.availabooks.com:2734
node slides.mjs slug <deck-id> --slug new-name
node slides.mjs logout
```

Environment: `SLIDES_HOST` (default `https://slides.availabooks.com`), `SLIDES_SESSION` (session value, or `availabooks-session=value`), `SLIDES_SESSION_FILE`.

Do not invent other publish APIs.
