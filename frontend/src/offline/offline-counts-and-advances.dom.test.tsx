// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Advance, StockRow } from '../api/retail';
import type { OutboxItem } from './outbox';

// The last slice of issue #1055 (ADR-154, FR-RET-114, NFR-OFF-16): Count stock reviews and keeps the whole count on the phone
// with no network and sends it once online; a refused count comes back on Count stock with Fix; an advance kept on the phone
// is repaid there and the repayment goes after it; what stays online says so before the person starts. Every request fails as
// with no network. Fabricated names.

vi.setConfig({ testTimeout: 20000 });
vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))));

const online = vi.fn();
vi.mock('../api/retail', async (original) => {
  const real = await original<typeof import('../api/retail')>();
  const called = (name: string) => (...a: unknown[]) => online(name, ...a);
  return {
    ...real,
    retail: {
      ...real.retail,
      createAdvance: called('createAdvance'),
      createRepayment: called('createRepayment'),
      createStocktake: called('createStocktake'),
      listOpenStocktakes: async () => [],
      voidSale: called('voidSale'),
    },
  };
});

const { businessToday } = await import('../api/retail');
const { mockMe } = await import('../api/retail-mock');
const { StaffContext } = await import('../areas/staff/context');
const { AdvanceForm, RepaymentForm } = await import('../areas/staff/retail/advances');
const { NEVER_ONLINE, StocktakePage } = await import('../areas/staff/retail/stocktake');
const { COUNT_FIX_DRAFT } = await import('../areas/staff/retail/count-save-state');
const { VoidAction } = await import('../areas/staff/retail/cash-ui');
const { OfflineProvider } = await import('./offline-context');
const { offlineEntry } = await import('./entries');
const { EntryState } = await import('./entry-state');
const { testOffline } = await import('./test-kit');
const { rememberOnline } = await import('./connectivity');

const admin = mockMe('admin');
const uid = admin.user_id ?? '';
const branch = admin.branches?.[0]?.id ?? '';
const today = businessToday();

// A phone that counts has been online with this app: the server's time of its last answered ping is kept.
beforeEach(() => rememberOnline(new Date(Date.now() - 3_600_000).toUTCString()));

afterEach(() => {
  cleanup();
  online.mockReset();
  sessionStorage.clear();
  localStorage.clear();
});

const sheet: StockRow[] = [
  { product_id: 'p1', code: 'TST-1', description: 'Test Soap', unit: 'pc', qty: '10' },
  { product_id: 'p2', code: 'TST-2', description: 'Test Rice', unit: 'kg', qty: '4' },
];

function server(refuse?: (item: OutboxItem) => { status: number; body: unknown } | undefined) {
  const recorded = new Map<string, string>();
  const sends: OutboxItem[] = [];
  return {
    sends,
    send: async (item: OutboxItem) => {
      sends.push(item);
      const no = refuse?.(item);
      if (no) return no;
      if (!recorded.has(item.key)) recorded.set(item.key, `rec-${recorded.size + 1}`);
      return { status: 201, body: { id: recorded.get(item.key) } };
    },
  };
}

function mount(form: ReactNode, offline: ReturnType<typeof testOffline>, prime?: (client: QueryClient) => void, me = admin) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['retail', 'cash-parties'], [{ id: 'o1', name: 'Test Owner 01', kind: 'owner', active: true }]);
  client.setQueryData(['retail', 'stock', branch, '', false], sheet);
  prime?.(client);
  return render(
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch }}>
        <OfflineProvider value={offline}>{form}</OfflineProvider>
      </StaffContext.Provider>
    </QueryClientProvider>,
  );
}

const submit = (name: string | RegExp) => {
  const button = screen.getAllByRole('button', { name: typeof name === 'string' ? new RegExp(`^${name}`) : name }).find((b) => b.getAttribute('type') === 'submit') as HTMLButtonElement;
  fireEvent.click(button);
};

async function countOffline(value: string) {
  const box = await screen.findByLabelText('Test Soap (pc)');
  fireEvent.change(box, { target: { value } });
  fireEvent.blur(box);
  fireEvent.click(screen.getByRole('button', { name: /Review the count/ }));
  const anyway = screen.queryByRole('button', { name: 'Review the count anyway' });
  if (anyway) fireEvent.click(anyway);
  // A count far below the records is asked about first (issue #353), never blocking.
  const confirm = screen.queryByRole('button', { name: 'Confirm' });
  if (confirm) {
    fireEvent.click(confirm);
    fireEvent.click(screen.getByRole('button', { name: /Review the count/ }));
  }
  await screen.findByTestId('count-phone-review');
}

