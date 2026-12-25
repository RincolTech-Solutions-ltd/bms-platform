// The demo driver of the how-to videos (issue #1098, ADR-162, house style of ADR-183): what a video script calls to use the real
// app the way a person does, slowly enough to follow. Everything the viewer sees on top of the app is drawn in the page itself by
// the overlay below, so the recording IS the video:
//
//   - a dark caption bar (#111827) with a red numbered step badge, at the top over the app's own top bar, or at the bottom while a
//     full-screen search has its box at the top. Once shown it never leaves and never turns see-through: only its words fade;
//   - a finger dot that glides to each target, with a red ripple on every tap;
//   - a pulsing red ring (#e0201b) round the control in use, with a spotlight that dims the rest of the screen. The ring is cleared
//     at once after each tap, so it never rests on a spot the screen has moved away from.
//
// The overlay uses inline styles and the Web Animations API only: the app's Content-Security-Policy blocks an injected <style>.
// It takes no pointer events, and it is added by an init script, so it is in the recording and never in the app.
//
// The same scripts are the walkthrough tests (ADR-185): `driver(page, { mode: 'mock' | 'staging' })` runs them with no overlay and
// short pauses, and `see` checks what a step must show.

import { pictureSvg, pngOf } from './pictures.mjs';

/** The red of the rings, the badge and the ripple, and the dark of the caption bar. */
export const RED = '#e0201b';
export const DARK = '#111827';

/**
 * Screens that put their own controls at the top, so the caption goes to the bottom while one shows: a full-screen search (the
 * item and supplier pickers, its box at the top) and the open side menu (Switch branch and the first rows at the top).
 */
export const TOP_HEAVY = '.ip-screen, .side-menu-open .side-menu';

/**
 * The overlay, as the source of a function of one argument: the caption to show first ([step, words, 'top' | 'bottom']), used
 * when the tab has none kept yet. The caption in use is kept in sessionStorage, so a page that loads again opens with it already
 * showing on its first frame, never the app's own top bar.
 */
