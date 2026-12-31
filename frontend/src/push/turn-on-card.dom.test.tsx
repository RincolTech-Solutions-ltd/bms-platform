// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PushApi } from '../api/push';
import type { PushEnv, PushState } from './push';

// The turn-on card (issue #412): shown the first time someone opens the installed app or right after accepting the install, while
// the device can have notifications and has none; Turn on is the tap that lets the browser ask; Not now asks again after three days,
// at most three times; turning on or a refusal ends the asking; and it never asks the browser anything without a tap. The
// Notifications and app page is unchanged and shows no card. The browser and the server are fakes.

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
  createLazyRoute: () => () => ({}),
}));

const DAY = 24 * 3600 * 1000;

async function load({ standalone = true } = {}) {
  vi.resetModules();
  const media = { matches: standalone, addEventListener: vi.fn(), removeEventListener: vi.fn() };
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => media),
  );
  const install = await import('../install/install');
  const card = await import('./TurnOnCard');
  const push = await import('./push');
  return { install, card, push };
}

function fakePush(state: PushState, after: PushState = 'on') {
  return {
    state: vi.fn(() => Promise.resolve(state)),
    enable: vi.fn(() => Promise.resolve(after)),
    allowed: vi.fn(() => state === 'on' || state === 'stopped'),
  };
}

const title = () => screen.queryByRole('heading', { name: 'Get told when something needs you?' });

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the turn-on card', () => {
  it('shows in the installed app when this device can have notifications and has none, and asks nothing until the tap', async () => {
    const { card } = await load();
    const push = fakePush('off');
    render(<card.TurnOnCard push={push} />);
    expect(await screen.findByRole('heading', { name: 'Get told when something needs you?' })).toBeTruthy();
    expect(push.enable).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));
    await screen.findByText(/Notifications are on/);
    expect(push.enable).toHaveBeenCalledTimes(1);
  });

  it('does not show in a browser tab until the install is accepted, then shows', async () => {
    const { card, install } = await load({ standalone: false });
    const push = fakePush('off');
    render(<card.TurnOnCard push={push} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(title()).toBeNull();
    expect(push.state).not.toHaveBeenCalled();
    const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
      prompt: vi.fn(() => Promise.resolve()),
      userChoice: Promise.resolve({ outcome: 'accepted' as const }),
    });
    act(() => {
      window.dispatchEvent(event);
    });
    await act(async () => {
      await install.requestInstall();
    });
    expect(await screen.findByRole('heading', { name: 'Get told when something needs you?' })).toBeTruthy();
  });

  it('shows nothing when notifications are already on, blocked, impossible here or not offered by the server', async () => {
    for (const state of ['on', 'blocked', 'unsupported', 'not_offered'] as PushState[]) {
      const { card } = await load();
      const push = fakePush(state);
      render(<card.TurnOnCard push={push} />);
      await waitFor(() => expect(push.state).toHaveBeenCalled());
      await act(async () => {
        await Promise.resolve();
      });
      expect(title()).toBeNull();
      cleanup();
    }
  });

  it('Not now hides it, asks again after three days, and stops after three times', async () => {
    const { card } = await load();
    let clock = Date.UTC(2026, 9, 21, 9);
    const now = () => clock;
    const show = async () => {
      cleanup();
      render(<card.TurnOnCard push={fakePush('off')} now={now} />);
      await act(async () => {
        await Promise.resolve();
      });
    };
    for (let ask = 1; ask <= 3; ask++) {
      await show();
      expect(await screen.findByRole('heading', { name: 'Get told when something needs you?' })).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
      expect(title()).toBeNull();
      // The next day it stays away.
      clock += DAY;
      await show();
      expect(title()).toBeNull();
      clock += 2 * DAY;
    }
    // Three times was the most: it never asks again on this device.
    clock += 30 * DAY;
    await show();
    expect(title()).toBeNull();
  });

  it('never asks again once turned on, or once the browser said no', async () => {
    for (const answer of ['on', 'blocked'] as PushState[]) {
      localStorage.clear();
      const { card } = await load();
      render(<card.TurnOnCard push={fakePush('off', answer)} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Turn on' }));
      await screen.findByRole('status');
      cleanup();
      const again = fakePush('off');
      render(<card.TurnOnCard push={again} now={() => Date.now() + 60 * DAY} />);
      await act(async () => {
        await Promise.resolve();
      });
      expect(title()).toBeNull();
      cleanup();
    }
  });

  it('with the real push module, the browser is asked for permission only inside the tap', async () => {
    const { card, push } = await load();
    const subscription = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/test-1',
      options: { applicationServerKey: null },
      toJSON: () => ({ endpoint: 'https://fcm.googleapis.com/fcm/send/test-1', keys: { p256dh: 'p', auth: 'a' } }),
      unsubscribe: vi.fn(() => Promise.resolve(true)),
    };
    let permission: NotificationPermission = 'default';
    const requestPermission = vi.fn(() => {
      permission = 'granted';
      return Promise.resolve<NotificationPermission>('granted');
    });
    let current: typeof subscription | null = null;
    const env: PushEnv = {
      supported: () => true,
      permission: () => permission,
      requestPermission,
      registration: () =>
        Promise.resolve({
          pushManager: {
            getSubscription: () => Promise.resolve(current),
            subscribe: () => {
              current = subscription;
              return Promise.resolve(subscription);
            },
          },
        }),
    };
    const api: PushApi = {
      config: vi.fn(() => Promise.resolve({ enabled: true, publicKey: 'BAAA' })),
      list: vi.fn(() => Promise.resolve([])),
      subscribe: vi.fn(() => Promise.resolve({ id: 'd1' })),
      unsubscribe: vi.fn(() => Promise.resolve()),
      remove: vi.fn(() => Promise.resolve()),
    };
    render(<card.TurnOnCard push={push.createPush(env, api)} />);
    expect(await screen.findByRole('heading', { name: 'Get told when something needs you?' })).toBeTruthy();
    expect(requestPermission).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));
    // Asked at once, in the tap, before the server is consulted again.
    expect(requestPermission).toHaveBeenCalledTimes(1);
    await screen.findByText(/Notifications are on/);
    expect(api.subscribe).toHaveBeenCalledTimes(1);
  });
});

