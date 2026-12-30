// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COVER_KEY, COVER_LIMIT_MS, coverStays, LAST_BUILD_KEY, liftCover } from './update-cover';
import { SLOW_AFTER } from './update-progress';
import { FAILED_TITLE, FAILED_WORDS, LONG_WORDS, NO_INTERNET_WORDS, OPEN_AGAIN, OPENING_WORDS, TRY_AGAIN, UPDATING_WORDS } from './updating-screen';

// Issue #1519: the cover is over the new page from its first paint until its figures are there, never on an ordinary opening. Issue #1622: it
// moves and says what is going on until a screen is there, also in a browser with no service worker, and ends on a button should none come.

const INIT = readFileSync(join(process.cwd(), 'public/theme-init.js'), 'utf8');
const root = document.documentElement;
const covered = () => root.hasAttribute('data-updating');
const scrollTo = vi.fn();
const reload = vi.fn();
const says = () => root.getAttribute('data-update-now') ?? '';
/** What the page's first script put on window and document, taken off again after each test: a real page has only its own. */
let put: (() => void)[] = [];
const firstPaint = (build = 'new') => {
  document.head.innerHTML = `<meta name="bms-build" content="${build}">`;
  root.removeAttribute('data-updating');
  root.removeAttribute('data-update-now');
  for (const on of [window, document]) {
    const add = on.addEventListener.bind(on) as typeof window.addEventListener;
    vi.spyOn(on, 'addEventListener').mockImplementation(((type: string, fn: EventListener, how?: boolean) => {
      add(type, fn, how);
      put.push(() => on.removeEventListener(type, fn, how));
    }) as never);
  }
  // The page's own `location` cannot be replaced in jsdom; the script gets one that only counts the reloads.
  (window as unknown as { testWindow: unknown }).testWindow = new Proxy(window, {
    get: (on, key) => (key === 'location' ? { reload } : typeof on[key as never] === 'function' ? (on[key as never] as unknown as () => unknown).bind(on) : on[key as never]),
  });
  window.eval(`(function (window) { ${INIT} })(testWindow)`);
  vi.restoreAllMocks();
};
const network = (on: boolean) => {
  vi.stubGlobal('navigator', { onLine: on, serviceWorker: worker });
  window.dispatchEvent(new Event(on ? 'online' : 'offline'));
};
let worker: { controller: object | null } | undefined;
/** The app's own script did not come. */
const scriptFails = (src = '/assets/index-a1.js') => {
  const script = document.head.appendChild(document.createElement('div').appendChild(document.createElement('script')));
  script.src = src;
  script.dispatchEvent(new Event('error'));
};

