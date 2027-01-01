// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { RetailError, type StockRow, type Stocktake } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';

// Issue #1069, owner requirements of 12 Dec (ADR-158): the owner, a branch manager and a supervisor see the app's number while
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
const discardStocktake = vi.fn();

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
      unfinishedStocktakes: (...a: unknown[]) => unfinishedStocktakes(...a), discardStocktake: (...a: unknown[]) => discardStocktake(...a),
    },
  };
});

const { StocktakePage, recountNames } = await import('./stocktake');
const { WaitingCounts, WAITING_AT_MOST, appliedWords } = await import('./stocktake-waiting');

const reset = () => {
  for (const f of [listStock, createStocktake, commitStocktake, sendBackStocktake, getStocktake, waitingStocktakes, ownStocktakes, stocktakeExpected, unfinishedStocktakes, discardStocktake]) f.mockReset();
  discardStocktake.mockResolvedValue({});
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
/** The roles as V164 and V165 seed them, on the mock session. */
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
const summary = { id: 'w1', branch_id: 'b', branch_name: 'Test Branch B', status: 'waiting', created_at: waitingCount.created_at, created_by: 'u-manager', counted_by_name: 'Test Manager 01', lines: 3, differences: 2 };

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
    expect(screen.queryByRole('button', { name: /^Review the count/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Send to the owner (1 counted)' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Send to the owner anyway' }));
    await screen.findByRole('heading', { name: 'Sent to the owner' });
    expect(createStocktake).toHaveBeenCalledWith({ branch_id: me().branches?.[0]?.id, lines: [{ product_id: 'S-1', counted_qty: '10.000' }], commit: false, acknowledged: [] }, expect.any(String));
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

  it('folds the counts waiting to one row on a phone, and keeps one sent back whole (issue #1407)', async () => {
    vi.stubGlobal('matchMedia', (media: string) => ({ matches: media === '(max-width: 719px)', media, addEventListener: () => undefined, removeEventListener: () => undefined }));
    onTestFinished(() => void vi.unstubAllGlobals());
    listStock.mockResolvedValue([soap]);
    ownStocktakes.mockResolvedValue([
      { ...summary, id: 'w2' },
      { ...summary, id: 'w3', status: 'sent_back', sent_back_note: 'Count the soap again' },
      { ...summary, id: 'w5' },
    ]);
    openAs(seller());
    expect((await screen.findByTestId('own-count-w3')).textContent).toContain('Note: Count the soap again');
    expect(screen.queryByTestId('own-count-w2')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '2 counts waiting for the owner' }));
    expect(screen.getByTestId('own-count-w2').textContent).toContain('Waiting for the owner');
    expect(screen.getByTestId('own-count-w5')).toBeTruthy();
  });

  it('never tells a blind counter whether their waiting count matches the app', async () => {
    // Re-review of #1071: the server leaves differences out for a seller, so the notice says only how many items.
    listStock.mockResolvedValue([soap]);
    const { differences: _left, ...blind } = summary;
    ownStocktakes.mockResolvedValue([{ ...blind, id: 'w4', lines: 1 }]);
    openAs(seller());
    const notice = (await screen.findByTestId('own-count-w4')).textContent ?? '';
    expect(notice).toContain('(1 item)');
    expect(notice).not.toContain('match');
    expect(notice).not.toContain('differ');
  });

  it('keeps the owner count as before: Review the count, never Send to the owner', async () => {
    listStock.mockResolvedValue([soap]);
    openAs(owner());
    await screen.findByText(EMPTY);
    type('S-1', '10');
    expect(screen.getByRole('button', { name: 'Review the count (1 counted)' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Send to the owner/ })).toBeNull();
    expect(ownStocktakes).not.toHaveBeenCalled();
  });
});

