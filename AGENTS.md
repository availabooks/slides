# Slides

The Slides deck host at https://slides.availabooks.com: one Cloudflare Worker (`src/worker/`) with a Vite SPA (`web/`), decks stored in R2.

The canonical skill and CLI live here in `skills/slides/` (`SKILL.md` + `slides.mjs`), served at `/skills/slides/…`. (The app briefly hosted a copy under `app.availabooks.com/slides`; it was removed.)

## Sign-in

People sign in with their **Availabooks account**, the same setup as `../inbox-hunt`. No WorkOS, no session secret here.

- `src/worker/auth.ts` forwards only the `availabooks-session` cookie (Domain=availabooks.com) over the `APP` service binding to the app's `GET /api/auth/me/permissions`, and passes back a refreshed cookie when the app sends one.
- Publishing needs the app-wide `use-slides` permission, which comes with every paid-up AvailaBooks account (student or instructor). Signed in without it → 403 with `benefitsUrl`. LMS (Voshi) sessions count as signed out. Deck viewing (`/d/…`) is public.
- The cookie is `SameSite=None`, so every non-GET `/api/*` request must carry this site's own `Origin`. The CLI sends it.
- The CLI signs in through the app's CLI flow (`/api/auth/cli/login` → `/api/auth/cli/exchange`); it learns the app's address from `GET /api/me` (`appOrigin`).

Default `slides login` opens the browser. Pass `--host` / `SLIDES_HOST` for local or staging; the printed share URL is on that same host.

## Checks

`npm test`, `npm run build` (includes the typecheck). Local dev with real sign-in: `npm run dev` next to `cd ../app && npm run dev` (see README).
