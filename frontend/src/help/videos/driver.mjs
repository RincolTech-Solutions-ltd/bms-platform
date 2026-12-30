// The demo driver of the how-to videos (issue #1098, ADR-162, house style of ADR-183 and ADR-252): what a video script calls to use
// the real app the way a person does, slowly enough to follow. The step's number and words stand outside the app's screen, in the
// band the recorder draws above the phone (frame.mjs). The overlay below draws only what belongs on the app itself:
//
//   - one calm ring in the brand's blue round the control in use, cut to the control's own rounded shape. It reads the control's place
//     again on every frame, so it stays on it when the screen moves, and it goes just before the tap changes the screen;
//   - a small soft mark that glides to the control and fades out as it taps. Nothing dims the rest of the screen.
//
// The overlay also watches the picture for the recorder: a ring that is off its control, half under something else or half over a
// neighbour, and a screen that is still loading, empty or shows an error (checks()). Such a video is not made.
//
// The overlay uses inline styles and the Web Animations API only: the app's Content-Security-Policy blocks an injected <style>.
// It takes no pointer events, and it is added by an init script, so it is in the recording and never in the app.
//
// The same scripts are the walkthrough tests (ADR-185): `driver(page, { mode: 'mock' | 'staging' })` runs them with no overlay and
// short pauses, and `see` checks what a step must show.

import { BLUE } from './frame.mjs';
import { pictureSvg, pngOf } from './pictures.mjs';

/** Words that say a screen is not ready. The app writes "Loading" and "Searching" with what it loads after it. */
export const WAITING = /^\s*(Loading|Searching|Checking (the (loans|prices|selling price|internet|latest)|against the))\b/;
/** Words that say something went wrong; "Not here." is the answer of the recorder for a call no practice data answers. */
export const BROKEN = /^\s*(Not here\.|Something went wrong|(The [\w ]+ )?[Cc]ould not (be )?(load|read|reach)|No internet|Page not found)/;

