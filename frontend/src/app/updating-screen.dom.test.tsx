// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { savedOf } from '../offline/readiness';
import { NOTHING_YET, progressAfter, savedSoFar } from './update-progress';
import { Sheet } from './ui/Sheet';
import { forgetTry, OpeningCover, UpdatingScreen } from './updating-screen';

// The update screen (issue #1594): its share is what the phone's caches really hold of the new build, as public/offline-sw.js writes them.
// Builds and files are invented.

const OLD = '00000000000000aa';
const NEW = '00000000000000bb';
const CUT_SHORT = '00000000000000cc';
const NEEDED = Array.from({ length: 10 }, (_, i) => `assets/f${i}.js`);

/** The phone's caches, by name and then path. */
let kept: Map<string, Map<string, unknown>>;
/** The new worker: it says its build unless it is one from before #1541. */
let installing: { postMessage: (data: { type: string }, ports: MessagePort[]) => void } | null;
let failing = false;

const cacheOf = (files: Map<string, unknown>) => ({
  match: async (path: string) => (files.has(path) ? new Response(JSON.stringify(files.get(path))) : undefined),
  keys: async () => [...files.keys()].map((path) => ({ url: `http://shop${path}` })),
});
const list = (build: string) => ({ build, shell: NEEDED.slice(0, 2), required: NEEDED.slice(2), optional: ['help/picture.webp?v=1'] });
/** The worker begins `build`: it notes it, makes its cache and writes its list there. */
const begin = (build: string) => {
  kept.set(`bms-assets-${build}`, new Map<string, unknown>([['/offline-files.json', list(build)]]));
  kept.get('bms-offline-status')!.set('/__bms-offline-builds', [OLD, build]);
};
/** The first `count` needed files of `build` are on the phone. */
const save = (build: string, count: number) => NEEDED.slice(0, count).forEach((name) => kept.get(`bms-assets-${build}`)!.set(`/${name}`, 'x'));
const newWorker = (build: string | null) => ({
  postMessage: (data: { type: string }, [port]: MessagePort[]) => {
    if (build && data.type === 'BMS_WHICH_BUILD') port!.postMessage(build);
  },
});

const setOnline = (value: boolean) => {
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, value });
  window.dispatchEvent(new Event(value ? 'online' : 'offline'));
};
/** `seconds` pass; the ports of a message channel need real turns of the loop. */
const pass = async (seconds: number) => {
  for (let i = 0; i < seconds; i++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
      await new Promise((r) => setImmediate(r));
      await vi.advanceTimersByTimeAsync(500);
      await new Promise((r) => setImmediate(r));
    });
  }
};
const bar = () => screen.getByRole('progressbar');
const share = () => bar().getAttribute('aria-valuenow');
const said = () => screen.getByRole('status').textContent;

beforeEach(() => {
  forgetTry();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  failing = false;
  kept = new Map([['bms-offline-status', new Map<string, unknown>([['/__bms-offline-active', { build: OLD }]])]]);
  begin(OLD);
  save(OLD, 10);
  installing = newWorker(NEW);
  vi.stubGlobal('caches', {
    has: async (name: string) => {
      if (failing) throw new Error('the storage says no');
      return kept.has(name);
    },
    open: async (name: string) => cacheOf(kept.get(name) ?? kept.set(name, new Map()).get(name)!),
    match: async (path: string, { cacheName }: { cacheName: string }) => cacheOf(kept.get(cacheName) ?? new Map()).match(path),
    keys: async () => [...kept.keys()],
  });
  Object.defineProperty(window.navigator, 'serviceWorker', { configurable: true, value: { getRegistrations: async () => [{ installing, waiting: null }] } });
  setOnline(true);
});

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(window.navigator, 'serviceWorker');
  Reflect.deleteProperty(window.navigator, 'onLine');
});