export const OVERLAY = `(first) => {
  if (window.__wt && document.getElementById('wt-cap')) return;
  const S = (el, o) => Object.assign(el.style, o);
  const kept = () => { try { return JSON.parse(sessionStorage.getItem('wtcap') || 'null'); } catch (e) { return null; } };
  const keep = (m) => { try { sessionStorage.setItem('wtcap', JSON.stringify(m)); } catch (e) { /* the caption is only not kept */ } };
  const badge = (n) => {
    const b = document.createElement('span');
    S(b, { position: 'absolute', left: '14px', top: '50%', marginTop: '-17px', width: '34px', height: '34px', borderRadius: '50%',
      background: '${RED}', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '17px' });
    b.textContent = String(n);
    return b;
  };
  const words = (t) => { const w = document.createElement('span'); w.textContent = t; return w; };
  const cap = document.createElement('div');
  cap.id = 'wt-cap';
  cap.setAttribute('aria-hidden', 'true');
  S(cap, { position: 'fixed', left: '0', right: '0', top: '0', zIndex: '2147483647', background: '${DARK}', color: '#fff',
    font: '700 18px/1.3 -apple-system,Roboto,Helvetica,Arial,sans-serif', padding: '14px 14px 14px 60px', minHeight: '112px',
    display: 'flex', alignItems: 'center', boxSizing: 'border-box', pointerEvents: 'none' });
  const place = (where) => S(cap, where === 'bottom' ? { top: 'auto', bottom: '0' } : { top: '0', bottom: 'auto' });
  const m = kept() || first;
  if (m) { cap.append(badge(m[0]), words(m[1])); cap.dataset.n = String(m[0]); place(m[2]); keep(m); }
  document.documentElement.append(cap);
  const f = document.createElement('div');
  f.id = 'wt-finger';
  S(f, { position: 'fixed', zIndex: '2147483646', width: '34px', height: '34px', margin: '-17px 0 0 -17px', borderRadius: '50%',
    background: 'rgba(255,255,255,.6)', border: '3px solid rgba(17,24,39,.8)', boxShadow: '0 2px 8px rgba(0,0,0,.35)',
    pointerEvents: 'none', opacity: '0', left: '206px', top: '760px', boxSizing: 'border-box',
    transition: 'left .55s cubic-bezier(.2,0,0,1), top .55s cubic-bezier(.2,0,0,1), opacity .25s' });
  document.documentElement.append(f);
  // Where the bar belongs now: at the bottom while a screen with its controls at the top shows (a visible one, not one only left
  // in the page), else at the top over the app's own top bar.
  const shown = (e) => { const r = e.getBoundingClientRect(); const c = getComputedStyle(e);
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && c.visibility !== 'hidden' && c.display !== 'none' && Number(c.opacity) > 0.1; };
  const belongs = () => ([...document.querySelectorAll('${TOP_HEAVY}')].some(shown) ? 'bottom' : 'top');
  const put = (where) => { place(where); const o = kept(); if (o && o[2] !== where) { o[2] = where; keep(o); } return where; };
  // The bar moves the moment such a screen opens or closes, in the same frame, so the app's own top bar never shows in between.
  let was = null;
  new MutationObserver(() => {
    const where = belongs();
    if (where === was) return;
    was = where;
    put(where);
  }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'hidden', 'open'] });
  // Rings drawn under the bar, which no viewer sees: the recorder fails the step that drew one (covered()).
  const hidden = [];
  window.__wt = {
    caption(n, t) {
      // The bar stays on the screen (it hides the app's own top bar): only the words fade out and the new ones in.
      const where = (kept() || [0, '', 'top'])[2];
      keep([n, t, where]);
      cap.dataset.n = String(n);
      const old = [...cap.childNodes];
      old.forEach((c) => c.animate && c.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200, fill: 'forwards' }));
      setTimeout(() => {
        old.forEach((c) => c.remove());
        const b = badge(n), w = words(t);
        cap.append(b, w);
        [b, w].forEach((c) => c.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220 }));
      }, old.length ? 200 : 0);
    },
    place(where) { put(where); },
    where() { return (kept() || [0, '', 'top'])[2]; },
    /** Puts the bar where it belongs now; returns where. */
    auto() { was = belongs(); return put(was); },
    /** The bar's box, for a target that must not sit under it. */
    bar() { const r = cap.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; },
    /** The rings drawn under the bar since the last call, and none after it. */
    covered() { return hidden.splice(0); },
    /** Moves the bar to the other side when it covers the box r (the Menu button, a row at the top of a sheet). */
    uncover(r) { const b = this.bar(); if (r.y < b.bottom + 6 && r.y + r.h > b.top - 6) put(b.top <= 0 ? 'bottom' : 'top'); },
    clear() { document.querySelectorAll('.wt-ring').forEach((e) => e.remove()); },
    ring(rects, dim) {
      this.clear();
      const b = this.bar();
      rects.forEach((r) => { if (r.y < b.bottom && r.y + r.h > b.top) hidden.push(Math.round(r.x) + ',' + Math.round(r.y) + ' ' + Math.round(r.w) + 'x' + Math.round(r.h)); });
      rects.forEach((r, i) => {
        const d = document.createElement('div');
        d.className = 'wt-ring';
        S(d, { position: 'fixed', zIndex: '2147483645', border: '4px solid ${RED}', borderRadius: '10px', pointerEvents: 'none',
          left: (r.x - 6) + 'px', top: (r.y - 6) + 'px', width: (r.w + 12) + 'px', height: (r.h + 12) + 'px', boxSizing: 'border-box',
          boxShadow: dim && i === 0 ? '0 0 0 9999px rgba(10,14,22,.38)' : 'none' });
        document.documentElement.append(d);
        d.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.025)' }, { transform: 'scale(1)' }], { duration: 1200, iterations: Infinity });
      });
    },
    finger(x, y) { f.style.opacity = '1'; f.style.left = x + 'px'; f.style.top = y + 'px'; },
    hide() { f.style.opacity = '0'; },
    ripple(x, y) {
      const r = document.createElement('div');
      S(r, { position: 'fixed', zIndex: '2147483646', width: '22px', height: '22px', margin: '-11px 0 0 -11px', borderRadius: '50%',
        border: '4px solid ${RED}', pointerEvents: 'none', left: x + 'px', top: y + 'px', boxSizing: 'border-box' });
      document.documentElement.append(r);
      // The screencast sends a frame only when the screen changes, and may drop the one that takes the ripple away when nothing
      // else moves after it, so the fading ripple would stay in the video. Two tiny changes after it is gone make sure a frame
      // without it is sent: a 2 px dot in the corner turns a shade lighter and back, which no viewer sees.
      r.animate([{ transform: 'scale(1)', opacity: 1 }, { transform: 'scale(5)', opacity: 0 }], { duration: 650, easing: 'ease-out' }).onfinish = () => {
        r.remove();
        let px = document.getElementById('wt-px');
        if (!px) {
          px = document.createElement('div');
          px.id = 'wt-px';
          S(px, { position: 'fixed', left: '0', bottom: '0', width: '2px', height: '2px', zIndex: '2147483646', pointerEvents: 'none', background: '#fefefe' });
          document.documentElement.append(px);
        }
        setTimeout(() => S(px, { background: '#fdfdfd' }), 120);
        setTimeout(() => S(px, { background: '#fefefe' }), 360);
      };
    },
  };
}`;

