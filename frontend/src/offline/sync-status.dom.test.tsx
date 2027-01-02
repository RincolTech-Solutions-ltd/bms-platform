// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, type Me } from '../api/client';
import { mockMe } from '../api/retail-mock';
import { OfflineProvider, isAdmin } from './offline-context';
import { provisionalNumber, type OutboxItem } from './outbox';
import { NO_ANSWER_TITLE, NO_ANSWER_WORDS, SignOutWarning, waitingSentence } from './sign-out-warning';
import { OthersWaitingNote, SyncStatus, discardReady, dotState, lineWords, openWaiting, ownSaleRule, sheetTitle, statusWords } from './sync-status';
import { testOffline } from './test-kit';

// The status in the staff bar and sign-out with sales waiting (issue #458, ADR-067 decisions 9 and 10; NFR-OFF-05,
// NFR-OFF-08): the dot's three states and the count, the sheet of queued and failed sales with Sync now and Send again,
// nothing for a person who does not sell, and the sign-out that asks first. Fabricated people and amounts.

vi.setConfig({ testTimeout: 20000 });

const seller = mockMe('sales');

function item(id: string, minutes: number, patch: Partial<OutboxItem> = {}): OutboxItem {
  return {
    id,
    scope: '',
    key: `key-${id}`,
    request: { payment_method: 'cash', lines: [] },
    occurredAt: new Date(Date.parse('2026-10-22T08:00:00Z') + minutes * 60_000).toISOString(),
    branchId: 'b1',
    branchName: 'Test Branch A',
    method: 'cash',
    totalMinor: 25000,
    lines: [],
    provisionalNo: provisionalNumber(`${id}0000000`),
    state: 'queued',
    attempts: 0,
    nextAttemptAt: 0,
    ...patch,
  };
}

function show(offline: ReturnType<typeof testOffline>, children = <SyncStatus />) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <OfflineProvider value={offline}>{children}</OfflineProvider>
    </QueryClientProvider>,
  );
}

async function withItems(offline: NonNullable<ReturnType<typeof testOffline>>, items: OutboxItem[]) {
  for (const i of items) await offline.engine.queue({ ...i, scope: offline.scope });
}

afterEach(cleanup);

