// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { StockRow } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';

// The count sheet (issue #342, ADR-045, issue #534): an inactive item that still holds stock stays on the sheet, since a shelf is
// counted whatever the catalogue says; an inactive item holding nothing does not. Fabricated names and amounts.

vi.setConfig({ testTimeout: 20000 });

const listStock = vi.fn();
const createStocktake = vi.fn();
const commitStocktake = vi.fn();
const discardStocktake = vi.fn();

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return { ...real, Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a> };
});

vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return { ...real, retail: { ...real.retail, listStock: (...a: unknown[]) => listStock(...a), createStocktake: (...a: unknown[]) => createStocktake(...a), commitStocktake: (...a: unknown[]) => commitStocktake(...a), discardStocktake: (...a: unknown[]) => discardStocktake(...a),
    getStocktake: (...a: unknown[]) => getStocktake(...a), unfinishedStocktakes: (...a: unknown[]) => unfinishedStocktakes(...a),
    stocktakeExpected: (...a: unknown[]) => stocktakeExpected(...a), listAllProducts: (...a: unknown[]) => listAllProducts(...a) } };
});
const getStocktake = vi.fn();
const unfinishedStocktakes = vi.fn();
unfinishedStocktakes.mockResolvedValue([]);
// Issue #1069: the app's number never arrives unless a test gives it, so the tests above count as they did before it.
const stocktakeExpected = vi.fn();
// Issue #1508: the item list, read for the level at which an item is low.
const listAllProducts = vi.fn();
const neverAnswers = () => new Promise(() => undefined);
stocktakeExpected.mockImplementation(neverAnswers);
listAllProducts.mockImplementation(neverAnswers);

const { CHANGED_ELSEWHERE, StocktakePage, StocktakeReview, appWords } = await import('./stocktake');
const { RetailError } = await import('../../../api/retail');

afterEach(() => {
  cleanup();
  listStock.mockReset();
  createStocktake.mockReset();
  commitStocktake.mockReset();
  discardStocktake.mockReset();
  getStocktake.mockReset();
  unfinishedStocktakes.mockReset();
  unfinishedStocktakes.mockResolvedValue([]);
  stocktakeExpected.mockReset();
  stocktakeExpected.mockImplementation(neverAnswers);
  listAllProducts.mockReset();
  listAllProducts.mockImplementation(neverAnswers);
  // Issue #681: the count is kept on the device, so each test starts with none.
  localStorage.clear();
});

const row = (code: string, description: string, qty: string): StockRow => ({ product_id: code, code, description, category: 'Lamps', unit: 'piece', qty, negative: false, sell_minor: 1500 });
const active = [row('A-1', 'Test Lamp Active', '5.000')];
const inactiveHeld = row('I-1', 'Test Lamp Inactive Held', '4.000');
const inactiveEmpty = row('I-2', 'Test Lamp Inactive Empty', '0.000');

function open() {
  const me = mockMe('admin');
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me, branch: me.branches?.[0]?.id ?? '' }}>
        <StocktakePage />
      </StaffContext.Provider>
    </QueryClientProvider>,
  );
}

const box = () => screen.getByRole('combobox', { name: 'Find an item by name, code or category' }) as HTMLInputElement;

