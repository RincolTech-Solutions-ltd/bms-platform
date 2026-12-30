import { pageBuild } from '../offline/readiness';
import { deviceStore } from '../offline/store';
import { hasWorker, setWithoutWorker, setWorkerRegistration, updater, type PageAnswer } from './auto-update';

// A browser with no service worker for the app (#1425): Chrome on an iPhone has none, and in some browsers it never registers. The
// updater learned of a new version only from the worker that takes over, so such a tab kept the old app for as long as it stayed
// open, and never said so. A plain page load is enough to get the new version there, so its checks (an API answer naming another
// build, the tab shown again, back online, every 15 minutes) ask the web server which build it serves, and the same notice and the
// same safe moments follow (auto-update.tsx, ADR-088 decision 5).

/** How long the server may take to answer, here and before each reload. */
export const PAGE_THERE_MS = 5_000;
/** A phone that just woke often fails its first request: asked once more after this. */
const AGAIN_MS = 1_000;

/** `asked`'s answer, or `otherwise` when it fails or takes longer than `ms`. */
function within<T>(asked: Promise<T>, ms: number, otherwise: T): Promise<T> {
  return new Promise<T>((resolve) => {
    const timer = setTimeout(() => resolve(otherwise), ms);
    const done = (value: T) => {
      clearTimeout(timer);
      resolve(value);
    };
    asked.then(done, () => done(otherwise));
  });
}

/**
 * The build the web server hands out now, when it is another than this page's; null otherwise. The API's Bms-Build is only the hint to
 * ask: in the middle of a release the API can be new while the web server still sends the old page, and a reload would change nothing.
 */
async function otherBuild(): Promise<string | null> {
  const response = await fetch('/app-build.json', { cache: 'no-store' });
  if (!response.ok) return null;
  // A server from before #1425 answers the page itself, which is no JSON.
  const { build } = (await response.json()) as { build?: unknown };
  if (typeof build !== 'string' || !/^[0-9a-f]{16}$/.test(build) || build === pageBuild()) return null;
  const page = await fetch('/index.html', { cache: 'no-store' });
  return page.ok && (await page.text()).includes(`name="bms-build" content="${build}"`) ? build : null;
}

/** The build a reload would open, once one was found. */
let found: string | null = null;

const TRIED = 'bms.triedBuild';

/**
 * One reload by itself for each build in this tab. A cache or a second web server may answer the screen's own address with the old page
 * although /index.html is new: the page would then come back old, find the same build and reload at every safe moment for ever.
 */
function tried(): boolean {
  if (found === null) return false;
  try {
    const store = window.sessionStorage;
    const had = store.getItem(TRIED);
    if (had === found) return true;
    // Written, read and taken back: a full storage may still count the minute and refuse this one (issue #1607).
    store.setItem(TRIED, found);
    const counts = store.getItem(TRIED) === found;
    if (had === null) store.removeItem(TRIED);
    else store.setItem(TRIED, had);
    return !counts;
  } catch {
    // Where storage is refused no reload can be counted, so none is made (claimReload).
    return true;
  }
}

function trying(): void {
  try {
    if (found) window.sessionStorage.setItem(TRIED, found);
  } catch {
    // As above.
  }
}

/** A failed install is tried again no more often than this: a phone with no room left for the app would fail for ever. */
export const INSTALL_AGAIN_MS = 60 * 60_000;
/** The page's own start registers the worker, so the first try again is counted from there. */
let installTriedAt = Date.now();

/**
 * The browser drops a registration whose first install failed, and nothing registers it again before the next page load: until then
 * the phone has no copy of the app to open offline. The address and scope are the ones vite-plugin-pwa registers.
 */
async function installAgain(sw: ServiceWorkerContainer): Promise<void> {
  if (Date.now() - installTriedAt < INSTALL_AGAIN_MS) return;
  installTriedAt = Date.now();
  const registration = await sw.register('/sw.js', { scope: '/' }).catch(() => undefined);
  if (!registration) return;
  // The plugin watches only the registration it made: a later worker that takes over from this one is announced here.
  registration.addEventListener('updatefound', () => {
    const next = registration.installing;
    if (sw.controller) next?.addEventListener('statechange', () => next.state === 'activated' && updater.workerChanged());
  });
  setWorkerRegistration(registration);
}

/** The updater's check while it has no worker to ask. */
async function look(): Promise<void> {
  if (!pageBuild()) return;
  const sw = 'serviceWorker' in navigator ? navigator.serviceWorker : undefined;
  const registration = await sw?.getRegistration().catch(() => undefined);
  // It has a worker after all, not handed to the updater yet: the worker's own way.
  if (hasWorker(registration)) return void (await registration?.update());
  if (sw?.controller) return;
  if (sw) void installAgain(sw);
  let build: string | null;
  try {
    build = await otherBuild();
  } catch {
    await new Promise((done) => setTimeout(done, AGAIN_MS));
    build = await otherBuild();
  }
  if (!build) return;
  found = build;
  updater.workerChanged(true);
}

/** Asked right before a reload, which has to come over the network here, as does the page that sends what is waiting. */
async function ask(): Promise<PageAnswer> {
  // A phone whose store cannot be read has nothing of the app's own to send from it; what is there stays there over a reload.
  const kept = await deviceStore().allOutbox().catch(() => []);
  const waiting = kept.some((item) => item.state === 'queued' || item.state === 'sending');
  if (waiting) return 'waiting';
  return (await otherBuild()) ? 'ready' : 'unreachable';
}

export function startWithoutWorker(): void {
  setWithoutWorker({ look, tried, trying, ask: () => (found ? within(ask(), PAGE_THERE_MS, 'unreachable') : null) });
}
