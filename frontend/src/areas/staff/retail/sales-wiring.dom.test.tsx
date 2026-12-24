// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { creditByLevels, pickShow, salesByLevels } from '../../../test-utils/sales-levels';
import { retail, type Sale } from '../../../api/retail';
import { createMockRetail, mockMe } from '../../../api/retail-mock';
import { ALL_BRANCHES } from '../../../auth/branch';
import { StaffContext } from '../context';
import { chainUser, writeChain } from './sales-chain-state';
import { AllSales, CreditSales, SaleList } from './sales';

// The record-payment and void actions are wired into the screens (issues #326 and #327): the lists show them on their rows, an opened sale
// shows both, and a payment makes the list read the sale again. These fail if a list stops passing `action`, if OpenSale stops mounting an
// action, or if the refresh after a payment is removed. The retail adapter is the fabricated mock; names and amounts are made up.

vi.setConfig({ testTimeout: 20000 });

let api: ReturnType<typeof createMockRetail>;
beforeEach(() => {
  api = createMockRetail();
  Object.assign(retail, api);
  // The remembered drill-down place (issue #1019) is real localStorage: without this, a day already opened by an
  // earlier test in this file is found again here instead of the years this test means to open.
  localStorage.clear();
  salesByLevels(mockMe('admin'));
  // These lists are grouped by the chain the person chose; this file uses year, month, day so a day's sales are the bottom (issue #341).
  writeChain(chainUser(mockMe('admin')), 'all', ['year', 'month', 'day']);
  writeChain(chainUser(mockMe('admin')), 'credit', ['year', 'month', 'day']);
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.restoreAllMocks();
});

const admin = mockMe('admin');

function screenOf(node: ReactElement) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me: admin, branch: ALL_BRANCHES }}>{node}</StaffContext.Provider>
    </QueryClientProvider>,
  );
}

// The lists are grouped by year, month and day (issue #328), one level at a time (issue #1019): a day's sales load when
// the day is chosen. Taps the first real group (never All) at each screen in turn until the screen shows rows instead
// of more groups, as a person would by tapping down the list.
async function openEveryGroup() {
  await waitFor(() => expect(document.querySelector('.rt-drill-list .list-row')).not.toBeNull());
  for (let guard = 0; guard < 20; guard++) {
    await waitFor(() => expect(document.querySelector('.loading')).toBeNull());
    const rows = [...document.querySelectorAll<HTMLButtonElement>('.rt-drill-list > li > button.list-row')];
    const real = rows.find((b) => !/^All\b/.test(b.textContent ?? ''));
    if (!real) break;
    fireEvent.click(real);
    await waitFor(() => expect(document.querySelector('.loading')).toBeNull());
  }
}

// The mock's own newest credit sale (3 days back) is paid off in full; only an older one still owes. One screen at a
// time (issue #1019) shows only one group's rows at once, so finding the one that owes tries each group in turn
// (deepest first), backing out of one with nothing to show for it and trying the next, instead of assuming the first.
async function findRecordPayment(): Promise<boolean> {
  await waitFor(() => expect(document.querySelector('.rt-drill-list .list-row')).not.toBeNull());
  const realRows = () => [...document.querySelectorAll<HTMLButtonElement>('.rt-drill-list > li > button.list-row')].filter((b) => !/^All\b/.test(b.textContent ?? ''));
  async function visit(): Promise<boolean> {
    await waitFor(() => expect(document.querySelector('.loading')).toBeNull());
    if (screen.queryAllByRole('button', { name: 'Record payment' }).length > 0) return true;
    const count = realRows().length;
    for (let i = 0; i < count; i++) {
      const row = realRows()[i];
      if (!row) continue;
      fireEvent.click(row);
      await waitFor(() => expect(document.querySelector('.loading')).toBeNull());
      if (await visit()) return true;
      // Back is one history step (issue #1075): wait until the address is back on this level.
      const depth = () => (JSON.parse(new URLSearchParams(window.location.search).get('drill') ?? '[]') as unknown[]).length;
      const deeper = depth();
      window.history.back();
      await waitFor(() => expect(depth()).toBe(deeper - 1));
      await waitFor(() => expect(realRows().length).toBe(count));
      await waitFor(() => expect(document.querySelector('.loading')).toBeNull());
    }
    return false;
  }
  return visit();
}

describe('SaleList passes each sale to its action', () => {
  const rows: Sale[] = [
    { id: 'a', sale_no: 'S-1', payment_method: 'credit', status: 'completed', sale_date: '2026-10-10', total_minor: 100, paid_minor: 0, balance_minor: 100 },
    { id: 'b', sale_no: 'S-2', payment_method: 'cash', status: 'completed', sale_date: '2026-10-11', total_minor: 200, paid_minor: 200, balance_minor: 0 },
  ];

  it('renders the action under every row, with that row\'s sale', () => {
    screenOf(<SaleList items={rows} today="2026-10-19" onOpen={() => undefined} action={(s) => <i data-testid="row-action">{s.id}</i>} />);
    expect(screen.getAllByTestId('row-action').map((n) => n.textContent)).toEqual(['a', 'b']);
  });

  it('renders no action when none is given', () => {
    screenOf(<SaleList items={rows} today="2026-10-19" onOpen={() => undefined} />);
    expect(screen.queryByTestId('row-action')).toBeNull();
  });
});