const EMPTY = 'No items yet. Find an item above, scan it, or count it in the list below.';
const heading = (name: RegExp) => screen.getByRole('heading', { name });
const inside = (section: RegExp, id: string) => {
  // The section a count line sits in: the nearest heading before it.
  const el = document.getElementById(`count-${id}`);
  const headings = [...document.querySelectorAll('h2')].filter((h) => el && h.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
  return section.test(headings[headings.length - 1]?.textContent ?? '');
};

describe('the count sheet', () => {
  it('keeps an inactive item that holds stock and leaves out one that holds none', async () => {
    listStock.mockImplementation(({ includeInactive }: { includeInactive?: boolean }) =>
      Promise.resolve(includeInactive ? [...active, inactiveHeld, inactiveEmpty] : active));
    open();
    await screen.findByText(EMPTY);
    expect(document.getElementById('count-A-1')).not.toBeNull();
    expect(document.getElementById('count-I-1')).not.toBeNull();
    expect(document.getElementById('count-I-2')).toBeNull();
    fireEvent.change(box(), { target: { value: 'test lamp' } });
    expect(await screen.findByRole('option', { name: /^Test Lamp Active/ })).toBeTruthy();
    expect(screen.getByRole('option', { name: /^Test Lamp Inactive Held/ })).toBeTruthy();
    expect(screen.queryByRole('option', { name: /Test Lamp Inactive Empty/ })).toBeNull();
  });
});

// Issue #534 and the owner's decision on #535: the search box on top lists items only while something is typed; below it the
// whole sheet stays as Not counted yet, a line moves to Counted items once its count is in, and finishing with lines left asks.
describe('counting the sheet', () => {
  it('shows every item of the sheet as not counted yet, and no search list until something is typed', async () => {
    listStock.mockResolvedValue([...active, inactiveHeld]);
    open();
    await screen.findByText(EMPTY);
    expect(heading(/^Not counted yet \(2\)$/)).toBeTruthy();
    expect(heading(/^Counted items \(0\)$/)).toBeTruthy();
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(box().getAttribute('aria-expanded')).toBe('false');
    fireEvent.change(box(), { target: { value: 'A-1' } });
    expect(await screen.findAllByRole('option')).toHaveLength(1);
    expect(box().getAttribute('aria-expanded')).toBe('true');
  });

  it('puts a picked item at the head of the list, marked, clears and closes the search and puts the cursor in its count box', async () => {
    listStock.mockResolvedValue([...active, inactiveHeld]);
    open();
    await screen.findByText(EMPTY);
    fireEvent.change(box(), { target: { value: 'held' } });
    fireEvent.click(await screen.findByRole('option', { name: /^Test Lamp Inactive Held/ }));
    expect(box().value).toBe('');
    expect(screen.queryByRole('listbox')).toBeNull();
    // The point of the pick is its count (review of #535), so its box takes the cursor rather than the search.
    expect(document.activeElement?.id).toBe('count-I-1');
    expect(screen.getByTestId('scan-hit').querySelector('input')?.id).toBe('count-I-1');
    const lines = [...document.querySelectorAll('.rt-card input[id^="count-"]')].map((i) => i.id);
    expect(lines).toEqual(['count-I-1', 'count-A-1']);
  });

  it('moves a line to Counted items once its count is in, by a typed count or the 0 button, and back when emptied', async () => {
    listStock.mockResolvedValue([...active, inactiveHeld]);
    open();
    await screen.findByText(EMPTY);
    const lamp = document.getElementById('count-A-1') as HTMLInputElement;
    fireEvent.change(lamp, { target: { value: '4' } });
    expect(inside(/^Not counted yet/, 'A-1')).toBe(true);
    fireEvent.blur(lamp);
    expect(inside(/^Counted items/, 'A-1')).toBe(true);
    expect(heading(/^Not counted yet \(1\)$/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Finished (0): Test Lamp Inactive Held' }));
    expect((document.getElementById('count-I-1') as HTMLInputElement).value).toBe('0');
    expect(inside(/^Counted items/, 'I-1')).toBe(true);
    expect(screen.getByText('Every item on the sheet is counted.')).toBeTruthy();
    fireEvent.change(document.getElementById('count-A-1') as HTMLInputElement, { target: { value: '' } });
    fireEvent.blur(document.getElementById('count-A-1') as HTMLInputElement);
    expect(inside(/^Not counted yet/, 'A-1')).toBe(true);
  });

  it('says how many are not counted before finishing, and sends only the counted lines when finished anyway', async () => {
    listStock.mockResolvedValue([...active, inactiveHeld]);
    createStocktake.mockResolvedValue({ id: 'st1', status: 'draft', lines: [] });
    open();
    await screen.findByText(EMPTY);
    fireEvent.click(screen.getByRole('button', { name: 'Finished (0): Test Lamp Inactive Held' }));
    fireEvent.click(screen.getByRole('button', { name: 'Review the count (1 counted)' }));
    expect(screen.getByTestId('count-not-done').textContent).toContain('1 item not counted. Review the count anyway?');
    expect(createStocktake).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Review the count anyway' }));
    await waitFor(() => expect(createStocktake).toHaveBeenCalledTimes(1));
    expect(createStocktake.mock.calls[0]?.[0]).toEqual({ branch_id: expect.any(String), lines: [{ product_id: 'I-1', counted_qty: '0.000' }] });
  });

  it('on Enter moves the counted line up and the cursor to the next line not counted yet', async () => {
    const third = row('A-2', 'Test Lamp Second', '2.000');
    listStock.mockResolvedValue([...active, third, inactiveHeld]);
    open();
    await screen.findByText(EMPTY);
    const order = [...document.querySelectorAll('.rt-card input[id^="count-"]')].map((i) => i.id);
    const first = document.getElementById(order[0] ?? '') as HTMLInputElement;
    first.focus();
    fireEvent.change(first, { target: { value: '5' } });
    fireEvent.keyDown(first, { key: 'Enter' });
    await waitFor(() => expect(document.activeElement?.id).toBe(order[1]));
    expect(inside(/^Counted items/, (order[0] ?? '').replace('count-', ''))).toBe(true);
  });

  // Review of #535: the question answers the counts it was asked about, and Review the count anyway keeps the Review button's guards.
  it('withdraws the question when a count changes, so Review the count anyway never sends an invalid or empty count', async () => {
    listStock.mockResolvedValue([...active, inactiveHeld]);
    open();
    await screen.findByText(EMPTY);
    const held = document.getElementById('count-I-1') as HTMLInputElement;
    fireEvent.change(held, { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Review the count (1 counted)' }));
    expect(screen.getByTestId('count-not-done')).toBeTruthy();
    fireEvent.change(document.getElementById('count-I-1') as HTMLInputElement, { target: { value: '4x' } });
    expect(screen.queryByTestId('count-not-done')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Review the count anyway' })).toBeNull();
    expect(createStocktake).not.toHaveBeenCalled();
  });

  it('keeps Review the count anyway to one request however often it is tapped', async () => {
    listStock.mockResolvedValue([...active, inactiveHeld]);
    createStocktake.mockImplementation(() => new Promise(() => {}));
    open();
    await screen.findByText(EMPTY);
    fireEvent.click(screen.getByRole('button', { name: 'Finished (0): Test Lamp Inactive Held' }));
    fireEvent.click(screen.getByRole('button', { name: 'Review the count (1 counted)' }));
    const go = screen.getByRole('button', { name: 'Review the count anyway' });
    fireEvent.click(go);
    fireEvent.click(go);
    await waitFor(() => expect(createStocktake).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(createStocktake).toHaveBeenCalledTimes(1);
  });

  it('goes back to the count on Keep counting, and sends nothing', async () => {
    listStock.mockResolvedValue([...active, inactiveHeld]);
    open();
    await screen.findByText(EMPTY);
    fireEvent.click(screen.getByRole('button', { name: 'Finished (0): Test Lamp Inactive Held' }));
    fireEvent.click(screen.getByRole('button', { name: 'Review the count (1 counted)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Keep counting' }));
    expect(screen.queryByTestId('count-not-done')).toBeNull();
    expect(createStocktake).not.toHaveBeenCalled();
  });

  // Issue #629: the question names the button it leads to, and nothing on the count page says Finish.
  it('asks in the words of Review the difference, and never says Finish', async () => {
    listStock.mockResolvedValue([...active, inactiveHeld]);
    open();
    await screen.findByText(EMPTY);
    fireEvent.click(screen.getByRole('button', { name: 'Finished (0): Test Lamp Inactive Held' }));
    fireEvent.click(screen.getByRole('button', { name: 'Review the count (1 counted)' }));
    const question = screen.getByTestId('count-not-done');
    expect(question.querySelector('p')?.textContent).toBe('1 item not counted. Review the count anyway?');
    expect(screen.getByRole('button', { name: 'Review the count anyway' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Keep counting' })).toBeTruthy();
    // Issue #1069: the zero button reads Finished (0), the owner's label; nothing else says Finish.
    const bare = (t: string) => t.replaceAll('Finished (0)', '');
    expect(bare(document.body.textContent ?? '')).not.toMatch(/finish/i);
    expect(bare([...document.querySelectorAll('[aria-label]')].map((e) => e.getAttribute('aria-label')).join(' '))).not.toMatch(/finish/i);
  });

  it('finishes at once when every line is counted', async () => {
    listStock.mockResolvedValue(active);
    createStocktake.mockResolvedValue({ id: 'st1', status: 'draft', lines: [] });
    open();
    await screen.findByText(EMPTY);
    fireEvent.click(screen.getByRole('button', { name: 'Finished (0): Test Lamp Active' }));
    fireEvent.click(screen.getByRole('button', { name: 'Review the count (1 counted)' }));
    await waitFor(() => expect(createStocktake).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('count-not-done')).toBeNull();
  });

  it('finds an item on a laptop by the one item rule (issue #1548): the start of a word, never letters inside one or a part of a code', async () => {
    listStock.mockResolvedValue([...active, inactiveHeld]);
    open();
    await screen.findByText(EMPTY);
    const type = (value: string) => fireEvent.change(box(), { target: { value } });
    type('hel');
    expect(await screen.findByRole('option', { name: /^Test Lamp Inactive Held/ })).toBeTruthy();
    for (const missed of ['eld', '1']) {
      type(missed);
      await waitFor(() => expect(screen.getAllByText(`No item matches "${missed}".`).length).toBeGreaterThan(0));
      expect(screen.queryAllByRole('option')).toHaveLength(0);
    }
    type('a-1');
    expect(await screen.findAllByRole('option')).toHaveLength(1);
  });

  it('says so when no item matches', async () => {
    listStock.mockResolvedValue(active);
    open();
    await screen.findByText(EMPTY);
    fireEvent.change(box(), { target: { value: 'fridge' } });
    await waitFor(() => expect(screen.getAllByText('No item matches "fridge".').length).toBeGreaterThan(0));
    expect(screen.queryAllByRole('option')).toHaveLength(0);
  });
});

// Issue #629: a shop owner was one tap from committing a count that took an item from 8 to 0 by a 0 meant for another line.
describe('a count that wipes or halves stock', () => {
  const sheet = [row('A-1', 'Test Plug Four Way', '8.000'), row('A-2', 'Test Plug Two Way', '10.000'), row('A-3', 'Test Bulb', '10.000'), row('A-4', 'Test Tape', '5.000')];
  const line = (id: string, description: string, expected: string, counted: string) => ({
    product_id: id, description, expected_qty: expected, counted_qty: counted, variance_qty: (Number(counted) - Number(expected)).toFixed(3),
  });
  const draft = {
    id: 'st1', status: 'draft',
    lines: [
      line('A-1', 'Test Plug Four Way', '8.000', '0.000'),
      line('A-2', 'Test Plug Two Way', '10.000', '4.000'),
      line('A-3', 'Test Bulb', '10.000', '6.000'),
      line('A-4', 'Test Tape', '5.000', '7.000'),
    ],
  };

  async function review() {
    listStock.mockResolvedValue(sheet);
    createStocktake.mockResolvedValue(draft);
    commitStocktake.mockResolvedValue({ ...draft, status: 'committed' });
    open();
    await screen.findByText(EMPTY);
    for (const [id, qty] of [['A-1', '0'], ['A-2', '4'], ['A-3', '6'], ['A-4', '7']] as const) {
      fireEvent.change(document.getElementById(`count-${id}`) as HTMLInputElement, { target: { value: qty } });
    }
    fireEvent.click(screen.getByRole('button', { name: 'Review the count (4 counted)' }));
    await screen.findByRole('heading', { name: 'Review the difference' });
  }

  it('notes in words, with a tick, each line that takes stock to 0 or below half, and no other line', async () => {
    await review();
    expect(screen.getByTestId('count-drop-A-1').textContent).toContain('This removes 8 pieces. Is that right?');
    expect(screen.getByTestId('count-drop-A-2').textContent).toContain('This removes 6 pieces. Is that right?');
    // A count typed above zero that keeps half or more, and a count that adds, are left as they are.
    expect(screen.queryByTestId('count-drop-A-3')).toBeNull();
    expect(screen.queryByTestId('count-drop-A-4')).toBeNull();
    // Not by colour alone: the words, an icon and a tick named for its item.
    const tick = screen.getByRole('checkbox', { name: 'Yes, Test Plug Four Way is right' }) as HTMLInputElement;
    expect(tick.checked).toBe(false);
    expect(screen.getByTestId('count-drop-A-1').querySelector('svg')).not.toBeNull();
    expect(screen.getAllByRole('checkbox')).toHaveLength(2);
  });

  it('commits only once every noted line is ticked, and a press before that goes to the first tick', async () => {
    await review();
    const commit = screen.getByRole('button', { name: 'Save the count' });
    expect(screen.getByText('Tick the 2 lines marked above before you save the count.')).toBeTruthy();
    // Issue #636: the hint is the button's description, so a screen reader hears why a press goes to a tick.
    expect(document.getElementById(commit.getAttribute('aria-describedby') ?? '')?.textContent).toBe('Tick the 2 lines marked above before you save the count.');
    fireEvent.click(commit);
    expect(commitStocktake).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole('checkbox', { name: 'Yes, Test Plug Four Way is right' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Yes, Test Plug Four Way is right' }));
    expect(screen.getByText('Tick the line marked above before you save the count.')).toBeTruthy();
    fireEvent.click(commit);
    expect(commitStocktake).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole('checkbox', { name: 'Yes, Test Plug Two Way is right' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Yes, Test Plug Two Way is right' }));
    expect(commit.getAttribute('aria-describedby')).toBeNull();
    fireEvent.click(commit);
    // Issue #636: the commit names the ticked lines, so the server can refuse a big drop nobody ticked.
    await waitFor(() => expect(commitStocktake).toHaveBeenCalledWith('st1', ['A-1', 'A-2']));
  });

  // Issue #636: no screen of the count says Finish, the review and the committed screen included.
  it('never says Finish on Review the difference or once committed', async () => {
    const noFinish = () => {
      expect(document.body.textContent).not.toMatch(/finish/i);
      expect([...document.querySelectorAll('[aria-label]')].map((e) => e.getAttribute('aria-label')).join(' ')).not.toMatch(/finish/i);
    };
    await review();
    noFinish();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Yes, Test Plug Four Way is right' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Yes, Test Plug Two Way is right' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save the count' }));
    await screen.findByRole('heading', { name: 'Stock updated for 4 items' });
    noFinish();
  });

  // Issue #636: lines without a product id never share a tick, and the warning shows the warning icon, not the error one.
  it('gives each line without a product id a tick of its own, under the warning icon', () => {
    const onCommit = vi.fn();
    const noId = (description: string) => ({ ...line('', description, '8.000', '0.000'), product_id: undefined });
    render(<StocktakeReview stocktake={{ id: 'st9', status: 'draft', lines: [noId('Test Fuse One'), noId('Test Fuse Two')] }} onCommit={onCommit} />);
    expect(screen.getAllByRole('checkbox')).toHaveLength(2);
    expect(document.querySelector('.entry-warning-icon path')?.getAttribute('d')).toBe('M12 3.5 2.5 20h19z');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Yes, Test Fuse One is right' }));
    expect((screen.getByRole('checkbox', { name: 'Yes, Test Fuse Two is right' }) as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Save the count' }));
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Yes, Test Fuse Two is right' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save the count' }));
    expect(onCommit).toHaveBeenCalledWith([]);
  });

  // Issue #664: a cancelled count (status discarded) says cancelled, and asks no tick and no commit, big drops and all.
  it('shows a cancelled count with no tick and no Save the count, and never says discarded', () => {
    render(<StocktakeReview stocktake={{ ...draft, status: 'discarded' }} onCommit={vi.fn()} />);
    expect(screen.getByRole('heading', { name: 'Stock count cancelled' })).toBeTruthy();
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(screen.queryByTestId('count-drop-A-1')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save the count' })).toBeNull();
    expect(screen.queryByText(/before you save the count/)).toBeNull();
    expect(document.body.textContent).not.toMatch(/discard/i);
  });

  // Issue #728: a count left at Review the difference is named on the sheet; Finish it brings its review back to save it.
  it('names a count left unsaved and brings its review back with Finish it, ready to save', async () => {
    listStock.mockResolvedValue(sheet);
    unfinishedStocktakes.mockResolvedValue([{ id: 'st-old', branch_id: 'b', created_at: '2026-10-29T09:00:00Z', lines: 4 }]);
    getStocktake.mockResolvedValue({ ...draft, id: 'st-old' });
    open();
    const card = await screen.findByTestId('unfinished-st-old');
    expect(card.textContent).toContain('started a count here');
    fireEvent.click(within(card).getByRole('button', { name: 'Finish it' }));
    expect(await screen.findByRole('heading', { name: 'Review the difference' })).toBeTruthy();
    expect(getStocktake).toHaveBeenCalledWith('st-old');
    expect(screen.getByRole('button', { name: 'Save the count' })).toBeTruthy();
    // Back to the count leaves a count opened this way as it was: only a review made here is thrown away.
    fireEvent.click(screen.getByRole('button', { name: 'Back to the count' }));
    expect(discardStocktake).not.toHaveBeenCalled();
  });

  // Review of #729: a discard sent after Save the count could reach the server first and cancel the save.
  it('hides Back to the count while the save is on its way, and never throws away a count whose save was sent', async () => {
    await review();
    let answer: (v: unknown) => void = () => undefined;
    commitStocktake.mockReturnValue(new Promise((_, reject) => { answer = reject; }));
    for (const name of ['Yes, Test Plug Four Way is right', 'Yes, Test Plug Two Way is right']) fireEvent.click(screen.getByRole('checkbox', { name }));
    fireEvent.click(screen.getByRole('button', { name: 'Save the count' }));
    await waitFor(() => expect(commitStocktake).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'Back to the count' })).toBeNull();
    answer(new TypeError('Failed to fetch'));
    fireEvent.click(await screen.findByRole('button', { name: 'Back to the count' }));
    expect(discardStocktake).not.toHaveBeenCalled();
  });

  // JUSTIFICATION-A3: three new DOM tests the issue asks for, beside their siblings.
  // Issue #730: a save the server refused for certain did not land, so Back throws its review away; the next review starts clean.
  it('throws away a review whose save was refused for certain, and the next one too', async () => {
    await review();
    discardStocktake.mockResolvedValue({ ...draft, status: 'discarded' });
    commitStocktake.mockRejectedValue(new RetailError('Stock moved since the count.', 409, 'stock_moved_since_count'));
    for (const name of ['Yes, Test Plug Four Way is right', 'Yes, Test Plug Two Way is right']) fireEvent.click(screen.getByRole('checkbox', { name }));
    fireEvent.click(screen.getByRole('button', { name: 'Save the count' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Back to the count' }));
    expect(discardStocktake).toHaveBeenCalledWith('st1');
    createStocktake.mockResolvedValue({ ...draft, id: 'st2' });
    fireEvent.click(screen.getByRole('button', { name: 'Review the count (4 counted)' }));
    await screen.findByRole('heading', { name: 'Review the difference' });
    fireEvent.click(screen.getByRole('button', { name: 'Back to the count' }));
    expect(discardStocktake).toHaveBeenCalledWith('st2');
  });

  it('keeps a review whose save may have landed: a 5xx or a key still being worked on', async () => {
    for (const lost of [new RetailError('Server error', 503), new RetailError('Still saving', 409, 'idempotency_in_progress')]) {
      await review();
      commitStocktake.mockRejectedValue(lost);
      for (const name of ['Yes, Test Plug Four Way is right', 'Yes, Test Plug Two Way is right']) fireEvent.click(screen.getByRole('checkbox', { name }));
      fireEvent.click(screen.getByRole('button', { name: 'Save the count' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Back to the count' }));
      expect(discardStocktake).not.toHaveBeenCalled();
      cleanup();
      localStorage.clear();
    }
  });

  // Issue #730: a count opened with Finish it never held what is typed on the sheet, so saving it leaves the sheet as it is; and
  // a count saved here before it never makes it read as saved in another tab.
  it('saves a count opened with Finish it after one saved here, and keeps what is typed on the sheet', async () => {
    unfinishedStocktakes.mockResolvedValue([{ id: 'st-old', branch_id: 'b', created_at: '2026-10-29T09:00:00Z', lines: 2 }]);
    await review();
    for (const name of ['Yes, Test Plug Four Way is right', 'Yes, Test Plug Two Way is right']) fireEvent.click(screen.getByRole('checkbox', { name }));
    fireEvent.click(screen.getByRole('button', { name: 'Save the count' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Start another count' }));
    for (const [id, qty] of [['A-1', '0'], ['A-3', '9']] as const) {
      fireEvent.change(document.getElementById(`count-${id}`) as HTMLInputElement, { target: { value: qty } });
    }
    const old = { id: 'st-old', status: 'draft', lines: draft.lines.slice(0, 2) };
    getStocktake.mockResolvedValue(old);
    commitStocktake.mockResolvedValue({ ...old, status: 'committed' });
    fireEvent.click(within(await screen.findByTestId('unfinished-st-old')).getByRole('button', { name: 'Finish it' }));
    await screen.findByRole('heading', { name: 'Review the difference' });
    for (const name of ['Yes, Test Plug Four Way is right', 'Yes, Test Plug Two Way is right']) fireEvent.click(screen.getByRole('checkbox', { name }));
    fireEvent.click(screen.getByRole('button', { name: 'Save the count' }));
    await waitFor(() => expect(commitStocktake).toHaveBeenCalledWith('st-old', ['A-1', 'A-2']));
    expect(screen.queryByText(CHANGED_ELSEWHERE)).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Start another count' }));
    expect((document.getElementById('count-A-1') as HTMLInputElement).value).toBe('0');
    expect((document.getElementById('count-A-3') as HTMLInputElement).value).toBe('9');
  });

  it('lets a save on its way complete, with no discard sent', async () => {
    await review();
    let answer: (v: unknown) => void = () => undefined;
    commitStocktake.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    for (const name of ['Yes, Test Plug Four Way is right', 'Yes, Test Plug Two Way is right']) fireEvent.click(screen.getByRole('checkbox', { name }));
    fireEvent.click(screen.getByRole('button', { name: 'Save the count' }));
    await waitFor(() => expect(commitStocktake).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'Back to the count' })).toBeNull();
    answer({ ...draft, status: 'committed', lines: draft.lines.map((l) => ({ ...l, committed_variance_qty: l.variance_qty })) });
    expect(await screen.findByRole('heading', { name: /^Stock updated/ })).toBeTruthy();
    expect(discardStocktake).not.toHaveBeenCalled();
  });

  // Issue #728: Save, the word a shop worker knows, and a tip that nothing changes before it; Review the difference stays before it.
  it('names the last step Save the count, with a tip that stock changes only then', async () => {
    await review();
    expect(screen.getByRole('heading', { name: 'Review the difference' })).toBeTruthy();
    expect(screen.queryByText(/commit/i)).toBeNull();
    const tip = screen.getByRole('button', { name: 'More about Save the count' });
    fireEvent.click(tip);
    expect(await screen.findByText('Your stock changes only when you save the count.')).toBeTruthy();
  });

  it('asks again after Back to the count, since the review is a new one, and throws the old one away', async () => {
    await review();
    discardStocktake.mockResolvedValue({ ...draft, status: 'discarded' });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Yes, Test Plug Four Way is right' }));
    fireEvent.click(screen.getByRole('button', { name: 'Back to the count' }));
    // Issue #728: the review left this way never shows later as a count not finished.
    expect(discardStocktake).toHaveBeenCalledWith(draft.id);
    createStocktake.mockResolvedValue({ ...draft, id: 'st2' });
    fireEvent.click(screen.getByRole('button', { name: 'Review the count (4 counted)' }));
    await screen.findByRole('heading', { name: 'Review the difference' });
    expect((screen.getByRole('checkbox', { name: 'Yes, Test Plug Four Way is right' }) as HTMLInputElement).checked).toBe(false);
  });
});

// Issue #629: a count changes only the items counted. The page says so, and an empty box is never sent.
describe('an item left empty', () => {
  it('says to leave an item empty if it was not counted, and never sends an empty or blank box', async () => {
    const sheet = [row('A-1', 'Test Plug Four Way', '8.000'), row('A-2', 'Test Plug Two Way', '10.000'), row('A-3', 'Test Bulb', '10.000')];
    listStock.mockResolvedValue(sheet);
    createStocktake.mockResolvedValue({ id: 'st1', status: 'draft', lines: [] });
    open();
    await screen.findByText(EMPTY);
    expect(screen.getByRole('note').textContent).toContain('Leave an item empty if you did not count it.');
    fireEvent.change(document.getElementById('count-A-1') as HTMLInputElement, { target: { value: '7' } });
    fireEvent.change(document.getElementById('count-A-2') as HTMLInputElement, { target: { value: '3' } });
    fireEvent.change(document.getElementById('count-A-2') as HTMLInputElement, { target: { value: '' } });
    fireEvent.change(document.getElementById('count-A-3') as HTMLInputElement, { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Review the count (1 counted)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Review the count anyway' }));
    await waitFor(() => expect(createStocktake).toHaveBeenCalledTimes(1));
    expect(createStocktake.mock.calls[0]?.[0]).toEqual({ branch_id: expect.any(String), lines: [{ product_id: 'A-1', counted_qty: '7.000' }] });
  });
});

// Issue #650: an item with a standard pack is counted in cartons and pieces, or pieces alone; the total in pieces shows before
// Review the difference, what is sent is pieces, and a big drop (#635) says what it removes in cartons and pieces.
describe('counting in cartons and pieces', () => {
  const carton = { unit: 'Carton', factor: '24.000' };
  const soap: StockRow = { ...row('S-1', 'Test Soap', '130.000'), unit: 'Piece', standard_pack: carton };
  const lamp = row('A-1', 'Test Lamp Active', '5.000');

  it('takes cartons and pieces, shows the total in pieces and sends pieces', async () => {
    listStock.mockResolvedValue([soap, lamp]);
    createStocktake.mockResolvedValue({ id: 'st1', status: 'draft', lines: [] });
    open();
    await screen.findByText(EMPTY);
    const cartons = screen.getByRole('textbox', { name: 'Test Soap Cartons' }) as HTMLInputElement;
    const pieces = screen.getByRole('textbox', { name: 'Test Soap Pieces' }) as HTMLInputElement;
    expect(document.getElementById('count-S-1-total')?.textContent).toBe('Type the cartons and the pieces left, or all of it in pieces.');
    fireEvent.change(cartons, { target: { value: '5' } });
    fireEvent.change(pieces, { target: { value: '7' } });
    expect(document.getElementById('count-S-1-total')?.textContent).toBe('Counted 5 cartons and 7 pieces (127 pieces)');
    // An item with no pack keeps its one box.
    expect(screen.getByLabelText('Test Lamp Active (piece)')).toBeTruthy();
    fireEvent.change(document.getElementById('count-A-1') as HTMLInputElement, { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Review the count (2 counted)' }));
    await waitFor(() => expect(createStocktake).toHaveBeenCalledTimes(1));
    expect(createStocktake.mock.calls[0]?.[0]).toEqual({ branch_id: expect.any(String), lines: [{ product_id: 'S-1', counted_qty: '127.000' }, { product_id: 'A-1', counted_qty: '5.000' }] });
  });

  it('takes pieces alone, and refuses part of a carton in plain words', async () => {
    listStock.mockResolvedValue([soap]);
    createStocktake.mockResolvedValue({ id: 'st1', status: 'draft', lines: [] });
    open();
    await screen.findByText(EMPTY);
    const cartons = screen.getByRole('textbox', { name: 'Test Soap Cartons' }) as HTMLInputElement;
    fireEvent.change(screen.getByRole('textbox', { name: 'Test Soap Pieces' }), { target: { value: '130' } });
    expect(document.getElementById('count-S-1-total')?.textContent).toBe('Counted 5 cartons and 10 pieces (130 pieces)');
    fireEvent.change(cartons, { target: { value: '1.5' } });
    expect(screen.getByText('Type whole cartons, and the rest in pieces.').getAttribute('role')).toBe('alert');
    expect(cartons.getAttribute('aria-invalid')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Review the count (1 counted)' }));
    expect(createStocktake).not.toHaveBeenCalled();
    fireEvent.change(cartons, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Review the count (1 counted)' }));
    await waitFor(() => expect(createStocktake).toHaveBeenCalledTimes(1));
    expect(createStocktake.mock.calls[0]?.[0]).toEqual({ branch_id: expect.any(String), lines: [{ product_id: 'S-1', counted_qty: '130.000' }] });
  });

  it('takes a box for every level of a ladder and adds them up (issue #699)', async () => {
    const levels = [{ unit: 'Carton', factor: '120.000' }, { unit: 'Box', factor: '10.000' }];
    const socket: StockRow = { ...row('K-1', 'Test Socket', '300.000'), unit: 'Piece', standard_pack: { unit: 'Carton', factor: '120.000', levels } };
    listStock.mockResolvedValue([socket]);
    createStocktake.mockResolvedValue({ id: 'st1', status: 'draft', lines: [] });
    open();
    await screen.findByText(EMPTY);
    expect(document.getElementById('count-K-1-total')?.textContent).toBe('Type what you counted at every level, big to small. The app adds them up.');
    fireEvent.change(screen.getByRole('textbox', { name: 'Test Socket Cartons' }), { target: { value: '2' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Test Socket Boxes' }), { target: { value: '3' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Test Socket Pieces' }), { target: { value: '5' } });
    expect(document.getElementById('count-K-1-total')?.textContent).toBe('Counted 2 cartons, 3 boxes and 5 pieces (275 pieces)');
    fireEvent.click(screen.getByRole('button', { name: 'Review the count (1 counted)' }));
    await waitFor(() => expect(createStocktake).toHaveBeenCalledTimes(1));
    expect(createStocktake.mock.calls[0]?.[0]).toEqual({ branch_id: expect.any(String), lines: [{ product_id: 'K-1', counted_qty: '275.000' }] });
  });

  it('counts 0 with the 0 button, emptying the cartons', async () => {
    listStock.mockResolvedValue([soap]);
    open();
    await screen.findByText(EMPTY);
    fireEvent.change(screen.getByRole('textbox', { name: 'Test Soap Cartons' }), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Finished (0): Test Soap' }));
    expect((screen.getByRole('textbox', { name: 'Test Soap Cartons' }) as HTMLInputElement).value).toBe('');
    expect(document.getElementById('count-S-1-total')?.textContent).toBe('Counted 0 pieces');
    expect(heading(/^Counted items \(1\)$/)).toBeTruthy();
  });

  it('says what a big drop removes in cartons and pieces, and still asks for the tick', async () => {
    listStock.mockResolvedValue([soap]);
    const draft = { id: 'st1', status: 'draft', lines: [{ product_id: 'S-1', description: 'Test Soap', expected_qty: '130.000', counted_qty: '24.000', variance_qty: '-106.000' }] };
    createStocktake.mockResolvedValue(draft);
    commitStocktake.mockResolvedValue({ ...draft, status: 'committed' });
    open();
    await screen.findByText(EMPTY);
    fireEvent.change(screen.getByRole('textbox', { name: 'Test Soap Cartons' }), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Review the count (1 counted)' }));
    await screen.findByRole('heading', { name: 'Review the difference' });
    expect(createStocktake.mock.calls[0]?.[0]).toEqual({ branch_id: expect.any(String), lines: [{ product_id: 'S-1', counted_qty: '24.000' }] });
    expect(screen.getByTestId('count-drop-S-1').textContent).toContain('This removes 4 cartons and 10 pieces (106 pieces). Is that right?');
    fireEvent.click(screen.getByRole('button', { name: 'Save the count' }));
    expect(commitStocktake).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Yes, Test Soap is right' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save the count' }));
    await waitFor(() => expect(commitStocktake).toHaveBeenCalledWith('st1', ['S-1']));
  });
});

// Review of #654: a count keeps the pack its cartons were typed in. The stock list read again (window focus, another change)
// with the carton switched off or resized never reads the same number in another size, nor drops the cartons.
describe('a pack that changes while counting', () => {
  const soap: StockRow = { ...row('S-1', 'Test Soap', '130.000'), unit: 'Piece', standard_pack: { unit: 'Carton', factor: '24.000' } };

  it.each([
    ['the carton is switched off and a dozen is the pack now', { ...soap, standard_pack: { unit: 'Dozen', factor: '12.000' } }],
    ['the item has no pack any more', { ...soap, standard_pack: undefined }],
  ])('keeps 5 Cartons and 7 Pieces as 127 when %s', async (_, after) => {
    listStock.mockResolvedValue([soap]);
    createStocktake.mockResolvedValue({ id: 'st1', status: 'draft', lines: [] });
    const me = mockMe('admin');
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <StaffContext.Provider value={{ me, branch: me.branches?.[0]?.id ?? '' }}>
          <StocktakePage />
        </StaffContext.Provider>
      </QueryClientProvider>,
    );
    await screen.findByText(EMPTY);
    fireEvent.change(screen.getByRole('textbox', { name: 'Test Soap Cartons' }), { target: { value: '5' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Test Soap Pieces' }), { target: { value: '7' } });
    listStock.mockResolvedValue([after]);
    await client.refetchQueries({ queryKey: ['retail', 'stock'] });
    await screen.findByText('Your count uses cartons of 24, as when you started. This item\'s pack has changed since.');
    expect((screen.getByRole('textbox', { name: 'Test Soap Cartons' }) as HTMLInputElement).value).toBe('5');
    expect(document.getElementById('count-S-1-total')?.textContent).toBe('Counted 5 cartons and 7 pieces (127 pieces)');
    fireEvent.click(screen.getByRole('button', { name: 'Review the count (1 counted)' }));
    await waitFor(() => expect(createStocktake).toHaveBeenCalledTimes(1));
    expect(createStocktake.mock.calls[0]?.[0]).toEqual({ branch_id: expect.any(String), lines: [{ product_id: 'S-1', counted_qty: '127.000' }] });
  });
});

// Issue #996, review of #997: on a phone Count stock opens the full screen picker and a pick still puts the item on the count.
describe('Count stock on a phone', () => {
  it('opens the full screen picker, and a pick puts the item on the count with the cursor in its count box', async () => {
    vi.stubGlobal('matchMedia', vi.fn((query: string) => ({ matches: query.includes('max-width: 719px'), media: query, addEventListener: () => undefined, removeEventListener: () => undefined })));
    onTestFinished(() => { vi.unstubAllGlobals(); });
    listStock.mockResolvedValue([...active, inactiveHeld]);
    open();
    await screen.findByText(EMPTY);
    fireEvent.click(screen.getByRole('button', { name: 'Find an item by name, code or category' }));
    expect(screen.getByRole('dialog', { name: 'Find an item by name, code or category' })).toBeTruthy();
    fireEvent.change(box(), { target: { value: 'held' } });
    fireEvent.click(await screen.findByRole('option', { name: /^Test Lamp Inactive Held/ }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement?.id).toBe('count-I-1');
    expect([...document.querySelectorAll('.rt-card input[id^="count-"]')].map((i) => i.id)).toEqual(['count-I-1']);
    expect(screen.queryByText(/Test Lamp Active/)).toBeNull();
  });
});

// Issue #1069 (ADR-157): the owner, and anyone given retail.stocktake.see_expected at the branch, sees what the app holds beside
// each item and answers a count that differs on its own line; everyone else counts blind as before, the app's number left for
// Review the difference. The 0 button says Finished (0) for everyone. Fabricated names and amounts.
describe('the app number on the count sheet', () => {
  const SEE = 'retail.stocktake.see_expected';
  const soap = row('S-1', 'Test Soap', '12.000');
  const salt = row('T-1', 'Test Salt', '5.000');
  const holder = () => mockMe('admin');
  const blind = () => { const me = mockMe('admin'); return { ...me, permissions: (me.permissions ?? []).filter((p) => p !== SEE) }; };
  function openAs(me: ReturnType<typeof mockMe>) {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <StaffContext.Provider value={{ me, branch: me.branches?.[0]?.id ?? '' }}>
          <StocktakePage />
        </StaffContext.Provider>
      </QueryClientProvider>,
    );
  }
  const type = (id: string, value: string) => fireEvent.change(document.getElementById(`count-${id}`) as HTMLInputElement, { target: { value } });

  it('words a count against the app number', () => {
    expect(appWords(10_000, 12_000)).toBe('2 fewer than the app');
    expect(appWords(15_000, 12_000)).toBe('3 more than the app');
    expect(appWords(12_000, 12_000)).toBe('Matches the app');
    expect(appWords(1_500, 2_000)).toBe('0.5 fewer than the app');
  });

  // Issue #1508: the search is Sell's, but what the app holds stays hidden from whoever counts blind, an item that is out included.
  it('says the price in the search to everyone, and the stock only to whoever sees the app number', async () => {
    const box = async () => {
      const boxes = await screen.findAllByRole('combobox', { name: 'Find an item by name, code or category' });
      fireEvent.change(boxes[boxes.length - 1] as HTMLElement, { target: { value: 'Test S' } });
    };
    listStock.mockResolvedValue([soap, row('T-1', 'Test Salt', '0.000'), row('U-1', 'Test Sugar', '2.000')]);
    listAllProducts.mockResolvedValue([{ id: 'S-1', low_stock_level: '5.000' }, { id: 'U-1', low_stock_level: '5.000' }]);
    openAs(blind());
    await screen.findByText(EMPTY);
    await box();
    const salt = await screen.findByRole('option', { name: /^Test Salt/ });
    expect(salt.textContent).toContain('UGX 1,500');
    expect(salt.textContent).not.toMatch(/in stock|out of stock|piece/i);
    expect(screen.getByRole('option', { name: /^Test Soap/ }).textContent).not.toContain('12');
    expect(screen.getByRole('option', { name: /^Test Sugar/ }).textContent).not.toMatch(/left/);
    expect(listAllProducts).not.toHaveBeenCalled();
    cleanup();
    stocktakeExpected.mockResolvedValue([{ product_id: 'S-1', expected_qty: '12.000' }, { product_id: 'U-1', expected_qty: '2.000' }]);
    openAs(holder());
    await screen.findByTestId('count-app-S-1');
    await box();
    expect((await screen.findByRole('option', { name: /^Test Soap/ })).textContent).toContain('in stock here: 12 pieces');
    expect(screen.getByRole('option', { name: /^Test Salt/ }).textContent).toContain('Out of stock');
    // Low at the level of the item list, which the sheet does not carry (review of #1556).
    await waitFor(() => expect(screen.getByRole('option', { name: /^Test Sugar/ }).textContent).toContain('Only 2 left'));
    expect(screen.getByRole('option', { name: /^Test Soap/ }).textContent).not.toMatch(/Only/);
  });

  it('shows the owner In the app beside each item, then the difference and the two choices once a count differs', async () => {
    listStock.mockResolvedValue([soap, salt]);
    stocktakeExpected.mockResolvedValue([{ product_id: 'S-1', expected_qty: '12.000' }, { product_id: 'T-1', expected_qty: '1.000' }]);
    openAs(holder());
    await screen.findByText(EMPTY);
    expect(stocktakeExpected).toHaveBeenCalledWith(holder().branches?.[0]?.id);
    expect((await screen.findByTestId('count-app-S-1')).textContent).toContain('In the app: 12 pieces');
    expect(screen.getByTestId('count-app-T-1').textContent).toContain('In the app: 1 piece');
    expect(screen.queryByRole('radiogroup', { name: 'Your count of Test Soap' })).toBeNull();
    type('S-1', '10');
    expect(screen.getByTestId('count-app-S-1').textContent).toContain('2 fewer than the app');
    const choice = within(screen.getByRole('radiogroup', { name: 'Your count of Test Soap' }));
    expect(choice.getByRole('radio', { name: 'Use my count' }).getAttribute('aria-checked')).toBe('true');
    expect(choice.getByRole('radio', { name: 'Keep the app number' }).getAttribute('aria-checked')).toBe('false');
    type('S-1', '12');
    expect(screen.getByTestId('count-app-S-1').textContent).toContain('Matches the app');
    expect(screen.queryByRole('radiogroup', { name: 'Your count of Test Soap' })).toBeNull();
  });

  it('counts a person without the permission blind, as before, and never asks for the app number', async () => {
    listStock.mockResolvedValue([soap, salt]);
    openAs(blind());
    await screen.findByText(EMPTY);
    type('S-1', '10');
    expect(stocktakeExpected).not.toHaveBeenCalled();
    expect(screen.queryByTestId('count-app-S-1')).toBeNull();
    expect(screen.queryByText(/In the app/)).toBeNull();
    expect(screen.queryByText(/than the app/)).toBeNull();
    expect(screen.queryByRole('radio', { name: 'Use my count' })).toBeNull();
  });

  it('counts blind at a branch where the permission is not given, even when it is given at another', async () => {
    listStock.mockResolvedValue([soap]);
    const me = holder();
    const elsewhere = me.branches?.find((b) => b.id !== me.branches?.[0]?.id)?.id ?? 'another-branch';
    openAs({ ...me, permission_scopes: { ...me.permission_scopes, [SEE]: { all_branches: false, branch_ids: [elsewhere] } } });
    await screen.findByText(EMPTY);
    expect(stocktakeExpected).not.toHaveBeenCalled();
    expect(screen.queryByText(/In the app/)).toBeNull();
  });

  it('leaves a line kept at the app number out of the count and sends a line taken from the count', async () => {
    listStock.mockResolvedValue([soap, salt]);
    stocktakeExpected.mockResolvedValue([{ product_id: 'S-1', expected_qty: '12.000' }, { product_id: 'T-1', expected_qty: '5.000' }]);
    createStocktake.mockResolvedValue({ id: 'st1', status: 'draft', lines: [] });
    openAs(holder());
    await screen.findByTestId('count-app-T-1');
    type('S-1', '10');
    type('T-1', '4');
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Your count of Test Salt' })).getByRole('radio', { name: 'Keep the app number' }));
    expect(screen.getByTestId('count-app-T-1').textContent).toContain('Left out of the count. The app keeps 5.');
    fireEvent.click(screen.getByRole('button', { name: 'Review the count (1 counted)' }));
    await waitFor(() => expect(createStocktake).toHaveBeenCalledTimes(1));
    expect(createStocktake.mock.calls[0]?.[0]).toEqual({ branch_id: expect.any(String), lines: [{ product_id: 'S-1', counted_qty: '10.000' }] });
  });

  it('asks again when a kept count is changed, taking the new count by default', async () => {
    listStock.mockResolvedValue([salt]);
    stocktakeExpected.mockResolvedValue([{ product_id: 'T-1', expected_qty: '5.000' }]);
    openAs(holder());
    await screen.findByTestId('count-app-T-1');
    type('T-1', '4');
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Your count of Test Salt' })).getByRole('radio', { name: 'Keep the app number' }));
    expect(screen.getByRole('button', { name: 'Review the count (0 counted)' })).toBeTruthy();
    type('T-1', '3');
    expect(screen.getByTestId('count-app-T-1').textContent).toContain('2 fewer than the app');
    expect(within(screen.getByRole('radiogroup', { name: 'Your count of Test Salt' })).getByRole('radio', { name: 'Use my count' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('button', { name: 'Review the count (1 counted)' })).toBeTruthy();
  });

  it('labels the zero button Finished (0) for a blind count and the owner alike', async () => {
    for (const me of [blind(), holder()]) {
      listStock.mockResolvedValue([soap]);
      openAs(me);
      await screen.findByText(EMPTY);
      const zero = screen.getByRole('button', { name: 'Finished (0): Test Soap' });
      expect(zero.textContent).toBe('Finished (0)');
      cleanup();
      localStorage.clear();
    }
  });
});

// Issue #1476: on a phone the item being counted stands alone; what is counted, reviewed and saved is as on the list.
describe('one item at a time on a phone', () => {
  const phone = () => {
    vi.stubGlobal('matchMedia', (media: string) => ({ matches: media === '(max-width: 719px)', media, addEventListener: () => undefined, removeEventListener: () => undefined }));
    onTestFinished(() => void vi.unstubAllGlobals());
    listStock.mockResolvedValue([row('A-1', 'Test Lamp One', '5.000'), row('A-2', 'Test Lamp Two', '7.000'), row('A-3', 'Test Lamp Three', '9.000')]);
    open();
  };
  const field = (id: string) => document.getElementById(`count-${id}`) as HTMLInputElement;
  const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

  it('has the help after the list, and the rule about an empty item over it (issue #1407)', async () => {
    phone();
    const row = await screen.findByRole('button', { name: /Test Lamp Three/ });
    const help = screen.getByText(/^Find or scan each item you count/);
    const rule = screen.getByText('Tap an item to count it, and leave an item empty if you did not count it.');
    expect(row.compareDocumentPosition(help) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(rule.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('folds a count not finished to one row, and Finish it opens from there (issue #1407)', async () => {
    unfinishedStocktakes.mockResolvedValue([{ id: 'st-old', branch_id: 'b', created_at: '2026-10-29T09:00:00Z', lines: 4 }]);
    getStocktake.mockResolvedValue({ id: 'st-old', status: 'draft', lines: [{ product_id: 'A-1', code: 'A-1', description: 'Test Lamp One', expected_qty: '5.000', counted_qty: '4.000', variance_qty: '-1.000' }] });
    phone();
    const fold = await screen.findByRole('button', { name: '1 count not finished' });
    expect(screen.queryByTestId('unfinished-st-old')).toBeNull();
    fireEvent.click(fold);
    fireEvent.click(within(screen.getByTestId('unfinished-st-old')).getByRole('button', { name: 'Finish it' }));
    expect(await screen.findByRole('heading', { name: 'Review the difference' })).toBeTruthy();
    expect(getStocktake).toHaveBeenCalledWith('st-old');
  });

  it('shows only the item tapped, goes on in the order of the list, and keeps each count', async () => {
    phone();
    fireEvent.click(await screen.findByRole('button', { name: /^Test Lamp Two/ }));
    expect(document.activeElement).toBe(field('A-2'));
    expect(screen.queryByText(/Test Lamp (One|Three)|Not counted yet/)).toBeNull();
    fireEvent.change(field('A-2'), { target: { value: '6' } });
    expect(screen.getByTestId('count-saved-A-2')).toBeTruthy();
    press('Save and next');
    expect(document.activeElement).toBe(field('A-3'));
    expect(screen.queryByText(/Test Lamp Two/)).toBeNull();
    press('Finished (0): Test Lamp Three');
    expect(field('A-3').value).toBe('0');
    press('Save');
    expect(heading(/^Counted items \(2\)$/)).toBeTruthy();
    expect(heading(/^Not counted yet \(1\)$/)).toBeTruthy();
    expect([field('A-2').value, field('A-3').value]).toEqual(['6', '0']);
    expect(screen.getByRole('button', { name: /^Review the count \(2 counted\)/ })).toBeTruthy();
  });

  it('stays on a count that is not a number, and goes back to the list with an item left empty not counted', async () => {
    phone();
    fireEvent.click(await screen.findByRole('button', { name: /^Test Lamp One/ }));
    fireEvent.change(field('A-1'), { target: { value: '1.2.3' } });
    press('Save and next');
    expect(screen.getByText('Type the count as a number.')).toBeTruthy();
    expect(field('A-1')).not.toBeNull();
    fireEvent.change(field('A-1'), { target: { value: '' } });
    press('Back to the list');
    expect(heading(/^Not counted yet \(3\)$/)).toBeTruthy();
    expect(document.activeElement?.id).toBe('count-row-A-1');
  });

  it('counts what was typed when the phone\'s own Back is pressed', async () => {
    phone();
    fireEvent.click(await screen.findByRole('button', { name: /^Test Lamp Two/ }));
    fireEvent.change(field('A-2'), { target: { value: '6' } });
    await new Promise((r) => setTimeout(r, 150));
    window.history.back();
    await waitFor(() => expect(heading(/^Counted items \(1\)$/)).toBeTruthy());
    expect(heading(/^Not counted yet \(2\)$/)).toBeTruthy();
    expect(field('A-2').value).toBe('6');
  });

  it('shows a count kept with the cursor still in it as counted after a reload, and goes past it', async () => {
    phone();
    fireEvent.click(await screen.findByRole('button', { name: /^Test Lamp Two/ }));
    fireEvent.change(field('A-2'), { target: { value: '6' } });
    // A reload takes the page away with no blur: what is left is what the phone keeps.
    const kept = Object.entries({ ...localStorage });
    cleanup();
    localStorage.clear();
    for (const [k, v] of kept) localStorage.setItem(k, v as string);
    open();
    expect(await screen.findByRole('heading', { name: /^Counted items \(1\)$/ })).toBeTruthy();
    expect(field('A-2').value).toBe('6');
    fireEvent.click(screen.getByRole('button', { name: /^Test Lamp One/ }));
    press('Save and next');
    expect(field('A-3')).not.toBeNull();
  });
});
