// The one calm moment while the app changes to a new version (issue #1519, ADR-088): the old page ends on a cover with the app's icon
// (AutoUpdateLayer), the new page starts under the same cover from its first paint (public/theme-init.js, index.html), and it goes when
// the screen has its figures, at the place on the page the person had. An ordinary opening never shows it.
// Until then the cover says what is going on, with the bar of the update screen (#1622): what is true is said by public/theme-init.js, since
// the app's own files may be what is still on its way.
import { pageBuild } from '../offline/readiness';

/** Read by public/theme-init.js too. */
export const COVER_KEY = 'bms.updateCover';
/** The build this browser ran last, read by public/theme-init.js: with no service worker another one comes over the network, under the cover. */
export const LAST_BUILD_KEY = 'bms.lastBuild';
/** The longest the cover stays over a screen that is there: a slow link then shows its figures as they come, as any opening does. */
export const COVER_LIMIT_MS = 2_000;
const LOOK_EVERY_MS = 50;
const FADE_MS = 200;

const here = () => location.pathname + location.search;

/** The page is about to load again for a new version: the next one starts covered, and at the same place. */
export function coverStays(): void {
  try {
    window.sessionStorage.setItem(COVER_KEY, JSON.stringify({ at: Date.now(), from: pageBuild(), to: here(), y: Math.round(window.scrollY) }));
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

/** Something of a screen is drawn, and it is not the page that says "Loading". */
const screenThere = () => {
  const drawn = document.getElementById('root');
  return Boolean(drawn?.textContent?.trim()) && !drawn?.querySelector('.brand-loader');
};

/**
 * Takes the cover away once `settled` holds for two looks in a row, and with a screen there also at a touch or after COVER_LIMIT_MS. While
 * there is none it stays (#1622): under it is only an empty page or "Loading", and it says more than either. It does not stay for good: after
 * three minutes public/theme-init.js says that the update did not finish and gives the button.
 */
export function liftCover(settled: () => boolean): void {
  const root = document.documentElement;
  try {
    if (pageBuild()) window.localStorage.setItem(LAST_BUILD_KEY, pageBuild());
  } catch {
    // Then the next opening of another build shows no cover.
  }
  let left: { to?: string; y?: number } = {};
  try {
    left = JSON.parse(window.sessionStorage.getItem(COVER_KEY) ?? '{}') as typeof left;
    window.sessionStorage.removeItem(COVER_KEY);
  } catch {
    // Nothing kept.
  }
  if (!root.hasAttribute('data-updating')) return;
  // The app runs: an error from now on is the app's own to show.
  root.setAttribute('data-updating', 'app');
  const until = Date.now() + COVER_LIMIT_MS;
  let seen = 0;
  const lift = () => {
    clearInterval(timer);
    document.removeEventListener('pointerdown', touched, true);
    if (left.y && left.to === here() && window.scrollY === 0) window.scrollTo(0, left.y);
    root.setAttribute('data-updating', 'done');
    setTimeout(() => {
      root.removeAttribute('data-updating');
      root.removeAttribute('data-update-now');
    }, FADE_MS);
  };
  const touched = () => screenThere() && lift();
  const timer = setInterval(() => {
    seen = settled() && document.querySelector('#root h1') ? seen + 1 : 0;
    if (seen >= 2 || (Date.now() >= until && screenThere())) lift();
  }, LOOK_EVERY_MS);
  document.addEventListener('pointerdown', touched, true);
}