// Review of #1071, owner of 12 Dec: the count's primary action sits in a bar stuck to the bottom of a phone screen, outside the
// lists, with the live number, so it is in reach on a sheet of a thousand items; a Review link sits beside Counted items too.
describe('the count action is always in reach', () => {
  it.each([['the owner', owner, 'Review the count'], ['a seller', seller, 'Send to the owner']])('puts the action of %s in the sticky bar, outside the scrolling list', async (_who, me, words) => {
    listStock.mockResolvedValue([soap, salt]);
    openAs(me());
    await screen.findByText(EMPTY);
    type('S-1', '10');
    const action = screen.getByRole('button', { name: `${words} (1 counted)` });
    const bar = screen.getByTestId('count-action');
    expect(bar.classList.contains('action-bar')).toBe(true);
    expect(bar.contains(action)).toBe(true);
    const lists = screen.getByTestId('count-lists');
    expect(lists.contains(document.getElementById('count-S-1'))).toBe(true);
    expect(lists.contains(bar)).toBe(false);
    expect(bar.contains(lists)).toBe(false);
    type('T-1', '4');
    expect(screen.getByRole('button', { name: `${words} (2 counted)` })).toBe(action);
  });

  it('keeps the reasons in the bar: nothing counted yet, and a count that is not a quantity', async () => {
    listStock.mockResolvedValue([soap, salt]);
    openAs(owner());
    await screen.findByText(EMPTY);
    const bar = screen.getByTestId('count-action');
    const action = within(bar).getByRole('button', { name: 'Review the count (0 counted)' });
    fireEvent.click(action);
    expect(createStocktake).not.toHaveBeenCalled();
    type('S-1', 'abc');
    expect(within(bar).getByRole('alert').textContent).toBe('Some counts are not valid quantities.');
  });

  it('keeps the bar to the button and one short line, with the question about items not counted just above it', async () => {
    listStock.mockResolvedValue([soap, salt]);
    openAs(owner());
    await screen.findByText(EMPTY);
    type('S-1', '10');
    fireEvent.click(screen.getByRole('button', { name: 'Review the count (1 counted)' }));
    const question = await screen.findByTestId('count-not-done');
    const bar = screen.getByTestId('count-action');
    expect(bar.contains(question)).toBe(false);
    expect(question.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(bar).getAllByRole('button')).toHaveLength(1);
    expect(within(bar).queryByRole('alert')).toBeNull();
  });

  it('sends the items a save refuses as moved back to the sheet, empty and named', async () => {
    // Re-review of #1071: the owner's own review has no Keep the app number, so a refused item is counted again instead.
    listStock.mockResolvedValue([soap, salt]);
    createStocktake.mockResolvedValue({ ...waitingCount, id: 'd2', status: 'draft', lines: waitingCount.lines?.slice(0, 1) });
    commitStocktake.mockRejectedValue(new RetailError('Stock moved since the count.', 409, 'stock_moved_since_count', { code: 'stock_moved_since_count', product_ids: ['S-1'] }));
    openAs(owner());
    await screen.findByText(EMPTY);
    type('S-1', '10');
    type('T-1', '5');
    fireEvent.click(screen.getByRole('button', { name: 'Review the count (2 counted)' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Save the count' }));
    const notice = await screen.findByTestId('count-recount');
    expect(notice.textContent).toContain('Stock of Test Soap changed or was counted again since this count');
    expect((document.getElementById('count-S-1') as HTMLInputElement).value).toBe('');
    expect((document.getElementById('count-T-1') as HTMLInputElement).value).toBe('5');
    await waitFor(() => expect(discardStocktake).toHaveBeenCalledWith('d2'));
  });

  it('brings the question about items not counted into view once, not on every render', async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    listStock.mockResolvedValue([soap, salt]);
    openAs(owner());
    await screen.findByText(EMPTY);
    type('S-1', '10');
    fireEvent.click(screen.getByRole('button', { name: 'Review the count (1 counted)' }));
    const question = await screen.findByTestId('count-not-done');
    fireEvent.change(document.getElementById('count-search') as HTMLInputElement, { target: { value: 'Te' } });
    fireEvent.change(document.getElementById('count-search') as HTMLInputElement, { target: { value: 'Tes' } });
    expect(scroll.mock.contexts.filter((el) => el === question)).toHaveLength(1);
  });

  it('brings an error from Review into view on a long sheet', async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    listStock.mockResolvedValue([soap, salt]);
    createStocktake.mockRejectedValue(new RetailError('The count could not be reviewed. Try again.', 500, 'server_error'));
    openAs(owner());
    await screen.findByText(EMPTY);
    type('S-1', '10');
    type('T-1', '5');
    fireEvent.click(screen.getByRole('button', { name: 'Review the count (2 counted)' }));
    const at = screen.getByTestId('count-review-error');
    await waitFor(() => expect(at.textContent).not.toBe(''));
    expect(scroll.mock.contexts).toContain(at);
    expect(screen.getByTestId('count-action').contains(at)).toBe(false);
  });

  it('throws away a count opened with Finish it when its save is refused as moved', async () => {
    listStock.mockResolvedValue([soap, salt]);
    unfinishedStocktakes.mockResolvedValue([{ id: 'd3', branch_id: owner().branches?.[0]?.id, created_at: new Date().toISOString(), lines: 1 }]);
    getStocktake.mockResolvedValue({ ...waitingCount, id: 'd3', status: 'draft', lines: waitingCount.lines?.slice(0, 1) });
    commitStocktake.mockRejectedValue(new RetailError('Stock moved since the count.', 409, 'stock_moved_since_count', { code: 'stock_moved_since_count', product_ids: ['S-1'] }));
    openAs(owner());
    fireEvent.click(await screen.findByRole('button', { name: /^Finish it/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Save the count' }));
    expect((await screen.findByTestId('count-recount')).textContent).toContain('Test Soap changed or was counted again');
    await waitFor(() => expect(discardStocktake).toHaveBeenCalledWith('d3'));
  });

  it('keeps the other counts of a count opened with Finish it on the sheet when its save is refused as moved', async () => {
    // Thrown away whole, the reopened count would lose what was counted for the items that did not move.
    listStock.mockResolvedValue([soap, salt]);
    const lines = [
      { product_id: 'S-1', code: 'S-1', description: 'Test Soap', expected_qty: '12.000', counted_qty: '10.000', variance_qty: '-2.000', kept_app_number: false },
      { product_id: 'T-1', code: 'T-1', description: 'Test Salt', expected_qty: '5.000', counted_qty: '4.000', variance_qty: '-1.000', kept_app_number: false },
    ];
    unfinishedStocktakes.mockResolvedValue([{ id: 'd4', branch_id: owner().branches?.[0]?.id, created_at: new Date().toISOString(), lines: 2 }]);
    getStocktake.mockResolvedValue({ ...waitingCount, id: 'd4', status: 'draft', lines });
    commitStocktake.mockRejectedValue(new RetailError('Stock moved since the count.', 409, 'stock_moved_since_count', { code: 'stock_moved_since_count', product_ids: ['S-1'] }));
    openAs(owner());
    fireEvent.click(await screen.findByRole('button', { name: /^Finish it/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Save the count' }));
    await screen.findByTestId('count-recount');
    expect((document.getElementById('count-S-1') as HTMLInputElement).value).toBe('');
    expect((document.getElementById('count-T-1') as HTMLInputElement).value).toBe('4');
    expect(screen.getByRole('button', { name: 'Review the count (1 counted)' })).toBeTruthy();
    await waitFor(() => expect(discardStocktake).toHaveBeenCalledWith('d4'));
  });

  it('names at most five refused items, then how many more', () => {
    expect(recountNames(['A', 'B'])).toBe('A, B');
    expect(recountNames(['A', 'B', 'C', 'D', 'E', 'F', 'G'])).toBe('A, B, C, D, E and 2 more');
  });

  it('offers Review beside Counted items, which opens the same review', async () => {
    listStock.mockResolvedValue([soap]);
    createStocktake.mockResolvedValue({ ...waitingCount, id: 'd1', status: 'draft', lines: waitingCount.lines?.slice(0, 1) });
    openAs(owner());
    await screen.findByText(EMPTY);
    expect(screen.queryByTestId('count-review-top')).toBeNull();
    type('S-1', '10');
    fireEvent.blur(document.getElementById('count-S-1') as HTMLInputElement);
    const top = screen.getByTestId('count-review-top');
    expect(top.textContent).toBe('Review');
    expect(top.parentElement?.querySelector('h2')?.textContent).toBe('Counted items (1)');
    fireEvent.click(top);
    await screen.findByRole('heading', { name: 'Review the difference' });
    expect(createStocktake).toHaveBeenCalledWith({ branch_id: owner().branches?.[0]?.id, lines: [{ product_id: 'S-1', counted_qty: '10.000' }] });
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
    expect(card.textContent).toContain('Test Branch B. 3 items, 2 differ from the app');
    // Review of #1071: every branch where the owner approves, not only the one on the sheet.
    expect(waitingStocktakes).toHaveBeenCalledWith();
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

  it('says what Approve does to today\'s stock, never a final number', async () => {
    await openWaiting();
    const soapLine = screen.getByTestId('waiting-line-S-1');
    expect(soapLine.textContent).toContain("Takes away 2 from today's stock.");
    expect(document.body.textContent).not.toContain('Stock becomes');
    fireEvent.click(within(soapLine).getByRole('radio', { name: 'Keep the app number' }));
    expect(soapLine.textContent).toContain("Today's stock does not change.");
    expect(appliedWords({ variance_qty: '3.000' })).toBe("Adds 3 to today's stock.");
    expect(appliedWords({ variance_qty: '0.000' })).toBe("Today's stock does not change.");
  });

  it('keeps the app number for a line that moved since the count, so Approve again saves the rest', async () => {
    commitStocktake
      .mockRejectedValueOnce(new RetailError('Stock moved since the count.', 409, 'stock_moved_since_count', { code: 'stock_moved_since_count', product_ids: ['S-1'] }))
      .mockResolvedValueOnce({ ...waitingCount, status: 'committed' });
    await openWaiting();
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Your answer for Test Salt' })).getByRole('radio', { name: 'Use the count' }));
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(commitStocktake).toHaveBeenCalledWith('w1', ['T-1'], []));
    expect((await screen.findByTestId('waiting-moved')).textContent).toContain('One item changed since this count');
    expect(screen.getByTestId('waiting-moved-S-1')).toBeTruthy();
    const soapChoice = within(screen.getByRole('radiogroup', { name: 'Your answer for Test Soap' }));
    expect(soapChoice.getByRole('radio', { name: 'Keep the app number' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(commitStocktake).toHaveBeenLastCalledWith('w1', ['T-1'], ['S-1']));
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

// Review of #1071: the owner's list is not tied to one branch's Count stock sheet; My stock shows it too, for every branch.
describe('the waiting list outside Count stock', () => {
  function list(me: Me) {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <StaffContext.Provider value={{ me, branch: '' }}>
          <WaitingCounts />
        </StaffContext.Provider>
      </QueryClientProvider>,
    );
  }

  it('lists the counts of every branch with each branch named, and opens one', async () => {
    waitingStocktakes.mockResolvedValue([summary, { ...summary, id: 'w9', branch_id: 'a', branch_name: 'Test Branch A' }]);
    getStocktake.mockResolvedValue(waitingCount);
    list(owner());
    expect((await screen.findByTestId('waiting-w9')).textContent).toContain('Test Branch A.');
    expect(screen.getByTestId('waiting-w1').textContent).toContain('Test Branch B.');
    expect(waitingStocktakes).toHaveBeenCalledWith();
    expect(screen.queryByTestId('waiting-more')).toBeNull();
    fireEvent.click(within(screen.getByTestId('waiting-w1')).getByRole('button', { name: 'Open the count by Test Manager 01' }));
    expect(await screen.findByTestId('waiting-review')).toBeTruthy();
  });

  it('says more are waiting past the first 50', async () => {
    waitingStocktakes.mockResolvedValue(Array.from({ length: WAITING_AT_MOST }, (_, i) => ({ ...summary, id: `w-${i}` })));
    list(owner());
    expect((await screen.findByTestId('waiting-more')).textContent).toContain('These are the oldest 50. More are waiting');
  });

  it('shows nothing to someone who may not approve', async () => {
    list(manager());
    await Promise.resolve();
    expect(screen.queryByTestId('waiting-counts')).toBeNull();
    expect(waitingStocktakes).not.toHaveBeenCalled();
  });
});
