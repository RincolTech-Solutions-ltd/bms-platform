// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../api/client';
import type { Product } from '../api/retail';
import { ENTRY_ANSWER_MS } from './connectivity';
import { waiting, type OutboxItem } from './outbox';
import { memoryStore } from './store';

// The daily forms with no network (issue #812, ADR-067 decision 13): an expense, savings, banking, a withdrawal, a delivery
// (Buy stock), a stock move and usage or damage are each kept on the phone with their form's key while offline, the form
// shows Saved on this phone, and once online the entry is sent once, under that key, however often the outbox runs; an edit
// of a saved expense says it needs the internet and keeps nothing. Every request fails as with no network unless a test says
// otherwise. Fabricated people, items and amounts.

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
      createExpense: called('createExpense'),
      createSavings: called('createSavings'),
      createBanking: called('createBanking'),
      createWithdrawal: called('createWithdrawal'),
      createPurchase: called('createPurchase'),
      createTransfer: called('createTransfer'),
      createUsage: called('createUsage'),
      replaceExpense: called('replaceExpense'),
    },
  };
});

const { businessToday, daysBefore, RetailError } = await import('../api/retail');
const { showDate } = await import('../app/ui/PeriodPicker');
const { mockMe } = await import('../api/retail-mock');
const { StaffContext } = await import('../areas/staff/context');
const { ExpenseForm } = await import('../areas/staff/retail/expenses');
const { SavingsForm } = await import('../areas/staff/retail/savings');
const { BankingForm } = await import('../areas/staff/retail/banking');
const { WithdrawalForm } = await import('../areas/staff/retail/withdrawals');
const { RestockForm } = await import('../areas/staff/retail/restock');
const { TransferForm } = await import('../areas/staff/retail/transfer');
const { UsageForm } = await import('../areas/staff/retail/usage');
const { OfflineProvider } = await import('./offline-context');
const { testOffline } = await import('./test-kit');

const admin = mockMe('admin');
const uid = admin.user_id ?? '';
const branch = admin.branches?.[0]?.id ?? '';
const other = admin.branches?.find((b) => b.id !== branch && b.stocks_goods !== false)?.id ?? '';
const cable = { id: 'p1', code: 'TST-1', description: 'Test Cable 1', category: 'Test Wiring', unit: 'pc', qty: '40.000', active: true } as Product;

afterEach(() => {
  cleanup();
  online.mockReset();
  sessionStorage.clear();
});

/** A draft the form opens on, as a form left it in this tab, under its own key. */
function seed(name: string, key: string, draft: unknown) {
  sessionStorage.setItem(`retail-draft:${name}`, JSON.stringify({ key, draft }));
}

/** The answers of a server that records each key once: a repeated key answers the same record. */
function server() {
  const recorded = new Map<string, string>();
  const sends: OutboxItem[] = [];
  return {
    sends,
    recorded,
    send: async (item: OutboxItem) => {
      sends.push(item);
      if (!recorded.has(item.key)) recorded.set(item.key, `rec-${recorded.size + 1}`);
      return { status: 201, body: { id: recorded.get(item.key) } };
    },
  };
}

function mount(form: ReactNode, offline: ReturnType<typeof testOffline>, prime?: (client: QueryClient) => void, me: Me = admin) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['retail', 'expense-categories', true], [
    { id: 'c1', name: 'Test Transport', active: true, version: 1, items: [{ id: 'i1', name: 'Test Fuel', requires_explanation: false, active: true, version: 1 }] },
  ]);
  client.setQueryData(['retail', 'cash-parties'], []);
  // Buy stock's supplier list, as the phone keeps it for offline (read-cache.ts): every delivery names its supplier (issue #1045).
  client.setQueryData(['retail', 'suppliers'], [{ id: 's1', name: 'Test Supplier 01', active: true, version: 1 }]);
  prime?.(client);
  return render(
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch }}>
        <OfflineProvider value={offline}>{form}</OfflineProvider>
      </StaffContext.Provider>
    </QueryClientProvider>,
  );
}

const today = businessToday();