/** The init script that installs the overlay in every page, before the app's own scripts run, showing `first` until a caption is kept. */
export function overlayInit(first) {
  return `(() => { const go = () => { try { (${OVERLAY})(${JSON.stringify(first)}); } catch (e) { /* the app still records */ } };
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
  /** Takes the ring and the finger away at once, after a tap or at the end of a step. */
  const tidy = () => wt(() => { window.__wt?.clear(); window.__wt?.hide(); });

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

    /** Shows step `n`'s caption: the words fade, the bar stays. */
    async caption(n, text) {
      await wt(([n, t]) => { const c = document.getElementById('wt-cap'); if (!c || c.dataset.n !== String(n)) window.__wt?.caption(n, t); }, [n, text]);
    },

    /** Puts the caption at the top or the bottom. `follow` does it by itself before each action; a script rarely needs it. */
    async place(where) {
      await wt((w) => window.__wt?.place(w), where);
    },

    /** The caption goes to the bottom while a full-screen search or the side menu shows, and back to the top once it is gone. */
    async follow() {
      await wt(() => window.__wt?.auto());
    },

    /** Scrolls smoothly until `target` stands in the middle of the screen, unless it is already well in view and clear of the bar. */
    async scrollTo(target, { block = 'center' } = {}) {
      await target.waitFor({ state: 'visible' });
      const moved = await target.evaluate((el, block) => {
        const r = el.getBoundingClientRect();
        const bar = window.__wt?.bar() ?? { top: 0, bottom: 112 };
        // Clear of the caption bar where it is now (at the top over the top bar, or at the bottom), and with the bar at the top,
        // of the stuck action bar and tabs at the bottom. A row in the side menu is measured the same way.
        const atTop = bar.top <= 0;
        const top = atTop ? bar.bottom + 18 : 18;
        const bottom = atTop ? window.innerHeight - 170 : bar.top - 18;
        if (r.top >= top && r.bottom <= bottom) return false;
        el.scrollIntoView({ behavior: 'smooth', block });
        return true;
      }, block);
      if (moved) await pause(page, 900);
    },

    /** Where `target` is on the screen now, after any scroll or sheet has settled. */
    async rect(target, { scroll = true } = {}) {
      await target.waitFor({ state: 'visible' });
      if (scroll) await d.scrollTo(target);
      await pause(page, 300);
      const box = await target.boundingBox();
      if (!box) throw new Error('the target is not on the screen');
      return { x: box.x, y: box.y, w: box.width, h: box.height };
    },

    /** Rings `target` with the spotlight, glides the finger onto it and ripples: what every tap, typing and choice starts with. */
    async point(target, opts) {
      // A ring left by `show` would stay where it was while the screen scrolls to the next target, round nothing: clear it first.
      await tidy();
      await d.follow();
      let r = await d.rect(target, opts);
      // A target the bar covers (the Menu button in the app's top bar, a row at the top of the side menu) gets the bar out of
      // its way first, so the ring, the finger and the ripple are seen; follow puts it back after the tap.
      const covered = await wt((r) => { const before = window.__wt?.where(); window.__wt?.uncover(r); return window.__wt?.where() !== before; }, r);
      if (covered) {
        await pause(page, 250);
        r = await d.rect(target, { scroll: false });
      }
      const x = r.x + r.w / 2;
      const y = r.y + r.h / 2;
      await wt((r) => window.__wt?.ring([r], true), r);
      await wt(([x, y]) => window.__wt?.finger(x, y), [x, y]);
      await pause(page, 650);
      await wt(([x, y]) => window.__wt?.ripple(x, y), [x, y]);
      await pause(page, 150);
    },

    /** Taps `target` for real, as a finger does; the ring and the finger go at once, since the screen changes after a tap. */
    async tap(target, opts = {}) {
      await d.point(target, opts);
      // A main button that has just taken the place of another takes no press for 600 ms (ADR-229 point 8). A person needs longer
      // than that to read it; a test must wait for it.
      if (test && (await target.evaluate((el) => el.closest('.action-bar') !== null))) await page.waitForTimeout(BAR_REST);
      await target.click();
      await tidy();
      await pause(page, 250);
      await d.follow();
      await pause(page, 850);
      await tidy();
    },

    /** Taps a field, then types into it letter by letter, about 110 ms a key. */
    async type(target, text, { clear = true, scroll = true } = {}) {
      await d.point(target, { scroll });
      await target.click();
      if (clear) await target.fill('');
      await pause(page, 200);
      await target.pressSequentially(text, { delay: test ? 15 : 110 });
      await pause(page, 500);
      await tidy();
    },

    /** Chooses an option of a native select after a tap on it, as a phone shows its own list. */
    async choose(target, label, opts = {}) {
      await d.point(target, opts);
      await target.selectOption({ label });
      await tidy();
      await pause(page, 700);
    },

    /** Rings one or more controls with the spotlight, without a tap, for the viewer to look at; the step's end clears it. */
    async show(...targets) {
      await tidy();
      await d.follow();
      const measure = async (scroll) => {
        const rects = [];
        for (const [i, t] of targets.entries()) rects.push(await d.rect(t, { scroll: scroll && i === 0 }));
        return rects;
      };
      let rects = await measure(true);
      // A result near the top (Sale saved, the first card) gets the bar out of its way, as a tap does.
      const all = { x: Math.min(...rects.map((r) => r.x)), y: Math.min(...rects.map((r) => r.y)), w: 0, h: 0 };
      all.w = Math.max(...rects.map((r) => r.x + r.w)) - all.x;
      all.h = Math.max(...rects.map((r) => r.y + r.h)) - all.y;
      const covered = await wt((r) => { const before = window.__wt?.where(); window.__wt?.uncover(r); return window.__wt?.where() !== before; }, all);
      if (covered) {
        await pause(page, 250);
        rects = await measure(false);
      }
      await wt((r) => window.__wt?.ring(r, true), rects);
      await pause(page, 1400);
    },

    /** Takes the ring and the finger off the screen, for a moment that only shows a result. */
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
      await pause(page, 900);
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
