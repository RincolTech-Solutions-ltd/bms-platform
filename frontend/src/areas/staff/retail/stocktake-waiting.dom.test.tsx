// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StockRow, Stocktake } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';

// Issue #1069, owner requirements of 12 Dec (ADR-157): the owner, a branch manager and a supervisor see the app's number while
// counting, Sales stay blind; a count by anyone without retail.stocktake.commit is sent to the owner and waits; the owner lists
// the waiting counts, answers each line that differs (Use the count or Keep the app number), approves, or sends the count back
// with a note; a manager never sees Approve. Fabricated names and amounts.

vi.setConfig({ testTimeout: 20000 });

const listStock = vi.fn();
const createStocktake = vi.fn();
const commitStocktake = vi.fn();
const sendBackStocktake = vi.fn();
const getStocktake = vi.fn();
const waitingStocktakes = vi.fn();
const ownStocktakes = vi.fn();
const stocktakeExpected = vi.fn();
const unfinishedStocktakes = vi.fn();

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return { ...real, Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a> };
});

vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return {
    ...real,
    retail: {
      ...real.retail,
      listStock: (...a: unknown[]) => listStock(...a), createStocktake: (...a: unknown[]) => createStocktake(...a),
      commitStocktake: (...a: unknown[]) => commitStocktake(...a), sendBackStocktake: (...a: unknown[]) => sendBackStocktake(...a),
      getStocktake: (...a: unknown[]) => getStocktake(...a), waitingStocktakes: (...a: unknown[]) => waitingStocktakes(...a),
      ownStocktakes: (...a: unknown[]) => ownStocktakes(...a), stocktakeExpected: (...a: unknown[]) => stocktakeExpected(...a),
      unfinishedStocktakes: (...a: unknown[]) => unfinishedStocktakes(...a),
    },
  };
});

const { StocktakePage } = await import('./stocktake');

const reset = () => {
  for (const f of [listStock, createStocktake, commitStocktake, sendBackStocktake, getStocktake, waitingStocktakes, ownStocktakes, stocktakeExpected, unfinishedStocktakes]) f.mockReset();
  waitingStocktakes.mockResolvedValue([]);
  ownStocktakes.mockResolvedValue([]);
  unfinishedStocktakes.mockResolvedValue([]);
  stocktakeExpected.mockResolvedValue([{ product_id: 'S-1', expected_qty: '12.000' }, { product_id: 'T-1', expected_qty: '5.000' }]);
};
reset();

afterEach(() => {
  cleanup();
  reset();
  localStorage.clear();
});

const COUNT = 'retail.stocktake.count';
const COMMIT = 'retail.stocktake.commit';
const SEE = 'retail.stocktake.see_expected';
const row = (code: string, description: string, qty: string): StockRow => ({ product_id: code, code, description, category: 'Soaps', unit: 'piece', qty, negative: false, sell_minor: 1500 });
const soap = row('S-1', 'Test Soap', '12.000');
const salt = row('T-1', 'Test Salt', '5.000');

type Me = ReturnType<typeof mockMe>;
const withPermissions = (me: Me, drop: string[], add: string[]): Me => {
  const permissions = [...(me.permissions ?? []).filter((p) => !drop.includes(p)), ...add];
  const scope = { all_branches: true, branch_ids: [] };
  return { ...me, permissions, permission_scopes: Object.fromEntries(permissions.map((p) => [p, me.permission_scopes?.[p] ?? scope])) };
};
/** The roles as V163 and V164 seed them, on the mock session. */
const owner = (): Me => withPermissions(mockMe('admin'), [], [COUNT]);
const manager = (): Me => withPermissions(mockMe('admin'), [COMMIT], [COUNT]);
const supervisor = (): Me => withPermissions(mockMe('sales'), [], [SEE]);
const seller = (): Me => mockMe('sales');

