(function () {
  if (document.documentElement.getAttribute("data-slides-host") === "off") return;
  if (window.Reveal || document.querySelector(".reveal .slides")) return;
  if (document.querySelector("#impress") || typeof window.impress === "function") return;
  if (document.getElementById("slide-num") && document.querySelector(".picker-grid")) return;

  // Previews (picker, presenter view) are the deck itself in a small iframe: this page with PREVIEW_PARAM, showing
  // one slide and none of the host's controls. The iframe is laid out at the audience window's size, then scaled
  // down, so the deck's own CSS (window units like vw/dvh, selectors like `#deck > .slide`) matches the real view.
  const PREVIEW_PARAM = "slides-host-preview";
  const PREVIEW = new URLSearchParams(location.search).has(PREVIEW_PARAM);
  // Decks that declare their shape (imported PowerPoint / Google Slides: data-slides-aspect="1.7778") always
  // preview at that shape.
  const DECLARED_ASPECT = parseFloat(document.documentElement.getAttribute("data-slides-aspect") || "");
  const FIXED_VIEW =
    DECLARED_ASPECT > 0.3 && DECLARED_ASPECT < 4 ? { w: 1280, h: Math.round(1280 / DECLARED_ASPECT) } : null;
  // The slide picker's thumbnails are quick copies of each slide, laid out as a standard 16:9 slide on every
  // screen (phones included), then scaled down. Only presenter view's three previews are live iframes.
  const SNAPSHOT = FIXED_VIEW || { w: 1280, h: 720 };
  /** Speaker notes inside a slide. Hidden on the audience view; shown in presenter view. */
  const NOTES_SELECTOR = "aside.notes, .speaker-notes, [data-speaker-notes]";
  const PRESENTER = new URLSearchParams(location.search).has("presenter");
  /** `/d/<id-or-slug>/…`: the deck's public name, for the follow-along QR code. */
  const DECK_NAME = (location.pathname.match(/^\/d\/([A-Za-z0-9_-]{2,48})(?:\/|$)/) || [])[1] || null;

  function findSlides() {
    const scoped = document.querySelectorAll("#deck > .slide, .deck > .slide, [data-slides] > .slide");
    if (scoped.length >= 2) {
      return { root: scoped[0].parentElement, slides: Array.from(scoped) };
    }
    const sections = document.querySelectorAll("#deck > section, .deck > section");
    if (sections.length >= 2) {
      return { root: sections[0].parentElement, slides: Array.from(sections) };
    }
    const all = Array.from(document.querySelectorAll(".slide"));
    if (
      all.length >= 2 &&
      all[0].parentElement &&
      all.every((el) => el.parentElement === all[0].parentElement)
    ) {
      return { root: all[0].parentElement, slides: all };
    }
    return null;
  }

  function slideTitle(slide) {
    const copy = slide.cloneNode(true);
    copy.querySelectorAll(NOTES_SELECTOR).forEach((el) => el.remove());
    const heading = copy.querySelector("h1, h2, h3, [data-slide-title]");
    const text = (heading?.textContent || copy.textContent || "Slide").replace(/\s+/g, " ").trim();
    return text.length > 42 ? `${text.slice(0, 40)}…` : text || "Slide";
  }

  /** The slide's speaker notes as nodes: `data-notes="…"` text, or the contents of a notes element. */
  function slideNotes(slide) {
    const attr = slide.getAttribute("data-notes");
    if (attr && attr.trim()) {
      const p = document.createElement("p");
      p.textContent = attr.trim();
      return [p];
    }
    const nodes = [];
    slide.querySelectorAll(NOTES_SELECTOR).forEach((el) => {
      el.childNodes.forEach((child) => nodes.push(child.cloneNode(true)));
    });
    return nodes;
  }

  function parseHash() {
    const raw = location.hash.replace(/^#/, "");
    if (!raw || raw.startsWith("/")) return null;
    const n = parseInt(raw, 10);
    return Number.isFinite(n) ? n : null;
  }

  /** The window size previews are laid out at: the audience view's (presenter view hears it from that tab). */
  let view = FIXED_VIEW || { w: Math.max(320, innerWidth), h: Math.max(240, innerHeight) };
  /** Every live preview, so a new view size can resize them all. */
  const thumbs = new Set();
  /** Called after the view size changes (presenter view re-fits its preview boxes to the new shape). */
  let onViewChange = null;

  /** Lays previews out at a new audience window size. */
  function setView(w, h) {
    if (FIXED_VIEW || !(w > 0 && h > 0) || (w === view.w && h === view.h)) return;
    view = { w: Math.round(w), h: Math.round(h) };
    thumbs.forEach((t) => {
      t.frame.style.width = `${view.w}px`;
      t.frame.style.height = `${view.h}px`;
    });
    if (onViewChange) onViewChange();
    scaleThumbs(thumbs);
  }

  /**
   * A live preview of one slide for presenter view: the deck in a non-interactive iframe. Call `setSlide(n)`;
   * later calls only change the iframe's #n, which the preview page follows without reloading.
   */
  function makeThumb() {
    const el = document.createElement("div");
    el.className = "slides-host-thumb";
    const frame = document.createElement("iframe");
    frame.className = "slides-host-preview";
    frame.setAttribute("aria-hidden", "true");
    frame.tabIndex = -1;
    frame.title = "Slide preview";
    frame.style.width = `${view.w}px`;
    frame.style.height = `${view.h}px`;
    el.appendChild(frame);
    const thumb = {
      el,
      frame,
      slide: -1,
      setSlide(n) {
        if (n === thumb.slide) return;
        thumb.slide = n;
        frame.src = `${location.pathname}?${PREVIEW_PARAM}=1#${n + 1}`;
      },
    };
    thumbs.add(thumb);
    return thumb;
  }

  function scaleThumbs(list) {
    list.forEach((t) => {
      const width = t.el.clientWidth;
      if (!width) return; // not on screen yet; scaled again when it is
      const height = t.el.clientHeight || (width * view.h) / view.w;
      t.frame.style.transform = `scale(${Math.min(width / view.w, height / view.h)})`;
    });
  }

  /** Text settings a slide inherits from the deck around it; a copy placed elsewhere must carry them along. */
  const INHERITED = [
    "color", "fontFamily", "fontSize", "fontWeight", "fontStyle", "lineHeight", "letterSpacing", "wordSpacing",
    "textAlign", "textTransform", "textIndent", "whiteSpace", "direction",
  ];

  /** A picker thumbnail: a scaled, non-interactive copy of `slide` at the SNAPSHOT size. */
  function makeSnapshot(slide) {
    const thumb = document.createElement("div");
    thumb.className = "slides-host-thumb";
    const frame = document.createElement("div");
    frame.className = "slides-host-frame";
    const scaleWrap = document.createElement("div");
    scaleWrap.className = "slides-host-scale";
    const around = getComputedStyle(slide.parentElement || document.body);
    INHERITED.forEach((prop) => {
      scaleWrap.style[prop] = around[prop];
    });
    Object.assign(scaleWrap.style, deckBackdrop(slide));
    const clone = slide.cloneNode(true);
    clone.classList.remove("slides-host-active", "active");
    clone.setAttribute("aria-hidden", "true");
    clone.setAttribute("inert", "");
    clone.querySelectorAll("video, audio").forEach((media) => {
      media.muted = true;
      media.autoplay = false;
    });
    scaleWrap.appendChild(clone);
    frame.appendChild(scaleWrap);
    thumb.appendChild(frame);
    return thumb;
  }

  /**
   * What shows behind a slide in the deck: the first real background on its way up to <html> (the deck
   * container, <body> or <html>; a color, gradient or image), else the page's white. Transparent slides show
   * this, so their copies must too, or a dark deck's thumbnails come out light.
   */
  function deckBackdrop(slide) {
    for (let el = slide.parentElement; el; el = el.parentElement) {
      const cs = getComputedStyle(el);
      const hasColor = cs.backgroundColor !== "transparent" && !/rgba\([^)]*,\s*0\)$/.test(cs.backgroundColor);
      if (hasColor || cs.backgroundImage !== "none") {
        return {
          backgroundColor: cs.backgroundColor,
          backgroundImage: cs.backgroundImage,
          backgroundSize: cs.backgroundSize,
          backgroundPosition: cs.backgroundPosition,
          backgroundRepeat: cs.backgroundRepeat,
        };
      }
    }
    return { backgroundColor: "#ffffff" };
  }

  function scaleSnapshots(scope) {
    scope.querySelectorAll(".slides-host-thumb").forEach((thumb) => {
      const scaleWrap = thumb.querySelector(".slides-host-scale");
      if (!scaleWrap) return;
      const width = thumb.clientWidth;
      if (!width) return; // not on screen yet; scaled again when the picker opens
      const height = thumb.clientHeight || (width * SNAPSHOT.h) / SNAPSHOT.w;
      scaleWrap.style.transform = `scale(${Math.min(width / SNAPSHOT.w, height / SNAPSHOT.h)})`;
    });
  }

  /** Inside a preview iframe: show only the slide in #n, follow #n changes, no host controls. */
  function bootPreview(slides) {
    document.documentElement.classList.add("slides-host-preview-mode");
    const showFromHash = () => {
      const n = parseHash();
      const current = n && n >= 1 && n <= slides.length ? n - 1 : 0;
      slides.forEach((slide, i) => slide.classList.toggle("slides-host-active", i === current));
    };
    showFromHash();
    window.addEventListener("hashchange", showFromHash);
    // A preview should never be heard.
    document.querySelectorAll("video, audio").forEach((media) => {
      media.muted = true;
      media.autoplay = false;
      media.pause();
    });
  }

  function boot() {
    const found = findSlides();
    if (!found || !found.root) return;

    const slides = found.slides;
    const root = found.root;
    root.classList.add("slides-host-root");
    document.documentElement.classList.add("slides-host-on");
    slides.forEach((slide) => slide.setAttribute("data-slides-host-slide", ""));
    if (PREVIEW) {
      bootPreview(slides);
      return;
    }
    document.documentElement.style.setProperty("--slides-host-snapshot-w", `${SNAPSHOT.w}px`);
    document.documentElement.style.setProperty("--slides-host-snapshot-h", `${SNAPSHOT.h}px`);
    document.documentElement.style.setProperty("--slides-host-snapshot-ratio", `${SNAPSHOT.w} / ${SNAPSHOT.h}`);
    if (PRESENTER) document.documentElement.classList.add("slides-host-presenter-mode");

    // Presenter view and the audience view (same deck, same browser) keep each other on the same slide.
    const channel =
      typeof BroadcastChannel === "function" ? new BroadcastChannel(`slides-host:${location.pathname}`) : null;

    const nav = document.createElement("nav");
    nav.className = "slides-host-nav";
    nav.setAttribute("aria-label", "Slide controls");
    nav.innerHTML =
      '<button type="button" data-slides-prev aria-label="Previous slide">←</button>' +
      '<button type="button" data-slides-next aria-label="Next slide">→</button>';

    const hint = document.createElement("p");
    hint.className = "slides-host-hint";
    hint.textContent = "← → · space · swipe · #";

    const numBtn = document.createElement("button");
    numBtn.type = "button";
    numBtn.className = "slides-host-num";
    numBtn.setAttribute("aria-label", "Open slide picker");
    numBtn.setAttribute("aria-haspopup", "dialog");

    const picker = document.createElement("div");
    picker.className = "slides-host-picker";
    picker.setAttribute("role", "dialog");
    picker.setAttribute("aria-modal", "true");
    picker.setAttribute("aria-labelledby", "slides-host-picker-title");
    picker.hidden = true;
    picker.innerHTML =
      '<div class="slides-host-picker-panel">' +
      '<div class="slides-host-picker-header">' +
      '<h2 id="slides-host-picker-title">Jump to slide</h2>' +
      '<button type="button" class="slides-host-picker-close">Esc · Close</button>' +
      "</div>" +
      '<div class="slides-host-picker-grid"></div>' +
      "</div>";

    const qr = buildQr();
    const presenter = PRESENTER ? buildPresenter() : null;
    if (presenter) onViewChange = presenter.fitAll;

    if (presenter) {
      document.body.append(presenter.el, picker);
    } else {
      document.body.append(nav, hint, numBtn, picker);
      if (qr) document.body.append(qr);
    }

    const pickerGrid = picker.querySelector(".slides-host-picker-grid");
    const pickerClose = picker.querySelector(".slides-host-picker-close");
    let index = 0;
    let pickerBuilt = false;
    let pickerOpener = null;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    function updateHash(i) {
      const next = `#${i + 1}`;
      if (location.hash !== next) {
        try {
          history.replaceState(null, "", `${location.pathname}${location.search}${next}`);
        } catch (err) {
          // Safari throws after ~100 replaceState calls in a short window (holding an arrow key).
          // Log it and skip this URL update; rethrowing would also skip syncing presenter view.
          console.warn(`Slides: could not update the address to ${next}`, err);
        }
      }
    }

    /**
     * Shows slide `nextIndex`. `hash`: update the URL. `broadcast`: tell the other view (off when the
     * change came from it, so the two windows don't echo forever).
     */
    function show(nextIndex, opts) {
      const options = Object.assign({ hash: true, broadcast: true }, opts);
      const next = presenter
        ? Math.min(Math.max(nextIndex, 0), slides.length - 1)
        : ((nextIndex % slides.length) + slides.length) % slides.length;
      slides.forEach((slide, n) => {
        slide.classList.toggle("slides-host-active", n === next);
      });
      index = next;
      numBtn.textContent = `${index + 1} / ${slides.length}`;
      if (qr) qr.hidden = index !== 0;
      if (presenter) presenter.render(index);
      if (options.hash) updateHash(index);
      if (options.broadcast && channel) {
        channel.postMessage(presenter ? { type: "goto", index } : audienceState());
      }
    }

    /** What the audience view tells presenter view: its slide, and its window size for the previews. */
    function audienceState() {
      return { type: "state", index, view: { w: innerWidth, h: innerHeight } };
    }

    if (channel) {
      channel.addEventListener("message", (e) => {
        const msg = e.data || {};
        if (msg.type === "hello" && !presenter) {
          channel.postMessage(audienceState());
          return;
        }
        if (msg.type === "state" && presenter && msg.view) setView(msg.view.w, msg.view.h);
        if ((msg.type === "goto" || msg.type === "state") && Number.isInteger(msg.index)) {
          if (msg.index >= 0 && msg.index < slides.length && msg.index !== index) {
            show(msg.index, { broadcast: false });
          }
        }
      });
    }

    function buildQr() {
      if (PRESENTER || !DECK_NAME) return null;
      if (document.documentElement.getAttribute("data-slides-qr") === "off") return null;
      const box = document.createElement("figure");
      box.className = "slides-host-qr";
      box.hidden = true;
      const img = document.createElement("img");
      img.src = `/api/qr/${DECK_NAME}.svg`;
      img.alt = `QR code: ${location.origin}/d/${DECK_NAME}/`;
      img.width = 256;
      img.height = 256;
      const caption = document.createElement("figcaption");
      caption.textContent = "Follow along on your phone";
      box.append(img, caption);
      return box;
    }

    function buildPresenter() {
      const el = document.createElement("div");
      el.className = "slides-host-presenter";
      el.innerHTML =
        '<header class="slides-host-pv-bar">' +
        '<h1 class="slides-host-pv-title"></h1>' +
        '<span class="slides-host-pv-count" aria-live="polite"></span>' +
        '<span class="slides-host-pv-timer-group" role="group" aria-label="Timer">' +
        '<span class="slides-host-pv-timer" role="timer" aria-label="Time elapsed">00:00</span>' +
        '<button type="button" class="slides-host-pv-pause">Pause</button>' +
        '<button type="button" class="slides-host-pv-reset">Reset</button>' +
        "</span>" +
        '<button type="button" class="slides-host-pv-all" title="All slides (G)">All slides</button>' +
        '<button type="button" class="slides-host-pv-open" title="Open the audience view in another tab">Open slideshow</button>' +
        "</header>" +
        '<section class="slides-host-pv-current" aria-label="Current slide">' +
        '<button type="button" class="slides-host-pv-stage" data-label="Current" aria-label="Current slide: click for the next one"></button></section>' +
        '<section class="slides-host-pv-prev" aria-label="Previous slide">' +
        '<button type="button" class="slides-host-pv-stage" data-label="Previous" aria-label="Go to previous slide"></button></section>' +
        '<section class="slides-host-pv-next" aria-label="Next slide">' +
        '<button type="button" class="slides-host-pv-stage" data-label="Next" aria-label="Go to next slide"></button></section>' +
        '<section class="slides-host-pv-notes" aria-label="Speaker notes">' +
        '<h2 class="slides-host-pv-label">Notes</h2><div class="slides-host-pv-notes-body"></div></section>';

      el.querySelector(".slides-host-pv-title").textContent = document.title || "Presenter view";
      document.title = `Presenter · ${document.title || "Slides"}`;
      const count = el.querySelector(".slides-host-pv-count");
      const notesBody = el.querySelector(".slides-host-pv-notes-body");
      const stages = {
        current: el.querySelector(".slides-host-pv-current .slides-host-pv-stage"),
        next: el.querySelector(".slides-host-pv-next .slides-host-pv-stage"),
        prev: el.querySelector(".slides-host-pv-prev .slides-host-pv-stage"),
      };
      // One preview per stage, kept for the whole session: moving only changes which slide each one shows.
      // The label sits in the same box as the preview, so it lines up with the preview's top-left corner.
      const slots = new Map();
      Object.values(stages).forEach((stage) => {
        const box = document.createElement("span");
        box.className = "slides-host-pv-frame";
        const label = document.createElement("span");
        label.className = "slides-host-pv-label";
        label.textContent = stage.dataset.label;
        const thumb = makeThumb();
        const empty = document.createElement("span");
        empty.className = "slides-host-pv-empty";
        box.append(label, thumb.el, empty);
        stage.replaceChildren(box);
        slots.set(stage, { label, thumb, empty });
      });

      /** Sizes a stage's preview to fit inside it, below its label, at the audience window's shape. */
      function fit(stage) {
        const { label, thumb } = slots.get(stage);
        // Size the inside of the box (decks often set `* { box-sizing: border-box }`), leaving room for its border.
        thumb.el.style.boxSizing = "content-box";
        const cs = getComputedStyle(thumb.el);
        const borderX = parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth);
        const borderY = parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth);
        const w = stage.clientWidth - borderX;
        const h = stage.clientHeight - label.offsetHeight - 6 - borderY;
        if (w <= 0 || h <= 0) return;
        const scale = Math.min(w / view.w, h / view.h);
        thumb.el.style.width = `${Math.floor(view.w * scale)}px`;
        thumb.el.style.height = `${Math.floor(view.h * scale)}px`;
        scaleThumbs([thumb]);
      }
      const fitAll = () => Object.values(stages).forEach(fit);

      function place(stage, n, emptyText) {
        const { thumb, empty } = slots.get(stage);
        const has = n >= 0 && n < slides.length;
        stage.disabled = !has;
        thumb.el.hidden = !has;
        empty.hidden = has;
        empty.textContent = emptyText;
        if (has) thumb.setSlide(n);
        fit(stage);
      }

      function render(n) {
        count.textContent = `Slide ${n + 1} of ${slides.length}`;
        place(stages.current, n, "");
        // Clicking the current slide advances, like clicking a slide in PowerPoint; nothing to do on the last one.
        stages.current.disabled = n >= slides.length - 1;
        place(stages.next, n + 1, "End of deck");
        place(stages.prev, n - 1, "Start of deck");
        const notes = slideNotes(slides[n]);
        if (notes.length) {
          notesBody.replaceChildren(...notes);
        } else {
          const none = document.createElement("p");
          none.className = "slides-host-pv-empty";
          none.textContent = "No notes for this slide.";
          notesBody.replaceChildren(none);
        }
        notesBody.scrollTop = 0;
      }

      // The timer survives a refresh of this tab (sessionStorage is per tab, so a new presenter tab starts at 0).
      // State: `base` ms counted before `since`; `since` is when it last started running, or null while paused.
      const timer = el.querySelector(".slides-host-pv-timer");
      const pauseBtn = el.querySelector(".slides-host-pv-pause");
      const timerKey = `slides-host-timer:${location.pathname}`;
      let clock = { base: 0, since: Date.now() };
      try {
        const saved = JSON.parse(sessionStorage.getItem(timerKey) || "null");
        if (saved && typeof saved.base === "number" && (saved.since === null || typeof saved.since === "number")) {
          clock = saved;
        }
      } catch (err) {
        // Storage blocked or bad saved value: the timer still works, it just starts over on refresh.
        console.warn("Slides: could not restore the presenter timer", err);
      }
      const saveClock = () => {
        try {
          sessionStorage.setItem(timerKey, JSON.stringify(clock));
        } catch (err) {
          console.warn("Slides: could not save the presenter timer", err);
        }
      };
      const elapsed = () => clock.base + (clock.since === null ? 0 : Date.now() - clock.since);
      const tick = () => {
        const s = Math.max(0, Math.floor(elapsed() / 1000));
        const hh = Math.floor(s / 3600);
        const mm = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
        const ss = String(s % 60).padStart(2, "0");
        timer.textContent = hh ? `${hh}:${mm}:${ss}` : `${mm}:${ss}`;
        const paused = clock.since === null;
        timer.classList.toggle("is-paused", paused);
        pauseBtn.textContent = paused ? "Resume" : "Pause";
        pauseBtn.setAttribute("aria-pressed", String(paused));
      };
      saveClock();
      tick();
      setInterval(tick, 1000);
      pauseBtn.addEventListener("click", () => {
        clock = clock.since === null ? { base: clock.base, since: Date.now() } : { base: elapsed(), since: null };
        saveClock();
        tick();
      });
      // Reset goes back to 00:00 and keeps the timer running or paused, as it was.
      el.querySelector(".slides-host-pv-reset").addEventListener("click", () => {
        clock = { base: 0, since: clock.since === null ? null : Date.now() };
        saveClock();
        tick();
      });

      stages.next.addEventListener("click", () => show(index + 1));
      stages.current.addEventListener("click", () => show(index + 1));
      stages.prev.addEventListener("click", () => show(index - 1));
      el.querySelector(".slides-host-pv-all").addEventListener("click", (e) => openPicker(e.currentTarget));
      el.querySelector(".slides-host-pv-open").addEventListener("click", openAudience);

      if (typeof ResizeObserver === "function") {
        const ro = new ResizeObserver(fitAll);
        Object.values(stages).forEach((stage) => ro.observe(stage));
      } else {
        window.addEventListener("resize", fitAll);
      }

      return { el, render, fitAll };
    }

    /** From presenter view: (re)opens the audience tab on the current slide. */
    function openAudience() {
      // A named target brings back the same audience tab instead of opening another.
      const win = window.open(`${location.pathname}#${index + 1}`, `slides-host-audience:${location.pathname}`);
      win?.focus();
    }

    function buildPicker() {
      pickerGrid.innerHTML = "";
      slides.forEach((slide, n) => {
        const item = document.createElement("button");
        item.type = "button";
        item.className = "slides-host-picker-item";
        item.dataset.index = String(n);
        item.setAttribute("aria-label", `Go to slide ${n + 1}: ${slideTitle(slide)}`);

        const label = document.createElement("div");
        label.className = "slides-host-picker-label";
        label.innerHTML = `<span>${n + 1}</span><span class="title"></span>`;
        label.querySelector(".title").textContent = slideTitle(slide);

        item.append(label, makeSnapshot(slide));
        item.addEventListener("click", () => {
          closePicker();
          show(n);
        });
        pickerGrid.appendChild(item);
      });
      pickerBuilt = true;
    }

    function openPicker(opener) {
      pickerOpener = opener || numBtn;
      picker.hidden = false;
      picker.classList.add("open");
      if (!pickerBuilt) buildPicker();
      pickerGrid.querySelectorAll(".slides-host-picker-item").forEach((el) => {
        el.classList.toggle("current", Number(el.dataset.index) === index);
      });
      const current = pickerGrid.querySelector(".slides-host-picker-item.current");
      requestAnimationFrame(() => {
        scaleSnapshots(pickerGrid);
        current?.scrollIntoView({ block: "nearest", behavior: reduceMotion ? "auto" : "smooth" });
      });
      pickerClose.focus();
    }

    function closePicker() {
      picker.classList.remove("open");
      picker.hidden = true;
      pickerOpener?.focus();
    }

    nav.querySelector("[data-slides-prev]").addEventListener("click", () => show(index - 1));
    nav.querySelector("[data-slides-next]").addEventListener("click", () => show(index + 1));
    numBtn.addEventListener("click", () => openPicker(numBtn));
    pickerClose.addEventListener("click", closePicker);
    picker.addEventListener("click", (e) => {
      if (e.target === picker) closePicker();
    });

    let touchStartX = 0;
    let touchStartY = 0;
    let touchStartTarget = null;

    root.addEventListener(
      "touchstart",
      (e) => {
        if (picker.classList.contains("open")) return;
        const t = e.changedTouches[0];
        touchStartX = t.clientX;
        touchStartY = t.clientY;
        touchStartTarget = e.target;
      },
      { passive: true },
    );

    root.addEventListener(
      "touchend",
      (e) => {
        if (picker.classList.contains("open")) return;
        if (touchStartTarget?.closest?.("a, button, input, textarea, select")) return;
        const t = e.changedTouches[0];
        const dx = t.clientX - touchStartX;
        const dy = t.clientY - touchStartY;
        if (Math.abs(dx) < 50) return;
        if (Math.abs(dx) < Math.abs(dy) * 1.2) return;
        if (dx < 0) show(index + 1);
        else show(index - 1);
      },
      { passive: true },
    );

    document.addEventListener("keydown", (e) => {
      if (e.target instanceof HTMLElement) {
        const tag = e.target.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || e.target.isContentEditable) {
          return;
        }
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (picker.classList.contains("open")) {
        if (e.key === "Escape") {
          e.preventDefault();
          closePicker();
        }
        return;
      }
      if (e.key === "ArrowRight" || e.key === " " || e.key === "PageDown" || e.key === "ArrowDown") {
        e.preventDefault();
        show(index + 1);
      } else if (e.key === "ArrowLeft" || e.key === "PageUp" || e.key === "ArrowUp") {
        e.preventDefault();
        show(index - 1);
      } else if (e.key === "Home") {
        e.preventDefault();
        show(0);
      } else if (e.key === "End") {
        e.preventDefault();
        show(slides.length - 1);
      } else if (e.key === "g" || e.key === "G") {
        e.preventDefault();
        openPicker(document.activeElement instanceof HTMLElement ? document.activeElement : null);
      }
    });

    window.addEventListener("hashchange", () => {
      const n = parseHash();
      if (n && n >= 1 && n <= slides.length) show(n - 1, { hash: false });
    });

    window.addEventListener("resize", () => {
      if (pickerBuilt) scaleSnapshots(pickerGrid);
      if (presenter) {
        // Presenter view keeps the audience window's size; only the boxes around the previews change.
        presenter.fitAll();
        return;
      }
      if (channel) channel.postMessage(audienceState());
    });

    const fromHash = parseHash();
    // A presenter tab starts quietly, then follows whichever slide the audience view is on.
    const quiet = { hash: false, broadcast: !presenter };
    if (fromHash && fromHash >= 1 && fromHash <= slides.length) show(fromHash - 1, quiet);
    else show(0, { broadcast: !presenter });

    // A new presenter view asks the open audience view which slide it's on.
    if (presenter && channel) channel.postMessage({ type: "hello" });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