describe('the Credit sales list', () => {
  it('offers Record payment on the rows that owe, and refreshes the list after a payment', async () => {
    creditByLevels();
    const list = vi.spyOn(retail, 'listSales');
    screenOf(<CreditSales />);
    // Still owing is the flat list of exactly the sales with something left to pay (the mock's newest credit sale is
    // paid off in full), so there is no year, month or day to open first.
    pickShow('All credit sales', 'Still owing');
    const buttons = await screen.findAllByRole('button', { name: 'Record payment' });
    expect(buttons.length).toBeGreaterThan(0);
    const calls = list.mock.calls.length;
    const row = buttons[0]?.closest('li') as HTMLElement;
    const owedBefore = within(row).getByText(/still owes/i).textContent;
    fireEvent.click(buttons[0] as HTMLElement);
    fireEvent.change(within(row).getByLabelText('Amount received'), { target: { value: '1000' } });
    fireEvent.click(within(row).getByRole('button', { name: 'Save payment' }));
    await waitFor(() => expect(list.mock.calls.length).toBeGreaterThan(calls));
    await waitFor(() => expect(screen.getAllByText(/still owes/i).map((n) => n.textContent)).not.toContain(owedBefore));
  });

  it('exports the debts on screen with the Show filter and the search, and the chain with its level (issue #1319)', async () => {
    const { exportsClient } = await import('../../../app/ui/ExportButton');
    const run = { id: 'run-1', export_key: 'retail.export.credit_sales', format: 'xlsx', status: 'queued', file_name: 'Credit sales.xlsx' };
    const create = vi.spyOn(exportsClient, 'create').mockResolvedValue(run);
    vi.spyOn(exportsClient, 'get').mockResolvedValue(run);
    creditByLevels();
    screenOf(<CreditSales />);
    // The chain: the level on screen.
    fireEvent.click(await screen.findByRole('button', { name: 'Export' }));
    fireEvent.click(await screen.findByRole('button', { name: /Excel/ }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0]?.[0]).toBe('retail.export.credit_sales');
    expect(create.mock.calls[0]?.[2]).toMatchObject({ level: 'year' });
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // Still owing: the flat list's own Export carries the Show filter.
    pickShow('All credit sales', 'Still owing');
    await screen.findAllByRole('button', { name: 'Record payment' });
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    fireEvent.click(await screen.findByRole('button', { name: /Excel/ }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(create).toHaveBeenLastCalledWith('retail.export.credit_sales', 'xlsx', { owing: 'owing' });
  });

  it('opens a sale with its payment buttons', async () => {
    creditByLevels();
    screenOf(<CreditSales />);
    pickShow('All credit sales', 'Still owing');
    const owing = (await screen.findAllByRole('button', { name: 'Record payment' }))[0]?.closest('li') as HTMLElement;
    fireEvent.click(within(owing).getByRole('button', { name: /^Open the sale/ }));
    expect(await screen.findByRole('button', { name: 'Mark as paid' })).toBeTruthy();
  });
});

describe('the All sales list', () => {
  it('offers Record payment on its credit rows', async () => {
    screenOf(<AllSales />);
    expect(await findRecordPayment()).toBe(true);
    expect((await screen.findAllByRole('button', { name: 'Record payment' })).length).toBeGreaterThan(0);
  });

  it('shows Delete this sale on an opened cash sale, and keeps it marked Deleted with the reason (issue #830)', async () => {
    screenOf(<AllSales />);
    await openEveryGroup();
    const rows = (await screen.findAllByRole('button', { name: /^Open the sale/ })).map((b) => b.closest('li') as HTMLElement);
    const cashRow = rows.find((li) => within(li).queryByText('Cash', { selector: 'strong' })) as HTMLElement;
    fireEvent.click(within(cashRow).getByRole('button', { name: /^Open the sale/ }));
    // Edit and delete are used now and then: one tap away, on the sale itself (issue #1509).
    fireEvent.click(await screen.findByText('Edit or delete'));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete this sale' }));
    expect(screen.getByTestId('void-sale-question').textContent).toMatch(/^Delete this sale\? The stock goes back/);
    fireEvent.change(screen.getByLabelText(/Why\? \(optional\)/), { target: { value: 'Rung up twice' } });
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete it' }));
    expect(await screen.findByText('Deleted because')).toBeTruthy();
    expect(screen.getByText('Rung up twice')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Delete this sale' })).toBeNull();
  });
});