function openAs(me: Me) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me, branch: me.branches?.[0]?.id ?? '' }}>
        <StocktakePage />
      </StaffContext.Provider>
    </QueryClientProvider>,
  );
}
const EMPTY = 'No items yet. Find an item above, scan it, or count it in the list below.';
const type = (id: string, value: string) => fireEvent.change(document.getElementById(`count-${id}`) as HTMLInputElement, { target: { value } });

const waitingCount: Stocktake = {
  id: 'w1', branch_id: 'b', status: 'waiting', created_at: new Date().toISOString(), created_by: 'u-manager', counted_by_name: 'Test Manager 01',
  lines: [
    { product_id: 'S-1', code: 'S-1', description: 'Test Soap', expected_qty: '12.000', counted_qty: '10.000', variance_qty: '-2.000', kept_app_number: false },
    { product_id: 'T-1', code: 'T-1', description: 'Test Salt', expected_qty: '5.000', counted_qty: '2.000', variance_qty: '-3.000', kept_app_number: false },
    { product_id: 'L-1', code: 'L-1', description: 'Test Lamp', expected_qty: '4.000', counted_qty: '4.000', variance_qty: '0.000', kept_app_number: false },
  ],
  version: 1,
};
const summary = { id: 'w1', branch_id: 'b', status: 'waiting', created_at: waitingCount.created_at, created_by: 'u-manager', counted_by_name: 'Test Manager 01', lines: 3, differences: 2 };

describe('who sees the app number while counting', () => {
  it.each([['the owner', owner], ['a branch manager', manager], ['a supervisor', supervisor]])('shows %s In the app beside each item', async (_who, me) => {
    listStock.mockResolvedValue([soap, salt]);
    openAs(me());
    expect((await screen.findByTestId('count-app-S-1')).textContent).toContain('In the app: 12 pieces');
  });

  it('keeps a seller blind and never asks for the app number', async () => {
    listStock.mockResolvedValue([soap, salt]);
    openAs(seller());
    await screen.findByText(EMPTY);
    type('S-1', '10');
    expect(screen.queryByTestId('count-app-S-1')).toBeNull();
    expect(stocktakeExpected).not.toHaveBeenCalled();
  });
});

describe('a count by someone without commit waits for the owner', () => {
  it.each([['a seller', seller], ['a branch manager', manager]])('sends the count of %s to the owner, and says it is waiting', async (_who, me) => {
    listStock.mockResolvedValue([soap, salt]);
    createStocktake.mockResolvedValue({ ...waitingCount, lines: waitingCount.lines?.slice(0, 1) });
    openAs(me());
    await screen.findByText(EMPTY);
    type('S-1', '10');
    fireEvent.blur(document.getElementById('count-S-1') as HTMLInputElement);
    expect(screen.queryByRole('button', { name: /^Review the difference/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Send to the owner (1 counted)' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Send to the owner anyway' }));
    await screen.findByRole('heading', { name: 'Sent to the owner' });
    expect(createStocktake).toHaveBeenCalledWith({ branch_id: me().branches?.[0]?.id, lines: [{ product_id: 'S-1', counted_qty: '10.000' }] });
    expect(document.body.textContent).toContain('Stock changes when the owner approves it.');
    expect(commitStocktake).not.toHaveBeenCalled();
    // No Approve anywhere: a manager may not approve, and the waiting list is never asked for.
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(waitingStocktakes).not.toHaveBeenCalled();
  });

  it('shows the counter their count waiting, and one sent back with the owner note', async () => {
    listStock.mockResolvedValue([soap]);
    ownStocktakes.mockResolvedValue([
      { ...summary, id: 'w2' },
      { ...summary, id: 'w3', status: 'sent_back', sent_back_note: 'Count the soap again' },
    ]);
    openAs(seller());
    expect((await screen.findByTestId('own-count-w2')).textContent).toContain('Waiting for the owner');
    const back = screen.getByTestId('own-count-w3');
    expect(back.textContent).toContain('The owner sent your count back.');
    expect(back.textContent).toContain('Note: Count the soap again');
  });

  it('keeps the owner count as before: Review the difference, never Send to the owner', async () => {
    listStock.mockResolvedValue([soap]);
    openAs(owner());
    await screen.findByText(EMPTY);
    type('S-1', '10');
    expect(screen.getByRole('button', { name: 'Review the difference (1 counted)' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Send to the owner/ })).toBeNull();
    expect(ownStocktakes).not.toHaveBeenCalled();
  });
});

