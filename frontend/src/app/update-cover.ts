// The one calm moment while the app changes to a new version (issue #1519, ADR-088): the old page ends on a cover with the app's icon
// (AutoUpdateLayer), the new page starts under the same cover from its first paint (public/theme-init.js, index.html), and it goes when
// the screen has its figures, at the place on the page the person had. An ordinary opening never shows it.

/** Read by public/theme-init.js too. */
export const COVER_KEY = 'bms.updateCover';
/** The longest the cover stays once the app runs: a slow link shows the screen as it loads, as any opening does. */
export const COVER_LIMIT_MS = 2_000;
const LOOK_EVERY_MS = 50;
const FADE_MS = 200;

const here = () => location.pathname + location.search;

/** The page is about to load again for a new version: the next one starts covered, and at the same place. */
export function coverStays(): void {
  try {
    window.sessionStorage.setItem(COVER_KEY, JSON.stringify({ at: Date.now(), to: here(), y: Math.round(window.scrollY) }));
  } catch {
    // Without storage the new page simply opens as any other.
  }
}

/** That reload was given up: the next opening is an ordinary one. */
export function coverGone(): void {
  try {
    window.sessionStorage.removeItem(COVER_KEY);
  } catch {
    // Nothing kept.
  }
}

/** Takes the cover away once `settled` holds for two looks in a row, at a touch, or after COVER_LIMIT_MS. */
export function liftCover(settled: () => boolean): void {
  const root = document.documentElement;
  let left: { to?: string; y?: number } = {};
  try {
    left = JSON.parse(window.sessionStorage.getItem(COVER_KEY) ?? '{}') as typeof left;
    window.sessionStorage.removeItem(COVER_KEY);
  } catch {
    // Nothing kept.
  }
  if (!root.hasAttribute('data-updating')) return;
  const until = Date.now() + COVER_LIMIT_MS;
  let seen = 0;
  const lift = () => {
    clearInterval(timer);
    document.removeEventListener('pointerdown', lift, true);
    if (left.y && left.to === here() && window.scrollY === 0) window.scrollTo(0, left.y);
    root.setAttribute('data-updating', 'done');
    setTimeout(() => root.removeAttribute('data-updating'), FADE_MS);
  };
  const timer = setInterval(() => {
    seen = settled() && document.querySelector('#root h1') ? seen + 1 : 0;
    if (seen >= 2 || Date.now() >= until) lift();
  }, LOOK_EVERY_MS);
  document.addEventListener('pointerdown', lift, true);
}
