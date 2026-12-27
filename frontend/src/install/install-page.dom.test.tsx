// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../api/client';

// The install page of signed-in staff on a phone (issue #1520): when it asks, when it must not, and what each browser is told. The
// page is drawn as the staff layout draws it, through InstallPrompt; the address, the tour and the shop's first step are given.

const at = vi.hoisted(() => ({ offline: false, path: '/staff/retail', running: false, step: null as string | null, pending: false, tour: undefined as unknown, outbox: [] as unknown[] }));
vi.mock('@tanstack/react-router', async (load) => ({
  ...(await load<object>()),
  useRouterState: ({ select }: { select: (s: unknown) => unknown }) => select({ location: { pathname: at.path } }),
}));
vi.mock('../offline/connectivity', async (load) => ({ ...(await load<object>()), appKnownOffline: () => at.offline }));
vi.mock('../tour/host', () => ({ useTour: () => ({ running: at.running }) }));
vi.mock('../tour/model', async (load) => ({ ...(await load<object>()), autoTourFor: () => at.tour, stepsFor: () => [{}] }));
vi.mock('../areas/staff/retail/first-items', () => ({ useFirstStep: () => ({ step: at.step, pending: at.pending }) }));
vi.mock('../offline/store', async (load) => ({ ...(await load<object>()), deviceStore: () => ({ outbox: () => Promise.resolve(at.outbox) }) }));

const REAL_AGENT = navigator.userAgent;
const IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const SAFARI = `${IOS} Version/26.0 Mobile/15E148 Safari/604.1`;
const ANDROID = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36';
const LAPTOP = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';
const me = { user_id: 'u1', permissions: [], roles: [], modules: ['retail'] } as unknown as Me;

async function open(userAgent: string, { standalone = false, person = me as Me | null } = {}) {
  vi.resetModules();
  vi.stubGlobal('matchMedia', () => ({ matches: standalone, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  Object.defineProperty(navigator, 'userAgent', { value: userAgent, configurable: true });
  const { InstallPrompt } = await import('./InstallPrompt');
  const { StaffContext } = await import('../areas/staff/context');
  const work = await import('../app/unsaved-work');
  await import('./InstallPage');
  const ui = () => <StaffContext.Provider value={person && { me: person, branch: null }}><InstallPrompt /></StaffContext.Provider>;
  const view = render(ui());
  await act(() => new Promise((done) => setTimeout(done, 30)));
  return { again: async () => { view.rerender(ui()); await act(() => new Promise((done) => setTimeout(done, 30))); }, work };
}

function firePrompt(outcome: 'accepted' | 'dismissed' = 'accepted') {
  const prompt = vi.fn(() => Promise.resolve());
  act(() => {
    window.dispatchEvent(Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt, userChoice: Promise.resolve({ outcome }) }));
  });
  return prompt;
}

const page = () => screen.queryByRole('dialog');
const shown = () => { const p = page(); if (!p) throw new Error('the install page is not shown'); return p; };

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  Object.assign(at, { offline: false, path: '/staff/retail', running: false, step: null, pending: false, tour: undefined, outbox: [] });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  Object.defineProperty(navigator, 'userAgent', { value: REAL_AGENT, configurable: true });
});