/** The overlay, as the source of a function of no argument. `window.__wtSay`, given by the recorder, hears what the checks find. */
export const OVERLAY = `() => {
  if (window.__wt) return;
  const S = (el, o) => Object.assign(el.style, o);
  const root = document.documentElement;
  const say = (m) => { try { window.__wtSay && window.__wtSay(m); } catch (e) { /* only the recorder listens */ } };
  const f = document.createElement('div');
  f.id = 'wt-finger';
  S(f, { position: 'fixed', zIndex: '2147483646', width: '26px', height: '26px', margin: '-13px 0 0 -13px', borderRadius: '50%',
    background: 'rgba(0,174,239,.42)', border: '2px solid rgba(255,255,255,.95)', boxShadow: '0 1px 6px rgba(5,9,12,.35)',
    pointerEvents: 'none', opacity: '0', left: '300px', top: '700px', boxSizing: 'border-box',
    transition: 'left .5s cubic-bezier(.2,0,0,1), top .5s cubic-bezier(.2,0,0,1), opacity .2s' });
  root.append(f);

  // What a person sees as the control: a field's rounded box and not the bare input inside it, a choice's label and not its hidden
  // radio button. Words with no box of their own are ringed as words, not as the whole width of their line.
  const drawn = (el) => { const c = getComputedStyle(el);
    return (parseFloat(c.borderTopWidth) > 0 && parseFloat(c.borderLeftWidth) > 0 && c.borderTopStyle !== 'none' && !/, 0\\)$|transparent/.test(c.borderTopColor)) ||
      (!/, 0\\)$|transparent/.test(c.backgroundColor)) || c.boxShadow !== 'none'; };
  const round = (el) => parseFloat(getComputedStyle(el).borderTopLeftRadius) > 0;
  const shape = (el) => {
    if (el.matches('input[type=radio], input[type=checkbox]')) {
      const label = el.closest('label') || (el.id && document.querySelector('label[for="' + CSS.escape(el.id) + '"]'));
      const own = el.getBoundingClientRect();
      if (label && (own.width < 12 || Number(getComputedStyle(el).opacity) < 0.05 || round(label))) return label;
    }
    // One choice of a row of choices is ringed itself, chosen or not, never the whole row.
    if (el.getAttribute('role') === 'radio') return el;
    const r = el.getBoundingClientRect();
    const own = drawn(el) && round(el);
    // A "?" is a small circle in a wide tap area nobody sees: the circle is ringed, not the area, which reaches the words beside it.
    const only = el.matches('button') && !own && el.children.length === 1 ? el.firstElementChild : null;
    if (only && drawn(only) && round(only) && only.textContent.trim() === el.textContent.trim()) return only;
    if (el.matches('input, select, textarea, button, a, [role=combobox]')) {
      for (let up = el.parentElement, i = 0; up && i < 3; up = up.parentElement, i += 1) {
        const u = up.getBoundingClientRect();
        // A field with a small button at its end (scan, clear) is one control to a person; a choice among others is not.
        if (u.height > r.height + (own ? 10 : 26) || (own && u.width > r.width * 1.45)) break;
        if (drawn(up) && round(up)) return up;
      }
      return el;
    }
    if (own) return el;
    // A figure with its warning sign is one thing: the whole answer of its row.
    const answer = el.closest('dd');
    if (answer) {
      const all = document.createRange();
      all.selectNodeContents(answer);
      if (all.getBoundingClientRect().height <= r.height + 14) return answer;
    }
    // Words beside their figure on one line (Change to give, UGX 1,000) are ringed with it: the line, or the box that holds only it.
    let line = el;
    for (let up = el.parentElement, i = 0; up && i < 3; up = up.parentElement, i += 1) {
      const u = up.getBoundingClientRect();
      if (u.height > r.height + 34 || up.matches('main, form, table, tbody, dl') || up.querySelector('button, a, input, select, summary')) break;
      if (drawn(up) && round(up)) return up;
      if (u.height <= r.height + 14 && /flex|grid|table-row/.test(getComputedStyle(up).display)) line = up;
    }
    return line;
  };
  const place = (el) => {
    const b = el.getBoundingClientRect();
    const boxed = drawn(el) || el.matches('input, select, textarea, button, a.btn') || (el.tagName === 'LABEL' && round(el));
    let r = { x: b.x, y: b.y, w: b.width, h: b.height };
    const css = getComputedStyle(el).borderTopLeftRadius;
    let radius = Math.max(8, css.endsWith('%') ? b.height * parseFloat(css) / 100 : parseFloat(css) || 0);
    let gap = 3;
    if (!boxed) {
      const range = document.createRange();
      range.selectNodeContents(el);
      const t = range.getBoundingClientRect();
      if (t.width > 0 && t.height > 0) {
        // A sign drawn before the words (the warning triangle of a late payment) belongs to them.
        const sign = !/^(none|normal)$/.test(getComputedStyle(el, '::before').content);
        const x = sign ? b.x : Math.max(t.x, b.x), y = Math.max(t.y, b.y - 2);
        r = { x, y, w: Math.min(t.right, b.right) - x, h: Math.min(t.bottom, b.bottom + 2) - y };
      }
      r = { x: r.x - 5, y: r.y - 1, w: r.w + 10, h: r.h + 2 };
      radius = 8;
    }
    // A row as wide as the screen is ringed inside its own edges: a ring outside them would be cut by the edge of the phone.
    if (r.x < 6 || r.x + r.w > innerWidth - 6) {
      const x = Math.max(r.x, 6), right = Math.min(r.x + r.w, innerWidth - 6);
      r = { x, y: r.y + 3, w: right - x, h: r.h - 6 };
      radius = Math.max(radius, 10);
    }
    radius = Math.min(radius, r.h / 2);
    // A control at the very edge of the screen (the tabs at the bottom) is ringed up to that edge, not past it.
    if (r.y + r.h <= innerHeight + 1 && r.y + r.h + gap > innerHeight - 1) r.h = innerHeight - 1 - gap - r.y;
    if (r.y >= -1 && r.y < gap + 1) { r.h -= gap + 1 - r.y; r.y = gap + 1; }
    return { x: r.x - gap, y: r.y - gap, w: r.w + 2 * gap, h: r.h + 2 * gap, radius: radius + gap, inner: r };
  };

  const hit = (x, y) => document.elementFromPoint(x, y);
  /** How far a ring round bare words gives way to the words just above and below it: up to 4 px, so it never cuts their letters. */
  const giveWay = (el) => {
    const give = { top: 0, bottom: 0 };
    if (drawn(el) && round(el)) return give;
    const p = place(el), middle = p.y + p.h / 2;
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (!n.data.trim() || el.contains(n)) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      for (const t of range.getClientRects()) {
        if (t.right <= p.x || t.left >= p.x + p.w || t.bottom < p.y - 2 || t.top > p.y + p.h + 2) continue;
        // Words of the page under an open menu or sheet are in nobody's way.
        const e = hit(t.left + t.width / 2, t.top + t.height / 2);
        if (!e || !(e === n.parentElement || n.parentElement.contains(e) || e.contains(n))) continue;
        const top = t.top + t.height * 0.15, bottom = t.bottom - t.height * 0.1;
        if (bottom > p.y && bottom < p.y + 10 && bottom < middle) give.top = Math.max(give.top, Math.min(4, bottom - p.y));
        if (top < p.y + p.h && top > p.y + p.h - 10 && top > middle) give.bottom = Math.max(give.bottom, Math.min(4, p.y + p.h - top));
      }
    }
    return give;
  };
  const spot = (g) => {
    const p = place(g.el);
    return { ...p, y: p.y + g.give.top, h: p.h - g.give.top - g.give.bottom };
  };

  let rings = [];
  const draw = (g) => {
    const p = spot(g);
    const key = [p.x, p.y, p.w, p.h].map((n) => n.toFixed(1)).join();
    if (key !== g.key) {
      g.key = key;
      S(g.box, { left: p.x + 'px', top: p.y + 'px', width: p.w + 'px', height: p.h + 'px', borderRadius: p.radius + 'px' });
    }
    return p;
  };
  const words = (el) => (el.innerText || el.value || el.getAttribute('aria-label') || el.tagName).trim().replace(/\\s+/g, ' ').slice(0, 40);
  const seen = (el) => { const r = el.getBoundingClientRect(); const c = getComputedStyle(el);
    return r.width > 1 && r.height > 1 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth && c.visibility !== 'hidden' && Number(c.opacity) > 0.05; };
  /** What is wrong with a ring now: off the screen, its control under something else, or the ring over part of other words. */
  const wrong = (g) => {
    const p = spot(g);
    const name = '"' + words(g.el) + '"';
    if (!g.el.isConnected || p.inner.w < 4 || p.inner.h < 4) return name + ' is no longer on the screen';
    if (p.x < 0 || p.y < 0 || p.x + p.w > innerWidth + 0.5 || p.y + p.h > innerHeight + 0.5) return name + ' is not whole on the screen';
    const mine = (e) => !e || g.el.contains(e) || e.contains(g.el) || (e.closest('label') && e.closest('label').contains(g.el)) || (e.tagName === 'LABEL' && e.control === g.el);
    const i = p.inner;
    for (const [dx, dy] of [[0.5, 0.5], [0.08, 0.15], [0.92, 0.15], [0.08, 0.85], [0.92, 0.85]]) {
      const e = hit(i.x + i.w * dx, i.y + i.h * dy);
      if (!mine(e)) return name + ' is partly under ' + words(e);
    }
    // The app's short message over an edge of it: a few pixels are only its shadow and the ring's own line.
    for (const m of document.querySelectorAll('.toast')) {
      const t = m.getBoundingClientRect();
      const deep = Math.min(t.bottom, p.y + p.h) - Math.max(t.top, p.y);
      if (!m.contains(g.el) && seen(m) && deep > 6 && t.left < p.x + p.w && t.right > p.x) return name + ' is partly under ' + words(m);
    }
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (!n.data.trim() || g.el.contains(n) || !n.parentElement) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      for (const t of range.getClientRects()) {
        // The line box of words is taller than the letters: a quarter of it above and below is air.
        const top = t.top + t.height * 0.25, bottom = t.bottom - t.height * 0.25;
        const w = Math.min(t.right, p.x + p.w) - Math.max(t.left, p.x), h = Math.min(bottom, p.y + p.h) - Math.max(top, p.y);
        if (w < 2 || h < 1) continue;
        if (t.left >= i.x - 1 && t.right <= i.x + i.w + 1 && top >= i.y - 1 && bottom <= i.y + i.h + 1 && drawn(g.el)) continue;
        const e = hit(Math.max(t.left, p.x) + w / 2, Math.max(top, p.y) + h / 2);
        if (e && (e === n.parentElement || n.parentElement.contains(e))) return 'the ring round ' + name + ' runs over "' + n.data.trim().slice(0, 30) + '"';
      }
    }
    return null;
  };
  const follow = () => {
    if (rings.length === 0) return;
    rings.forEach(draw);
    requestAnimationFrame(follow);
  };

  // A screen that is not ready, or shows an error, is told to the recorder with its time: it leaves the short waits out of the
  // picture and refuses a long one or any error.
  const waiting = ${WAITING}, broken = ${BROKEN};
  const trouble = () => {
    if (!document.body) return null;
    for (const e of document.querySelectorAll('.skeleton-rows, .loading')) if (seen(e)) return ['waiting', words(e) || 'Loading'];
    for (const e of document.querySelectorAll('.alert-danger, .toast-error, .field-error')) if (seen(e)) return ['error', (e.innerText || '').trim().replace(/\\s+/g, ' ').slice(0, 160)];
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const w = waiting.test(n.data), b = !w && broken.test(n.data);
      if ((w || b) && n.parentElement && seen(n.parentElement)) return [w ? 'waiting' : 'error', n.data.trim().slice(0, 60)];
    }
    const main = document.querySelector('main');
    if (!main || main.innerText.trim().length < 8) return ['waiting', 'an empty page'];
    return null;
  };
  let now;
  const look = () => {
    const t = trouble();
    const key = t ? t.join(': ') : null;
    if (key === now) return;
    now = key;
    say({ at: Date.now() / 1000, kind: t ? t[0] : 'ready', what: t ? t[1] : '' });
  };
  new MutationObserver(look).observe(root, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class', 'hidden', 'open', 'style'] });
  setInterval(look, 100);
  look();

  window.__wt = {
    /** Rings these controls, and follows them until clear(). Returns what is wrong with the rings, nothing when they are right. */
    ring(els) {
      this.clear();
      rings = els.map((el) => {
        const box = document.createElement('div');
        box.className = 'wt-ring';
        S(box, { position: 'fixed', zIndex: '2147483645', border: '3px solid ${BLUE}', pointerEvents: 'none', boxSizing: 'border-box',
          boxShadow: '0 0 0 4px rgba(0,174,239,.2)' });
        const target = shape(el);
        const g = { el: target, box, key: '', give: giveWay(target) };
        draw(g);
        root.append(box);
        box.animate([{ opacity: 0, transform: 'scale(1.04)' }, { opacity: 1, transform: 'scale(1)' }], { duration: 180, easing: 'ease-out' });
        return g;
      });
      requestAnimationFrame(follow);
      return this.checks();
    },
    /** What is wrong with the rings on the screen now, in words. */
    checks() { return rings.map(wrong).filter(Boolean); },
    /** Whether the control stands whole on the screen, under nothing: then no scroll is needed. */
    clearOf(el) { const target = shape(el); return wrong({ el: target, give: giveWay(target) }) === null; },
    /** Where the picture of the control is, for a test that compares it with the browser's own answer. */
    where() { return rings.map((g) => { const r = g.box.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }); },
    ready() { look(); return now === null; },
    clear() { rings = []; document.querySelectorAll('.wt-ring').forEach((e) => e.remove()); },
    /** The mark glides to the control: on a wide one to its right part, so its words stay readable. */
    finger(el) {
      const r = place(shape(el)).inner;
      const x = r.w > 150 ? r.x + r.w * 0.8 : r.x + r.w / 2;
      S(f, { opacity: '1', left: x + 'px', top: (r.y + Math.min(r.h / 2, 60)) + 'px' });
    },
    hide() { f.style.opacity = '0'; },
    ripple() {
      const r = document.createElement('div');
      S(r, { position: 'fixed', zIndex: '2147483646', width: '26px', height: '26px', margin: '-13px 0 0 -13px', borderRadius: '50%',
        background: 'rgba(0,174,239,.35)', pointerEvents: 'none', left: f.style.left, top: f.style.top });
      root.append(r);
      // The screencast sends a frame only when the screen changes, and may drop the one that takes the ripple away when nothing
      // else moves after it, so the fading ripple would stay in the video. Two tiny changes after it is gone make sure a frame
      // without it is sent: a 2 px dot in the corner turns a shade lighter and back, which no viewer sees.
      r.animate([{ transform: 'scale(1)', opacity: 1 }, { transform: 'scale(2.4)', opacity: 0 }], { duration: 420, easing: 'ease-out' }).onfinish = () => {
        r.remove();
        let px = document.getElementById('wt-px');
        if (!px) {
          px = document.createElement('div');
          px.id = 'wt-px';
          S(px, { position: 'fixed', left: '0', bottom: '0', width: '2px', height: '2px', zIndex: '2147483646', pointerEvents: 'none', background: '#fefefe' });
          root.append(px);
        }
        setTimeout(() => S(px, { background: '#fdfdfd' }), 120);
        setTimeout(() => S(px, { background: '#fefefe' }), 360);
      };
    },
  };
}`;