describe('the status dot', () => {
  it('reads green online, grey offline and amber while syncing, with plain words', () => {
    expect(dotState(true, false)).toBe('online');
    expect(dotState(false, false)).toBe('offline');
    expect(dotState(true, true)).toBe('syncing');
    expect(dotState(false, true)).toBe('offline');
    expect(statusWords('offline', 3, 0)).toBe('Offline, 3 waiting to sync');
    expect(statusWords('offline', 3, 1)).toBe('1 needs attention, Offline, 2 waiting to sync');
    expect(statusWords('online', 0, 0)).toBe('Online');
  });

  // Issue #526: online with nothing waiting, the bar says nothing; the dot comes back with news.
  it('draws no dot online when nothing waits', async () => {
    const offline = testOffline(seller, { online: true });
    show(offline);
    await act(async () => undefined);
    expect(screen.queryByTestId('sync-dot')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Online' })).toBeNull();
    expect(screen.queryByText(/^\d+ waiting to sync$/)).toBeNull();
  });

  it('opens its list for a page that counts what waits (Close the day, issue #1511)', async () => {
    const offline = testOffline(seller, { online: true });
    const { container } = show(offline);
    await act(async () => undefined);
    expect(container.querySelector('dialog')?.open).toBeFalsy();
    act(() => openWaiting());
    expect(container.querySelector('dialog')?.open).toBe(true);
  });

  it('is green online, with the state in words, while a sale waits', async () => {
    const offline = testOffline(seller, { online: true });
    if (!offline) throw new Error('a seller sells offline');
    await withItems(offline, [item('a', 1, { attempts: 1, nextAttemptAt: Date.now() + 60_000 })]);
    show(offline);
    expect((await screen.findByTestId('sync-dot')).getAttribute('data-state')).toBe('online');
    // The state is in words beside the dot, not in its colour alone.
    expect(screen.getByTestId('sync-word').textContent).toBe('Online');
  });

  it('is grey offline with the count waiting, and follows the connection', async () => {
    const offline = testOffline(seller, { online: false });
    if (!offline) throw new Error('a seller sells offline');
    await withItems(offline, [item('a', 1), item('b', 2), item('c', 3)]);
    show(offline);
    expect(screen.getByTestId('sync-dot').getAttribute('data-state')).toBe('offline');
    expect(screen.getByTestId('sync-word').textContent).toBe('Offline');
    expect(screen.getByText('3 waiting to sync')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Offline, 3 waiting to sync' })).toBeTruthy();
    act(() => offline.connectivity.set(true));
    expect(screen.getByTestId('sync-dot').getAttribute('data-state')).toBe('online');
  });

  it('is amber while a sale is on its way, then gone with the count', async () => {
    let answer: (v: { status: number; body: unknown }) => void = () => {};
    const offline = testOffline(seller, {
      online: true,
      deps: { send: () => new Promise((resolve) => (answer = resolve)) },
    });
    if (!offline) throw new Error('a seller sells offline');
    await withItems(offline, [item('a', 1)]);
    show(offline);
    let run: Promise<void> = Promise.resolve();
    act(() => {
      run = offline.engine.sync();
    });
    await waitFor(() => expect(screen.getByTestId('sync-dot').getAttribute('data-state')).toBe('syncing'));
    await act(async () => {
      answer({ status: 201, body: { id: 's1', sale_no: 'RS00000001' } });
      await run;
    });
    expect(screen.queryByTestId('sync-dot')).toBeNull();
    expect(screen.queryByText(/^\d+ waiting to sync$/)).toBeNull();
  });

  it('draws nothing for a person who does not sell', () => {
    const viewer = { ...seller, permissions: ['retail.stock.read'] } as Me;
    const { container } = show(testOffline(viewer));
    expect(container.innerHTML).toBe('');
  });
});

describe('entries that failed (issue #1762)', () => {
  const refused = { state: 'failed', error: { code: 'period_closed', message: 'The period is closed.' } } as const;
  const button = () => document.querySelector<HTMLElement>('.sync-button')!;

  it.each([
    [1, true, '1 entry needs your attention', '1 needs attention', 'Online. 1 more is waiting to sync.', 'Online, 1 waiting to sync'],
    [2, false, '2 entries need your attention', '2 need attention', 'Offline. 1 more is waiting to sync.', 'Offline, 1 waiting to sync'],
  ])('%i failed, online %s: the button and the heading say so with an icon, and the line below says how the phone stands', async (failed, online, words, seen, line, rest) => {
    const offline = testOffline(seller, { online });
    if (!offline) throw new Error('a seller sells offline');
    await withItems(offline, [item('w', 0, { attempts: 1, nextAttemptAt: Date.now() + 60_000 }), ...['b', 'c'].slice(0, failed).map((id, i) => item(id, i + 1, refused))]);
    show(offline);
    await act(async () => undefined);
    expect(screen.getByTestId('sync-dot').getAttribute('data-state')).toBe('attention');
    expect(button().querySelector('svg')).toBeTruthy();
    expect(button().querySelector('.sync-dot')).toBeNull();
    expect(button().querySelector('.sync-number')?.textContent).toBe(String(failed));
    expect(button().getAttribute('aria-label')).toBe(`${seen}, ${rest}`);
    // What is seen on the button is what it is called by voice (issue #1766).
    expect(button().querySelector('.sync-word')?.textContent).toBe(seen);
    fireEvent.click(button());
    const title = screen.getByRole('heading', { name: words });
    expect(title.querySelector('svg')).toBeTruthy();
    expect(title.nextElementSibling?.textContent).toBe(line);
    // The failed ones stand first, although the one that waits is older.
    expect([...screen.getByRole('list', { name: 'Waiting to sync' }).children].map((li) => li.className.includes('sync-row-failed'))).toEqual([...Array<boolean>(failed).fill(true), false]);
  });

  it('goes back to the dot once it was sent again', async () => {
    const offline = testOffline(seller, { online: true, deps: { send: async () => ({ status: 201, body: { id: 's1', sale_no: 'RS00000009' } }) } });
    if (!offline) throw new Error('a seller sells offline');
    await withItems(offline, [item('b', 1, refused)]);
    show(offline);
    fireEvent.click(await screen.findByRole('button', { name: '1 needs attention, Online' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send again' }));
    const title = await screen.findByRole('heading', { name: 'Nothing is waiting to sync' });
    expect(title.nextElementSibling?.textContent).toBe('Online.');
    expect(document.querySelector('.sync-attention')).toBeNull();
  });
});

describe('the sheet', () => {
  it('says in its heading how the entries stand, for one and for more, and below it the line', () => {
    expect([sheetTitle(0, 0), sheetTitle(1, 0), sheetTitle(3, 0), sheetTitle(3, 1), sheetTitle(3, 3)]).toEqual([
      'Nothing is waiting to sync', '1 entry is waiting to sync', '3 entries are waiting to sync', '1 entry needs your attention', '3 entries need your attention',
    ]);
    expect([lineWords('online', 2, 0), lineWords('syncing', 2, 0), lineWords('offline', 5, 2), lineWords('offline', 2, 2)]).toEqual(['Online.', 'Online, sending now.', 'Offline. 3 more are waiting to sync.', 'Offline.']);
  });

  it.each([true, false])('has the entries before the explanation, online %s', async (online) => {
    const offline = testOffline(seller, { online });
    if (!offline) throw new Error('a seller sells offline');
    await withItems(offline, [item('a', 1, { attempts: 1, nextAttemptAt: Date.now() + 60_000 })]);
    show(offline);
    fireEvent.click(await screen.findByRole('button', { name: /waiting to sync/ }));
    const why = screen.getByText(/An entry that was not sent yet can be fixed or discarded here\./);
    expect(screen.getByRole('list', { name: 'Waiting to sync' }).compareDocumentPosition(why) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('lists queued and failed sales with the reason, queues a failed one again behind the older, and syncs now in order', async () => {
    const send = vi.fn(async () => ({ status: 201, body: { id: 's1', sale_no: 'RS00000009' } }));
    const offline = testOffline(seller, { online: true, deps: { send } });
    if (!offline) throw new Error('a seller sells offline');
    await withItems(offline, [
      item('a', 1, { attempts: 1, nextAttemptAt: Date.now() + 60_000, error: { message: 'No connection to the server.' } }),
      item('b', 2, { state: 'failed', error: { code: 'period_closed', message: 'The period 2026-9 is closed.' } }),
    ]);
    show(offline);
    fireEvent.click(screen.getByRole('button', { name: /waiting to sync/ }));
    const list = await screen.findByRole('list', { name: 'Waiting to sync' });
    expect(list.textContent).toContain('Waiting to try again: No connection to the server.');
    expect(list.textContent).toContain('Not recorded: The period 2026-9 is closed.');
    expect(list.textContent).toContain('A manager can discard it.');

    // The older sale still backs off, so the one sent again waits its turn behind it.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send again' }));
    });
    expect(send).not.toHaveBeenCalled();
    expect(list.textContent).toContain('Waiting its turn');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Sync now' }));
    });
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(send.mock.calls.map((c) => (c as unknown as [OutboxItem])[0].id)).toEqual(['a', 'b']);
    expect(await screen.findByRole('heading', { name: 'Nothing is waiting to sync' })).toBeTruthy();
  });

  const EXPENSE = { kind: 'expense', path: '/api/v1/retail/expenses', body: { amount_minor: 500 }, words: 'Expense, Test' } as unknown as OutboxItem['entry'];
  const REFUSED = { state: 'failed', error: { code: 'forbidden', message: 'Test refusal.' } } as const;
  it.each([
    ['a refused sale alone', [item('a', 1, REFUSED)], 'Check again', '', false],
    ['a refused sale and a refused entry', [item('a', 1, REFUSED), item('b', 2, { ...REFUSED, entry: EXPENSE })], 'Check again', '', false],
    ['refused entries alone, which no manager decides', [item('b', 2, { ...REFUSED, entry: EXPENSE })], 'Sync now', 'btn-primary', true],
    ['a refused sale and one that waits', [item('a', 1, REFUSED), item('c', 3, { attempts: 1, nextAttemptAt: Date.now() + 60_000 })], 'Sync now', 'btn-primary', false],
  ])('with %s, the button says what it does (issue #1762)', async (_, items, name, look, off) => {
    const decisions = vi.fn(async (ids: string[]) => ids.map((id) => ({ id: 'f1', client_sale_id: id, status: 'discarded' as const })));
    const offline = testOffline(seller, { online: true, deps: { decisions, report: async (i: OutboxItem) => ({ id: 'f1', client_sale_id: i.id, status: 'open' as const }) } });
    if (!offline) throw new Error('a seller sells offline');
    await withItems(offline, items);
    show(offline);
    fireEvent.click(screen.getByRole('button', { name: /needs? attention/ }));
    // Read from its heading on, also where the first button is far below it.
    expect(document.activeElement?.id).toBe('sync-title');
    const button = screen.getAllByRole('button', { name: /^(Check again|Sync now)$/ }) as HTMLButtonElement[];
    expect(button.map((b) => [b.textContent, b.className, b.disabled])).toEqual([[name, look, off]]);
    if (name !== 'Check again') return;
    await act(async () => void fireEvent.click(button[0]!));
    await waitFor(() => expect(offline.engine.snapshot().items.find((i) => i.id === 'a')?.state).toBe('discarded'));
  });

  it('gives a sale whose key was already used no Send again, which would be refused each time (issue #1734)', async () => {
    const offline = testOffline(seller, { online: true });
    if (!offline) throw new Error('a seller sells offline');
    await withItems(offline, [item('a', 1, { state: 'failed', error: { code: 'idempotency_key_reused', message: 'Test refusal.' } })]);
    show(offline);
    fireEvent.click(screen.getByRole('button', { name: /needs attention/ }));
    const list = await screen.findByRole('list', { name: 'Waiting to sync' });
    expect(list.textContent).toContain('A manager can discard it.');
    expect(screen.queryByRole('button', { name: 'Send again' })).toBeNull();
  });

  it.each([['fixed', 'This was put right already.'], ['discarded', 'This was discarded already, so it is not sent.']] as const)('Send again of an entry that another tab %s: nothing goes, and the list says why (issue #1734)', async (how, words) => {
    const send = vi.fn(async () => ({ status: 201, body: { id: 's1' } }));
    const offline = testOffline(seller, { online: true, deps: { send } });
    if (!offline) throw new Error('a seller sells offline');
    const entry = { kind: 'expense', path: '/api/v1/retail/expenses', body: { amount_minor: 500 }, words: 'Expense, Test' } as unknown as OutboxItem['entry'];
    await withItems(offline, [item('a', 1, { request: undefined, entry, state: 'failed', error: { code: 'forbidden', message: 'Test refusal.' } })]);
    show(offline);
    fireEvent.click(screen.getByRole('button', { name: /needs attention/ }));
    await offline.store.settle(offline.scope, 'a', { how });
    await act(async () => void fireEvent.click(await screen.findByRole('button', { name: 'Send again' })));
    await waitFor(() => expect(screen.getByRole('dialog').textContent).toContain(words));
    expect(send).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Send again' })).toBeNull();
  });

  it('says to sign in again when the session expired', async () => {
    const offline = testOffline(seller, { online: true, deps: { send: async () => ({ status: 401, body: {} }) } });
    if (!offline) throw new Error('a seller sells offline');
    await withItems(offline, [item('a', 1)]);
    show(offline);
    await act(() => offline.engine.sync());
    fireEvent.click(screen.getByRole('button', { name: /waiting to sync/ }));
    expect(await screen.findByText('Your sign-in has expired. Sign in again to send the waiting sales.')).toBeTruthy();
  });
});

describe('what the button and the list left out (issue #1766)', () => {
  const REFUSED = { state: 'failed', error: { code: 'forbidden', message: 'Test refusal.' } } as const;
  const EXPENSE = { request: undefined, entry: { kind: 'expense', path: '/api/v1/retail/expenses', body: { amount_minor: 500 }, words: 'Expense, Test' } as unknown as OutboxItem['entry'] };
  const open = () => fireEvent.click(document.querySelector('.sync-button')!);
  const later = { attempts: 1, nextAttemptAt: Date.now() + 60_000 };
  const made = async (items: OutboxItem[], options: Parameters<typeof testOffline>[1] = {}, me = seller) => {
    const offline = testOffline(me, { online: true, ...options })!;
    await withItems(offline, items);
    return offline;
  };

  it('never counts fewer than none: a refused entry that a form still holds is in neither count', async () => {
    const offline = await made([item('a', 1, { ...REFUSED, ...EXPENSE }), item('b', 2, REFUSED)]);
    offline.engine.snapshot = ((snap) => () => snap)({ ...offline.engine.snapshot(), formHeld: ['a'] });
    show(offline);
    expect(screen.getByRole('button', { name: '1 needs attention, Online' })).toBeTruthy();
    open();
    expect(screen.getByRole('heading', { name: '1 entry needs your attention' }).nextElementSibling?.textContent).toBe('Online.');
  });

  it('an expired sign-in stands first, with the warning sign and never a green dot', async () => {
    const offline = await made([item('a', 1), item('b', 2)], { deps: { send: async () => ({ status: 401, body: {} }) } });
    show(offline);
    await act(() => offline.engine.sync());
    const button = screen.getByRole('button', { name: 'Sign in again, Online, 2 waiting to sync' });
    expect(button.querySelector('.sync-dot')).toBeNull();
    expect(screen.getByTestId('sync-dot').getAttribute('data-state')).toBe('attention');
    expect([...button.querySelectorAll('.sync-word, .sync-number')].map((e) => e.textContent)).toEqual(['Sign in again', '2']);
    open();
    const title = screen.getByRole('heading', { name: 'Sign in again' });
    expect(title.querySelector('svg')).toBeTruthy();
    expect(title.nextElementSibling?.textContent).toBe('Online. 2 entries are waiting to sync.');
    expect(document.querySelector('.sync-dot-online')).toBeNull();
  });

  it('names this phone to a manager, who has the sales of other phones below it', () => {
    expect([sheetTitle(0, 0, false, true), sheetTitle(1, 0, false, true)]).toEqual(['Nothing is waiting on this phone', '1 entry is waiting to sync']);
    for (const [manager, title] of [[true, 'Nothing is waiting on this phone'], [false, 'Nothing is waiting to sync']] as const) {
      show(Object.assign(testOffline(seller, { online: true })!, { manager }));
      act(() => openWaiting());
      expect(screen.getByRole('heading', { name: title })).toBeTruthy();
      cleanup();
    }
  });

  it('shows the button for a sale that a manager discarded', async () => {
    show(await made([item('a', 1, { state: 'discarded' })]));
    const button = screen.getByRole('button', { name: 'Online, 1 discarded' });
    expect([...button.querySelectorAll('.sync-word')].map((e) => e.textContent)).toEqual(['Online', '1 discarded']);
    // Where the bar has room for the mark and the number alone, it is not the "1" of a sale that waits (issue #1770).
    const mark = screen.getByTestId('sync-dot');
    expect(mark.dataset.state).toBe('discarded');
    expect(mark.querySelector('svg')).toBeTruthy();
    expect(button.querySelector('.sync-dot')).toBeNull();
    open();
    expect(screen.getByRole('list', { name: 'Discarded by a manager' })).toBeTruthy();
  });

  it('keeps the dot while a sale waits beside a discarded one', async () => {
    show(await made([item('a', 1, { state: 'discarded' }), item('b', 2)]));
    expect(screen.getByTestId('sync-dot').dataset.state).toBe('online');
  });

  it('keeps the offline dot beside a discarded sale (issue #1877)', async () => {
    show(await made([item('a', 1, { state: 'discarded' })], { online: false }));
    expect(screen.getByTestId('sync-dot').dataset.state).toBe('offline');
    expect(document.querySelector('.sync-gone')).toBeNull();
  });

  it.each([
    ['nobody has decided', async () => [{ id: 'f1', client_sale_id: 'a', status: 'open' as const }], 'No manager has decided yet.'],
    ['it cannot be read', async () => Promise.reject(new Error('Test')), 'This could not be checked. Try again.'],
  ])('Check again says so when %s', async (_, decisions, words) => {
    show(await made([item('a', 1, REFUSED)], { deps: { decisions, report: async (i: OutboxItem) => ({ id: 'f1', client_sale_id: i.id, status: 'open' as const }) } }));
    open();
    expect(screen.queryByText(words)).toBeNull();
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Check again' })));
    expect((await screen.findByText(words)).getAttribute('role')).toBe('status');
    // Said of that one check: the list that opens again has asked nothing yet.
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    open();
    expect(screen.queryByText(words)).toBeNull();
  });

  it('reads the outbox again as it opens, so what another tab kept can be sent from here', async () => {
    const offline = await made([]);
    const manager = Object.assign(offline, { manager: true });
    show(manager);
    await offline.store.addItem({ ...item('a', 1, later), scope: offline.scope });
    open();
    await waitFor(() => expect((screen.getByRole('button', { name: 'Sync now' }) as HTMLButtonElement).disabled).toBe(false));
    expect(screen.getByRole('list', { name: 'Waiting to sync' }).children).toHaveLength(1);
  });

  it('does not read the outbox while this tab sends, which would call the one on its way unsure', async () => {
    let answer: (v: { status: number; body: unknown }) => void = () => undefined;
    const offline = await made([item('a', 1)], { deps: { send: () => new Promise((done) => (answer = done)) } });
    show(offline);
    let run: Promise<void> = Promise.resolve();
    act(() => void (run = offline.engine.sync()));
    await waitFor(() => expect(offline.engine.snapshot().syncing).toBe(true));
    const load = vi.spyOn(offline.engine, 'load');
    open();
    expect(load).not.toHaveBeenCalled();
    await act(async () => { answer({ status: 201, body: { id: 's1' } }); await run; });
    act(() => openWaiting());
    expect(load).toHaveBeenCalledTimes(1);
  });

  it.each(['Fix', 'Discard'])('a double tap on %s is one tap: the second does nothing and says nothing', async (name) => {
    const fix = { draftName: `expense:${name}`, draft: {}, to: '/staff/retail/expenses/new' };
    const offline = await made([item('a', 1, { ...REFUSED, request: undefined, entry: { ...EXPENSE.entry, fix } as unknown as OutboxItem['entry'] })]);
    show(offline);
    open();
    if (name === 'Discard') fireEvent.click(await screen.findByRole('button', { name }));
    const button = await screen.findByRole('button', { name });
    await act(async () => { fireEvent.click(button); fireEvent.click(button); });
    await waitFor(() => expect(offline.engine.snapshot().items).toEqual([]));
    await act(() => new Promise((done) => setTimeout(done, 20)));
    expect(offline.engine.snapshot().notSent).toBeUndefined();
    const sheet = document.querySelector<HTMLDialogElement>('dialog.sync-sheet')!;
    expect(sheet.textContent).not.toMatch(/already|could not be changed/);
    // Fix opens the form, so the list over it goes (issue #1844); Discard leaves the person in the list.
    expect(sheet.open).toBe(name === 'Discard');
  });

  it.each(['Fix', 'Discard'])('%s of an entry that another tab took off: said, also when the phone cannot be read after it', async (name) => {
    const fix = { draftName: 'expense:x', draft: {}, to: '/staff/retail/expenses/new' };
    const entry = { ...EXPENSE.entry, fix } as unknown as OutboxItem['entry'];
    for (const reads of [true, false]) {
      const offline = await made([item('a', 1, { ...REFUSED, request: undefined, entry })]);
      show(offline);
      open();
      await screen.findByRole('button', { name });
      await offline.store.settle(offline.scope, 'a', { how: 'fixed' });
      if (!reads) offline.store.outbox = () => Promise.reject(new Error('Test'));
      await act(async () => void fireEvent.click(screen.getByRole('button', { name })));
      if (name === 'Discard') await act(async () => void fireEvent.click(screen.getByRole('button', { name })));
      await waitFor(() => expect(screen.getByRole('dialog').textContent).toContain(reads ? 'This was put right already.' : 'This could not be changed. Try again.'));
      cleanup();
    }
  });

  it('gives the focus to the page when the button is gone as the list closes, and else to nobody but the browser', async () => {
    const offline = await made([item('a', 1, later)], { deps: { send: async () => ({ status: 201, body: { id: 's1' } }) } });
    show(offline, <main><SyncStatus /></main>);
    open();
    fireEvent(screen.getByRole('dialog'), new Event('close'));
    expect(document.activeElement?.tagName).not.toBe('MAIN');
    open();
    await act(() => offline.engine.syncNow());
    expect(document.querySelector('.sync-button')).toBeNull();
    fireEvent(document.querySelector('dialog')!, new Event('close'));
    expect(document.activeElement?.tagName).toBe('MAIN');
  });
});

describe('a shared phone', () => {
  // JUSTIFICATION-A3: the test issue #852 asks for, not a mechanism.
  it("says a sale and an entry another person's sign-in met are saved by their maker and sent when they sign in again, never to type them again (issue #852)", async () => {
    const send = vi.fn(async () => ({ status: 422, body: { code: 'idempotency_key_other_user', detail: 'Someone else in this business already used this Idempotency-Key. Nothing was saved; send the request again with a new key.' } }));
    const offline = testOffline(seller, { online: true, deps: { send, signedInAs: () => null } });
    if (!offline) throw new Error('a seller sells offline');
    const entry = item('e', 2, { request: undefined, method: undefined, totalMinor: 5000, entry: { kind: 'expense', path: '/api/v1/retail/expenses', body: {}, words: 'Expense, Transport' } });
    await withItems(offline, [item('a', 1), entry]);
    show(offline);
    await act(() => offline.engine.sync());
    expect(send).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: /waiting to sync/ }));
    const list = await screen.findByRole('list', { name: 'Waiting to sync' });
    const words = 'This was saved by Test Seller 01; it is sent when they sign in again.';
    expect(list.textContent?.split(words)).toHaveLength(3);
    expect(list.textContent).not.toMatch(/enter it again|re-?enter|type it again|new key|Not recorded/i);
    // Nothing to fix, send again or discard: it is kept as it is for its maker.
    for (const name of ['Fix', 'Send again', 'Discard']) expect(screen.queryByRole('button', { name })).toBeNull();
  });

  it('says how many sales another person left waiting on this phone', async () => {
    show(testOffline(seller, { online: true, othersWaiting: 2 }), <OthersWaitingNote />);
    expect(screen.getByTestId('others-waiting').textContent).toContain('2 sales from another person are waiting on this phone.');
    cleanup();
    show(testOffline(seller, { online: true }), <OthersWaitingNote />);
    expect(screen.queryByTestId('others-waiting')).toBeNull();
  });
});

describe('signing out with sales waiting', () => {
  it('says how many and keeps them on the phone when the person goes on', async () => {
    const offline = testOffline(seller, { online: false });
    if (!offline) throw new Error('a seller sells offline');
    await withItems(offline, [item('a', 1), item('b', 2), item('c', 3)]);
    const onSignOut = vi.fn();
    const view = show(offline, <SignOutWarning ask={0} onSignOut={onSignOut} />);
    expect(screen.getByTestId('sign-out-warning').hasAttribute('open')).toBe(false);
    view.rerender(
      <QueryClientProvider client={new QueryClient()}>
        <OfflineProvider value={offline}>
          <SignOutWarning ask={1} onSignOut={onSignOut} />
        </OfflineProvider>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(screen.getByTestId('sign-out-warning').hasAttribute('open')).toBe(true));
    expect(screen.getByText(/3 sales are waiting to sync\./)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Sync now', hidden: true }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Keep them and sign out', hidden: true }));
    expect(onSignOut).toHaveBeenCalledTimes(1);

    // The catalogue copy goes at sign-out; the outbox stays for the same person.
    await offline.store.putCatalogue(offline.scope, { pricesAsOf: 'x', products: {}, customers: [] });
    await offline.store.putProfile(offline.scope, seller);
    await offline.forget();
    expect(await offline.store.catalogue(offline.scope)).toBeNull();
    expect(await offline.store.profile(offline.scope)).toBeNull();
    expect(await offline.store.outbox(offline.scope)).toHaveLength(3);
    expect(waitingSentence(1)).toBe('1 sale is waiting to sync.');
  });
});