describe('when the install page asks', () => {
  it('as Home opens, once a day: not at the next opening, and again the next day', async () => {
    await open(SAFARI);
    expect(shown().textContent).toContain('Install BMS on this phone');
    fireEvent.click(screen.getByRole('button', { name: 'Carry on in the browser' }));
    expect(page()).toBeNull();
    cleanup();
    await open(SAFARI);
    expect(page()).toBeNull();
    cleanup();
    localStorage.setItem('bms.install.askedOn', '2020-01-01');
    await open(SAFARI);
    expect(page()).not.toBeNull();
  });

  it("counts the day on the business's calendar, not the phone's", async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { askedToday, rememberAsked } = await import('./asking');
    vi.setSystemTime(new Date('2026-10-28T20:59:00Z'));
    expect(rememberAsked()).toBe(true);
    expect(askedToday()).toBe(true);
    // Midnight in Kampala, still the 28th in UTC.
    vi.setSystemTime(new Date('2026-10-28T21:01:00Z'));
    expect(askedToday()).toBe(false);
  });

  it.each(['/staff/retail/sale', '/staff/lending/loans/123', '/staff/setup', '/staff/retail/catalogue'])('never on %s', async (path) => {
    at.path = path;
    await open(SAFARI);
    expect(page()).toBeNull();
    expect(localStorage.getItem('bms.install.askedOn')).toBeNull();
  });

  it('when Home is opened later from another screen', async () => {
    at.path = '/staff/retail/sale';
    const { again } = await open(SAFARI);
    at.path = '/staff';
    await again();
    expect(page()).not.toBeNull();
  });

  it('never in the installed app, on a laptop, or to a person with no staff session', async () => {
    await open(SAFARI, { standalone: true });
    expect(page()).toBeNull();
    cleanup();
    await open(LAPTOP);
    firePrompt();
    expect(page()).toBeNull();
    // A laptop keeps the small card.
    expect(screen.getByRole('complementary', { name: 'Install the app' })).toBeTruthy();
    cleanup();
    await open(SAFARI, { person: null });
    expect(page()).toBeNull();
  });

  it('replaces the small card on a phone', async () => {
    at.path = '/staff/retail/sale';
    await open(ANDROID);
    firePrompt();
    expect(screen.queryByRole('complementary')).toBeNull();
  });

  it('never while something is unsent, a sale is half made, or the shop has its first steps to do', async () => {
    at.outbox = [{ id: 's1', state: 'queued', createdAt: '2026-01-01T00:00:00Z', occurredAt: '2026-01-01T00:00:00Z' }];
    await open(SAFARI);
    expect(page()).toBeNull();
    cleanup();
    at.outbox = [];
    sessionStorage.setItem('retail-draft-busy:sale', '1');
    await open(SAFARI);
    expect(page()).toBeNull();
    cleanup();
    sessionStorage.clear();
    at.step = 'item';
    await open(SAFARI);
    expect(page()).toBeNull();
    // Nothing was asked, so the day is still free.
    expect(localStorage.getItem('bms.install.askedOn')).toBeNull();
  });

  it('never over an open sheet or dialog; the side menu of the phone, kept in the page while closed, is none', async () => {
    const menu = document.body.appendChild(document.createElement('div'));
    menu.innerHTML = '<div role="dialog">Menu</div>';
    await open(SAFARI);
    expect(screen.queryByTestId('install-page')).toBeNull();
    cleanup();
    menu.hidden = true;
    await open(SAFARI);
    expect(screen.queryByTestId('install-page')).not.toBeNull();
    menu.remove();
  });

  it('never while offline, and the day is not used up: the next opening with the internet asks', async () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await open(SAFARI);
    expect(page()).toBeNull();
    cleanup();
    online.mockRestore();
    at.offline = true;
    await open(SAFARI);
    expect(page()).toBeNull();
    expect(localStorage.getItem('bms.install.askedOn')).toBeNull();
    cleanup();
    at.offline = false;
    await open(SAFARI);
    expect(page()).not.toBeNull();
  });

  // The real updater and its cover (issue #1519): a phone that slept through the reload, and Home opened as the cover stands.
  it('never under the cover of a new version, and the day is kept: it asks once the cover has gone', async () => {
    const { again } = await open(LAPTOP);
    const { AutoUpdateLayer, updater } = await import('../app/auto-update');
    const view = render(<AutoUpdateLayer />);
    const ticks = vi.spyOn(globalThis, 'setInterval');
    act(() => updater.workerChanged());
    expect(document.querySelector('.update-cover-on')).not.toBeNull();
    Object.defineProperty(navigator, 'userAgent', { value: SAFARI, configurable: true });
    await again();
    expect(page()).toBeNull();
    expect(localStorage.getItem('bms.install.askedOn')).toBeNull();
    expect(document.querySelector('.update-cover-on')).not.toBeNull();
    // The new page starts under the same cover, marked on the root.
    view.unmount();
    document.documentElement.setAttribute('data-updating', '');
    await act(() => new Promise((done) => setTimeout(done, 700)));
    expect(page()).toBeNull();
    document.documentElement.removeAttribute('data-updating');
    await act(() => new Promise((done) => setTimeout(done, 700)));
    expect(shown().textContent).toContain('Install BMS on this phone');
    // The cover's own clock ends with this test: on a slow machine it ticked on after the page of the test file was gone.
    ticks.mock.results.forEach((tick) => clearInterval(tick.value as ReturnType<typeof setInterval>));
    ticks.mockRestore();
  });

  it('not on the day Not now was tapped on the card of the sign-in page; the next day it asks', async () => {
    localStorage.setItem('bms.install.dismissed', String(Date.now()));
    await open(SAFARI);
    expect(page()).toBeNull();
    cleanup();
    localStorage.setItem('bms.install.dismissed', String(Date.now() - 25 * 3_600_000));
    await open(SAFARI);
    expect(page()).not.toBeNull();
  });

  it('gives way when Home does (the set-up checklist), and asks at the next Home', async () => {
    const { again } = await open(SAFARI);
    expect(page()).not.toBeNull();
    at.path = '/staff/setup';
    await again();
    expect(page()).toBeNull();
    at.path = '/staff/retail';
    await again();
    expect(page()).not.toBeNull();
  });

  it('never once the person has started to use Home', async () => {
    at.pending = true;
    const { again } = await open(SAFARI);
    fireEvent.pointerDown(document.body);
    at.pending = false;
    await again();
    expect(page()).toBeNull();
  });

  it('never over a tour, nor before the one about to start by itself; Home asks after it', async () => {
    at.tour = { id: 'welcome' };
    const { again } = await open(SAFARI);
    expect(page()).toBeNull();
    at.running = true;
    await again();
    expect(page()).toBeNull();
    at.running = false;
    await again();
    expect(page()).not.toBeNull();
  });

  it('is not shown where the day cannot be remembered, or it would ask at every opening', async () => {
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    await open(SAFARI);
    expect(page()).toBeNull();
    set.mockRestore();
  });

  it('holds back the app\'s own update while it is read', async () => {
    const { work } = await open(SAFARI);
    expect(work.hasUnsavedWork()).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Carry on in the browser' }));
    expect(work.hasUnsavedWork()).toBe(false);
  });
});