describe('a device where notifications were stopped (issue #1792)', () => {
  const told = () => screen.queryByRole('heading', { name: 'Notifications stopped on this device' });
  const quiet = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));

  it('says so after the card had turned notifications on there, or was refused three times, and one tap turns them on', async () => {
    for (const answered of [{ notNow: 0, at: 0, done: true }, { notNow: 3, at: Date.now(), done: false }]) {
      localStorage.setItem('bms.push.ask', JSON.stringify(answered));
      const { card } = await load();
      const push = fakePush('stopped');
      render(<card.TurnOnCard push={push} page="/staff" />);
      await waitFor(() => expect(told()).toBeTruthy());
      expect(screen.getByText(/signed out everywhere, or your password was changed/)).toBeTruthy();
      expect(title()).toBeNull();
      expect(push.enable).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));
      expect(await screen.findByText('Notifications are on.')).toBeTruthy();
      cleanup();
    }
  });

  it('says so in a browser tab too, and a tab that never allowed notifications asks the server nothing', async () => {
    const { card } = await load({ standalone: false });
    render(<card.TurnOnCard push={fakePush('stopped')} page="/staff" />);
    await waitFor(() => expect(told()).toBeTruthy());
    cleanup();
    const never = fakePush('off');
    render(<card.TurnOnCard push={never} page="/staff" />);
    await quiet();
    expect(never.state).not.toHaveBeenCalled();
  });

  it('comes back three days after every Not now, for as long as they are stopped, and never uses up the offer', async () => {
    const { card } = await load();
    let clock = Date.UTC(2026, 11, 31, 9);
    const show = async (state: PushState = 'stopped') => {
      cleanup();
      render(<card.TurnOnCard push={fakePush(state)} now={() => clock} page="/staff" />);
      await quiet();
    };
    for (let time = 1; time <= 5; time++) {
      await show();
      expect(told()).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
      expect(told()).toBeNull();
      clock += 2 * DAY;
      await show();
      expect(told()).toBeNull();
      clock += DAY;
    }
    await show('off');
    expect(title()).toBeTruthy();
  });

  it('is told at once when they stop again after they were turned on', async () => {
    localStorage.setItem('bms.push.ask', JSON.stringify({ notNow: 0, at: 0, done: true, stoppedAt: Date.now() }));
    const { card } = await load();
    const { forgetStoppedNotNow } = await import('./turn-on');
    render(<card.TurnOnCard push={fakePush('stopped')} page="/staff" />);
    await quiet();
    expect(told()).toBeNull();
    cleanup();
    forgetStoppedNotNow();
    render(<card.TurnOnCard push={fakePush('stopped')} page="/staff" />);
    await waitFor(() => expect(told()).toBeTruthy());
  });

  it('keeps away from a sale and from the Notifications page, and is gone after the switch there turned them on', async () => {
    const { card } = await load();
    const push = fakePush('stopped');
    const at = async (page: string) => {
      view.rerender(<card.TurnOnCard push={push} page={page} />);
      await quiet();
    };
    const view = render(<card.TurnOnCard push={push} page="/staff/retail/sale" />);
    await quiet();
    expect(told()).toBeNull();
    await at('/staff');
    expect(told()).toBeTruthy();
    await at('/staff/notifications');
    expect(told()).toBeNull();
    push.state.mockResolvedValue('on');
    await at('/staff');
    expect(told()).toBeNull();
    // Known to be on now: walking on asks nothing more.
    const asked = push.state.mock.calls.length;
    await at('/staff/retail/sale');
    await at('/staff');
    expect(push.state).toHaveBeenCalledTimes(asked);
  });
});