beforeEach(() => {
  vi.useFakeTimers();
  sessionStorage.clear();
  localStorage.clear();
  reload.mockReset();
  worker = undefined;
  vi.stubGlobal('navigator', { onLine: true });
  root.removeAttribute('data-updating');
  document.head.innerHTML = '<meta name="bms-build" content="old">';
  document.body.innerHTML = '<div id="root"><h1>Home</h1></div>';
  vi.stubGlobal('scrollTo', scrollTo.mockReset());
});
afterEach(() => {
  put.forEach((off) => off());
  put = [];
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the cover over the change to a new version', () => {
  it('is not there on an ordinary opening', () => {
    firstPaint();
    expect(covered()).toBe(false);
  });

  it("has the business's own icon as soon as it is read, and the app's own where the phone keeps none (#1672)", async () => {
    const own = 'data:image/png;base64,AAAA';
    const read = async () => {
      coverStays();
      document.body.innerHTML = '';
      firstPaint();
      document.body.innerHTML = '<div id="update-cover"><img src="/icon.svg" alt="" /></div>';
      await vi.advanceTimersByTimeAsync(0);
      return document.querySelector('img')?.getAttribute('src');
    };
    localStorage.setItem('bms.businessIcon', JSON.stringify({ of: 'logo-1', src: own }));
    expect(await read()).toBe(own);
    // One that cannot be drawn: the app's own, and no more tries should that fail too.
    const icon = document.querySelector('img')!;
    icon.dispatchEvent(new Event('error'));
    expect(icon.getAttribute('src')).toBe('/icon.svg');
    expect(icon.onerror).toBeNull();
    localStorage.setItem('bms.businessIcon', JSON.stringify({ of: 'logo-1', src: 'https://elsewhere.example/x.png' }));
    expect(await read()).toBe('/icon.svg');
    localStorage.removeItem('bms.businessIcon');
    expect(await read()).toBe('/icon.svg');
  });

  it('is there from the first paint after an update, and goes once the figures are, at the same place', () => {
    vi.stubGlobal('scrollY', 340);
    coverStays();
    vi.stubGlobal('scrollY', 0);
    firstPaint();
    expect(covered()).toBe(true);
    let settled = false;
    liftCover(() => settled);
    vi.advanceTimersByTime(500);
    expect(covered()).toBe(true);
    settled = true;
    vi.advanceTimersByTime(100);
    expect(scrollTo).toHaveBeenCalledWith(0, 340);
    vi.advanceTimersByTime(200);
    expect(covered()).toBe(false);
    expect(sessionStorage.getItem(COVER_KEY)).toBeNull();
  });

  it('goes after two seconds over a screen that is there, and at once at a touch', () => {
    coverStays();
    firstPaint();
    liftCover(() => false);
    vi.advanceTimersByTime(COVER_LIMIT_MS + 250);
    expect(covered()).toBe(false);
    coverStays();
    firstPaint();
    liftCover(() => false);
    document.dispatchEvent(new Event('pointerdown'));
    vi.advanceTimersByTime(200);
    expect(covered()).toBe(false);
  });

  it.each([
    ['an empty page', ''],
    ['the page that says Loading', '<div class="brand-loader">Loading</div>'],
  ])('stays over %s, also at a touch, until a screen is there (#1622)', (_, drawn) => {
    document.getElementById('root')!.innerHTML = drawn;
    coverStays();
    firstPaint();
    liftCover(() => false);
    vi.advanceTimersByTime(COVER_LIMIT_MS + 5_000);
    document.dispatchEvent(new Event('pointerdown'));
    vi.advanceTimersByTime(300);
    expect(covered()).toBe(true);
    document.getElementById('root')!.innerHTML = '<h1>My stock</h1>';
    vi.advanceTimersByTime(300);
    expect(covered()).toBe(false);
    expect(says()).toBe('');
  });
});

