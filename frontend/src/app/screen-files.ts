import { somethingUnanswered } from '../api/sent-keys';
import { pageBuild, replacedByWorker, buildOf, inCharge, reviveWorker, stepAside } from '../offline/readiness';
import { pageHasWork } from './page-work';
import { claimReload, fileWithin, isOffline, isStaleAppError, LEAVE_MS, lineWorks, SCREEN_FILE_MS, serverAnswers } from './stale-app';
import { marksOnlyHere } from './tab-work';
import { hasUnsavedWork } from './unsaved-work';

// A screen's own file that does not arrive is asked for again (issue #1670, ADR-088 decision 11). Until then every such file was taken for one
// that a newer version had replaced: the app said that a new version was ready, loaded the whole page, met the same trouble and said it again.
// A file is asked for past every cache, since a bad copy in the browser's own would otherwise survive every page load for a year, and under
// its own address only: under another one a browser makes a second copy of the module, with shared state of its own. A browser that remembers a
// module that failed for as long as the page lives is got out of by one page load, once the files are known to be here.

/** The pauses before a file is asked for again. */
export const AGAIN_MS = [300, 1_000, 3_000];
/** Up to this much is added to each pause, so that the phones a server in trouble turned away do not all come back at once. */
const APART_MS = 200;
/** Looks of SCREEN_FILE_MS each, with a server that answers and no file come, after which a try ends: as long as one file may take. */
const QUIET_LOOKS = 4;
/** How often a try looks whether the internet has gone. */
const LOOK_MS = 500;
/** Answers of a server in trouble, or of the tunnel in front of it (520 to 530): nothing more is asked of it until the next pause is over. */
const inTrouble = (status: number) => (status >= 502 && status <= 504) || (status >= 520 && status <= 530);
/** Files at a time: a line that lost one of sixty asked for at once is not asked for sixty again. */
const AT_A_TIME = 6;
/** How long one file may take to begin, and then to end. */
const FILE_MS = 30_000;
/** A screen not here after this long has its worker asked whether it lives, and again as often: on a slow line it says so at once. */
const WORKER_LOOK_MS = 5_000;
/** How long the screen may still take to come once a new worker is there; and how often it is looked whether there is one. */
const AFTER_NEW_MS = 1_000;
/** An import may take this long, whoever it was asked through. Then it is taken for one that never ends, so that nobody waits without an end. */
const IMPORT_MS = 5 * 60_000;
/** How long the server may take to say which build it serves. */
const BUILD_MS = 5_000;
/** Asks the worker for the server's copy instead of its own (public/offline-sw.js). */
const FRESH = 'Bms-Fresh';
/** The build that loaded the page by itself for a file that did not arrive: once for each build in a tab, so never round and round. */
const PAGE_LOAD_KEY = 'bms.filePageLoad';
/** The build and the screen the page was last loaded again for because the browser could not read a script that was here. */
const UNREAD_KEY = 'bms.unreadScreen';

/** A file that did not arrive: its path, when known, and what the server answered; 0 when nothing came. `took`: after how many ms that was known. */
export interface LostFile {
  path: string;
  status: number;
  took?: number;
}

/** A screen's files did not arrive, asked for again and again. */
export class ScreenFileLost extends Error {
  constructor(
    /** Another build is there to load, so this one's file is no loss. */
    readonly update: boolean,
    readonly file: LostFile | null,
    /** Asks for the files once more; fulfilled when the screen is here. `tapped`: the person asked, so the page may load again for it;
     * `agreed`: also over what is unsaved. */
    readonly again: (tapped: boolean, agreed?: boolean) => Promise<unknown>,
    /** What the browser said of the import. */
    cause?: unknown,
    /** The try ended because the server could not be reached. */
    readonly offline = false,
    /** What stands in the way when it is no lost file: the page has to load again and holds unsaved work, or the browser says it cannot read the
     * screen; for a part of a page, which never loads the page itself: the page has to load again. */
    readonly why: 'unsaved' | 'not read' | 'part' | null = null,
    /** The server answered when the try ended, so the words do not blame the internet (issue #1747). */
    readonly serverThere = false,
  ) {
    super('A file of this screen did not arrive', { cause });
  }
}