const FORMS = [
  {
    kind: 'expense', save: /^Save expense/, path: '/api/v1/retail/expenses',
    seed: () => seed(`expense:${uid}:${branch}`, 'k-expense', { date: today, categoryId: 'c1', itemId: 'i1', partyId: '', amount: '20000', explanation: '' }),
    form: () => <ExpenseForm branchId={branch} />,
    dateField: 'business_date',
  },
  {
    kind: 'savings', save: 'Save savings', path: '/api/v1/retail/savings',
    seed: () => seed(`savings:${uid}:${branch}`, 'k-savings', { date: today, amount: '', reason: '', other: '' }),
    form: () => <SavingsForm branchId={branch} />,
    prime: (client: QueryClient) => client.setQueryData(['retail', 'savings-suggestion', branch, today], { business_date: today, suggestion_token: 'tok-1', total_sold_minor: 0 }),
    dateField: 'business_date',
  },
  {
    kind: 'banking', save: /^Save banking/, path: '/api/v1/retail/bankings',
    seed: () => seed(`banking:${uid}:${branch}`, 'k-banking', { date: today, amount: '30000', reference: 'Test slip 1' }),
    form: () => <BankingForm branchId={branch} />,
    // Online the form waits for the cash expected before it saves.
    prime: (client: QueryClient) => client.setQueryData(['retail', 'banking-expected', branch, today], { business_date: today, cash_expected_minor: 30000, banked_so_far_minor: 0 }),
    dateField: 'business_date',
  },
  {
    kind: 'withdrawal', save: /^Save withdrawal/, path: '/api/v1/retail/withdrawals',
    seed: () => seed(`withdrawal:${uid}:${branch}`, 'k-withdrawal', { date: today, amount: '10000', purpose: 'Test float' }),
    form: () => <WithdrawalForm branchId={branch} />,
    dateField: 'business_date',
  },
  {
    kind: 'purchase', save: /^Save/, path: '/api/v1/retail/purchases',
    seed: () => seed(`restock:${uid}`, 'k-purchase', { supplierId: 's1', purchasedOn: today, method: 'cash', lines: [{ product: cable, cost: '100', sell: '150', qtyByBranch: { [branch]: '5' } }] }),
    form: () => <RestockForm />,
    dateField: undefined,
  },
  {
    // Buy again (third review of #839): Fix opens this form under its own draft name, on its purchase.
    kind: 'purchase', save: /^Save/, path: '/api/v1/retail/purchases',
    seed: () => seed(`restock-again:${uid}:r1`, 'k-purchase', { supplierId: 's1', purchasedOn: today, method: 'cash', lines: [{ product: cable, cost: '100', sell: '150', qtyByBranch: { [branch]: '5' } }] }),
    form: () => <RestockForm draftName={`restock-again:${uid}:r1`} fixSearch={{ again: 'r1' }} again />,
    dateField: undefined,
    fix: { draftName: `restock-again:${uid}:r1`, search: { again: 'r1' } },
  },
  {
    kind: 'transfer', save: /^(Move|Send|Save)/, path: '/api/v1/retail/transfers',
    seed: () => seed(`transfer:${uid}:${branch}`, 'k-transfer', { toBranchId: other, transferDate: today, note: '', lines: [{ product: cable, qty: '2' }] }),
    form: () => <TransferForm fromBranchId={branch} />,
    dateField: 'transfer_date',
  },
  {
    kind: 'usage', save: 'Record damage', path: '/api/v1/retail/usage',
    seed: () => seed(`usage:${uid}:${branch}`, 'k-usage', { kind: 'damaged', reason: 'Test breakage', lines: [{ product: cable, qty: '1' }] }),
    form: () => <UsageForm branchId={branch} />,
    dateField: 'occurred_on',
  },
] as const;