describe('what the cover says while the page loads (#1622)', () => {
  it('has the words of the update screen, with a bar', () => {
    const cover = new DOMParser().parseFromString(readFileSync(join(process.cwd(), 'index.html'), 'utf8'), 'text/html').getElementById('update-cover')!;
    const words = (when: string) => [...cover.querySelectorAll(when)].map((el) => el.textContent).filter(Boolean);
    expect(words('[data-until="failed"]')).toEqual([UPDATING_WORDS]);
    expect(words('[data-when="opening"]')).toEqual([OPENING_WORDS]);
    expect(words('[data-when="slow"]')).toEqual([LONG_WORDS, OPEN_AGAIN]);
    expect(words('[data-when="offline"]')).toEqual([NO_INTERNET_WORDS]);
    expect(words('[data-when="failed"]')).toEqual([FAILED_TITLE, FAILED_WORDS, TRY_AGAIN]);
    expect(cover.querySelector('.update-bar-unknown .update-bar-fill')).not.toBeNull();
  });

  it('is drawn before the stylesheet of the app is here, with the same colours and sizes', () => {
    const css = readFileSync(join(process.cwd(), 'public/update-cover.css'), 'utf8');
    const theme = readFileSync(join(process.cwd(), 'src/app/theme.css'), 'utf8');
    const block = (from: string, start: string) => from.slice(from.indexOf(start)).split('}')[0]!;
    const tokens = (text: string) => Object.fromEntries([...text.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value!.toLowerCase()]));
    const light = tokens(theme.slice(theme.indexOf(':root {\n  --rt-blue:')).split('\n}')[0]!);
    const value = (name: string): string => light[name]!.replace(/^var\((--[\w-]+)\)$/, (_: string, other: string) => value(other));
    const own = tokens(block(css, ':where(:root) {'));
    expect(own).toEqual(Object.fromEntries(Object.keys(own).map((name) => [name, value(name)])));
    const ownDark = tokens(block(css, ":where(:root[data-theme='dark']) {"));
    const dark = tokens(block(theme, ":root[data-theme='dark'] {"));
    expect(ownDark).toEqual(Object.fromEntries(Object.keys(ownDark).map((name) => [name, dark[name]])));
    expect(Object.keys(dark).filter((name) => name in own).sort()).toEqual(Object.keys(ownDark).sort());
    // Everything it reads has a value here.
    for (const [, name] of css.matchAll(/var\((--[\w-]+)/g)) expect(own, name).toHaveProperty(name!);
  });

  it('the new version is on the phone: the bar stays full; it comes over the network: the bar moves', () => {
    worker = { controller: {} };
    network(true);
    coverStays();
    firstPaint();
    expect(says()).toBe('opening whole');
    worker = undefined;
    network(true);
    coverStays();
    firstPaint('newer');
    expect(says()).toBe('opening');
  });

  it('never says it opens a new version when the old one came back', () => {
    coverStays();
    firstPaint('old');
    expect(covered()).toBe(true);
    expect(says()).toBe('');
  });

  it('says that it takes long after the wait of the update screen, and that there is none at once', () => {
    coverStays();
    firstPaint();
    liftCover(() => false);
    document.getElementById('root')!.innerHTML = '';
    vi.advanceTimersByTime(SLOW_AFTER * 1_000 - 100);
    expect(says()).toBe('opening');
    vi.advanceTimersByTime(200);
    expect(says()).toBe('opening slow');
    network(false);
    expect(says()).toBe('opening offline');
    network(true);
    expect(says()).toBe('opening slow');
  });

  it('files that did not come end on the button, which loads the page again under the cover', () => {
    document.body.innerHTML += '<div id="update-cover"><button>Try again</button></div>';
    coverStays();
    firstPaint();
    scriptFails();
    expect(says()).toBe('opening failed');
    expect(document.activeElement?.textContent).toBe('Try again');
    sessionStorage.removeItem(COVER_KEY);
    document.querySelector('button')!.click();
    expect(reload).toHaveBeenCalledTimes(1);
    firstPaint();
    expect(says()).toBe('opening');
  });

  it.each([
    ['answers', 1],
    ['answers nothing, so a new one is put in its place', 2],
    ['answers nothing, and no new one comes', 3],
    ['answers nothing, and the browser holds the new one back', 4],
  ])('Open again asks the worker to stand aside before it loads the page: it %s (#1747)', async (_words, way) => {
    document.body.innerHTML += '<div id="update-cover"><button data-when="slow">Open again</button></div>';
    const asked: { type: string }[] = [];
    const sw = Object.assign(new EventTarget(), {
      controller: {
        scriptURL: 'https://shop.example/sw.js',
        postMessage: (message: { type: string }, [port]: { onmessage: unknown }[]) => {
          asked.push(message);
          if (way === 1) (port as unknown as { other: { onmessage: () => void } }).other.onmessage();
        },
      },
      register: vi.fn(async () => {
        if (way === 2) sw.dispatchEvent(new Event('controllerchange'));
        return way === 4 ? { waiting: Object.assign(new EventTarget(), { state: 'installed' }) } : {};
      }),
    });
    vi.stubGlobal('MessageChannel', class {
      port1 = {};
      port2 = { other: this.port1 };
    });
    vi.stubGlobal('navigator', { onLine: true, serviceWorker: sw });
    coverStays();
    firstPaint();
    vi.advanceTimersByTime(SLOW_AFTER * 1_000);
    expect(says()).toBe('opening whole slow');
    document.querySelector('button')!.click();
    expect(asked).toEqual([{ type: 'BMS_STEP_ASIDE' }]);
    // The press is seen at once.
    expect(says()).toBe('opening whole');
    expect(reload).toHaveBeenCalledTimes(way === 1 ? 1 : 0);
    await vi.advanceTimersByTimeAsync(3_990);
    expect(sw.register).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(20);
    expect(sw.register.mock.calls).toEqual(way === 1 ? [] : [['/sw.js?again', { scope: '/' }]]);
    expect(reload).toHaveBeenCalledTimes(way >= 3 ? 0 : 1);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(reload).toHaveBeenCalledTimes(way === 3 ? 0 : 1);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('a touch that takes the cover off a screen that is there never loads the page as well (#1747)', () => {
    document.body.innerHTML += '<div id="update-cover"><button data-when="slow">Open again</button></div>';
    coverStays();
    firstPaint();
    document.querySelector('h1')!.remove();
    document.getElementById('root')!.textContent = '';
    liftCover(() => false);
    vi.advanceTimersByTime(SLOW_AFTER * 1_000);
    expect(says()).toBe('opening slow');
    document.getElementById('root')!.textContent = 'Home';
    const button = document.querySelector('button')!;
    button.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    button.click();
    expect(reload).not.toHaveBeenCalled();
  });

  it("so does the app's stylesheet, without which the app is not drawn", () => {
    coverStays();
    firstPaint();
    const link = document.body.appendChild(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: '/assets/index-a1.css' }));
    link.dispatchEvent(new Event('error'));
    expect(says()).toBe('opening failed');
  });

  it('the internet went meanwhile: it says so and goes on by itself, no more than once a minute', () => {
    coverStays();
    firstPaint();
    network(false);
    scriptFails();
    expect(says()).toBe('opening offline');
    sessionStorage.setItem('bms.staleReloadAt', String(Date.now() - 20_000));
    network(true);
    expect(says()).toBe('opening');
    expect(reload).not.toHaveBeenCalled();
    vi.advanceTimersByTime(40_100);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('a storage that keeps nothing and says nothing: the load cannot be counted, so the button and no load (#1607)', () => {
    coverStays();
    firstPaint();
    network(false);
    scriptFails();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => undefined);
    network(true);
    vi.advanceTimersByTime(61_000);
    expect(reload).not.toHaveBeenCalled();
    expect(says()).toBe('opening failed');
    vi.restoreAllMocks();
  });

  it('never stands for good: after three minutes with no screen it gives the button', () => {
    document.getElementById('root')!.innerHTML = '';
    coverStays();
    firstPaint();
    liftCover(() => false);
    vi.advanceTimersByTime(179_000);
    expect(says()).toBe('opening slow');
    vi.advanceTimersByTime(2_000);
    expect(says()).toBe('opening failed');
  });

  // Review of #1626: some browsers say that there is no internet when there is, and then nothing ever goes on by itself.
  it('after three minutes a browser that says it has no internet gives the button too, beside those words', () => {
    const PAGE = readFileSync(join(process.cwd(), 'index.html'), 'utf8');
    document.body.innerHTML = `<div id="root"></div>${PAGE.slice(PAGE.indexOf('<div id="update-cover"'), PAGE.indexOf('<script type="module"'))}`;
    coverStays();
    firstPaint();
    network(false);
    vi.advanceTimersByTime(179_000);
    expect(says()).toBe('opening offline');
    vi.advanceTimersByTime(2_000);
    expect(says()).toBe('opening offline again');
    network(false);
    expect(says()).toBe('opening offline again');
    expect(document.activeElement?.textContent).toBe(TRY_AGAIN);
    (document.activeElement as HTMLElement).click();
    expect(reload).toHaveBeenCalledTimes(1);
    // The button is drawn by this word alone, next to the words about the internet.
    expect(readFileSync(join(process.cwd(), 'public/update-cover.css'), 'utf8')).toMatch(/\[data-update-now~='again'\] #update-cover button\[data-when='failed'\] \{\n {2}display: block;/);
  });

  it("an error in a script that is not the app's, before the app begins, stops nothing; one in the app's own does", () => {
    coverStays();
    firstPaint();
    for (const src of ['chrome-extension://abc/content.js', 'https://elsewhere.test/assets/index-a1.js', '/theme-init.js']) {
      scriptFails(src);
      expect(says(), src).toBe('opening');
    }
    for (const filename of ['', 'https://elsewhere.test/assets/a.js', 'chrome-extension://abc/content.js', 'http://localhost:3000/theme-init.js']) {
      window.dispatchEvent(new ErrorEvent('error', { filename, message: 'not ours' }));
      expect(says(), filename).toBe('opening');
    }
    window.dispatchEvent(new ErrorEvent('error', { filename: 'http://localhost:3000/assets/index-a1.js', message: 'ours' }));
    expect(says()).toBe('opening failed');
  });

  it('an error once the app runs is the app\'s own to show', () => {
    coverStays();
    firstPaint();
    liftCover(() => false);
    scriptFails();
    expect(says()).toBe('opening');
  });

  it('a browser with no worker opens another build than the last one: covered too; the same build, a first visit, or one with a worker: not', () => {
    firstPaint('one');
    expect(covered()).toBe(false);
    liftCover(() => true);
    expect(localStorage.getItem(LAST_BUILD_KEY)).toBe('one');
    firstPaint('one');
    expect(covered()).toBe(false);
    firstPaint('two');
    expect(covered()).toBe(true);
    expect(says()).toBe('opening');
    worker = { controller: {} };
    network(true);
    firstPaint('two');
    expect(covered()).toBe(false);
  });

  it('is not drawn for an old mark', () => {
    coverStays();
    vi.advanceTimersByTime(121_000);
    firstPaint();
    expect(covered()).toBe(false);
  });
});
