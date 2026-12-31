// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { THEME_KEY, resetThemeMemory } from '../../../app/theme-mode';
import { PushFailed, type createPush, type PushState } from '../../../push/push';

/** A button that may be pressed: not disabled, and not a primary button whose form is still not ready (issue #526). */
const ready = (b: unknown) => !(b as HTMLButtonElement).disabled && (b as HTMLElement).getAttribute('data-not-ready') !== 'true';

// The "Notifications on this device" switch and the list of the person's devices (ADR-050). The permission question belongs to the
// tap: opening the page asks nothing. A state the person cannot change (blocked in the browser, not possible on this browser, not
// switched on at the server) is explained in words and the switch is not offered. Fabricated devices; the browser and the server
// are fakes.

const list = vi.fn();
vi.mock('../../../api/push', () => ({ pushApi: { list: (...a: unknown[]) => list(...a), config: vi.fn() }, PushError: class extends Error {} }));

type Push = ReturnType<typeof createPush>;

function fakePush(state: PushState) {
  const push = {
    state: vi.fn(() => Promise.resolve(state)),
    enable: vi.fn(() => Promise.resolve<PushState>('on')),
    disable: vi.fn(() => Promise.resolve<PushState>('off')),
    sync: vi.fn(() => Promise.resolve()),
    forget: vi.fn(() => Promise.resolve()),
    remove: vi.fn((id: string) => Promise.resolve(void id)),
  };
  return push as unknown as Push & typeof push;
}

async function show(push: Push) {
  const { NotificationsPage } = await import('./page');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <NotificationsPage push={push} />
    </QueryClientProvider>,
  );
}

const toggle = () => screen.getByRole('switch', { name: /Notifications on this device/ }) as HTMLInputElement;

beforeEach(() => {
  list.mockReset().mockResolvedValue([]);
});

afterEach(cleanup);