describe('a daily form with no network', () => {
  it.each(FORMS)('keeps the $kind on the phone and sends it once when back online', async (f) => {
    f.seed();
    const api = server();
    const offline = testOffline(admin, { online: false, deps: { send: api.send } });
    mount(f.form(), offline, 'prime' in f ? f.prime : undefined);
    expect(screen.getByTestId('offline-form-note')).toBeTruthy();
    const save = screen.getAllByRole('button', { name: f.save }).find((b) => b.getAttribute('type') === 'submit') as HTMLButtonElement;
    fireEvent.click(save);
    await screen.findByTestId('kept-on-phone');
    expect(screen.getByText('Waiting to be sent')).toBeTruthy();
    // Nothing went to the server: the form never called its online save.
    expect(online).not.toHaveBeenCalled();

    const [item] = offline?.engine.snapshot().items ?? [];
    expect(item?.entry?.kind).toBe(f.kind);
    expect(item?.entry?.path).toBe(f.path);
    expect(item?.key).toBe(`k-${f.kind}`);
    const body = item?.entry?.body as Record<string, unknown>;
    expect((body.offline as { occurred_at?: string }).occurred_at).toBe(item?.occurredAt);
    if (f.dateField) expect(body[f.dateField]).toBeUndefined();
    if ('fix' in f) expect(item?.entry?.fix).toMatchObject(f.fix);

    // Back online: sent once under the form's key, and a second run sends nothing more.
    offline?.connectivity.set(true);
    await act(async () => {
      await offline?.engine.syncNow();
      await offline?.engine.syncNow();
    });
    expect(api.sends.map((s) => s.key)).toEqual([`k-${f.kind}`]);
    expect(api.recorded.size).toBe(1);
    await waitFor(() => expect(screen.getByText('Sent. It is recorded.')).toBeTruthy());
  });

  it('keeps a delivery on the phone only once its supplier, chosen last, is there (issue #1045)', async () => {
    seed(`restock:${uid}`, 'k-supplier-last', { supplierId: '', purchasedOn: today, method: 'cash', lines: [{ product: cable, cost: '100', sell: '150', qtyByBranch: { [branch]: '5' } }] });
    const offline = testOffline(admin, { online: false });
    mount(<RestockForm />, offline);
    const save = screen.getAllByRole('button', { name: /^Save/ }).find((b) => b.getAttribute('type') === 'submit') as HTMLButtonElement;
    fireEvent.click(save);
    await new Promise((r) => setTimeout(r, 50));
    // Nothing is kept without a supplier: the field says so and has the focus, and the line stays.
    expect(offline?.engine.snapshot().items).toEqual([]);
    expect(screen.getByText('Choose the supplier.')).toBeTruthy();
    expect(document.activeElement?.id).toBe('supplier-open');
    expect(screen.getAllByText('Test Cable 1').length).toBeGreaterThan(0);
    // The list the phone kept is offered offline in the shared data picker (issue #1049), and a new supplier can be added
    // offline too (issue #1055, ADR-153).
    fireEvent.click(document.getElementById('supplier-open') as HTMLButtonElement);
    expect(within(screen.getByRole('listbox')).getAllByRole('option').map((o) => o.textContent)).toEqual(['Test Supplier 01', '+ Add a supplier']);
    fireEvent.click(screen.getByRole('option', { name: 'Test Supplier 01' }));
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    fireEvent.click(save);
    await screen.findByTestId('kept-on-phone');
    const [item] = offline?.engine.snapshot().items ?? [];
    expect(item?.key).toBe('k-supplier-last');
    expect((item?.entry?.body as Record<string, unknown>).supplier_id).toBe('s1');
    expect(online).not.toHaveBeenCalled();

    // Record another delivery: a fresh form that says nothing about the supplier until Save is pressed again (review of #1046).
    fireEvent.click(screen.getByRole('button', { name: 'Record another delivery' }));
    await waitFor(() => expect(document.getElementById('supplier-open')).toBeTruthy());
    expect(screen.queryByText('Choose the supplier.')).toBeNull();
    expect(document.getElementById('supplier-open')?.getAttribute('aria-invalid')).toBeNull();
  });

  // Issue #1041: an expense saved from the offline copy kept the phone's day, not the day its maker chose. The date box shows
  // offline, the chosen day goes with the entry, and the server's refusal of it is shown on the entry, never a silent new day.
  const manager: Me = { ...admin, permissions: (admin.permissions ?? []).filter((p) => p !== 'retail.entry.backdate') };
  const yesterday = daysBefore(today, 1);

  it('keeps the earlier day an expense was dated in the form, offline, and sends it with that day (issue #1041)', async () => {
    seed(`expense:${uid}:${branch}`, 'k-chosen', { date: yesterday, dateReason: '', categoryId: 'c1', itemId: 'i1', partyId: '', amount: '150000', explanation: '' });
    const api = server();
    const offline = testOffline(manager, { online: false, deps: { send: api.send } });
    mount(<ExpenseForm branchId={branch} />, offline, undefined, manager);
    expect(screen.getByTestId('offline-form-note')).toBeTruthy();
    expect((document.getElementById('expense-date') as HTMLInputElement).value).toBe(yesterday);
    expect(screen.getByTestId('expense-date-for').textContent).toMatch(/\(yesterday\)$/);
    expect(screen.queryByLabelText(/Why an earlier date/)).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: /^Save expense/ })[0] as HTMLButtonElement);
    await screen.findByTestId('kept-on-phone');
    const [item] = offline?.engine.snapshot().items ?? [];
    const body = item?.entry?.body as Record<string, unknown>;
    expect(body.business_date).toBe(yesterday);
    expect(body.date_reason).toBeUndefined();
    expect(item?.entry?.words).toContain(`for ${showDate(yesterday)}`);
    expect(screen.getByTestId('kept-on-phone').textContent).toContain(`for ${showDate(yesterday)}`);
    offline?.connectivity.set(true);
    await act(async () => {
      await offline?.engine.syncNow();
    });
    expect((api.sends[0]?.entry?.body as Record<string, unknown>).business_date).toBe(yesterday);
  });

  it('keeps the earlier day of savings offline, with that day\'s token kept on the phone (issue #1041)', async () => {
    seed(`savings:${uid}:${branch}`, 'k-chosen-savings', { date: yesterday, amount: '', reason: '', other: '' });
    // A day that was chosen: the form marks such a draft as begun.
    sessionStorage.setItem(`retail-draft-busy:savings:${uid}:${branch}`, '1');
    const offline = testOffline(manager, { online: false });
    mount(<SavingsForm branchId={branch} />, offline, (client) => client.setQueryData(['retail', 'savings-suggestion', branch, yesterday], { business_date: yesterday, suggestion_token: 'tok-yesterday', total_sold_minor: 0 }), manager);
    expect((document.getElementById('savings-date') as HTMLInputElement).value).toBe(yesterday);
    fireEvent.click(screen.getAllByRole('button', { name: /^Save savings/ }).find((b) => b.getAttribute('type') === 'submit') as HTMLButtonElement);
    await screen.findByTestId('kept-on-phone');
    const body = offline?.engine.snapshot().items[0]?.entry?.body as Record<string, unknown>;
    expect(body.business_date).toBe(yesterday);
    expect(body.suggestion_token).toBe('tok-yesterday');
  });

  it('sends a draft older than the 7 days as an entry of today, with the note under the box (issue #1041)', async () => {
    const old = daysBefore(today, 10);
    seed(`expense:${uid}:${branch}`, 'k-old', { date: old, dateReason: '', categoryId: 'c1', itemId: 'i1', partyId: '', amount: '150000', explanation: '' });
    const offline = testOffline(manager, { online: false });
    mount(<ExpenseForm branchId={branch} />, offline, undefined, manager);
    expect(screen.getByTestId('expense-date-for').textContent).toMatch(/\(today\)$/);
    expect(screen.getByText(new RegExp(`${showDate(old)} is not one of the last 7 days`))).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: /^Save expense/ })[0] as HTMLButtonElement);
    await screen.findByTestId('kept-on-phone');
    const body = offline?.engine.snapshot().items[0]?.entry?.body as Record<string, unknown>;
    expect(body.business_date).toBeUndefined();
  });

  it.each([
    ['date_not_today', 403, "You can enter the last 7 days. An older day is the owner's to enter."],
    ['day_closed', 422, "That day's till is closed. Ask the owner to enter it."],
    ['before_first_live_day', 422, "That day is before this shop's first day in the app."],
  ])('shows the server\'s refusal of a chosen day (%s) on the entry when the outbox is sent, with Fix (issue #1041)', async (code, status, words) => {
    const { EntryState } = await import('./entry-state');
    seed(`expense:${uid}:${branch}`, 'k-refused', { date: yesterday, dateReason: '', categoryId: 'c1', itemId: 'i1', partyId: '', amount: '150000', explanation: '' });
    // The server's own bodies (ApiException: a 403 whose detail is its field's words, a 422 validation_failed with the field
    // problem), which RetailOfflineEntriesClockIT asserts field by field; classifyEntry says the field's words once.
    const answer = { status, body: { code: status === 403 ? code : 'validation_failed', detail: status === 403 ? words : 'One or more fields are invalid.', errors: [{ field: 'business_date', code, message: words }] } };
    const offline = testOffline(manager, { online: false, deps: { send: async () => answer } });
    mount(<ExpenseForm branchId={branch} />, offline, undefined, manager);
    fireEvent.click(screen.getAllByRole('button', { name: /^Save expense/ })[0] as HTMLButtonElement);
    await screen.findByTestId('kept-on-phone');
    cleanup();
    offline?.connectivity.set(true);
    await act(async () => {
      await offline?.engine.syncNow();
    });
    const [refused] = offline?.engine.snapshot().items ?? [];
    // Kept on the phone with the server's words, never dropped and never sent again on another day.
    expect(refused?.state).toBe('failed');
    expect((refused?.entry?.body as Record<string, unknown>).business_date).toBe(yesterday);
    mount(<EntryState item={refused as OutboxItem} />, offline);
    expect(screen.getByText(`Not recorded: ${words}`)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Fix' })).toBeTruthy();
    // Fix opens the form on the day that was chosen.
    expect(refused?.entry?.fix?.draft).toMatchObject({ date: yesterday });
  });

  it('says an edit of a saved expense needs the internet, and keeps nothing', async () => {
    const offline = testOffline(admin, { online: false });
    const replaces = { id: 'e1', branch_id: branch, business_date: today, category_id: 'c1', item_id: 'i1', amount_minor: 5000 };
    mount(<ExpenseForm branchId={branch} replaces={replaces} />, offline);
    expect(screen.getByTestId('edit-needs-internet').textContent).toContain('Changing a saved entry needs the internet');
    const save = screen.getAllByRole('button').find((b) => b.getAttribute('type') === 'submit') as HTMLButtonElement;
    fireEvent.click(save);
    await new Promise((r) => setTimeout(r, 50));
    expect(offline?.engine.snapshot().items).toEqual([]);
    expect(online).not.toHaveBeenCalled();
  });

  // JUSTIFICATION-A3: the review of #839 asks that Fix never writes over a form with work in it; one test of both outcomes.
  it('opens a refused entry in its form with Fix, but never over a form that has work in it', async () => {
    const { EntryState } = await import('./entry-state');
    const { offlineEntry } = await import('./entries');
    const offline = testOffline(admin, { online: true });
    const name = `withdrawal:${uid}:${branch}`;
    const refused = {
      ...offlineEntry({ kind: 'withdrawal', key: 'k-fix', scope: offline?.scope ?? '', branchId: branch, branchName: 'Test Shop A', body: {}, now: new Date(), fix: { to: '/staff/retail/withdrawals', draftName: name, draft: { date: today, amount: '700', purpose: 'Test fix' } } }),
      state: 'failed' as const,
      error: { message: 'Check the amount.' },
    };
    await offline?.engine.queue(refused);
    // Another withdrawal is half typed in this tab.
    sessionStorage.setItem(`retail-draft:${name}`, JSON.stringify({ key: 'k-other', draft: { date: today, amount: '5', purpose: '' } }));
    sessionStorage.setItem(`retail-draft-busy:${name}`, '1');
    mount(<EntryState item={refused} />, offline);
    fireEvent.click(screen.getByRole('button', { name: 'Fix' }));
    await screen.findByText('That form has other work in it. Save or clear it first, then tap Fix again.');
    expect(offline?.engine.snapshot().items.map((i) => i.id)).toEqual(['k-fix']);
    expect(JSON.parse(sessionStorage.getItem(`retail-draft:${name}`) ?? '{}').key).toBe('k-other');
    // Cleared: Fix takes it off the phone and puts its draft back under a new key.
    sessionStorage.removeItem(`retail-draft:${name}`);
    sessionStorage.removeItem(`retail-draft-busy:${name}`);
    fireEvent.click(screen.getByRole('button', { name: 'Fix' }));
    await waitFor(() => expect(offline?.engine.snapshot().items).toEqual([]));
    const back = JSON.parse(sessionStorage.getItem(`retail-draft:${name}`) ?? '{}');
    expect(back.draft.purpose).toBe('Test fix');
    expect(back.key).not.toBe('k-fix');
  });

  // JUSTIFICATION-A3: the review of #1163 asks that an add refused for its buying price offers Fix or Discard; one test of each.
  it('asks the buying price in Fix of a Quick add kept with none, and offers only Discard when its maker may not see profit (issue #1161)', async () => {
    const { EntryState } = await import('./entry-state');
    const { offlineEntry } = await import('./entries');
    const offline = testOffline(admin, { online: false });
    const kept = (key: string, code: string, message: string) => ({
      ...offlineEntry({ kind: 'quick-add', key, scope: offline?.scope ?? '', branchId: branch, branchName: 'Test Shop A', body: { description: 'Test Kept Lamp', sell_minor: 3000, category_id: 'c1', qty: '2.000', branch_id: branch, client_ref: key }, detail: 'Test Kept Lamp', now: new Date() }),
      state: 'failed' as const,
      error: { code, message },
    });
    const refused = kept('k-cost', 'validation_failed', 'Type what you paid for one.');
    await offline?.engine.queue(refused);
    mount(<EntryState item={refused} />, offline);
    fireEvent.click(screen.getByRole('button', { name: 'Fix' }));
    const fix = await screen.findByTestId('new-item-fix');
    fireEvent.click(within(fix).getByRole('button', { name: 'Send it again' }));
    expect(within(fix).getByText('Type what you paid for one, in UGX.')).toBeTruthy();
    fireEvent.change(within(fix).getByLabelText(/^Buying price/), { target: { value: '2000' } });
    fireEvent.click(within(fix).getByRole('button', { name: 'Send it again' }));
    await waitFor(() => expect(offline?.engine.snapshot().items[0]?.state).not.toBe('failed'));
    expect(offline?.engine.snapshot().items[0]?.entry?.body).toMatchObject({ cost_minor: 2000, client_ref: 'k-cost' });
    cleanup();

    const noAccess = kept('k-403', 'add_item_needs_buying_prices', 'Only someone who sees the profit can add items. Ask the owner.');
    await offline?.engine.queue(noAccess);
    mount(<EntryState item={noAccess} />, offline);
    expect(screen.getByTestId('needs-cost-discard').textContent).toBe('Ask the owner to add this item, then Discard it here.');
    expect(screen.queryByRole('button', { name: 'Fix' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send again' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Discard' })).toBeTruthy();
  });

  // JUSTIFICATION-A3: issue #1865 takes the forced reason off this form too; one test of both settings.
  it('adds a new item whose name is taken on a tick while no reasons are asked for, and only with words while they are', async () => {
    const { EntryState } = await import('./entry-state');
    const { offlineEntry } = await import('./entries');
    const taken = (offline: ReturnType<typeof testOffline>, key: string) => ({
      ...offlineEntry({ kind: 'quick-add', key, scope: offline?.scope ?? '', branchId: branch, branchName: 'Test Shop A', body: { description: 'Test Kept Lamp', sell_minor: 3000, cost_minor: 2000, category_id: 'c1', branch_id: branch, client_ref: key }, detail: 'Test Kept Lamp', now: new Date() }),
      state: 'failed' as const,
      error: { code: 'duplicate_product_name', message: 'This product already exists: Test Kept Lamp (P009).' },
    });
    const fixOf = async (asks: boolean, key: string) => {
      const offline = testOffline(admin, { online: false });
      const item = taken(offline, key);
      await offline?.engine.queue(item);
      mount(<EntryState item={item} />, offline, undefined, { ...admin, require_change_reasons: asks });
      fireEvent.click(screen.getByRole('button', { name: 'Fix' }));
      const fix = within(await screen.findByTestId('new-item-fix'));
      return { fix, send: () => fireEvent.click(fix.getByRole('button', { name: 'Send it again' })), sent: () => offline?.engine.snapshot().items[0] };
    };
    const easy = await fixOf(false, 'k-same');
    fireEvent.click(easy.fix.getByRole('checkbox', { name: 'Add it anyway, it is a different item' }));
    easy.send();
    await waitFor(() => expect(easy.sent()?.entry?.body).toMatchObject({ duplicate_reason: 'Same name, different item' }));
    cleanup();

    const unticked = await fixOf(false, 'k-plain');
    unticked.send();
    await waitFor(() => expect(unticked.sent()?.state).not.toBe('failed'));
    expect(unticked.sent()?.entry?.body).not.toHaveProperty('duplicate_reason');
    cleanup();

    const asked = await fixOf(true, 'k-asked');
    expect(asked.fix.queryByRole('checkbox')).toBeNull();
    fireEvent.change(asked.fix.getByLabelText(/why it is a different item/), { target: { value: 'red' } });
    asked.send();
    expect(asked.fix.getByText(/at least 5 characters/)).toBeTruthy();
    expect(asked.sent()?.state).toBe('failed');
  });

  // JUSTIFICATION-A3: the third review of #839 asks for the closed till's words and for no Fix on an entry the server may hold.
  it('shows a closed till refusal in the server words, and offers no Fix when the server may have recorded it', async () => {
    const { EntryState } = await import('./entry-state');
    const { offlineEntry } = await import('./entries');
    const { GAVE_UP_CODE } = await import('./outbox');
    const closed = { status: 422, body: { code: 'validation_failed', detail: 'One or more fields are invalid.', errors: [{ field: 'offline.occurred_at', code: 'offline_day_closed', message: "That day's till is closed. Ask the owner to enter it." }] } };
    let answer: { status: number; body: unknown } = closed;
    const sends: string[] = [];
    const offline = testOffline(admin, { online: true, deps: { send: async (i: OutboxItem) => { sends.push(i.key); return answer; } } });
    const fix = { to: '/staff/retail/withdrawals', draftName: `withdrawal:${uid}:${branch}`, draft: { date: today, amount: '700', purpose: '' } };
    await offline?.engine.queue(offlineEntry({ kind: 'withdrawal', key: 'k-closed', scope: offline?.scope ?? '', branchId: branch, branchName: 'Test Shop A', body: {}, now: new Date(), fix }));
    await act(async () => {
      await offline?.engine.syncNow();
    });
    const [refused] = offline?.engine.snapshot().items ?? [];
    mount(<EntryState item={refused as OutboxItem} />, offline);
    expect(screen.getByText("Not recorded: That day's till is closed. Ask the owner to enter it.")).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Fix' })).toBeTruthy();
    cleanup();
    const gaveUp = { ...(refused as OutboxItem), error: { code: GAVE_UP_CODE, message: 'The server did not take this entry after 5 tries.' } };
    await offline?.engine.queue(gaveUp);
    mount(<EntryState item={gaveUp} />, offline);
    expect(screen.queryByRole('button', { name: 'Fix' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull();
    expect(screen.getByText('This may already be recorded. Send again to check; it is never recorded twice.')).toBeTruthy();
    // Send again goes under the same key: the server answers that key once, never a second record.
    answer = { status: 201, body: { id: 'rec-1' } };
    sends.length = 0;
    fireEvent.click(screen.getByRole('button', { name: 'Send again' }));
    await waitFor(() => expect(sends).toEqual(['k-closed']));
    await waitFor(() => expect(offline?.engine.snapshot().items[0]?.state).toBe('sent'));
  });

  it('never keeps a delivery opened from Edit on the phone, even one voided already that Edit enters again', async () => {
    seed(`restock-again:${uid}:r1`, 'k-edit', { supplierId: 's1', purchasedOn: today, method: 'cash', lines: [{ product: cable, cost: '100', sell: '150', qtyByBranch: { [branch]: '5' } }] });
    const offline = testOffline(admin, { online: false });
    mount(<RestockForm draftName={`restock-again:${uid}:r1`} fixSearch={{ edit: 'r1' }} fromEdit again />, offline);
    expect(screen.getByTestId('edit-needs-internet')).toBeTruthy();
    const save = screen.getAllByRole('button').find((b) => b.getAttribute('type') === 'submit') as HTMLButtonElement;
    fireEvent.click(save);
    await new Promise((r) => setTimeout(r, 50));
    expect(offline?.engine.snapshot().items).toEqual([]);
    expect(online).not.toHaveBeenCalled();
    cleanup();
    // Online, and the connection drops during the save (fifth review of #839): an error on the form, nothing kept.
    const { markDropped } = await import('../api/client');
    online.mockImplementation(() => Promise.reject(markDropped(new TypeError('Failed to fetch'))));
    const connected = testOffline(admin, { online: true });
    mount(<RestockForm draftName={`restock-again:${uid}:r1`} fixSearch={{ edit: 'r1' }} fromEdit again />, connected);
    fireEvent.click(screen.getAllByRole('button', { name: /^Save/ }).find((b) => b.getAttribute('type') === 'submit') as HTMLButtonElement);
    await waitFor(() => expect(online).toHaveBeenCalledWith('createPurchase', expect.anything(), 'k-edit'));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByTestId('kept-on-phone')).toBeNull();
    expect(connected?.engine.snapshot().items).toEqual([]);
    expect(screen.getAllByRole('alert').some((a) => a.classList.contains('alert-danger'))).toBe(true);
  });

  // JUSTIFICATION-A3: the lead's decision on the fourth review of #839 for a lost entry; one test of both refusals.
  it('offers a lost entry only Send again on its first refusal, and Fix once the server refuses its key again', async () => {
    const { EntryState } = await import('./entry-state');
    const { offlineEntry } = await import('./entries');
    const refusal = { status: 422, body: { code: 'validation_failed', detail: 'One or more fields are invalid.', errors: [{ field: 'amount_minor', message: 'Check the amount.' }] } };
    const sends: string[] = [];
    const offline = testOffline(admin, { online: true, deps: { send: async (i: OutboxItem) => { sends.push(i.key); return refusal; } } });
    const fix = { to: '/staff/retail/withdrawals', draftName: `withdrawal:${uid}:${branch}`, draft: { date: today, amount: '700', purpose: '' } };
    await offline?.engine.queue(offlineEntry({ kind: 'withdrawal', key: 'k-lost-2', scope: offline?.scope ?? '', branchId: branch, branchName: 'Test Shop A', body: { amount_minor: 700 }, now: new Date(), fix, lost: true }));
    await act(async () => {
      await offline?.engine.syncNow();
    });
    const once = offline?.engine.snapshot().items[0] as OutboxItem;
    mount(<EntryState item={once} />, offline);
    expect(screen.getByText('This may already be recorded. Send again to check; it is never recorded twice.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Fix' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Send again' }));
    await waitFor(() => expect(sends).toEqual(['k-lost-2', 'k-lost-2']));
    await waitFor(() => expect(offline?.engine.snapshot().items[0]?.refusals).toBe(2));
    cleanup();
    mount(<EntryState item={offline?.engine.snapshot().items[0] as OutboxItem} />, offline);
    expect(screen.getByText('Not recorded: Check the amount.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Fix' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Discard' })).toBeTruthy();
  });

  // JUSTIFICATION-A3: the three tests issue #844 asks for, for every daily form, not a mechanism.
  it.each(FORMS)('online, keeps the $kind on the phone before its request goes and leaves nothing waiting once answered (issue #844)', async (f) => {
    f.seed();
    const send = vi.fn();
    const offline = testOffline(admin, { online: true, deps: { send } });
    if (!offline) throw new Error('an administrator keeps entries');
    let onPhone: OutboxItem[] = [];
    online.mockImplementation(async () => {
      onPhone = await offline.store.outbox(offline.scope);
      // In flight from the form: the sync engine sends nothing and nothing is counted as waiting.
      await offline.engine.syncNow();
      expect(waiting(offline.engine.snapshot().items, offline.engine.snapshot().formHeld)).toEqual([]);
      return { id: 'rec-1' };
    });
    mount(f.form(), offline, 'prime' in f ? f.prime : undefined);
    fireEvent.click(screen.getAllByRole('button', { name: f.save }).find((b) => b.getAttribute('type') === 'submit') as HTMLButtonElement);
    await waitFor(() => expect(online).toHaveBeenCalledTimes(1));
    await waitFor(async () => expect(await offline.store.outbox(offline.scope)).toEqual([]));
    expect(onPhone.map((i) => [i.key, i.entry?.kind])).toEqual([[`k-${f.kind}`, f.kind]]);
    expect(onPhone[0]?.formUntil).toBeGreaterThan(Date.now());
    expect(offline.engine.snapshot().items).toEqual([]);
    expect(send).not.toHaveBeenCalled();
    expect(screen.queryByTestId('kept-on-phone')).toBeNull();
  });

  it.each(FORMS.filter((f) => ['expense', 'banking'].includes(f.kind)))('never says that the $kind is on the phone when the phone did not take it (issue #1793)', async (f) => {
    f.seed();
    const offline = testOffline(admin, { online: false });
    if (!offline) throw new Error('an administrator keeps entries');
    const taken = vi.spyOn(offline.engine, 'queue').mockResolvedValue(false);
    mount(f.form(), offline, 'prime' in f ? f.prime : undefined);
    fireEvent.click(screen.getAllByRole('button', { name: f.save }).find((b) => b.getAttribute('type') === 'submit') as HTMLButtonElement);
    expect(await screen.findByText('Not saved on this phone. Try again.')).toBeTruthy();
    expect(taken).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('kept-on-phone')).toBeNull();
  });

  // Issue #1793: the other tab's entry came on the phone under this key just before this one was put there, after the form had read the outbox.
  describe.each(FORMS.filter((f) => ['expense', 'banking', 'withdrawal'].includes(f.kind)))('online, a $kind that another tab put on the phone meanwhile', (f) => {
    async function savedElsewhere(change: object) {
      f.seed();
      const offline = testOffline(admin, { online: true });
      if (!offline) throw new Error('an administrator keeps entries');
      const add = offline.store.addItem;
      vi.spyOn(offline.store, 'addItem').mockImplementationOnce(async (item) => {
        await offline.store.putItem({ ...item, formUntil: undefined, entry: { ...item.entry!, body: { ...item.entry!.body, ...change } } });
        return add(item);
      });
      online.mockResolvedValue({ id: 'rec-1' });
      mount(f.form(), offline, 'prime' in f ? f.prime : undefined);
      const save = () => fireEvent.click(screen.getAllByRole('button', { name: f.save }).find((b) => b.getAttribute('type') === 'submit') as HTMLButtonElement);
      save();
      return { offline, save };
    }
    const keySent = () => online.mock.calls.map((call) => call[call.length - 1] as string);

    it('and changed: nothing goes, the form says so, and the next tap sends it under a new key', async () => {
      const { offline, save } = await savedElsewhere({ amount_minor: 777 });
      expect(await screen.findByText(/^Not saved\. This form already saved another entry on this phone: .* If this is one more, save it again\.$/)).toBeTruthy();
      expect(online).not.toHaveBeenCalled();
      save();
      await waitFor(() => expect(online).toHaveBeenCalledTimes(1));
      expect(keySent()[0]).not.toBe(`k-${f.kind}`);
      expect((await offline.store.outbox(offline.scope)).map((i) => [i.key, i.entry?.body.amount_minor])).toContainEqual([`k-${f.kind}`, 777]);
    });

    it('and unchanged: it goes under its own key', async () => {
      await savedElsewhere({});
      await waitFor(() => expect(online).toHaveBeenCalledTimes(1));
      expect(keySent()).toEqual([`k-${f.kind}`]);
    });
  });

  it.each(FORMS)('online, takes the $kind back off the phone when the server refuses it (issue #844)', async (f) => {
    f.seed();
    const send = vi.fn();
    const offline = testOffline(admin, { online: true, deps: { send } });
    if (!offline) throw new Error('an administrator keeps entries');
    online.mockRejectedValue(new RetailError('Test refusal: the amount is not allowed.', 422, 'validation_failed'));
    mount(f.form(), offline, 'prime' in f ? f.prime : undefined);
    fireEvent.click(screen.getAllByRole('button', { name: f.save }).find((b) => b.getAttribute('type') === 'submit') as HTMLButtonElement);
    expect(await screen.findByText(/Test refusal: the amount is not allowed./)).toBeTruthy();
    await waitFor(async () => expect(await offline.store.outbox(offline.scope)).toEqual([]));
    await act(() => offline.engine.syncNow());
    expect(send).not.toHaveBeenCalled();
    expect(screen.queryByTestId('kept-on-phone')).toBeNull();
  });

  it.each(FORMS)('leaves the $kind on the phone when the app is killed during the wait, and the next start sends it once (issue #844)', async (f) => {
    f.seed();
    const offline = testOffline(admin, { online: true });
    if (!offline) throw new Error('an administrator keeps entries');
    online.mockImplementation(() => new Promise(() => {}));
    mount(f.form(), offline, 'prime' in f ? f.prime : undefined);
    fireEvent.click(screen.getAllByRole('button', { name: f.save }).find((b) => b.getAttribute('type') === 'submit') as HTMLButtonElement);
    await waitFor(() => expect(online).toHaveBeenCalledTimes(1));
    cleanup();
    const api = server();
    const next = testOffline(admin, { store: offline.store, online: true, deps: { send: api.send, now: () => Date.now() + ENTRY_ANSWER_MS + 60_000 } });
    await next?.engine.load();
    await next?.engine.sync();
    await next?.engine.sync();
    expect(api.sends.map((s) => [s.key, s.entry?.kind, s.entry?.lost])).toEqual([[`k-${f.kind}`, f.kind, true]]);
    expect(next?.engine.snapshot().items[0]?.state).toBe('sent');
  });

  it('still sends an entry online when the phone cannot write it at save, and keeps it after no answer (issue #844)', async () => {
    seed(`withdrawal:${uid}:${branch}`, 'k-full', { date: today, amount: '10000', purpose: 'Test float' });
    const store = memoryStore();
    const add = store.addItem;
    let fails = 1;
    store.addItem = (item) => (fails-- > 0 ? Promise.reject(new DOMException('The phone is full.', 'QuotaExceededError')) : add(item));
    const offline = testOffline(admin, { online: true, store });
    if (!offline) throw new Error('an administrator keeps entries');
    const { markDropped } = await import('../api/client');
    online.mockImplementation(() => Promise.reject(markDropped(new TypeError('Failed to fetch'))));
    mount(<WithdrawalForm branchId={branch} />, offline);
    fireEvent.click(screen.getAllByRole('button', { name: /^Save withdrawal/ })[0] as HTMLButtonElement);
    await screen.findByTestId('kept-on-phone');
    expect(online).toHaveBeenCalledTimes(1);
    expect((await store.outbox(offline.scope)).map((i) => [i.key, i.entry?.lost, i.formUntil])).toEqual([['k-full', true, undefined]]);
  });

  it('keeps an entry whose answer was lost online under the same key and body, so the server records it once', async () => {
    seed(`withdrawal:${uid}:${branch}`, 'k-lost', { date: today, amount: '10000', purpose: 'Test float' });
    const api = server();
    const offline = testOffline(admin, { online: true, deps: { send: api.send } });
    const { markDropped } = await import('../api/client');
    // The request reached the server and the answer was lost on the way back.
    online.mockImplementation(() => {
      void api.send({ key: 'k-lost' } as OutboxItem);
      return Promise.reject(markDropped(new TypeError('Failed to fetch')));
    });
    mount(<WithdrawalForm branchId={branch} />, offline);
    fireEvent.click(screen.getAllByRole('button', { name: /^Save withdrawal/ })[0] as HTMLButtonElement);
    await screen.findByTestId('kept-on-phone');
    const [item] = offline?.engine.snapshot().items ?? [];
    expect(item?.key).toBe('k-lost');
    // Sent as it went online plus when it was made (second review of #839): the key covers the request without that block,
    // so the server answers the key it already holds, and a request that never arrived is dated the day it was made.
    const body = item?.entry?.body as Record<string, unknown>;
    expect((body.offline as { occurred_at?: string }).occurred_at).toBe(item?.occurredAt);
    expect(body.amount_minor).toBe(10000);
    await act(async () => {
      await offline?.engine.syncNow();
    });
    expect(api.recorded.size).toBe(1);
  });
});