/** The import of a screen does not end (issue #1747): the worker that the browser asked was dead. A new one is there, but WebKit never ends what
 * waited for the old one, so the import hangs for as long as the page lives and only a page load opens the screen. */
class NeverEnds extends Error {}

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

/** The files of one screen: its own script, empty when not known, and all it needs, that one included. Never one of another screen. */
interface ScreenFiles {
  own: string;
  all: Set<string>;
  /** Its import does not end, and the browser would only join it to that when asked again. */
  hangs?: boolean;
}
/** Each screen asked for on this page, by the text of its import: Vite names the files it fetches ahead only the first time. */
const filesOf = new Map<string, ScreenFiles>();
/** Files the server gave whole since they went missing. */
const here = new Set<string>();
/** What each of those scripts imports, by itself and before it can run. */
const needs = new Map<string, string[]>();
/** Files being asked for, by whichever screen: another one that needs the same file waits for that answer. */
const coming = new Map<string, ReturnType<typeof fetchFresh>>();

const links = () => (typeof document === 'undefined' ? [] : [...document.getElementsByTagName('link')]);
/** The scripts the page itself names: they run already, so none of them is what is missing. */
const running = new Set(typeof document === 'undefined' ? [] : [...document.scripts].map((script) => script.getAttribute('src')).concat(links().map((link) => link.getAttribute('href'))));

const EMPTY = 'An empty screen file';
/**
 * Whether the browser said that it cannot read a script, as one too old for it does, and as any does with half a file. Not when a script asks
 * another for something it does not have: those are two files that do not belong together ("import not found" in an old Firefox).
 */
const cannotRead = (error: unknown) => error instanceof SyntaxError && error.message !== EMPTY && !/export|binding|import not found/i.test(error.message);
const unreadMark = ({ own }: ScreenFiles) => `${pageBuild()} ${own}`;
/** The mark kept for the next page; given one, or null, it is kept or taken away. Null where the browser keeps nothing. */
function unread(mark?: string | null): string | null {
  try {
    if (mark) window.sessionStorage.setItem(UNREAD_KEY, mark);
    else if (mark === null) window.sessionStorage.removeItem(UNREAD_KEY);
    return window.sessionStorage.getItem(UNREAD_KEY);
  } catch {
    return null;
  }
}

/** The mark this page began with. Read once: one that this page sets itself says nothing until a page load has really happened. */
const cameWith = unread();