describe('what each browser is told', () => {
  it('Safari and Chrome on an iPhone get their own steps, with the one more sign-in', async () => {
    await open(SAFARI);
    const safari = shown().textContent ?? '';
    for (const words of ['tap ⋯ beside it', 'Add to Home Screen', 'Open as Web App', 'sign in there once more']) expect(safari).toContain(words);
    cleanup();
    localStorage.clear();
    await open(`${IOS} CriOS/143.0.0.0 Mobile/15E148 Safari/604.1`);
    const chrome = shown().textContent ?? '';
    expect(chrome).toContain('at the right end of the address bar');
    expect(chrome).not.toContain('⋯');
    expect(chrome).not.toContain('Edit Actions');
  });

  it('an Android phone with a prompt installs in one tap, then is told to open the icon, today and later', async () => {
    await open(ANDROID);
    const prompt = firePrompt();
    fireEvent.click(screen.getByRole('button', { name: 'Install the app' }));
    await vi.waitFor(() => expect(shown().textContent).toContain('BMS is being installed'));
    expect(prompt).toHaveBeenCalledTimes(1);
    act(() => { window.dispatchEvent(new Event('appinstalled')); });
    expect(shown().textContent).toContain('BMS was installed on this phone');
    cleanup();

    localStorage.setItem('bms.install.askedOn', '2020-01-01');
    await open(ANDROID);
    expect(shown().textContent).toContain('Open BMS from its icon');
    expect(screen.queryByTestId('android-install-steps')).toBeNull();
    // The icon was removed: the steps come back.
    fireEvent.click(screen.getByRole('button', { name: 'I cannot find the icon' }));
    expect(screen.getByTestId('android-install-steps')).toBeTruthy();
  });

  it('an accepted install is remembered at once, and Open BMS from its icon comes once a week, not every day', async () => {
    await open(ANDROID);
    firePrompt();
    fireEvent.click(screen.getByRole('button', { name: 'Install the app' }));
    // The tab is closed before the browser says that the install is done.
    await vi.waitFor(() => expect(shown().textContent).toContain('BMS is being installed'));
    cleanup();
    const { businessToday, daysBefore } = await import('../api/retail');
    localStorage.setItem('bms.install.askedOn', daysBefore(businessToday(), 6));
    await open(ANDROID);
    expect(page()).toBeNull();
    cleanup();
    localStorage.setItem('bms.install.askedOn', daysBefore(businessToday(), 7));
    await open(ANDROID);
    expect(shown().textContent).toContain('BMS was installed on this phone');
  });

  it('the icon is not found: Notifications and app offers the install again and claims nothing', async () => {
    await open(ANDROID);
    act(() => { window.dispatchEvent(new Event('appinstalled')); });
    fireEvent.click(screen.getByRole('button', { name: 'I cannot find the icon' }));
    cleanup();
    const { InstallPanel } = await import('./InstallPrompt');
    render(<InstallPanel />);
    expect(document.body.textContent).toContain('Not installed');
    expect(screen.getByTestId('android-install-steps')).toBeTruthy();
  });

  it('Samsung Internet keeps its own install after a refusal; a browser that offers none is sent to Chrome, on both pages', async () => {
    const samsung = ANDROID.replace('Chrome/143.0.0.0', 'SamsungBrowser/28.0 Chrome/130.0.0.0');
    await open(samsung);
    expect(shown().textContent).toContain('open this address in Chrome');
    firePrompt('dismissed');
    fireEvent.click(screen.getByRole('button', { name: 'Install the app' }));
    await vi.waitFor(() => expect(shown().textContent).toContain('BMS was not installed.'));
    expect(shown().textContent).toContain("Open your browser's menu and choose Install app");
    expect(shown().textContent).not.toContain('Chrome');
    cleanup();
    localStorage.clear();
    await open(samsung);
    cleanup();
    const { InstallPanel } = await import('./InstallPrompt');
    render(<InstallPanel />);
    expect(document.body.textContent).toContain('open this address in Chrome');
  });

  it('promises selling with no internet only to a person who may sell', async () => {
    const seller = { ...me, permissions: ['retail.sale.create'] } as unknown as Me;
    await open(SAFARI, { person: seller });
    expect(shown().textContent).toContain('It opens from its own icon, updates by itself, and you can go on selling when the internet is off.');
    cleanup();
    localStorage.clear();
    for (const person of [me, { ...seller, modules: ['lending'] } as unknown as Me]) {
      await open(SAFARI, { person });
      expect(shown().textContent).toContain('It opens from its own icon and updates by itself.');
      cleanup();
      localStorage.clear();
    }
  });

  it('claims no install it cannot know of, and says so when the prompt was refused', async () => {
    await open(ANDROID);
    expect(shown().textContent).toContain('Do you have the BMS icon already?');
    firePrompt('dismissed');
    fireEvent.click(screen.getByRole('button', { name: 'Install the app' }));
    await vi.waitFor(() => expect(shown().textContent).toContain('BMS was not installed.'));
    expect(screen.getByTestId('android-install-steps')).toBeTruthy();
  });

  it('a page inside another app is sent to Safari with the link copied, or told to type it', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await open(`${IOS} Mobile/15E148 Instagram 390.0.0.0`);
    expect(shown().textContent).toContain('open this address in Safari');
    fireEvent.click(screen.getByRole('button', { name: 'Copy the link' }));
    await vi.waitFor(() => expect(shown().textContent).toContain('Copied. Open Safari and paste it'));
    expect(writeText).toHaveBeenCalledWith(window.location.origin);
    writeText.mockImplementation(() => Promise.reject(new Error('no')));
    fireEvent.click(screen.getByRole('button', { name: 'Copy the link' }));
    await vi.waitFor(() => expect(shown().textContent).toContain('type the address above'));
  });

  it('says that an unfinished form stays behind on an iPhone, and nothing of it on Android, whose app shares it', async () => {
    const form = JSON.stringify({ at: Date.now(), draft: { name: 'x' } });
    localStorage.setItem(`bms-kept-form:${window.location.host}|u1:member`, form);
    await open(SAFARI);
    expect(screen.getByTestId('kept-here').textContent).toContain('Finish it here.');
    cleanup();
    localStorage.clear();
    localStorage.setItem(`bms-kept-form:${window.location.host}|u1:member`, form);
    await open(ANDROID);
    expect(shown()).toBeTruthy();
    expect(screen.queryByTestId('kept-here')).toBeNull();
  });
});