describe('signing out with a save that has no answer (issue #1734)', () => {
  const asked = (offline: ReturnType<typeof testOffline>, onSignOut: () => void) => show(offline, <SignOutWarning ask={1} noAnswer onSignOut={onSignOut} />);
  const press = (name: string) => fireEvent.click(screen.getByRole('button', { name, hidden: true }));

  it('asks, with nothing to sync, also of a person who does not sell', () => {
    const onSignOut = vi.fn();
    asked(null, onSignOut);
    expect(screen.getByTestId('sign-out-warning').hasAttribute('open')).toBe(true);
    expect(screen.getByRole('heading', { hidden: true }).textContent).toBe('A save has no answer yet');
    expect(screen.getByText('It may be recorded already. If you sign out, it stays on this phone for you to check.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Sync now', hidden: true })).toBeNull();
    press('Stay signed in');
    expect(onSignOut).not.toHaveBeenCalled();
    expect(screen.getByTestId('sign-out-warning').hasAttribute('open')).toBe(false);
    press('Sign out');
    expect(onSignOut).toHaveBeenCalledTimes(1);
  });

  it('is one dialog with the sales that wait', async () => {
    const offline = testOffline(seller, { online: false });
    if (!offline) throw new Error('a seller sells offline');
    await withItems(offline, [item('a', 1)]);
    asked(offline, vi.fn());
    expect(document.querySelectorAll('dialog')).toHaveLength(1);
    expect(screen.getByText(/1 sale is waiting to sync\./)).toBeTruthy();
    expect(screen.getByTestId('sign-out-warning').textContent).toContain(`${NO_ANSWER_TITLE}. ${NO_ANSWER_WORDS}`);
    expect(screen.getByRole('button', { name: 'Keep it and sign out', hidden: true })).toBeTruthy();
  });

  it.each([
    [1, 'A sale is still on this phone1 sale is waiting to sync. It has not reached the server yet.If you sign out, it stays on this phone. It is sent when you sign in here again.Sync nowKeep it and sign outCancel'],
    [2, 'Sales are still on this phone2 sales are waiting to sync. They have not reached the server yet.If you sign out, they stay on this phone. They are sent when you sign in here again.Sync nowKeep them and sign outCancel'],
  ])('speaks of one sale and of more as it should: %i', async (count, words) => {
    const offline = testOffline(seller, { online: false });
    if (!offline) throw new Error('a seller sells offline');
    await withItems(offline, [item('a', 1), item('b', 2)].slice(0, count));
    show(offline, <SignOutWarning ask={1} onSignOut={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('sign-out-warning').textContent).toBe(words));
  });
});