/** The init script that installs the overlay in every page, before the app's own scripts run. */
export function overlayInit() {
  return `(() => { const go = () => { try { (${OVERLAY})(); } catch (e) { console.error('overlay', e); } };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go); else go(); })();`;
}

/** Pauses so a viewer can follow; every wait of a script goes through here. */
export const pause = (page, ms = 600) => page.waitForTimeout(ms);

/**
 * The longest pause of a walkthrough test (ADR-185): a test needs no time to follow, only for the screen to settle, and every
 * control it uses is waited for by Playwright anyway.
 */
export const TEST_PAUSE = 150;

/** What a walkthrough test waits before it presses a button in the bar: the wait of src/app/ui/bar-wait.ts. */
export const BAR_REST = 600;

/**
 * The driver one video script uses, bound to its page. `mode` is `video` when the recorder films it, `mock` when a walkthrough test
 * runs it on the mock seed and `staging` when it runs against a staging business (ADR-185): a test draws no overlay, pauses only
 * for the screen to settle, types fast but still key by key (so a check made while typing still runs), and on staging gives every
 * name it makes a run mark, so a nightly run never meets what the night before made.
 */
export function driver(page, { mode = 'video', run = '' } = {}) {
  const test = mode !== 'video';
  const pause = (pg, ms = 600) => pg.waitForTimeout(test ? Math.min(ms, TEST_PAUSE) : ms);
  const wt = (fn, arg) => (test ? Promise.resolve(undefined) : page.evaluate(fn, arg).catch(() => undefined));
  /** Takes the ring and the mark away at once: just before a tap changes the screen, or at the end of a step. */
  const tidy = () => wt(() => { window.__wt?.clear(); window.__wt?.hide(); });
  /** What was wrong with a ring of this step; the recorder reads it after the step and makes no video with one. */
  const faults = [];
  /** Rings the targets, waiting up to 6 s for a message of the app that lies over one of them to go. */
  const ring = async (targets) => {
    if (test) return;
    const els = [];
    for (const t of targets) els.push(await t.elementHandle());
    let wrong = [];
    for (let i = 0; i < 24; i += 1) {
      wrong = await page.evaluate((e) => { const w = window.__wt.ring(e); if (w.length > 0) window.__wt.clear(); return w; }, els);
      if (wrong.length === 0 || !wrong.some((w) => / is partly under /.test(w))) break;
      await pause(page, 250);
    }
    if (wrong.length > 0) faults.push(...wrong);
  };

  /** Scrolls so that all of several targets stand on the screen, when one of them does not yet: their middle in the middle. */
  const gather = async (targets) => {
    const els = [];
    for (const t of targets) els.push(await t.elementHandle());
    const moved = await page.evaluate((all) => {
      if (all.every((el) => window.__wt.clearOf(el))) return false;
      const boxes = all.map((el) => el.getBoundingClientRect());
      const top = Math.min(...boxes.map((b) => b.top)), bottom = Math.max(...boxes.map((b) => b.bottom));
      window.scrollBy({ top: (top + bottom) / 2 - (window.innerHeight - 90) / 2, behavior: 'smooth' });
      return true;
    }, els);
    if (moved) {
      await pause(page, 500);
      await d.still(targets[0]);
    }
  };

  const d = {
    page,
    mode,
    pause: (ms) => pause(page, ms),

    /**
     * A check: `target` (a locator, or words on the screen) must show. In a video it is one more wait; in a walkthrough test a
     * check that fails fails the step, with its words in the report.
     */
    async see(target, what) {
      const shown = typeof target === 'string' || target instanceof RegExp ? page.getByText(target).first() : target;
      try {
        await shown.waitFor({ state: 'visible' });
      } catch {
        throw new Error(`check failed: ${what ?? `"${String(target)}" is not on the screen`}`);
      }
    },

    /** Whether `target` shows within `ms` (3 s): for a step that takes one way or another (a category there or not yet). */
    async shows(target, ms = 3000) {
      return target.waitFor({ state: 'visible', timeout: ms }).then(() => true, () => false);
    },

    /** A name the script makes: as it is in a video and on the mock; on staging with the run's mark, so a run never meets an older one. */
    unique(name) {
      return mode === 'staging' && run ? `${name} ${run}` : name;
    },

    /** A made-up product picture (pictures.mjs) as a PNG file for a file input, drawn by the page's own canvas. */
    async photo(kind, colour) {
      const svg = pictureSvg(kind, colour);
      const base64 = await page.evaluate(pngOf, svg);
      return { name: `${kind}-${colour.toLowerCase()}.png`, mimeType: 'image/png', buffer: Buffer.from(base64, 'base64') };
    },

    /** The faults of the rings since the last call, and none after it. */
    faults() {
      return faults.splice(0);
    },

    /** Checks the rings that still stand at the end of a step: the screen may have moved something over them since. */
    async check() {
      faults.push(...((await wt(() => window.__wt?.checks())) ?? []));
    },

    /** Waits until the screen is ready: nothing loads, and the page is not empty. An error is left for the recorder to refuse. */
    async ready() {
      if (test) return;
      await page.waitForFunction(() => window.__wt?.ready(), undefined, { timeout: 4000 }).catch(() => undefined);
    },

    /** Waits until `target` has stood still for a moment: a scroll, a sheet or a page that slides in has ended. */
    async still(target) {
      if (test) return;
      let was = '';
      for (let i = 0; i < 25; i += 1) {
        const at = JSON.stringify(await target.boundingBox());
        if (at === was) return;
        was = at;
        await pause(page, 100);
      }
    },

    /** Scrolls smoothly until `target` stands in the middle of the screen, unless it already stands whole and clear on it. */
    async scrollTo(target, { block = 'center' } = {}) {
      await target.waitFor({ state: 'visible' });
      await d.still(target);
      const moved = await target.evaluate((el, block) => {
        if (window.__wt ? window.__wt.clearOf(el) : (() => { const r = el.getBoundingClientRect(); return r.top >= 72 && r.bottom <= window.innerHeight - 170; })()) return false;
        // As little as is needed: a target that fits on the screen with the page at its top keeps the page's heading in the picture.
        const r = el.getBoundingClientRect();
        if (block === 'center' && window.scrollY > 0 && !el.closest('[role=dialog]') && r.top + window.scrollY > 80 && r.bottom + window.scrollY < window.innerHeight - 190) window.scrollTo({ top: 0, behavior: 'smooth' });
        else el.scrollIntoView({ behavior: 'smooth', block });
        return true;
      }, block);
      if (moved) {
        await pause(page, 500);
        await d.still(target);
      }
    },

    /**
     * Rings `target`, glides the mark onto it and taps softly: what every tap, typing and choice starts with. `around` is ringed in
     * its place where the control is a few words in a line that a person reads as one thing.
     */
    async point(target, { scroll = true, around = target } = {}) {
      // A ring left by `show` belongs to what was said before: clear it first.
      await tidy();
      await target.waitFor({ state: 'visible' });
      if (scroll) await d.scrollTo(around);
      else await d.still(target);
      await ring([around]);
      if (!test) await target.evaluate((el) => window.__wt?.finger(el));
      await pause(page, 750);
      await wt(() => window.__wt?.ripple());
      await pause(page, 220);
    },

    /** Taps `target` for real, as a finger does; the ring and the mark go just before it, since the screen changes with the tap. */
    async tap(target, opts = {}) {
      await d.point(target, opts);
      // A main button that has just taken the place of another takes no press for 600 ms (ADR-229 point 8). A person needs longer
      // than that to read it; a test must wait for it.
      if (test && (await target.evaluate((el) => el.closest('.action-bar') !== null))) await page.waitForTimeout(BAR_REST);
      await tidy();
      await target.click();
      await pause(page, 250);
      await d.ready();
      await pause(page, 650);
    },

    /** Taps a field, then types into it letter by letter, about 90 ms a key. The mark leaves the field so the words can be read. */
    async type(target, text, { clear = true, scroll = true } = {}) {
      await d.point(target, { scroll });
      await wt(() => window.__wt?.hide());
      await target.click();
      if (clear) await target.fill('');
      await pause(page, 150);
      await target.pressSequentially(text, { delay: test ? 15 : 90 });
      await pause(page, 500);
      await tidy();
    },

    /** Leaves the field typed in, so what the app says of it shows, and no other control takes its place. */
    async leave() {
      await page.evaluate(() => document.activeElement?.blur());
    },

    /** Chooses an option of a native select after a tap on it, as a phone shows its own list. */
    async choose(target, label, opts = {}) {
      await d.point(target, opts);
      await wt(() => window.__wt?.hide());
      await target.selectOption({ label });
      await pause(page, 600);
      await tidy();
      await d.ready();
    },

    /** Rings one or more controls, without a tap, for the viewer to look at; the step's end clears it. */
    async show(...targets) {
      await tidy();
      for (const t of targets) await t.waitFor({ state: 'visible' });
      await d.scrollTo(targets[0]);
      if (!test && targets.length > 1) await gather(targets);
      await ring(targets);
      await pause(page, 1200);
    },

    /** Takes the ring and the mark off the screen, for a moment that only shows a result. */
    async hide() {
      await tidy();
    },

    /** Opens a screen inside the app without a reload, so the fabricated shop keeps what the video saved. */
    async go(path) {
      await page.evaluate((to) => {
        window.history.pushState({}, '', to);
        window.dispatchEvent(new PopStateEvent('popstate'));
      }, path);
      await page.waitForLoadState('networkidle');
      await d.ready();
      await pause(page, 700);
      await page.evaluate(() => window.scrollTo(0, 0));
    },

    /** Runs code in the page against the fabricated shop's mock API (src/api/retail.ts), for a hidden setup step. */
    async seed(fn, arg) {
      if (mode === 'staging') throw new Error('seed works on the mock only; a staging test makes what it needs through the screens');
      return page.evaluate(
        async ([source, arg]) => {
          const { retail } = await import('/src/api/retail.ts');
          // eslint-disable-next-line no-new-func
          return new Function('retail', 'arg', `return (${source})(retail, arg);`)(retail, arg);
        },
        [fn.toString(), arg],
      );
    },
  };
  return d;
}
