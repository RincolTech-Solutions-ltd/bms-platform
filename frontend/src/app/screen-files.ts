import { pageBuild, replacedByWorker, buildOf } from '../offline/readiness';
import { pageHasWork } from './page-work';
import { claimReload, fileWithin, isOffline, isStaleAppError, LEAVE_MS } from './stale-app';
import { hasUnsavedWork } from './unsaved-work';

// A screen's own file that does not arrive is asked for again (issue #1670, ADR-088 decision 11). Until then every such file was taken for one
// that a newer version had replaced: the app said that a new version was ready, loaded the whole page, met the same trouble and said it again.
// A file is asked for past every cache, since a bad copy in the browser's own would otherwise survive every page load for a year, and under
// its own address only: under another one a browser makes a second copy of the module, with shared state of its own. A browser that remembers a
// module that failed for as long as the page lives is got out of by one page load, once the files are known to be here.

/** The pauses before a file is asked for again. */
export const AGAIN_MS = [300, 1_000, 3_000];
/** Files at a time: a line that lost one of sixty asked for at once is not asked for sixty again. */
const AT_A_TIME = 6;
/** How long one file may take to begin, and then to end. */
const FILE_MS = 30_000;
/** How long the server may take to say which build it serves. */
const BUILD_MS = 5_000;
/** Asks the worker for the server's copy instead of its own (public/offline-sw.js). */
const FRESH = 'Bms-Fresh';
/** The build that loaded the page by itself for a file that did not arrive: once for each build in a tab, so never round and round. */
const PAGE_LOAD_KEY = 'bms.filePageLoad';

/** A file that did not arrive: its path, when known, and what the server answered; 0 when nothing came. */
export interface LostFile {
  path: string;
  status: number;
}

/** A screen's files did not arrive, asked for again and again. */
export class ScreenFileLost extends Error {
  constructor(
    /** Another build is there to load, so this one's file is no loss. */
    readonly update: boolean,
    readonly file: LostFile | null,
    /** Asks for the files once more; fulfilled when the screen is here. `tapped`: the person asked, so the page may load again for it. */
    readonly again: (tapped: boolean) => Promise<unknown>,
  ) {
    super('A file of this screen did not arrive');
  }
}

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** Stylesheets that did not arrive. Vite puts each into the page once and never again, so a second import would open the screen without it. */
const lostStyles = new Set<HTMLLinkElement>();
/** Scripts the browser said did not arrive while it fetched them ahead of their import. */
const lostScripts = new Set<string>();
if (typeof document !== 'undefined') {
  document.addEventListener(
    'error',
    (event) => {
      const link = event.target;
      if (!(link instanceof HTMLLinkElement)) return;
      const path = link.getAttribute('href') ?? '';
      if (!path.startsWith('/assets/')) return;
      if (link.rel === 'stylesheet') lostStyles.add(link);
      else lostScripts.add(path);
    },
    true,
  );
}

/** The files of each screen asked for on this page, by the text of its import: Vite names the ones it fetches ahead only the first time. */
const filesOf = new Map<string, Set<string>>();
/** Files the server gave whole since they went missing. */
const here = new Set<string>();

const links = () => (typeof document === 'undefined' ? [] : [...document.getElementsByTagName('link')]);

