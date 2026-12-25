// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRootRoute, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import { businessToday, daysBefore, retail, type Advance, type Banking, type Expense } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';
import { AdvancesScreen } from './advances';
import { BankingRecords } from './banking';
import { ExpenseRecords } from './expenses';
import { dayName } from './sales-days-state';

// The cash lists (issue #1513, ADR-228): the total of the days first, then the newest day as its records and each earlier day as one
// row; a record is one row with no button on it, and opens in place with everything known about it and Void or Delete at its end.
// Fabricated names and amounts; the query cache is filled first.

const me = { ...mockMe('admin'), tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
const branch = me.branches?.[0]?.id ?? '';
const today = businessToday();
const from = daysBefore(today, 29);
const back = (n: number) => daysBefore(today, n);

beforeEach(() => {
  window.scrollTo = () => undefined;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
  localStorage.clear();
  sessionStorage.clear();
});

function draw(node: ReactElement, seed: (c: QueryClient) => void, who: Me = me, path = '/staff/retail/banking') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  seed(client);
  window.history.replaceState(null, '', path);
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory({ initialEntries: [path] }) });
  return render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={client}><StaffContext.Provider value={{ me: who, branch }}>{node}</StaffContext.Provider></QueryClientProvider>
    </RouterContextProvider>,
  );
}

const banked = (id: string, day: string, amount: number, more: Partial<Banking> = {}): Banking => ({ id, branch_id: branch, business_date: day, amount_minor: amount, by_name: 'Test Admin 01', voided: false, ...more });
const bankings: Banking[] = [
  banked('b1', today, 7000, { reference: 'REF-1', flag: 'shortfall', difference_minor: -500, expected_minor: 7500 }),
  banked('b2', today, 1000, { voided: true, void_reason: 'Entered twice' }),
  banked('b3', back(2), 4000, { reference: 'REF-3' }),
  banked('b4', back(3), 2000),
  banked('b5', back(3), 3000, { historical: true }),
];
const seedBankings = (c: QueryClient) => c.setQueryData(['retail', 'bankings', [branch], from, today], bankings);
const figure = () => document.querySelector('.key-figure')?.textContent ?? '';
const rowsOf = (name: string) => within(screen.getByRole('list', { name })).getAllByRole('button').map((r) => r.textContent);

describe('a cash list', () => {
  it('opens on the total of the days, then the newest day as records and each earlier day as one row, with no button on a row', () => {
    draw(<BankingRecords />, seedBankings);
    expect(figure()).toMatch(/UGX 16,000.*4 banking records, .*1 voided, not counted, 1 from the old app/);
    const newest = rowsOf(dayName(today, today));
    expect(newest).toHaveLength(2);
    expect(newest[0]).toMatch(/^Reference REF-1 .*UGX 7,000 Less than expected/);
    expect(newest[1]).toMatch(/UGX 1,000 Voided/);
    const earlier = rowsOf('Earlier days');
    // A day with one record is that record, with no step in between.
    expect(earlier[0]).toMatch(/Reference REF-3.*UGX 4,000/);
    expect(earlier[1]).toMatch(/2 banking records.*UGX 5,000/);
    expect(document.querySelector('.btn-danger, .list-row button')).toBeNull();
    expect(screen.queryByText(/^Void/, { selector: 'button *' })?.textContent ?? 'Voided').toBe('Voided');
  });

  it('opens a record with what is known of it, voids it from there once, and says so', async () => {
    const run = vi.spyOn(retail, 'voidBanking').mockResolvedValue({} as never);
    const said = vi.fn();
    draw(<BankingRecords onVoided={said} />, seedBankings);
    fireEvent.click(screen.getByRole('button', { name: /Reference REF-1/ }));
    const record = screen.getByTestId('cash-record');
    expect(document.activeElement).toBe(record);
    expect(new URLSearchParams(window.location.search).get('record')).toBe('b1');
    expect(record.textContent).toMatch(/Bank referenceREF-1.*Expected to bankUGX 7,500/);
    expect(record.textContent).toContain('Test Admin 01');
    fireEvent.click(within(record).getByRole('button', { name: 'Void this banking record' }));
    fireEvent.change(within(record).getByLabelText(/Why is this banking record being voided/), { target: { value: 'Wrong amount' } });
    fireEvent.click(within(record).getByRole('button', { name: 'Confirm void' }));
    await waitFor(() => expect(said).toHaveBeenCalledWith('Banking record voided.'));
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith('b1', 'Wrong amount', expect.any(String));
  });

  it('offers no Void on a voided or an imported record, nor to a person who may not void', () => {
    for (const [id, who] of [['b2', me], ['b5', me], ['b1', { ...me, permissions: ['retail.cashbook.read', 'retail.banking.record'] } as Me]] as const) {
      draw(<BankingRecords />, seedBankings, who, `/staff/retail/banking?record=${id}`);
      expect(screen.getByTestId('cash-record').textContent, id).toMatch(/UGX/);
      expect(screen.queryByRole('button', { name: /^Void this/ }), id).toBeNull();
      if (id === 'b2') expect(screen.getByTestId('cash-record').textContent).toContain('Entered twice');
      cleanup();
    }
  });

  it('opens a day of several records whole, with its own total', () => {
    draw(<BankingRecords />, seedBankings);
    fireEvent.click(screen.getByRole('button', { name: /2 banking records.*UGX 5,000/ }));
    expect(figure()).toContain('UGX 5,000');
    expect(rowsOf(dayName(back(3), today))).toHaveLength(2);
    expect(screen.queryByRole('list', { name: 'Earlier days' })).toBeNull();
    expect(new URLSearchParams(window.location.search).get('on')).toBe(back(3));
  });

  it('shows ten records of a busy day, then the rest behind one row', () => {
    draw(<BankingRecords />, (c) => c.setQueryData(['retail', 'bankings', [branch], from, today], Array.from({ length: 14 }, (_, i) => banked(`x${i}`, today, 1000 + i))));
    expect(rowsOf(dayName(today, today))).toHaveLength(11);
    fireEvent.click(screen.getByRole('button', { name: /See all 14 banking records/ }));
    expect(rowsOf(dayName(today, today))).toHaveLength(14);
  });

  it('shows the days a link names, and an expense opens with Edit and Delete at its end', () => {
    const expense: Expense = { id: 'e1', branch_id: branch, business_date: back(40), amount_minor: 4000, category_name: 'Transport', item_name: 'Fuel', party_name: 'Test Vendor 01', explanation: 'To the bank', paid_from: 'savings', voided: false };
    draw(<ExpenseRecords />, (c) => c.setQueryData(['retail', 'expenses', [branch], back(40), back(40)], [expense]), me, `/staff/retail/expenses?day=${back(40)}&branch=${branch}`);
    const row = screen.getByRole('button', { name: /^Fuel Transport, for Test Vendor 01 UGX 4,000 from savings/ });
    fireEvent.click(row);
    const record = screen.getByTestId('cash-record');
    expect(record.textContent).toContain('ExplanationTo the bank');
    expect(within(record).getByRole('button', { name: 'Edit this expense' })).toBeTruthy();
    expect(within(record).getByRole('button', { name: 'Delete this expense' }).getAttribute('aria-expanded')).toBe('false');
  });
});