describe('what is counted', () => {
  it('the needed files that are there, however they came, and nothing else; whole only with the page too', async () => {
    begin(NEW);
    // A copy from the build before, a file a try before had saved and a new one are all files of the new cache.
    save(NEW, 4);
    kept.get(`bms-assets-${NEW}`)!.set('/help/picture.webp?v=1', 'x').set('/assets/not-on-the-list.js', 'x');
    expect(await savedOf(NEW)).toEqual({ build: NEW, saved: 4, needed: 10, whole: false });
    save(NEW, 10);
    expect(await savedOf(NEW)).toEqual({ build: NEW, saved: 10, needed: 10, whole: false });
    kept.get(`bms-assets-${NEW}`)!.set('/index.html', 'x');
    expect(await savedOf(NEW)).toEqual({ build: NEW, saved: 10, needed: 10, whole: true });
  });

  it('never makes a cache that is not there, which the worker in charge would find and not know', async () => {
    expect(await savedOf(NEW)).toBeNull();
    expect([...kept.keys()]).toEqual(['bms-offline-status', `bms-assets-${OLD}`]);
  });

  it('is rounded down and never 100 before everything is there, never goes back, and has no number while it is behind what it said', () => {
    const seen = (build: string, saved: number, whole = false) => ({ build, saved, needed: 1000, whole });
    let now = progressAfter(NOTHING_YET, seen(NEW, 0));
    expect(now.share).toBeNull();
    now = progressAfter(now, seen(NEW, 409));
    expect(now.share).toBe(40);
    now = progressAfter(now, null);
    expect(now.share).toBe(40);
    // An even newer build starts over: no number until it is past the one that was shown.
    now = progressAfter(now, seen(CUT_SHORT, 100));
    expect(now.share).toBeNull();
    now = progressAfter(now, seen(CUT_SHORT, 500));
    expect(now.share).toBe(50);
    now = progressAfter(now, seen(CUT_SHORT, 1000));
    expect(now.share).toBe(99);
    now = progressAfter(now, seen(CUT_SHORT, 1000, true));
    expect(now).toMatchObject({ share: 100, whole: true });
  });
});

