/**
 * Draws the app once its own stylesheet is here (issue #1622). The build puts that one below the cover of the page (styleBelowCover in
 * vite.config.ts), so that the cover is painted without it. Chromium runs the app's script only after it; WebKit, every browser of an
 * iPhone, does not, and drew the app bare and took the cover away. A stylesheet that did not come leaves the app undrawn only where the
 * cover stands: public/theme-init.js then says so there and has the button. Else a bare app is better than an empty page.
 */
export function onceStyled(draw: () => void): void {
  const link = document.querySelector<HTMLLinkElement>('body link[rel="stylesheet"][href^="/assets/"]');
  if (!link || link.sheet) return draw();
  const stop = new AbortController();
  const go = () => {
    if (stop.signal.aborted) return;
    stop.abort();
    if (link.sheet || !document.documentElement.hasAttribute('data-updating')) draw();
  };
  link.addEventListener('load', go, { signal: stop.signal });
  link.addEventListener('error', go, { signal: stop.signal });
  // It may have failed before this ran; the page is then loaded without it.
  if (document.readyState === 'complete') go();
  else window.addEventListener('load', go, { signal: stop.signal });
}