describe('Count stock with no network (issue #1055, ADR-154)', () => {
  it('reviews the difference on the phone, keeps the whole count, and sends it once online, committed', async () => {
    const api = server();
    const offline = testOffline(admin, { online: false, deps: { send: api.send } });
    mount(<StocktakePage />, offline);
    await countOffline('8');
    // The phone's copy is what the count is compared with, said so.
    expect(screen.getByText('-2')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save the count' }));
    await screen.findByTestId('kept-on-phone');
    expect(online).not.toHaveBeenCalled();
    const [item] = offline?.engine.snapshot().items ?? [];
    expect(item?.entry?.kind).toBe('stocktake');
    expect(item?.entry?.path).toBe('/api/v1/retail/stocktakes');
    expect(item?.entry?.body).toMatchObject({ branch_id: branch, commit: true, acknowledged: [], lines: [{ product_id: 'p1', counted_qty: '8.000' }] });
    expect((item?.entry?.body.offline as { occurred_at?: string }).occurred_at).toBe(item?.occurredAt);
    expect(item?.entry?.fix).toMatchObject({ to: '/staff/retail/stocktake', draftName: COUNT_FIX_DRAFT, draft: { branchId: branch, counts: { p1: '8' } } });

    offline?.connectivity.set(true);
    await act(async () => {
      await offline?.engine.syncNow();
      await offline?.engine.syncNow();
    });
    expect(api.sends.map((s) => s.key)).toEqual([item?.key]);
    await waitFor(() => expect(screen.getByText('Sent. It is recorded.')).toBeTruthy());
  });

  it('sends a blind counter\'s count straight to the owner, never showing the phone\'s review (review of #1071, ADR-158)', async () => {
    const seller = mockMe('sales');
    const offline = testOffline(seller, { online: false });
    mount(<StocktakePage />, offline, undefined, seller);
    const box = await screen.findByLabelText('Test Soap (pc)');
    fireEvent.change(box, { target: { value: '8' } });
    fireEvent.blur(box);
    fireEvent.click(screen.getByRole('button', { name: 'Send to the owner (1 counted)' }));
    const anyway = screen.queryByRole('button', { name: 'Send to the owner anyway' });
    if (anyway) fireEvent.click(anyway);
    const confirm = screen.queryByRole('button', { name: 'Confirm' });
    if (confirm) {
      fireEvent.click(confirm);
      fireEvent.click(screen.getByRole('button', { name: 'Send to the owner (1 counted)' }));
    }
    await screen.findByTestId('kept-on-phone');
    // The review, which shows what the app holds, never appeared; the count is kept whole, for the server to put to the owner.
    expect(screen.queryByTestId('count-phone-review')).toBeNull();
    expect(screen.queryByText('System')).toBeNull();
    const [item] = offline?.engine.snapshot().items ?? [];
    // Issue #1874: no commit is asked for, so a right to save gained before it is sent brings the review back.
    expect(item?.entry?.body).toMatchObject({ branch_id: branch, commit: false, acknowledged: [], lines: [{ product_id: 'p1', counted_qty: '8.000' }] });
    expect(online).not.toHaveBeenCalled();
  });

  it('keeps when the phone was last online at the review, even when a ping is answered before Save (review of #1059, round 3)', async () => {
    rememberOnline('Tue, 08 Dec 2026 07:00:00 GMT');
    const offline = testOffline(admin, { online: false });
    mount(<StocktakePage />, offline);
    await countOffline('8');
    // A colleague's sale may come after the review; one ping answered now must not move the window past it.
    rememberOnline(new Date().toUTCString());
    fireEvent.click(screen.getByRole('button', { name: 'Save the count' }));
    await screen.findByTestId('kept-on-phone');
    const [item] = offline?.engine.snapshot().items ?? [];
    expect((item?.entry?.body.offline as { online_as_of?: string }).online_as_of).toBe('2026-12-08T07:00:00.000Z');
  });

  it('never reviews a count on a phone that has not been online with this app, so it is never judged from Save (round 4)', async () => {
    localStorage.clear();
    const offline = testOffline(admin, { online: false });
    mount(<StocktakePage />, offline);
    const box = await screen.findByLabelText('Test Soap (pc)');
    fireEvent.change(box, { target: { value: '8' } });
    fireEvent.blur(box);
    fireEvent.click(screen.getByRole('button', { name: /Review the count/ }));
    const anyway = screen.queryByRole('button', { name: 'Review the count anyway' });
    if (anyway) fireEvent.click(anyway);
    expect((await screen.findByText(NEVER_ONLINE)).getAttribute('role')).toBe('alert');
    expect(screen.queryByTestId('count-phone-review')).toBeNull();
  });

  it('asks a tick for a big drop on the phone too, and sends the ticked line as acknowledged', async () => {
    const offline = testOffline(admin, { online: false });
    mount(<StocktakePage />, offline);
    await countOffline('1');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Yes, Test Soap is right' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save the count' }));
    await screen.findByTestId('kept-on-phone');
    const [item] = offline?.engine.snapshot().items ?? [];
    expect(item?.entry?.body.acknowledged).toEqual(['p1']);
  });

  it('a count refused because stock changed since says so in plain words, and Fix brings the counts back to check', async () => {
    const detail = 'After this count was made on the phone, someone else recorded stock of Test Soap (2 out) at this branch, so the count may no longer match the shelf.';
    const api = server(() => ({ status: 409, body: { code: 'stock_changed_since_count', detail } }));
    const offline = testOffline(admin, { online: false, deps: { send: api.send } });
    mount(<StocktakePage />, offline);
    await countOffline('8');
    fireEvent.click(screen.getByRole('button', { name: 'Save the count' }));
    await screen.findByTestId('kept-on-phone');
    offline?.connectivity.set(true);
    await act(async () => {
      await offline?.engine.syncNow();
    });
    const [item] = offline?.engine.snapshot().items ?? [];
    expect(item?.state).toBe('failed');
    expect(item?.error?.message).toBe(detail);
    cleanup();
    mount(<EntryState item={item as OutboxItem} />, offline);
    fireEvent.click(screen.getByRole('button', { name: 'Fix' }));
    await waitFor(() => expect(sessionStorage.getItem(`retail-draft:${COUNT_FIX_DRAFT}`)).not.toBeNull());
    expect(offline?.engine.snapshot().items).toHaveLength(0);
    cleanup();
    // Review of #1059: a count already in progress on the device is kept, the counts brought back merged in.
    // Round 2: Soap recounted on the device after the refused count keeps its newer count; the stale 8 never comes back over it.
    localStorage.setItem(`bms.count.${window.location.host}.${branch}.${uid}`, JSON.stringify({ counts: { p2: '3', p1: '7' }, packCounts: {}, listed: ['p2', 'p1'], done: ['p2', 'p1'], at: { p2: Date.now() - 1000, p1: Date.now() } }));
    mount(<StocktakePage />, offline);
    // The server's words name the items to check.
    expect((await screen.findByTestId('count-fix')).textContent).toContain('Test Soap (2 out)');
    // Soap, named in the refusal, comes back to be counted again; the device's newer recount of it stays.
    expect((screen.getByLabelText('Test Soap (pc)') as HTMLInputElement).value).toBe('7');
    expect((screen.getByLabelText('Test Rice (kg)') as HTMLInputElement).value).toBe('3');
  });
});