/** Runs a screen's import and notes its files: its own script from the import itself, what that needs from the links Vite adds for it. */
async function openOnce<T>(load: () => Promise<T>, files: Set<string>): Promise<T> {
  const before = new Set(links());
  const opening = load();
  for (const [, name] of String(load).matchAll(/import\(["'`]\.\/([^"'`]+\.js)["'`]\)/g)) files.add(`/assets/${name}`);
  for (const link of links()) {
    const path = link.getAttribute('href') ?? '';
    if (!before.has(link) && path.startsWith('/assets/')) files.add(path);
  }
  const module = await opening;
  // An empty file is a script like any other to the browser, with nothing in it.
  if (typeof module === 'object' && module !== null && Object.keys(module).length === 0) throw new SyntaxError('An empty screen file');
  return module;
}

/** Whether `error` is a file that did not arrive or arrived broken, and not a fault of the screen itself. */
export const isFileError = (error: unknown) => isStaleAppError(error) || error instanceof SyntaxError;

/** Fetches a file from the server past the browser's own cache, which then holds the new copy: its status, 0 when it did not come whole. */
async function fetchFresh(path: string): Promise<number> {
  try {
    const answer = await fileWithin(fetch(path, { cache: 'reload', headers: { [FRESH]: '1' } }), FILE_MS);
    // A host that answers a missing file with the page itself.
    if (answer.ok && (answer.headers.get('Content-Type') ?? '').includes('text/html')) return 404;
    if (answer.ok) await fileWithin(answer.arrayBuffer(), FILE_MS);
    return answer.status;
  } catch {
    return 0;
  }
}

/** Puts a stylesheet that did not arrive into the page again; false when it did not arrive this time either. */
function styleAgain(lost: HTMLLinkElement): Promise<boolean> {
  return new Promise((done) => {
    const link = lost.cloneNode() as HTMLLinkElement;
    link.addEventListener('load', () => done(true));
    link.addEventListener('error', () => done(false));
    lostStyles.delete(lost);
    lost.replaceWith(link);
  });
}

/** Fetches what is not known to be here and returns the files that did not come. */
async function fetchAgain(files: Set<string>): Promise<LostFile[]> {
  for (const path of lostScripts) files.add(path);
  for (const link of lostStyles) files.add(link.getAttribute('href')!);
  const lost: LostFile[] = [];
  const queue = [...files].filter((path) => !here.has(path));
  const next = async () => {
    for (let path = queue.shift(); path; path = queue.shift()) {
      const status = await fetchFresh(path);
      if (status === 200) here.add(path);
      else lost.push({ path, status });
    }
  };
  await Promise.all(Array.from({ length: AT_A_TIME }, next));
  if (lost.length > 0) return lost;
  lostScripts.clear();
  for (const link of [...lostStyles]) if (!(await styleAgain(link))) lost.push({ path: link.getAttribute('href')!, status: 0 });
  return lost;
}

/** The build the server serves now, or empty when it does not say. */
async function servedBuild(): Promise<string> {
  try {
    const answer = await fileWithin(fetch('/app-build.json', { cache: 'no-store' }), BUILD_MS);
    const { build } = (await fileWithin(answer.json(), BUILD_MS)) as { build?: unknown };
    return typeof build === 'string' && /^[0-9a-f]{16}$/.test(build) ? build : '';
  } catch {
    return '';
  }
}

/**
 * Whether there is another build to load than this page's: the worker in charge has a newer one, the server names another, or, when it does
 * not say, a new worker waits or the file is `gone` from the server. A file gone from the very build that the server serves is no new version.
 */
export async function newVersion(gone = false): Promise<boolean> {
  const own = pageBuild();
  if (!own) return false;
  if (await replacedByWorker()) return true;
  const served = isOffline() ? '' : await servedBuild();
  if (served) return served !== own;
  if (gone) return true;
  const waiting = await navigator.serviceWorker?.getRegistration?.().then((reg) => reg?.waiting, () => null);
  return Boolean(waiting) && (await buildOf(waiting)) !== own;
}

/** Whether the page may load again by itself for a file that is here and still does not run: nothing on it to lose, and once for each build. */
function mayLoadPage(): boolean {
  if (hasUnsavedWork() || pageHasWork()) return false;
  try {
    const build = pageBuild() || 'none';
    if (window.sessionStorage.getItem(PAGE_LOAD_KEY) === build || !claimReload()) return false;
    window.sessionStorage.setItem(PAGE_LOAD_KEY, build);
    return window.sessionStorage.getItem(PAGE_LOAD_KEY) === build;
  } catch {
    return false;
  }
}

/** What this page told the server already. */
const told = new Set<string>();

/**
 * Tells the server once that a file was not to be had (issue #1672, ADR-088 decision 12), for its log: without it nobody knows what a phone
 * met. No business, no person and no words of ours: the browser's own header says which one it is. `status` 200: the file is here and does not run.
 */
async function tell(file: string, status: number): Promise<void> {
  const what = `${file} ${status}`;
  if (told.has(what)) return;
  told.add(what);
  const page = pageBuild();
  const report = {
    file,
    status,
    page: /^[0-9a-f]{16}$/.test(page) ? page : '',
    server: await servedBuild(),
    worker: Boolean(navigator.serviceWorker?.controller),
  };
  await fetch('/api/v1/app/lost-file', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(report),
    credentials: 'omit',
    keepalive: true,
  }).catch(() => null);
}

/** The page load that has begun, for every screen whose files it is for: a screen and the layout around it are asked for together. */
let leaving: Promise<void> | null = null;

async function openAgain<T>(load: () => Promise<T>, files: Set<string>, whole: boolean, tapped: boolean): Promise<T> {
  // Everything anew, the worker's own copies too; what it misses of its build it fetches meanwhile.
  if (tapped) {
    here.clear();
    navigator.serviceWorker?.controller?.postMessage({ type: 'BMS_SAVE_FOR_OFFLINE' });
  }
  let file: LostFile | null = null;
  let remembered = false;
  for (const pause of AGAIN_MS) {
    if (isOffline()) break;
    await wait(tapped && pause === AGAIN_MS[0] ? 0 : pause);
    const lost = await fetchAgain(files);
    file = lost.find(({ status }) => status === 404) ?? lost[0] ?? null;
    if (file?.status === 404) break;
    if (file) continue;
    try {
      return await openOnce(load, files);
    } catch (error) {
      if (!isFileError(error)) throw error;
      // Every file is here, so this browser goes by what it remembers of the one that failed.
      remembered = files.size > 0;
      if (remembered) break;
    }
  }
  const update = await newVersion(file?.status === 404);
  if (remembered && !update && whole) {
    if (!leaving && (tapped || mayLoadPage())) {
      leaving = wait(LEAVE_MS).then(() => void (leaving = null));
      location.reload();
    }
    await leaving;
  }
  // A file that a newer version replaced is no trouble, and with no internet there is nobody to tell.
  if (!update && !isOffline()) void tell(file?.path ?? '', file?.status ?? (remembered ? 200 : 0));
  throw new ScreenFileLost(update, file, (byHand) => openAgain(load, files, whole, byHand));
}

/**
 * A screen's import, asked for again while its files do not arrive; a ScreenFileLost rejection in the end. `whole`: it is a page and not a part of
 * one, so the page may load again for it.
 */
export async function openScreen<T>(load: () => Promise<T>, whole = true): Promise<T> {
  const name = String(load);
  const files = filesOf.get(name) ?? new Set<string>();
  filesOf.set(name, files);
  try {
    return await openOnce(load, files);
  } catch (error) {
    if (!isFileError(error)) throw error;
    return openAgain(load, files, whole, false);
  }
}