describe('Advances', () => {
  const advance = (id: string, no: string, day: string, owes: number, party = 'p1', more: Partial<Advance> = {}): Advance => ({
    id, advance_no: no, branch_id: branch, business_date: day, party_id: party, party_name: party === 'p1' ? 'Test Owner 01' : 'Test Staff 01', principal_minor: 9000, repaid_minor: 9000 - owes, balance_minor: owes, voided: false, ...more,
  });
  const open = [advance('a1', 'ADV-000001', today, 4000), advance('a2', 'ADV-000002', back(50), 9000), advance('a3', 'ADV-000003', back(2), 1000, 'p2')];
  const seed = (c: QueryClient) => {
    c.setQueryData(['retail', 'cash-parties'], [{ id: 'p1', name: 'Test Owner 01', kind: 'owner', contact: '0700 000 017' }]);
    c.setQueryData(['retail', 'advances', [branch], true, undefined, undefined], open);
    c.setQueryData(['retail', 'advances', [branch], false, from, today], [open[0], open[2], advance('a4', 'ADV-000004', back(3), 0)]);
    c.setQueryData(['retail', 'advances-report', [branch]], { balance_minor: 14000, items: [
      { party_id: 'p2', party_name: 'Test Staff 01', count: 1, principal_minor: 9000, repaid_minor: 8000, balance_minor: 1000, oldest_advance_date: back(2) },
      { party_id: 'p1', party_name: 'Test Owner 01', count: 2, principal_minor: 18000, repaid_minor: 5000, balance_minor: 13000, oldest_advance_date: back(50) },
    ] });
  };

  it('opens on what is owed and who owes it, the most first; the person has Call one tap further', () => {
    draw(<AdvancesScreen />, seed, me, '/staff/retail/advances');
    expect(figure()).toMatch(/UGX 14,000/);
    expect(rowsOf('Who owes').map((r) => r?.slice(0, 13))).toEqual(['Test Owner 01', 'Test Staff 01']);
    fireEvent.click(screen.getByRole('button', { name: /^Test Owner 01/ }));
    expect(screen.getByRole('link', { name: 'Call Test Owner 01' })).toBeTruthy();
    // The oldest first: it is the one to ask for.
    expect(rowsOf('Advances still owing').map((r) => /ADV-\d+/.exec(r ?? '')?.[0])).toEqual(['ADV-000002', 'ADV-000001']);
  });

  it('lists every advance with a balance, the largest first, whatever its day', () => {
    draw(<AdvancesScreen />, seed, me, '/staff/retail/advances?tab=owing');
    expect(document.querySelector('.rh-days')).toBeNull();
    expect(figure()).toMatch(/UGX 14,000/);
    expect(rowsOf('Each advance').map((r) => /ADV-\d+/.exec(r ?? '')?.[0])).toEqual(['ADV-000002', 'ADV-000001', 'ADV-000003']);
  });

  it('says under All advances what older ones still owe, one tap from Still owing', () => {
    draw(<AdvancesScreen />, seed, me, '/staff/retail/advances?tab=all');
    expect(figure()).toMatch(/UGX 27,000.*3 advances, .*UGX 5,000 still owed/);
    fireEvent.click(screen.getByRole('button', { name: /^1 advance from other days still owes .*UGX 9,000/ }));
    expect(screen.getByRole('radio', { name: 'Still owing' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('list', { name: 'Each advance' })).toBeTruthy();
  });
});