describe('Fix after the counter\'s own sale was released (review of #1059, round 4)', () => {
  it('brings a counted item this phone sold after the count back empty, so the count never undoes the sale', async () => {
    const detail = 'After this count was made on the phone, someone else recorded stock of Test Rice (1 out) at this branch.';
    const api = server((i) => (i.entry?.kind === 'stocktake' ? { status: 409, body: { code: 'stock_changed_since_count', detail } } : undefined));
    const offline = testOffline(admin, { online: false, deps: { send: api.send } });
    mount(<StocktakePage />, offline);
    const soap = await screen.findByLabelText('Test Soap (pc)');
    fireEvent.change(soap, { target: { value: '10' } });
    fireEvent.blur(soap);
    const rice = screen.getByLabelText('Test Rice (kg)');
    fireEvent.change(rice, { target: { value: '4' } });
    fireEvent.blur(rice);
    fireEvent.click(screen.getByRole('button', { name: /Review the count/ }));
    await screen.findByTestId('count-phone-review');
    fireEvent.click(screen.getByRole('button', { name: 'Save the count' }));
    await screen.findByTestId('kept-on-phone');
    // Ten minutes later the counter sells 3 Soap on the phone; the sale goes even though the count is refused.
    const [kept] = offline?.engine.snapshot().items ?? [];
    await offline?.engine.queue({ ...(kept as OutboxItem), id: 'sale-1', key: 'sale-1', entry: undefined, occurredAt: new Date(Date.now() + 600_000).toISOString(), request: { branch_id: branch, payment_method: 'cash', lines: [{ product_id: 'p1', qty: '3' }] } as never });
    offline?.connectivity.set(true);
    await act(async () => {
      await offline?.engine.syncNow();
      await offline?.engine.syncNow();
    });
    const count = offline?.engine.snapshot().items.find((i) => i.entry?.kind === 'stocktake');
    expect(count?.state).toBe('failed');
    expect(offline?.engine.snapshot().items.find((i) => i.id === 'sale-1')?.state).toBe('sent');
    cleanup();
    mount(<EntryState item={count as OutboxItem} />, offline);
    fireEvent.click(screen.getByRole('button', { name: 'Fix' }));
    await waitFor(() => expect(sessionStorage.getItem(`retail-draft:${COUNT_FIX_DRAFT}`)).not.toBeNull());
    cleanup();
    mount(<StocktakePage />, offline);
    await screen.findByTestId('count-fix');
    // Soap, sold after the count, and Rice, named in the refusal, both come back empty to be counted again.
    expect((screen.getByLabelText('Test Soap (pc)') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('Test Rice (kg)') as HTMLInputElement).value).toBe('');
  });
});