describe('the switch', () => {
  it('asks nothing when the page opens, and shows the device as off', async () => {
    const push = fakePush('off');
    await show(push);
    await waitFor(() => expect(ready(toggle())).toBe(true));
    expect(toggle().checked).toBe(false);
    expect(push.enable).not.toHaveBeenCalled();
    expect(screen.getByRole('status').textContent).toContain('Off');
  });

  it('turns on with one tap, which is the only place permission is asked', async () => {
    const push = fakePush('off');
    await show(push);
    await waitFor(() => expect(ready(toggle())).toBe(true));
    fireEvent.click(toggle());
    // Inside the tap itself, not a moment later: Safari drops a question that comes after a wait (issue #1779).
    expect(push.enable).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(toggle().checked).toBe(true));
    expect(push.enable).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status').textContent).toContain('On. This device will tell you');
  });

  it('turns off with one tap', async () => {
    const push = fakePush('on');
    await show(push);
    await waitFor(() => expect(toggle().checked).toBe(true));
    fireEvent.click(toggle());
    await waitFor(() => expect(toggle().checked).toBe(false));
    expect(push.disable).toHaveBeenCalledTimes(1);
  });

  it('explains a block in the browser and offers no switch', async () => {
    await show(fakePush('blocked'));
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Blocked'));
    expect(toggle().disabled).toBe(true);
  });

  it('explains that a server without push cannot send, and says what an iPhone must do first', async () => {
    await show(fakePush('not_offered'));
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('not switched on for'));
    expect(toggle().disabled).toBe(true);
    cleanup();

    Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1', configurable: true });
    await show(fakePush('unsupported'));
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('add BMS to your home screen'));
    expect(toggle().disabled).toBe(true);
  });

  it('shows a failure in plain words and leaves the switch where it was', async () => {
    const push = fakePush('off');
    push.enable.mockRejectedValueOnce(new PushFailed('no_answer'));
    await show(push);
    await waitFor(() => expect(ready(toggle())).toBe(true));
    fireEvent.click(toggle());
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Notifications are not on yet. Check your internet, then try again.'));
    expect(toggle().checked).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(toggle().checked).toBe(true));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('a device that was removed or signed out everywhere (issue #1792)', () => {
  it('says that notifications are off here, why, and that a tap on the switch turns them on', async () => {
    const push = fakePush('stopped');
    await show(push);
    expect(await screen.findByText('Off. Notifications stopped here when this device was removed, signed out everywhere, or your password was changed. To get them here again, tap the switch.')).toBeTruthy();
    expect(await screen.findByText('No device yet: turn on Notifications on this device above to add this one.')).toBeTruthy();
    expect(ready(toggle())).toBe(true);
    expect(toggle().checked).toBe(false);
    expect(push.enable).not.toHaveBeenCalled();
    fireEvent.click(toggle());
    await waitFor(() => expect(toggle().checked).toBe(true));
    expect(push.enable).toHaveBeenCalledTimes(1);
  });
});

describe('a device that could not be checked (issue #1782)', () => {
  it('is not said to be off, and is checked again in the same place', async () => {
    const push = fakePush('on');
    push.state.mockRejectedValueOnce(new PushFailed('no_answer'));
    await show(push);
    expect(await screen.findByText('Could not check this device. Check your internet, then try again.')).toBeTruthy();
    // No switch at all: one drawn empty would say Off (issue #1795). The setting itself is still named.
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.getByText('Notifications on this device', { selector: 'strong' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(toggle().checked).toBe(true));
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Turn off on this device' })).toBeNull();
  });

  it('can be turned off there, although the switch cannot be used', async () => {
    const push = fakePush('on');
    push.state.mockRejectedValue(new PushFailed('refused'));
    await show(push);
    expect(await screen.findByText('Could not check this device. Try again, and tell us in Send feedback if it goes on.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Turn off on this device' }));
    expect(push.disable).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Off. Turn it on to hear when something needs you.')).toBeTruthy();
    expect(ready(toggle())).toBe(true);
    expect(screen.queryByRole('button', { name: 'Turn off on this device' })).toBeNull();
  });

  it('can be turned off also while a turning on that failed is on the page', async () => {
    const push = fakePush('off');
    await show(push);
    await waitFor(() => expect(ready(toggle())).toBe(true));
    push.enable.mockRejectedValue(new PushFailed('refused'));
    push.state.mockRejectedValue(new PushFailed('refused'));
    fireEvent.click(toggle());
    fireEvent.click(await screen.findByRole('button', { name: 'Turn off on this device' }));
    expect(push.disable).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(await screen.findByText('Off. Turn it on to hear when something needs you.')).toBeTruthy();
  });
});

describe('the devices', () => {
  it('lists the caller devices by label with no address or key, and removes one on a tap', async () => {
    list.mockResolvedValue([
      { id: 'd1', label: 'Chrome on Android', created_at: '2026-10-01T08:00:00Z', last_used_at: '2026-10-19T09:30:00Z' },
      { id: 'd2', label: 'Safari on iPhone or iPad', created_at: '2026-10-05T08:00:00Z' },
    ]);
    const push = fakePush('on');
    await show(push);
    expect(await screen.findByText('Chrome on Android')).toBeTruthy();
    expect(screen.getByText('Safari on iPhone or iPad')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/https:|endpoint|p256dh/);
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove' })[0] as HTMLElement);
    // Through the push code and not the bare route, so that this device stays off (issue #1782).
    await waitFor(() => expect(push.remove).toHaveBeenCalledWith('d1'));
  });

  it('says what is so when a device could not be removed, reads the list again and offers Try again there', async () => {
    list.mockResolvedValue([{ id: 'd1', label: 'Chrome on Android', created_at: '2026-10-01T08:00:00Z' }]);
    const push = fakePush('on');
    push.remove.mockRejectedValueOnce(new PushFailed('no_answer', null, 'remove'));
    await show(push);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('The device is not removed yet. Check your internet, then try again.'));
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(push.remove).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('says so when no device is registered, and points to the switch above it (issue #933, rule 3)', async () => {
    await show(fakePush('off'));
    const line = await screen.findByText('No device yet: turn on Notifications on this device above to add this one.');
    // The switch it names is on the page, above the line.
    expect(toggle().compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('says this device is not listed yet when the switch is already on, never to turn it on', async () => {
    await show(fakePush('on'));
    expect(await screen.findByText('This device is not listed yet: turn the switch above off and on again to add it.')).toBeTruthy();
    expect(screen.queryByText(/reload/i)).toBeNull();
    expect(screen.queryByText(/turn on Notifications/)).toBeNull();
  });

  it('says nothing about devices until this device\'s state is read, so the line never flips', async () => {
    const push = fakePush('off');
    push.state.mockReturnValue(new Promise<PushState>(() => undefined));
    await show(push);
    await waitFor(() => expect(list).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText(/No device/)).toBeNull();
  });

  it('does not point to the switch where it cannot be used (unsupported or blocked)', async () => {
    for (const state of ['unsupported', 'blocked'] as const) {
      await show(fakePush(state));
      expect(await screen.findByText('No device receives notifications for you yet.')).toBeTruthy();
      expect(screen.queryByText(/turn on Notifications on this device above/)).toBeNull();
      cleanup();
    }
  });

  it('says nothing about devices while the list is still loading', async () => {
    list.mockReturnValue(new Promise(() => undefined));
    await show(fakePush('off'));
    await waitFor(() => expect(ready(toggle())).toBe(true));
    expect(screen.queryByText(/No device yet/)).toBeNull();
  });

  it('carries the anchors of the tour on the install control, the appearance choice, the switch and the list', async () => {
    const view = await show(fakePush('off'));
    for (const id of ['install-app', 'appearance', 'notifications-toggle', 'notifications-devices']) {
      expect(view.container.querySelector(`[data-tour="${id}"]`)).not.toBeNull();
    }
  });
});

describe('the appearance (issue #452)', () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetThemeMemory();
  });

  it('offers Light, Dark and Same as my phone in plain words, the current choice checked', async () => {
    window.localStorage.setItem(THEME_KEY, 'dark');
    await show(fakePush('off'));
    const group = screen.getByRole('radiogroup', { name: 'Appearance' });
    expect(group.getAttribute('aria-describedby')).toBe('appearance-words');
    expect(screen.getByText('How BMS looks on this device.')).toBeTruthy();
    const radios = within(group).getAllByRole('radio') as HTMLInputElement[];
    expect(radios.map((r) => [r.parentElement?.textContent?.trim(), r.checked])).toEqual([['Same as my phone', false], ['Light', false], ['Dark', true]]);
  });

  it('changes the theme on this device, the same choice the header button holds', async () => {
    await show(fakePush('off'));
    fireEvent.click(screen.getByRole('radio', { name: 'Dark' }));
    expect(window.localStorage.getItem(THEME_KEY)).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect((screen.getByRole('radio', { name: 'Dark' }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: 'Same as my phone' }));
    expect(window.localStorage.getItem(THEME_KEY)).toBeNull();
    expect((screen.getByRole('radio', { name: 'Same as my phone' }) as HTMLInputElement).checked).toBe(true);
  });
});