describe('the update screen', () => {
  it("has the business's own icon when the phone keeps it, the same one to the end (#1672)", async () => {
    const own = 'data:image/png;base64,AAAA';
    localStorage.setItem('bms.businessIcon', JSON.stringify({ of: 'logo-1', src: own }));
    const { rerender } = render(<UpdatingScreen />);
    const icon = () => screen.getByRole('alertdialog').querySelector('img')?.getAttribute('src');
    expect(icon()).toBe(own);
    localStorage.removeItem('bms.businessIcon');
    rerender(<UpdatingScreen state="failed" />);
    expect(icon()).toBe(own);
    fireEvent.error(screen.getByRole('alertdialog').querySelector('img')!);
    expect(icon()).toBe('/icon.svg');
    cleanup();
    localStorage.setItem('bms.businessIcon', JSON.stringify({ of: 'logo-1', src: 'https://elsewhere.example/x.png' }));
    render(<OpeningCover whole />);
    expect(screen.getByRole('status').querySelector('img')?.getAttribute('src')).toBe('/icon.svg');
    localStorage.removeItem('bms.businessIcon');
  });

  it('the cover before the page loads again blames no internet, and offers Open again after ten seconds (#1747)', async () => {
    render(<OpeningCover whole />);
    await pass(9);
    expect(screen.queryByRole('button')).toBeNull();
    await pass(2);
    expect(screen.getByText('This is taking longer than usual. Keep waiting, or tap Open again.')).toBeTruthy();
    const button = screen.getByRole('button', { name: 'Open again' }) as HTMLButtonElement;
    fireEvent.click(button);
    // Pressed once: it can take some seconds to find out whether the worker lives.
    expect(button.getAttribute('aria-disabled')).toBe('true');
  });

  it('has the icon, the words, a bar without a number until something is known, the real share, and Opening at the end', async () => {
    render(<UpdatingScreen />);
    await pass(2);
    expect(screen.getByRole('alertdialog', { name: 'Updating the app' }).querySelector('img')?.getAttribute('src')).toBe('/icon.svg');
    expect(share()).toBeNull();
    expect(bar().className).toContain('update-bar-unknown');
    expect(document.body.textContent).not.toContain('%');

    begin(NEW);
    save(NEW, 4);
    await pass(2);
    expect(share()).toBe('40');
    expect(screen.getByText('40%')).toBeTruthy();
    expect(bar().querySelector('span')!.style.transform).toBe('translateX(-60%)');

    save(NEW, 10);
    await pass(2);
    expect(share()).toBe('99');
    kept.get(`bms-assets-${NEW}`)!.set('/index.html', 'x');
    await pass(2);
    expect(bar().getAttribute('aria-valuetext')).toBe('Opening the new version');
    expect(document.body.textContent).not.toContain('%');
  });

  it('counts the build that is on its way, not one that an earlier visit left half saved', async () => {
    begin(NEW);
    save(NEW, 3);
    // Noted last, so only the new worker's own word tells them apart.
    begin(CUT_SHORT);
    save(CUT_SHORT, 9);
    render(<UpdatingScreen />);
    await pass(2);
    expect(share()).toBe('30');
  });

  it('a new worker that does not say its build: the last one a worker noted is counted', async () => {
    installing = newWorker(null);
    begin(NEW);
    save(NEW, 6);
    render(<UpdatingScreen />);
    await pass(3);
    expect(share()).toBe('60');
  });

  it('with no new worker on its way it says no number, though old builds are in the cache', async () => {
    installing = null;
    begin(CUT_SHORT);
    save(CUT_SHORT, 9);
    render(<UpdatingScreen />);
    await pass(3);
    expect(share()).toBeNull();
  });

  it('a storage that refuses, or a browser with none of it, leaves the moving bar', async () => {
    failing = true;
    begin(NEW);
    render(<UpdatingScreen />);
    await pass(3);
    expect(share()).toBeNull();
    cleanup();
    Reflect.deleteProperty(window.navigator, 'serviceWorker');
    vi.stubGlobal('caches', undefined);
    render(<UpdatingScreen />);
    await pass(3);
    expect(share()).toBeNull();
    expect(bar().className).toContain('update-bar-unknown');
  });

  it('ten seconds with nothing new saved: slow internet; the next file takes the words away', async () => {
    begin(NEW);
    save(NEW, 3);
    render(<UpdatingScreen />);
    await pass(8);
    expect(screen.queryAllByText(/taking a while/)).toHaveLength(0);
    await pass(5);
    expect(said()).toBe('This part is taking a while. Keep the app open, it goes on from here.');
    expect(share()).toBe('30');
    save(NEW, 5);
    await pass(2);
    expect(screen.queryAllByText(/taking a while/)).toHaveLength(0);
    expect(share()).toBe('50');
  });

  it('says that the internet is gone, and goes on when it is back', async () => {
    begin(NEW);
    save(NEW, 3);
    render(<UpdatingScreen />);
    await pass(2);
    act(() => setOnline(false));
    expect(said()).toBe('No internet. The update goes on when the internet is back.');
    expect(share()).toBe('30');
    act(() => setOnline(true));
    expect(screen.queryAllByText(/No internet/)).toHaveLength(0);
  });

  it('could not finish: plain words and one button, which has the focus', () => {
    const again = vi.fn();
    render(<UpdatingScreen state="failed" onTry={again} />);
    expect(screen.getByRole('alertdialog', { name: 'The app could not finish updating' })).toBeTruthy();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    const button = screen.getByRole('button', { name: 'Try again' });
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    expect(again).toHaveBeenCalledTimes(1);
  });

  it('a try again starts from what is saved, not from nothing', async () => {
    begin(NEW);
    save(NEW, 7);
    const view = render(<UpdatingScreen state="failed" />);
    view.rerender(<UpdatingScreen state="getting" />);
    await pass(1);
    expect(share()).toBe('70');
  });

  it('a screen reader hears that the update began: in a line that was there, empty, before the words came', async () => {
    render(<UpdatingScreen />);
    const line = screen.getByRole('status');
    expect(line.textContent).toBe('');
    await pass(1);
    expect(line.textContent).toBe('Updating the app');
  });

  it.each([
    ['QuotaExceededError', null, 'The phone is full. Delete some photos or apps, then try again. What is already saved stays on the phone.'],
    ['SecurityError', null, 'What is already saved stays on the phone. Try again.'],
    ['', null, 'What is already saved stays on the phone. Try again.'],
    ['QuotaExceededError', 'a worker still saving', 'What is already saved stays on the phone. Try again.'],
  ])('failed, and the storage answers a try with "%s" (%s): the words that help', async (refusal, saving, words) => {
    installing = saving ? newWorker(NEW) : null;
    const put = vi.fn(async () => {
      if (refusal) throw new DOMException('no', refusal);
    });
    const gone = vi.fn(async () => true);
    vi.stubGlobal('caches', { open: async () => ({ put }), delete: gone });
    render(<UpdatingScreen state="failed" />);
    await pass(1);
    expect(said()).toBe(words);
    expect(put).toHaveBeenCalledTimes(saving ? 0 : 1);
    expect(gone.mock.calls).toEqual(saving ? [] : [['bms-room-probe']]);
  });

  const CHECK = 'What is already saved stays on the phone. Try again.';
  const CLOSE_BROWSER = 'Close the browser fully, then open it again to finish the update.';
  const button = () => screen.queryByRole('button', { name: 'Try again' });
  /** The screen as its callers draw it, at its button with four files saved, and Try again pressed: the load begins once more. */
  const triedAgain = async () => {
    begin(NEW);
    save(NEW, 4);
    const onTry = vi.fn(() => view.rerender(<UpdatingScreen state="getting" onTry={onTry} />));
    const view = render(<UpdatingScreen state="failed" onTry={onTry} />);
    await pass(1);
    expect(said()).toBe(CHECK);
    fireEvent.click(button()!);
    expect(onTry).toHaveBeenCalledTimes(1);
    return { onTry, fails: () => view.rerender(<UpdatingScreen state="failed" onTry={onTry} />) };
  };

  it.each([
    ['the installed app', true, 'Close the app fully, then open it again to finish the update.'],
    ['a browser tab', false, CLOSE_BROWSER],
  ])('a minute after Try again with nothing saved (%s): it says to close it fully, and Try again is there (#1717)', async (_where, installed, words) => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: installed && query === '(display-mode: standalone)' }));
    const { onTry, fails } = await triedAgain();
    await pass(58);
    expect(button()).toBeNull();
    expect(said()).toBe('This part is taking a while. Keep the app open, it goes on from here.');
    await pass(5);
    expect(said()).toBe(words);
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(document.activeElement).toBe(button());
    // The load that is still running fails at last: the same words.
    fails();
    await pass(1);
    expect(said()).toBe(words);
    fireEvent.click(button()!);
    expect(onTry).toHaveBeenCalledTimes(2);
    expect(button()).toBeNull();
  });

  it('the first try never says it, however long nothing is saved: its button comes when the load gives up', async () => {
    begin(NEW);
    save(NEW, 4);
    render(<UpdatingScreen />);
    await pass(100);
    expect(said()).toContain('taking a while');
    expect(button()).toBeNull();
  });

  it('the screen closes for words about unsaved work and a new one opens at the next tap: Try again is remembered (review of #1729)', async () => {
    await triedAgain();
    cleanup();
    render(<UpdatingScreen />);
    await pass(63);
    expect(said()).toBe(CLOSE_BROWSER);
    expect(button()).toBeTruthy();
  });

  it('the load failed and the internet is gone: to check the internet, never to close the app', async () => {
    const { fails } = await triedAgain();
    act(() => setOnline(false));
    fails();
    await pass(70);
    expect(said()).toBe(CHECK);
    act(() => setOnline(true));
    await pass(1);
    expect(said()).toBe(CLOSE_BROWSER);
  });

  it('a save that begins while the screen still looks for the new worker: not to close the app', async () => {
    const { markSent } = await import('../api/sent-keys');
    await triedAgain();
    await pass(58);
    const regs = await navigator.serviceWorker.getRegistrations();
    const looked = vi.spyOn(navigator.serviceWorker, 'getRegistrations').mockImplementation(async () => {
      await markSent('key-late', async () => ({ response: new Response('', { status: 503 }) }));
      return regs;
    });
    await pass(10);
    expect(looked).toHaveBeenCalled();
    expect(document.body.textContent).not.toContain('Close the browser');
    await markSent('key-late', async () => ({ response: new Response('', { status: 200 }) }));
  });

  it('a file 50 seconds after Try again: the minute begins again', async () => {
    await triedAgain();
    await pass(50);
    save(NEW, 5);
    await pass(55);
    expect(button()).toBeNull();
    expect(share()).toBe('50');
    await pass(10);
    expect(said()).toBe(CLOSE_BROWSER);
  });

  it('a file while the words stand: they go, the bar goes on, and they come only after another silent minute', async () => {
    const { fails } = await triedAgain();
    await pass(63);
    expect(said()).toBe(CLOSE_BROWSER);
    save(NEW, 6);
    await pass(2);
    expect(button()).toBeNull();
    expect(share()).toBe('60');
    expect(document.body.textContent).not.toContain('Close the browser');
    fails();
    await pass(1);
    expect(said()).toBe(CHECK);
  });

  it('Try again under those words, with the load still running: the bar for another minute, no second load, and the same words should it fail', async () => {
    const { onTry, fails } = await triedAgain();
    await pass(63);
    fireEvent.click(button()!);
    await pass(5);
    expect(button()).toBeNull();
    expect(onTry).toHaveBeenCalledTimes(1);
    fails();
    await pass(1);
    expect(said()).toBe(CLOSE_BROWSER);
  });

  it('files that arrive once the load has given up take the words away too, and another silent minute brings them back', async () => {
    const { fails } = await triedAgain();
    await pass(63);
    fails();
    await pass(1);
    expect(said()).toBe(CLOSE_BROWSER);
    save(NEW, 7);
    await pass(2);
    expect(said()).toBe(CHECK);
    expect(button()).toBeTruthy();
    await pass(62);
    expect(said()).toBe(CLOSE_BROWSER);
  });

  it('the new worker goes while the words stand: so do they', async () => {
    const { fails } = await triedAgain();
    await pass(63);
    expect(said()).toBe(CLOSE_BROWSER);
    installing = null;
    await pass(2);
    expect(document.body.textContent).not.toContain('Close the browser');
    expect(button()).toBeNull();
    fails();
    await pass(1);
    expect(said()).toBe(CHECK);
  });

  it.each([
    ['the installed app', true, 'Something you typed is not saved. It will be lost if you close the app.', 'Close the app fully, then open it again to finish the update.'],
    ['a browser tab', false, 'Something you typed is not saved. It will be lost if you close the browser.', CLOSE_BROWSER],
  ])('a draft in progress, which a page load keeps and a full close does not (%s): that is said first', async (_where, installed, lost, close) => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: installed && query === '(display-mode: standalone)' }));
    const { loadDraft, saveDraft } = await import('../areas/staff/retail/idempotency');
    saveDraft(sessionStorage, 'sale:1', { key: 'k', draft: { items: 10 } });
    sessionStorage.setItem('retail-draft-busy:sale:1', '1');
    await triedAgain();
    await pass(63);
    expect([...document.querySelectorAll('.update-note')].map((p) => p.textContent)).toEqual([lost, close]);
    expect(said()).toBe(`${lost} ${close}`);
    expect(document.activeElement).toBe(button());
    // Saying it takes nothing away.
    expect(loadDraft(sessionStorage, 'sale:1', null).draft).toEqual({ items: 10 });
    sessionStorage.removeItem('retail-draft-busy:sale:1');
    await pass(1);
    expect(said()).toBe(close);
  });

  it('a save with no answer yet: never to close the app, which would forget its key; once it is answered, the words come', async () => {
    const { markSent } = await import('../api/sent-keys');
    await markSent('key-1', async () => ({ response: new Response('', { status: 503 }) }));
    sessionStorage.setItem('retail-draft-busy:payment:1', '1');
    const { fails } = await triedAgain();
    await pass(70);
    expect(said()).toBe('This part is taking a while. Keep the app open, it goes on from here.');
    expect(button()).toBeNull();
    fails();
    await pass(2);
    expect(said()).toBe(CHECK);
    expect(button()).toBeTruthy();
    // The same payment sent again is answered.
    await markSent('key-1', async () => ({ response: new Response('', { status: 200 }) }));
    sessionStorage.removeItem('retail-draft-busy:payment:1');
    await pass(2);
    expect(said()).toBe(CLOSE_BROWSER);
  });

  it.each([true, false])('a save with no answer in another tab (open: %s): never to close the app while that tab is open (#1734)', async (open) => {
    localStorage.setItem('bms-tab-work:person-a|other', JSON.stringify({ items: [], open: true }));
    Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: vi.fn(), query: async () => ({ held: open ? [{ name: 'bms-tab:other' }] : [] }) } });
    const { fails } = await triedAgain();
    await pass(70);
    fails();
    await pass(2);
    expect(said()).toBe(open ? CHECK : CLOSE_BROWSER);
    localStorage.clear();
    Reflect.deleteProperty(navigator, 'locks');
  });

  it('no internet after Try again: that is said, and not to close the app', async () => {
    await triedAgain();
    act(() => setOnline(false));
    await pass(70);
    expect(said()).toContain('No internet');
    expect(button()).toBeNull();
  });

  it('no new worker left, its install failed: closing would change nothing, so it is not said', async () => {
    const { fails } = await triedAgain();
    installing = null;
    await pass(70);
    expect(button()).toBeNull();
    fails();
    await pass(1);
    expect(said()).toBe(CHECK);
  });

  it('closes a sheet the browser would draw over it, so the button can be tapped', () => {
    const sheet = document.createElement('dialog');
    sheet.setAttribute('open', '');
    sheet.close = vi.fn();
    document.body.append(sheet);
    render(<UpdatingScreen state="failed" />);
    expect(sheet.close).toHaveBeenCalledTimes(1);
    sheet.remove();
  });

  it('Try again gets the focus over an open Sheet, which would take it back, and the field left behind still hears it (review of #1594)', async () => {
    const left = vi.fn();
    const view = (state: 'getting' | 'failed') => (
      <>
        <Sheet open onClose={() => undefined} title="A form">
          <input aria-label="Name" onBlur={left} />
        </Sheet>
        <UpdatingScreen state={state} />
      </>
    );
    const shown = render(view('getting'));
    await pass(1);
    const field = document.querySelector<HTMLInputElement>('input[aria-label="Name"]')!;
    act(() => field.focus());
    expect(document.activeElement).toBe(field);
    shown.rerender(view('failed'));
    await pass(1);
    expect(document.activeElement?.textContent).toBe('Try again');
    expect(left).toHaveBeenCalledTimes(1);
    // The sheet keeps the focus from everything else, as before.
    const outside = document.body.appendChild(document.createElement('button'));
    act(() => field.focus());
    act(() => outside.focus());
    expect(document.activeElement).toBe(field);
    outside.remove();
  });

  it('an even newer version that begins once everything was saved: no longer Opening, no number, and its files count as going on', async () => {
    begin(NEW);
    save(NEW, 10);
    kept.get(`bms-assets-${NEW}`)!.set('/index.html', 'x');
    render(<UpdatingScreen />);
    await pass(2);
    expect(bar().getAttribute('aria-valuetext')).toBe('Opening the new version');
    installing = newWorker(CUT_SHORT);
    begin(CUT_SHORT);
    save(CUT_SHORT, 2);
    await pass(2);
    expect(share()).toBeNull();
    expect(bar().getAttribute('aria-valuetext')).toBeNull();
    const before = savedSoFar();
    save(CUT_SHORT, 5);
    await pass(2);
    expect(savedSoFar()).toBe(before + 1);
  });

  it('a screen reader hears each quarter and not every percent', async () => {
    begin(NEW);
    render(<UpdatingScreen />);
    const heard: string[] = [];
    for (let files = 1; files <= 9; files++) {
      save(NEW, files);
      await pass(2);
      const now = said() ?? '';
      if (now !== heard[heard.length - 1]) heard.push(now);
    }
    expect(heard).toEqual(['Updating the app', '25% saved', '50% saved', '75% saved']);
  });

  it('only more files of the same build count as going on, so what an earlier try had saved does not', async () => {
    begin(NEW);
    save(NEW, 5);
    const before = savedSoFar();
    render(<UpdatingScreen />);
    await pass(3);
    expect(savedSoFar()).toBe(before);
    save(NEW, 6);
    await pass(2);
    expect(savedSoFar()).toBe(before + 1);
  });
});