describe('a count fixed online (review of #1059, round 5)', () => {
  it('sends the line carried over with the refused count\'s times, and a line counted again without them', async () => {
    const detail = 'After this count was made on the phone, someone else recorded stock of Test Rice (1 out) at this branch.';
    const api = server((i) => (i.entry?.kind === 'stocktake' ? { status: 409, body: { code: 'stock_changed_since_count', detail } } : undefined));
    const offline = testOffline(admin, { online: false, deps: { send: api.send } });
    mount(<StocktakePage />, offline);
    for (const [label, value] of [['Test Soap (pc)', '10'], ['Test Rice (kg)', '4']] as const) {
      const box = await screen.findByLabelText(label);
      fireEvent.change(box, { target: { value } });
      fireEvent.blur(box);
    }
    fireEvent.click(screen.getByRole('button', { name: /Review the count/ }));
    await screen.findByTestId('count-phone-review');
    fireEvent.click(screen.getByRole('button', { name: 'Save the count' }));
    await screen.findByTestId('kept-on-phone');
    const original = (offline?.engine.snapshot().items[0]?.entry?.body.offline ?? {}) as { occurred_at?: string; online_as_of?: string };
    offline?.connectivity.set(true);
    await act(async () => {
      await offline?.engine.syncNow();
    });
    const count = offline?.engine.snapshot().items.find((i) => i.entry?.kind === 'stocktake');
    cleanup();
    mount(<EntryState item={count as OutboxItem} />, offline);
    fireEvent.click(screen.getByRole('button', { name: 'Fix' }));
    await waitFor(() => expect(sessionStorage.getItem(`retail-draft:${COUNT_FIX_DRAFT}`)).not.toBeNull());
    cleanup();
    mount(<StocktakePage />, offline);
    await screen.findByTestId('count-fix');
    const rice = screen.getByLabelText('Test Rice (kg)');
    fireEvent.change(rice, { target: { value: '3' } });
    fireEvent.blur(rice);
    fireEvent.click(screen.getByRole('button', { name: /Review the count/ }));
    // Online, a count with a carried line is still reviewed on the phone, so it is sent with that line's times.
    await screen.findByTestId('count-phone-review');
    fireEvent.click(screen.getByRole('button', { name: 'Save the count' }));
    await waitFor(() => expect(online).toHaveBeenCalledWith('createStocktake', expect.anything(), expect.anything()));
    const body = online.mock.calls.find((c) => c[0] === 'createStocktake')?.[1] as { lines: { product_id: string; since?: unknown }[]; offline?: unknown };
    expect(body.lines.find((l) => l.product_id === 'p1')?.since).toEqual({ occurred_at: original.occurred_at, online_as_of: original.online_as_of });
    expect(body.lines.find((l) => l.product_id === 'p2')?.since).toBeUndefined();
    expect(body.offline).toBeDefined();
  });
});

