// Standalone error pages for addresses the Worker can't serve: unknown paths, missing decks, unexpected errors.
// Self-contained HTML in the AvailaBooks brand (the site's own CSS file has a hashed name the Worker doesn't know).

const NOT_FOUND = {
  title: "Sorry, this page can't be found",
  body: 'It may have been moved or deleted, or you may have the wrong address.'
};

const SERVER_ERROR = {
  title: 'Sorry, something went wrong',
  body: "We couldn't show this page just now. Try again in a moment."
};

function page({ title, body }: { title: string; body: string }): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex" />
<title>${title} · AvailaBooks Slides</title>
<link rel="icon" href="/favicon.png" type="image/png" />
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="https://fonts.googleapis.com/css2?family=Alegreya:wght@500&family=Alegreya+Sans:wght@400;500&display=swap" rel="stylesheet" />
<style>
:root { --avb-ink: #1B2A4A; --avb-ai: #C2662D; --avb-navy-ground: #16233D; --bg: #F5F6F8; --fg: #1A1F2B; --muted: #5D6575; --line: #DCE0E7; }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; display: flex; flex-direction: column; background: var(--bg); color: var(--fg);
  font: 400 1.0625rem/1.6 "Alegreya Sans", "Segoe UI", system-ui, sans-serif; }
header { padding: 1rem 1.25rem; border-bottom: 1px solid var(--line); background: #fff; }
.logo { font: 500 1.35rem/1 "Alegreya", Georgia, serif; color: var(--avb-ink); text-decoration: none; }
.logo .ai { color: var(--avb-ai); }
.logo .product { color: var(--muted); font-weight: 400; }
main { flex: 1; display: flex; align-items: center; justify-content: center; padding: 2rem 1.25rem 4rem; }
.box { max-width: 34rem; }
h1 { margin: 0 0 0.75rem; font: 500 clamp(1.8rem, 5vw, 2.4rem)/1.15 "Alegreya", Georgia, serif; color: var(--avb-ink); text-wrap: balance; }
p { margin: 0 0 1.5rem; color: var(--muted); font-size: 1.1875rem; }
.btn { display: inline-block; padding: 0.7rem 1.2rem; border-radius: 0.3rem; background: var(--avb-ink); color: #fff;
  font-weight: 500; text-decoration: none; }
.btn:hover { background: var(--avb-navy-ground); }
.btn:focus-visible, .logo:focus-visible { outline: 2px solid var(--avb-ink); outline-offset: 2px; }
</style>
</head>
<body>
<header><a class="logo" href="/">Av<span class="ai">ai</span>laBooks <span class="product">Slides</span></a></header>
<main><div class="box">
<h1>${title}</h1>
<p>${body}</p>
<a class="btn" href="/">Go to Slides</a>
</div></main>
</body>
</html>`;
}

function htmlResponse(html: string, status: number, method: string): Response {
  return new Response(method === 'HEAD' ? null : html, {
    status,
    headers: { 'Content-Type': 'text/html; charset=UTF-8', 'Cache-Control': 'no-store' }
  });
}

export function notFoundPage(request: Request): Response {
  return htmlResponse(page(NOT_FOUND), 404, request.method.toUpperCase());
}

export function errorPage(request: Request): Response {
  return htmlResponse(page(SERVER_ERROR), 500, request.method.toUpperCase());
}