describe('the list of a manager (issue #1734)', () => {
  it.each([
    ['not_taken_after_retries', 'open', 'This may already be recorded. Send again to check; it is never recorded twice.'],
    // Nothing to press here while the seller's phone has to send it.
    ['not_taken_after_retries', 'retry', 'This may already be recorded, so check whether it was recorded before you enter it again.'],
    ['period_closed', 'open', 'Not recorded: Test words of the server.'],
  ])('of a sale another phone could not record: %s, %s', async (code, status, words) => {
    vi.spyOn(api, 'GET').mockImplementation((async (path: string) => ({
      data: { items: path.endsWith('/offline-failures') ? [{ id: 'f1', code, status, message: 'Test words of the server.', made_by: 'other', made_by_name: 'Test Seller', total_minor: 500, payment_method: 'cash' }] : [] },
      response: new Response(null, { status: 200 }),
    })) as never);
    const offline = testOffline({ ...mockMe('admin'), permissions: [...(mockMe('admin').permissions ?? []), 'retail.offline.resolve'] } as Me, { online: true });
    if (!offline) throw new Error('an owner sells offline');
    await withItems(offline, [item('a', 1)]);
    show(offline);
    fireEvent.click(screen.getByRole('button', { name: /waiting to sync/ }));
    const list = await screen.findByRole('list', { name: 'Sales other phones could not record' });
    expect(list.querySelector('.sync-reason')?.textContent).toBe(words);
    expect(list.textContent).toContain('Test words of the server.');
    expect(within(list).queryByRole('button', { name: 'Send it again' }) !== null).toBe(status === 'open');
    vi.restoreAllMocks();
  });
});

describe('deciding a refused sale (ADR-067 decision 11 d)', () => {
  it('leaves a seller or Supervisor their own sale for another manager, and lets an administrator discard theirs with a second reason', () => {
    expect(ownSaleRule('u2', 'u1', false)).toBe('decide');
    expect(ownSaleRule('u1', 'u1', false)).toBe('others');
    expect(ownSaleRule('u1', 'u1', true)).toBe('admin');
    expect(isAdmin({ roles: [{ role_key: 'retail_supervisor' }] })).toBe(false);
    expect(isAdmin({ roles: [{ role_key: 'tenant_admin' }] })).toBe(true);
    expect(discardReady('Typed twice', null)).toBe(true);
    expect(discardReady('no', null)).toBe(false);
    expect(discardReady('Typed twice', '')).toBe(false);
    expect(discardReady('Typed twice', 'typed TWICE ')).toBe(false);
    expect(discardReady('Typed twice', 'The buyer returned it')).toBe(true);
  });
});