describe('an advance kept on the phone, repaid there (issue #1055, ADR-154)', () => {
  it('lists the kept advance for a repayment, and sends the advance first and the repayment after it, once each', async () => {
    const api = server();
    const offline = testOffline(admin, { online: false, deps: { send: api.send } });
    sessionStorage.setItem(`retail-draft:advance:${uid}:${branch}`, JSON.stringify({ key: 'k-adv', draft: { date: today, partyId: 'o1', takenById: '', principal: '30000', purpose: '' } }));
    mount(<AdvanceForm branchId={branch} />, offline);
    submit('Save advance');
    await screen.findByTestId('kept-on-phone');
    const [kept] = offline?.engine.snapshot().items ?? [];
    expect(kept?.entry?.body.client_ref).toBe('k-adv');
    cleanup();

    mount(<RepaymentForm branchId={branch} />, offline, (client) => client.setQueryData(['retail', 'advances', 'open'], [] as Advance[]));
    expect(screen.getByTestId('repay-offline-list').textContent).toContain('one saved on this phone');
    const select = screen.getByLabelText('Advance being repaid') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'k-adv' } });
    fireEvent.change(document.getElementById('repay-amount') as HTMLInputElement, { target: { value: '10000' } });
    submit('Save repayment');
    await screen.findByTestId('kept-on-phone');
    const repayment = offline?.engine.snapshot().items.find((i) => i.entry?.kind === 'repayment');
    expect(repayment?.entry?.path).toBe('/api/v1/retail/advances/k-adv/repayments');
    expect(await screen.findByTestId('waits-on')).toBeTruthy();

    offline?.connectivity.set(true);
    await act(async () => {
      await offline?.engine.syncNow();
      await offline?.engine.syncNow();
    });
    expect(api.sends.map((s) => s.entry?.kind)).toEqual(['advance', 'repayment']);
  });

  it('a refused advance put right in its form was fixed, not discarded, for any tab that still has it (issue #1734)', async () => {
    const offline = testOffline(admin, { online: false })!;
    const draft = { date: today, partyId: 'o1', takenById: '', principal: '30000', purpose: '', clientRef: 'ref-1' };
    const body = { branch_id: branch, party_id: 'o1', principal_minor: 20_000, client_ref: 'ref-1' };
    const refused = offlineEntry({ kind: 'advance', key: 'k-old', scope: offline.scope, branchId: branch, branchName: 'Test Shop A', body, now: new Date() });
    await offline.engine.queue({ ...refused, state: 'failed', error: { code: 'validation_failed', message: 'Test refusal.' } });
    sessionStorage.setItem(`retail-draft:advance:${uid}:${branch}`, JSON.stringify({ key: 'k-new', draft }));
    mount(<AdvanceForm branchId={branch} />, offline);
    submit('Save advance');
    await screen.findByTestId('kept-on-phone');
    await waitFor(() => expect(offline.engine.snapshot().items.map((i) => i.id)).toEqual(['k-new']));
    expect(offline.engine.snapshot().settled).toEqual({ 'k-old': 'fixed' });
  });
});

describe('what stays online says so before the person starts (issue #1055, ADR-154)', () => {
  it('shows no Void button offline, only that it needs the internet', () => {
    const offline = testOffline(admin, { online: false });
    mount(<VoidAction what="expense" run={async () => undefined} />, offline);
    expect(screen.queryByRole('button', { name: 'Void' })).toBeNull();
    expect(screen.getByTestId('online-only').textContent).toBe('Voiding this expense needs the internet. It is not kept on this phone. Connect, then do it here.');
  });

  it('shows the Void button online', () => {
    const offline = testOffline(admin, { online: true });
    mount(<VoidAction what="expense" run={async () => undefined} />, offline);
    expect(screen.getByRole('button', { name: 'Void' })).toBeTruthy();
  });
});