describe('the owner answers a waiting count', () => {
  async function openWaiting() {
    listStock.mockResolvedValue([soap, salt]);
    waitingStocktakes.mockResolvedValue([summary]);
    getStocktake.mockResolvedValue(waitingCount);
    openAs(owner());
    const card = await screen.findByTestId('waiting-w1');
    expect(screen.getByRole('heading', { name: 'Counts waiting for you (1)' })).toBeTruthy();
    expect(card.textContent).toContain('Test Manager 01');
    expect(card.textContent).toContain('3 items, 2 differ from the app');
    fireEvent.click(within(card).getByRole('button', { name: 'Open the count by Test Manager 01' }));
    return screen.findByTestId('waiting-review');
  }

  it('shows each line with the app number, the count, the difference and who counted', async () => {
    const review = await openWaiting();
    const rows = [...review.querySelectorAll('tbody tr')].map((r) => [...r.querySelectorAll('td')].map((c) => c.textContent));
    expect(rows).toEqual([
      ['Test Soap', '12', '10', '2 fewer', 'Test Manager 01'],
      ['Test Salt', '5', '2', '3 fewer', 'Test Manager 01'],
      ['Test Lamp', '4', '4', 'Matches', 'Test Manager 01'],
    ]);
  });

  it('approves with Use the count by default, a big drop answered on purpose and a line kept at the app number', async () => {
    commitStocktake.mockResolvedValue({ ...waitingCount, status: 'committed' });
    await openWaiting();
    const soapChoice = within(screen.getByRole('radiogroup', { name: 'Your answer for Test Soap' }));
    expect(soapChoice.getByRole('radio', { name: 'Use the count' }).getAttribute('aria-checked')).toBe('true');
    // Salt drops from 5 to 2: more than half, so it waits for an answer before Approve sends anything.
    const saltChoice = within(screen.getByRole('radiogroup', { name: 'Your answer for Test Salt' }));
    expect(saltChoice.getByRole('radio', { name: 'Use the count' }).getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText('Choose an answer for the line marked above.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(commitStocktake).not.toHaveBeenCalled();
    fireEvent.click(saltChoice.getByRole('radio', { name: 'Keep the app number' }));
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(commitStocktake).toHaveBeenCalledWith('w1', [], ['T-1']));
    expect(await screen.findByText('Count approved. Stock updated for 1 item.')).toBeTruthy();
  });

  it('sends a ticked big drop when the owner takes it from the count', async () => {
    commitStocktake.mockResolvedValue({ ...waitingCount, status: 'committed' });
    await openWaiting();
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Your answer for Test Salt' })).getByRole('radio', { name: 'Use the count' }));
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(commitStocktake).toHaveBeenCalledWith('w1', ['T-1'], []));
  });

  it('sends the count back with a note, which it needs first', async () => {
    sendBackStocktake.mockResolvedValue({ ...waitingCount, status: 'sent_back' });
    await openWaiting();
    fireEvent.click(screen.getByRole('button', { name: 'Send back' }));
    const form = within(screen.getByRole('group', { name: 'Send the count back' }));
    fireEvent.click(form.getByRole('button', { name: 'Send back' }));
    expect(sendBackStocktake).not.toHaveBeenCalled();
    fireEvent.change(form.getByLabelText('Note to Test Manager 01: what to count again'), { target: { value: 'Count the salt again' } });
    fireEvent.click(form.getByRole('button', { name: 'Send back' }));
    await waitFor(() => expect(sendBackStocktake).toHaveBeenCalledWith('w1', 'Count the salt again'));
    expect(await screen.findByText('Count sent back to Test Manager 01. Stock did not change.')).toBeTruthy();
    expect(commitStocktake).not.toHaveBeenCalled();
  });
});
