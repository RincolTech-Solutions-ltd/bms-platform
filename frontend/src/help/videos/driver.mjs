// The demo driver of the how-to videos (issue #1098, ADR-161): what a video script calls to use the real app the way a person
// does, slowly enough to follow. A soft circle shows where each tap lands, with a short press ripple; the page scrolls smoothly to
// what is tapped next; typing goes at a human pace. The circle lives in a layer of its own that takes no pointer events, added by
// an init script, so it is in the recording and never in the app.

/** The tap layer, installed in every page before the app's own scripts run. Plain DOM, styles inline: it is not part of the app. */
export const TAP_LAYER = `(() => {
  const install = () => {
    if (document.getElementById('demo-tap-layer')) return;
    const layer = document.createElement('div');
    layer.id = 'demo-tap-layer';
    layer.setAttribute('aria-hidden', 'true');
    layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
    const dot = document.createElement('div');
    dot.style.cssText = 'position:absolute;left:0;top:0;width:44px;height:44px;margin:-22px 0 0 -22px;border-radius:50%;' +
      'background:rgba(17,24,39,0.22);border:2px solid rgba(255,255,255,0.95);box-shadow:0 1px 6px rgba(17,24,39,0.35);' +
      'opacity:0;transform:translate(206px,600px) scale(1);transition:transform 380ms cubic-bezier(0.2,0,0,1),opacity 200ms ease-out;';
    layer.appendChild(dot);
    document.documentElement.appendChild(layer);
    let at = { x: 206, y: 600 };
    window.__demoMove = (x, y) => {
      at = { x, y };
      dot.style.opacity = '1';
      dot.style.transform = 'translate(' + x + 'px,' + y + 'px) scale(1)';
    };
    window.__demoPress = () => {
      dot.style.transition = 'transform 120ms cubic-bezier(0.2,0,0,1),opacity 200ms ease-out';
      dot.style.transform = 'translate(' + at.x + 'px,' + at.y + 'px) scale(0.8)';
      const ring = document.createElement('div');
      ring.style.cssText = 'position:absolute;left:0;top:0;width:44px;height:44px;margin:-22px 0 0 -22px;border-radius:50%;' +
        'border:3px solid rgba(2,132,199,0.85);opacity:0.9;transform:translate(' + at.x + 'px,' + at.y + 'px) scale(0.6);' +
        'transition:transform 520ms cubic-bezier(0.2,0,0,1),opacity 520ms ease-out;';
      layer.appendChild(ring);
      requestAnimationFrame(() => requestAnimationFrame(() => {
        ring.style.transform = 'translate(' + at.x + 'px,' + at.y + 'px) scale(2.2)';
        ring.style.opacity = '0';
      }));
      setTimeout(() => {
        dot.style.transform = 'translate(' + at.x + 'px,' + at.y + 'px) scale(1)';
        dot.style.transition = 'transform 380ms cubic-bezier(0.2,0,0,1),opacity 200ms ease-out';
      }, 160);
      setTimeout(() => ring.remove(), 700);
      // The circle fades once the tap is done, so it never rests on a control the screen has moved under it.
      setTimeout(() => { dot.style.opacity = '0'; }, 900);
    };
    window.__demoHide = () => { dot.style.opacity = '0'; };
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install);
  else install();
})();`;

/** Pauses so a viewer can follow; every wait of a script goes through here. */
export const pause = (page, ms = 600) => page.waitForTimeout(ms);

/** The driver one video script uses, bound to its page. */
export function driver(page) {
  const d = {
    page,
    pause: (ms) => pause(page, ms),

    /** Scrolls smoothly until `target` stands in the middle of the screen, unless it is already well in view. */
    async scrollTo(target, { block = 'center' } = {}) {
      await target.waitFor({ state: 'visible' });
      const moved = await target.evaluate((el, block) => {
        const r = el.getBoundingClientRect();
        // Clear of the top bar and of the stuck action bar and tabs at the bottom.
        if (r.top >= 130 && r.bottom <= window.innerHeight - 170) return false;
        el.scrollIntoView({ behavior: 'smooth', block });
        return true;
      }, block);
      if (moved) await pause(page, 750);
    },

    /** Moves the circle onto `target`, presses with a ripple, then taps it for real. */
    async tap(target, { scroll = true } = {}) {
      if (scroll) await d.scrollTo(target);
      const box = await target.boundingBox();
      if (!box) throw new Error('tap: the target is not on the screen');
      const x = Math.round(box.x + box.width / 2);
      const y = Math.round(box.y + box.height / 2);
      await page.evaluate(([x, y]) => window.__demoMove?.(x, y), [x, y]);
      await pause(page, 450);
      await page.evaluate(() => window.__demoPress?.());
      await pause(page, 160);
      await target.click();
      await pause(page, 500);
    },

    /** Taps a field, then types into it at a human pace (about eight letters a second). */
    async type(target, text, { clear = true } = {}) {
      await d.tap(target);
      if (clear) await target.fill('');
      await target.pressSequentially(text, { delay: 120 });
      await pause(page, 400);
    },

    /** Chooses an option of a native select after a tap on it, as a phone shows its own list. */
    async choose(target, label) {
      await d.tap(target);
      await target.selectOption({ label });
      await pause(page, 500);
    },

    /** Takes the circle off the screen, for a scene that only shows a result. */
    async hide() {
      await page.evaluate(() => window.__demoHide?.());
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