describe('never over a page that is already drawn (issue #1792)', () => {
  const heading = { stopped: 'Notifications stopped on this device', off: 'Get told when something needs you?' };

  /** A device that answers when told to, and the card above one page after another. */
  async function walk(state: 'stopped' | 'off', first: string) {
    const { card } = await load();
    let answer: (s: PushState) => void = () => undefined;
    const push = { ...fakePush(state), state: vi.fn(() => new Promise<PushState>((done) => (answer = done))) };
    const view = render(<card.TurnOnCard push={push} page={first} />);
    return {
      push,
      /** Whether the card is there in the first drawing of the page, before anything else has run. */
      open(page: string) {
        view.rerender(<card.TurnOnCard push={push} page={page} />);
        return this.shown();
      },
      answers: (s: PushState = state) => act(async () => answer(s)),
      shown: () => screen.queryByRole('heading', { name: heading[state] }) !== null,
    };
  }

  it.each(['stopped', 'off'] as const)('a late answer waits for the next page, and Home shows it at once: %s', async (state) => {
    const on = await walk(state, '/staff/approvals');
    await on.answers();
    expect(on.shown()).toBe(false);
    expect(on.open('/staff/money')).toBe(true);
    cleanup();
    const home = await walk(state, '/staff');
    expect(home.shown()).toBe(false);
    await home.answers();
    expect(home.shown()).toBe(true);
  });

  it.each(['stopped', 'off'] as const)('a page gone back to is as it was left, and never Sell or Notifications: %s', async (state) => {
    const on = await walk(state, '/staff/approvals');
    await on.answers();
    expect(on.open('/staff/money')).toBe(true);
    expect(on.open('/staff/approvals')).toBe(false);
    expect(on.open('/staff/money')).toBe(true);
    expect(on.open('/staff/retail/sale')).toBe(false);
    expect(on.open('/staff/retail/stock')).toBe(true);
    // It may have been changed on the Notifications page, so it is read again, and that answer is late too.
    expect(on.open('/staff/notifications')).toBe(false);
    expect(on.open('/staff/retail/stock')).toBe(false);
    await on.answers();
    expect(on.shown()).toBe(false);
    expect(on.open('/staff/retail/sales')).toBe(true);
    expect(on.push.state).toHaveBeenCalledTimes(2);
  });

  it('asks again when the internet is back, and as the next page opens, when it could not be read', async () => {
    const { card } = await load();
    const push = fakePush('stopped');
    push.state.mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new Error('offline'));
    const view = render(<card.TurnOnCard push={push} page="/staff/approvals" />);
    const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
    const shown = () => screen.queryByRole('heading', { name: heading.stopped }) !== null;
    await settle();
    await settle();
    // Not by itself: only the internet or another page asks again.
    expect(push.state).toHaveBeenCalledTimes(1);
    act(() => void window.dispatchEvent(new Event('online')));
    await settle();
    expect(push.state).toHaveBeenCalledTimes(2);
    view.rerender(<card.TurnOnCard push={push} page="/staff/money" />);
    await settle();
    expect(push.state).toHaveBeenCalledTimes(3);
    act(() => void window.dispatchEvent(new Event('online')));
    await settle();
    expect(push.state).toHaveBeenCalledTimes(4);
    expect(shown()).toBe(false);
    view.rerender(<card.TurnOnCard push={push} page="/staff/retail" />);
    expect(shown()).toBe(true);
    act(() => void window.dispatchEvent(new Event('online')));
    await settle();
    expect(push.state).toHaveBeenCalledTimes(4);
  });
});

describe('a try that did not go through (issue #1779)', () => {
  it('stays on the card with what to do and Try again, which can still turn it on, and counts as no answer', async () => {
    const { card, push } = await load();
    const device = fakePush('off');
    device.enable.mockRejectedValueOnce(new push.PushFailed('no_answer'));
    render(<card.TurnOnCard push={device} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Turn on' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Check your internet, then try again.');
    expect(screen.getByRole('heading', { name: 'Notifications are not on yet.' })).toBeTruthy();
    expect(localStorage.getItem('bms.push.ask')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Notifications are on.')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says on an iPhone where to allow what was blocked', async () => {
    const agent = navigator.userAgent;
    Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1', configurable: true });
    try {
      const { card } = await load();
      render(<card.TurnOnCard push={fakePush('off', 'blocked')} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Turn on' }));
      expect(await screen.findByText('Open Settings, tap Notifications, find this app, then allow them.')).toBeTruthy();
    } finally {
      Object.defineProperty(navigator, 'userAgent', { value: agent, configurable: true });
    }
  });
});

describe('the Notifications and app page', () => {
  it('has its sections, what the person came for first (#1515), and no turn-on card', async () => {
    vi.resetModules();
    const { NotificationsPage } = await import('../areas/staff/notifications/page');
    const push = {
      state: vi.fn(() => Promise.resolve<PushState>('off')),
      enable: vi.fn(),
      disable: vi.fn(),
      sync: vi.fn(),
      forget: vi.fn(),
    };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <NotificationsPage push={push as never} />
      </QueryClientProvider>,
    );
    const headings = screen.getAllByRole('heading').map((h) => h.textContent);
    expect(headings).toEqual(['Notifications', 'Notifications on this device', 'Your devices', 'Install the app', 'Appearance']);
    expect(title()).toBeNull();
    expect(push.enable).not.toHaveBeenCalled();
  });
});