/** Runs a screen's import and notes its files: its own script from the import itself, what that needs from the links Vite adds for it. */
async function openOnce<T>(load: () => Promise<T>, files: ScreenFiles): Promise<T> {
  const before = new Set(links());
  const opening = load();
  const own = /import\(["'`]\.\/([^"'`]+\.js)["'`]\)/.exec(String(load))?.[1];
  if (own) files.all.add((files.own = `/assets/${own}`));
  for (const link of links()) {
    const path = link.getAttribute('href') ?? '';
    if (!before.has(link) && path.startsWith('/assets/')) files.all.add(path);
  }
  const module = await opening;
  // An empty file is a script like any other to the browser, with nothing in it.
  if (typeof module === 'object' && module !== null && Object.keys(module).length === 0) throw new SyntaxError(EMPTY);
  const mark = unread();
  if (mark && mark === unreadMark(files)) unread(null);
  return module;
}

/** Whether `error` is a file that did not arrive or arrived broken, and not a fault of the screen itself. */
export const isFileError = (error: unknown) => isStaleAppError(error) || error instanceof SyntaxError;

/**
 * Fetches a file from the server past the browser's own cache: its status, 0 when it did not come whole. In Chromium the new copy replaces a bad one
 * there; in the WebKit we test with, the good copy is kept only after the page load.
 */
async function fetchFresh(path: string): Promise<{ status: number; text: string; took: number }> {
  const from = Date.now();
  const answer = await fetchOnce(path);
  return { ...answer, took: Date.now() - from };
}
async function fetchOnce(path: string): Promise<{ status: number; text: string }> {
  try {
    const answer = await fileWithin(fetch(path, { cache: 'reload', headers: { [FRESH]: '1' } }), FILE_MS);
    // The page itself in its place, as from a sign-in page of a network: the file did not come, and nobody said that it is gone.
    if (answer.ok && (answer.headers.get('Content-Type') ?? '').includes('text/html')) return { status: 0, text: '' };
    return { status: answer.status, text: answer.ok ? await fileWithin(answer.text(), FILE_MS) : '' };
  } catch {
    return { status: 0, text: '' };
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

/**
 * Fetches what is not known to be here and returns the files that did not come. A server in trouble is asked for no more in this round. `deep`:
 * also everything the scripts import, all the way down, and not only what was named for this screen.
 */
async function fetchAgain({ all }: ScreenFiles, limit: Limit, deep: boolean): Promise<LostFile[]> {
  const lost: LostFile[] = [];
  const queue = [...all];
  let trouble = false;
  const next = async () => {
    for (let path = queue.shift(); path && !trouble && !limit.over; path = queue.shift()) {
      if (!here.has(path)) {
        const answer = coming.get(path) ?? fetchFresh(path);
        coming.set(path, answer);
        const { status, text, took } = await answer;
        if (coming.get(path) === answer) coming.delete(path);
        if (status !== 200) {
          lost.push({ path, status, took });
          trouble ||= inTrouble(status);
          continue;
        }
        here.add(path);
        lostScripts.delete(path);
        needs.set(path, [...text.matchAll(/(?:from|import)\s*["']\.\/([^"']+\.js)["']/g)].map(([, name]) => `/assets/${name}`));
      }
      // A file it shares with a screen opened before was named for that one only: it is one of these when this script asks for it.
      for (const shared of needs.get(path) ?? []) {
        if (all.has(shared) || running.has(shared) || !(deep || lostScripts.has(shared))) continue;
        all.add(shared);
        queue.push(shared);
      }
    }
  };
  await Promise.all(Array.from({ length: AT_A_TIME }, next));
  for (const link of [...lostStyles]) {
    const path = link.getAttribute('href')!;
    if (here.has(path) && all.has(path) && !(await styleAgain(link))) lost.push({ path, status: 0 });
  }
  return lost;
}

/** The end of one try: nobody waits for ever, and nothing more is asked for once there is no internet. */
interface Limit {
  over: 'offline' | 'late' | null;
  /** `work`, or a STOPPED rejection once the try is over. */
  within: <V>(work: Promise<V>) => Promise<V>;
  end: () => void;
}
const STOPPED = Symbol('stopped');

/**
 * The rule of a screen's first loading (screenFile, stale-app.tsx) for asking again: over as soon as the phone is known to be offline, or when the
 * server does not answer after SCREEN_FILE_MS (`trusted`: it has just answered although the phone counts as offline, so only it is asked); and, since here somebody looks at a busy button, after QUIET_LOOKS of them with no file come.
 */
function limitTry(trusted: boolean): Limit {
  let stop: (reason: symbol) => void = () => {};
  const stopped = new Promise<never>((_, reject) => (stop = reject));
  stopped.catch(() => null);
  let count = here.size;
  let quiet = 0;
  let asking: ReturnType<typeof setTimeout>;
  let done = false;
  const end = () => {
    done = true;
    clearInterval(looking);
    clearTimeout(asking);
  };
  const give = (why: 'offline' | 'late') => {
    if (done) return;
    end();
    limit.over = why;
    stop(STOPPED);
  };
  const ask = async () => {
    const answers = await serverAnswers(trusted);
    if (!answers) return give('offline');
    quiet = here.size > count ? 0 : quiet + 1;
    count = here.size;
    if (quiet >= QUIET_LOOKS) give('late');
    else if (!done) asking = setTimeout(() => void ask(), SCREEN_FILE_MS);
  };
  const looking = setInterval(() => !trusted && isOffline() && give('offline'), LOOK_MS);
  asking = setTimeout(() => void ask(), SCREEN_FILE_MS);
  const limit: Limit = { over: null, within: (work) => Promise.race([work, stopped]), end };
  if (!trusted && isOffline()) give('offline');
  return limit;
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
export async function newVersion(gone = false, offline = isOffline()): Promise<boolean> {
  const own = pageBuild();
  if (!own) return false;
  if (await replacedByWorker()) return true;
  const served = offline ? '' : await servedBuild();
  if (served) return served !== own;
  if (gone) return true;
  const waiting = await navigator.serviceWorker?.getRegistration?.().then((reg) => reg?.waiting, () => null);
  return Boolean(waiting) && (await buildOf(waiting)) !== own;
}

/** Builds a tab remembers: more than one, or two that a server gives in turn would load the page every minute. */
const BUILDS_KEPT = 8;

/** Claims the one page load of the minute, and only once for each build of the page in a tab: `key` holds the builds that have had it. */
export function claimOncePerBuild(key: string): boolean {
  try {
    const build = pageBuild() || 'none';
    const had = (window.sessionStorage.getItem(key) ?? '').split(' ').filter(Boolean);
    if (had.includes(build) || !claimReload()) return false;
    const now = [...had, build].slice(-BUILDS_KEPT).join(' ');
    window.sessionStorage.setItem(key, now);
    return window.sessionStorage.getItem(key) === now;
  } catch {
    return false;
  }
}

/** Whether a page load could lose something: what a form registered, anything typed or chosen on the page, or the mark of a save without an answer that
 * no storage took. */
export const pageHoldsWork = () => hasUnsavedWork() || pageHasWork() || marksOnlyHere();

/** Whether the page may load again by itself for a file that is here and still does not run: nothing on it to lose, no save without an answer, and once for each build. */
const mayLoadPage = () => !pageHoldsWork() && !somethingUnanswered() && claimOncePerBuild(PAGE_LOAD_KEY);

/** The way round the worker in one try (issue #1747): how long it took to answer that it stands aside, null when it did not, and whether what was lost came then. */
interface Around {
  said: number | null;
  helped: boolean;
}
async function goAround(lost: LostFile[]): Promise<Around> {
  const from = Date.now();
  return { said: (await stepAside(lost.map(({ path }) => path))) ? Date.now() - from : null, helped: false };
}

/** What this page told the server already. */
const told = new Set<string>();

/**
 * Tells the server once that a file was not to be had (issue #1672, ADR-088 decision 12), for its log: without it nobody knows what a phone
 * met. No business, no person and no words of ours: the browser's own header says which one it is. `status` 200: the file is here and does not run.
 */
async function tell(file: LostFile, lost: number, of: number, around: Around | null): Promise<void> {
  const what = `${file.path} ${file.status} ${around?.helped ?? ''}`;
  if (told.has(what)) return;
  told.add(what);
  const page = pageBuild();
  const report = {
    file: file.path,
    status: file.status,
    page: /^[0-9a-f]{16}$/.test(page) ? page : '',
    server: await servedBuild(),
    worker: Boolean(navigator.serviceWorker?.controller),
    lost,
    of,
    took: file.took ?? null,
    said: around?.said ?? null,
    around: around === null ? 'no' : around.helped ? 'helped' : 'failed',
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
/** Loads the page again, so that the browser forgets which file failed; fulfilled when it is still here after a while. */
function leave(files: ScreenFiles, cause: unknown): Promise<void> {
  if (!leaving) {
    leaving = wait(LEAVE_MS).then(() => void (leaving = null));
    if (files.own && cannotRead(cause)) unread(unreadMark(files));
    location.reload();
  }
  return leaving;
}
/** The tries of whole screens that still ask for files: the page does not load by itself under them. */
const tries = new Set<Promise<void>>();

/** `taps`: how often the person asked for this screen; `tapped`: this try is one of them. `cause`: what the browser said first. */
async function openAgain<T>(load: () => Promise<T>, files: ScreenFiles, whole: boolean, taps: number, tapped: boolean, cause: unknown): Promise<T> {
  if (tapped) {
    // Asked a second time: everything anew. The first time what has come is kept. The worker fetches what it misses of its build meanwhile.
    if (taps > 1) here.clear();
    navigator.serviceWorker?.controller?.postMessage({ type: 'BMS_SAVE_FOR_OFFLINE' });
  }
  let file: LostFile | null = null;
  let gone = 0;
  let deep = false;
  let remembered = false;
  let around: Around | null = null;
  /** What was lost when the worker was asked to stand aside. */
  let before: { file: LostFile; lost: number } | null = null;
  const pauses = tapped ? [0, ...AGAIN_MS.slice(1)] : [...AGAIN_MS];
  // A phone can say wrongly that it is offline: on a tap the server has the last word.
  // And after a dead worker, for nothing of the app got through it: its own word that the server is away is from then.
  const trusted = (tapped || Boolean(files.hangs)) && isOffline() && (await lineWorks());
  const limit = limitTry(trusted);
  let asked = () => {};
  const mine = new Promise<void>((done) => (asked = done)).then(() => void tries.delete(mine));
  if (whole) tries.add(mine);
  try {
    for (let pause = pauses.shift(); pause !== undefined; pause = pauses.shift()) {
      if (pause > 0) await limit.within(wait(pause + Math.random() * APART_MS));
      const lost = await limit.within(fetchAgain(files, limit, deep));
      file = lost.find(({ status }) => status === 404) ?? lost[0] ?? null;
      if (around && before && !around.helped && here.has(before.file.path)) {
        around.helped = true;
        void tell(before.file, before.lost, files.all.size, around);
      }
      // Nothing came of it although the server answers: the worker in between is asked to stand aside, and the file is asked for once more.
      if (file?.status === 0 && !around && navigator.serviceWorker?.controller && (await limit.within(serverAnswers(trusted)))) {
        before = { file, lost: lost.length };
        around = await limit.within(goAround(lost));
        pauses.unshift(0);
        continue;
      }
      // Asked for once more a second later before it is taken for gone: while a release is under way one server may not have it yet.
      if (file?.status === 404 && ++gone > 1) break;
      // The import says best what the screen needs, so it is asked whatever else is missing. Not without its own script, nor without its looks:
      // Vite would open it bare.
      if ((files.own && !here.has(files.own)) || lost.some(({ path }) => path.endsWith('.css'))) continue;
      // An import that hangs is not joined again.
      if (files.hangs) {
        if (file) continue;
        remembered = true;
        break;
      }
      try {
        return await limit.within(openOnce(load, files));
      } catch (error) {
        if (!isFileError(error)) throw error;
        cause = error;
        if (files.all.size === 0 || file) continue;
        // Every file named for it is here. The one that failed may be a file it shares with another screen, spoilt and so without an error of
        // its own, and a page load would only meet the same copy again: so everything it imports is asked for first.
        if (!deep) {
          deep = true;
          pauses.unshift(0);
          continue;
        }
        // Now every file is here, so this browser goes by what it remembers of the one that failed.
        remembered = true;
        break;
      }
    }
    asked();
    // The page loads by itself only once: not before the other screens have their files too.
    const others = () => [...tries].filter((other) => other !== mine);
    while (remembered && whole && !tapped && others().length > 0) await limit.within(Promise.race(others()));
  } catch (error) {
    if (error !== STOPPED) throw error;
  } finally {
    asked();
    limit.end();
    // One that still hangs is not waited for by the next try, which asks anew: the line may be back by then.
    for (const path of files.all) coming.delete(path);
  }
  const offline = limit.over === 'offline';
  const missing = [...files.all].find((path) => !here.has(path));
  if (!file && missing) file = { path: missing, status: 0 };
  const cutOff = offline || (!trusted && isOffline());
  const update = await newVersion(gone > 1, cutOff);
  let why: ScreenFileLost['why'] = null;
  if (remembered && !update && !offline && !whole) why = 'part';
  if (remembered && !update && !offline && whole) {
    if (tapped && pageHoldsWork()) why = 'unsaved';
    // Read anew from the server and by a page that began anew, and still not to be read. Most likely the browser is too old, but half a file that
    // keeps coming looks the same, so the words do not claim it.
    else if (!tapped && files.own && cannotRead(cause) && cameWith === unreadMark(files)) why = 'not read';
    else if (leaving || tapped || mayLoadPage()) await leave(files, cause);
  }
  // A file that a newer version replaced is no trouble, and with no internet there is nobody to tell.
  if (!update && !cutOff && !around?.helped) {
    void tell(file ?? { path: '', status: remembered ? 200 : 0 }, [...files.all].filter((path) => !here.has(path)).length, files.all.size, around);
  }
  const serverThere = !update && !cutOff && (await serverAnswers(trusted));
  const again = async (byHand: boolean, agreed = false): Promise<T> => {
    // The person was told what the page load can cost and taps for it: nothing is asked for first.
    if (byHand && why === 'unsaved' && (await lineWorks())) {
      // Typed while the server was asked (issue #1695): said first.
      if (agreed || !pageHoldsWork()) await leave(files, cause);
      throw lost;
    }
    // A new worker that could not be fetched, with no internet for one, is asked for again.
    await reviveWorker();
    return openAgain(load, files, whole, byHand ? taps + 1 : taps, byHand, cause);
  };
  const lost = new ScreenFileLost(update, file, again, cause, offline, why, serverThere);
  throw lost;
}

/** `opening`, or a NeverEnds rejection when it neither comes nor fails because the worker is dead and another is in charge by now, or for too long. */
async function unlessItHangs<T>(opening: Promise<T>, files: ScreenFiles): Promise<T> {
  const asked = inCharge();
  let ended = false;
  const end = () => {
    ended = true;
    files.hangs = false;
  };
  opening.then(end, end);
  const hangs = async (): Promise<T> => {
    // Looks and not one long wait: a phone that slept makes none of them meanwhile.
    for (let left = IMPORT_MS; left > 0 && !ended; left -= WORKER_LOOK_MS) {
      await wait(WORKER_LOOK_MS);
      // The worker it was asked through is what counts, and not the one in charge now.
      const became = ended ? 'alive' : await reviveWorker(asked);
      if (became === 'alive') continue;
      // It is asked for once. The new worker may still take over, however late.
      for (; inCharge() === asked && left > 0 && !ended; left -= AFTER_NEW_MS) await wait(AFTER_NEW_MS);
      await wait(AFTER_NEW_MS);
      break;
    }
    if (!ended) files.hangs = true;
    throw new NeverEnds('The import does not end');
  };
  return Promise.race([opening, hangs()]);
}

/**
 * A screen's import, asked for again while its files do not arrive; a ScreenFileLost rejection in the end. `whole`: it is a page and not a part of
 * one, so the page may load again for it. `load` starts this screen's import and nothing else: what else it started would count as the screen's.
 */
export async function openScreen<T>(load: () => Promise<T>, whole = true): Promise<T> {
  const name = String(load);
  const files = filesOf.get(name) ?? { own: '', all: new Set<string>() };
  filesOf.set(name, files);
  try {
    if (files.hangs) throw new NeverEnds('The import still does not end');
    return await unlessItHangs(openOnce(load, files), files);
  } catch (error) {
    if (!isFileError(error) && !(error instanceof NeverEnds)) throw error;
    return openAgain(load, files, whole, 0, false, error);
  }
}
