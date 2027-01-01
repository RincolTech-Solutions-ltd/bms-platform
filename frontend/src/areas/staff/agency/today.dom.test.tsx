// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgencyDay, AgencyLine } from '../../../api/agency';
import type { Me } from '../../../api/client';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';
import { staffMenu } from '../menu';
import { moneyLinks } from '../tabs';

// Agent banking Today (issue #1878, ADR-260, FR-AGB-01 to FR-AGB-05): off until the owner adds a line, one thing to do next, the morning
// filled from last evening and saved only on the press, and the answer in big words. Fabricated lines and round amounts; the day is the
// fixed test day, 16 December 2026.

let lines: AgencyLine[] = [];
let today: AgencyDay;
const counted = vi.fn();
const added = vi.fn();
const moved = vi.fn();

vi.mock('../../../api/agency', () => ({
  agencyApi: {
    lines: async () => lines,
    addLine: async (name: string) => {
      added(name);
      const line = { id: `l${lines.length + 9}`, name, active: true };
      lines = [...lines, line];
      return line;
    },
    changeLine: vi.fn(),
    today: async () => today,
    count: async (body: unknown, key: string) => { counted(body, key); return { ...today, morning: { revision: 1, cash_minor: 100000, floats: [], total_minor: 150000, counted_at: '', earlier: [] }, state: 'open', sums: { ...today.sums, start_minor: 150000 } }; },
    move: async (body: unknown) => { moved(body); return today; },
    days: vi.fn(),
    day: async () => today,
  },
}));

const { AgencyToday } = await import('./today');
const { AgencyDayPage } = await import('./days');

const base = mockMe('owner') as Me;
const owner = { ...base, permissions: [...(base.permissions ?? []), 'core.agency.count', 'core.agency.read_all'] } as Me;
const counter = { ...base, permissions: ['core.agency.count'] } as Me;
const shop = base.branches?.[0]?.id ?? 'b1';

const day = (over: Partial<AgencyDay> = {}): AgencyDay => ({
  branch_id: shop,
  business_date: '2026-12-16',
  currency: 'UGX',
  state: 'not_started',
  lines: [{ id: 'l1', name: 'Test Bank A', active: true }],
  movements: [],
  sums: { put_in_minor: 0, taken_out_minor: 0 },
  may_correct_morning: false,
  may_correct_evening: false,
  ...over,
});

function open(me: Me, at = '/staff/agency') {
  const root = createRootRoute({ component: () => <StaffContext.Provider value={{ me, branch: shop }}><Outlet /></StaffContext.Provider> });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: '/staff/agency', component: AgencyToday }),
      createRoute({ getParentRoute: () => root, path: '/staff/agency/days', component: () => null }),
      createRoute({ getParentRoute: () => root, path: '/staff/agency/lines', component: () => null }),
      createRoute({ getParentRoute: () => root, path: '/staff/agency/days/$dayId', component: () => <AgencyDayPage dayId="d1" /> }),
    ]),
    history: createMemoryHistory({ initialEntries: [at] }),
  });
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RouterProvider router={router} /></QueryClientProvider>);
}

beforeEach(() => {
  lines = [{ id: 'l1', name: 'Test Bank A', active: true }];
  today = day();
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('agent banking Today', () => {
  it('FR-AGB-01: off until the owner types the first bank or network; a counter is told who sets it up', async () => {
    lines = [];
    open(owner);
    fireEvent.change(await screen.findByLabelText(/Bank or network/), { target: { value: 'Test Network B' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(added).toHaveBeenCalledWith('Test Network B'));
    cleanup();
    lines = [];
    open(counter);
    expect(await screen.findByText('The owner has not added a bank or mobile money network yet.')).toBeTruthy();
  });

  it('FR-AGB-02: the morning is filled from last evening and saved only on the press', async () => {
    today = day({ hint: { business_date: '2026-12-15', cash_minor: 100000, floats: [{ line_id: 'l1', amount_minor: 50000 }], total_minor: 150000 } });
    open(counter);
    expect(await screen.findByText(/Filled in from the evening count of 15 Dec 2026/)).toBeTruthy();
    expect(counted).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Save the morning count/ }));
    await waitFor(() => expect(counted).toHaveBeenCalledTimes(1));
    expect(counted.mock.calls[0]?.[0]).toMatchObject({ kind: 'morning', revision: 0, cash_minor: 100000, floats: [{ line_id: 'l1', amount_minor: 50000 }] });
  });

  it('FR-AGB-02: during the day one button for money and one to count the evening, and the page says it stays apart', async () => {
    today = day({ state: 'open', morning: { revision: 1, cash_minor: 100000, floats: [{ line_id: 'l1', amount_minor: 50000 }], total_minor: 150000, counted_at: '', earlier: [] }, sums: { start_minor: 150000, put_in_minor: 0, taken_out_minor: 0, expected_minor: 150000 } });
    open(counter);
    expect(await screen.findByRole('button', { name: 'Money put in or taken out' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Count the evening' })).toBeTruthy();
    expect(screen.getByText(/does not go into the books, the cash book, savings or loans/)).toBeTruthy();
  });

  it('FR-AGB-03: the evening says what is missing in big words, with the sums under it', async () => {
    const c = { revision: 1, cash_minor: 100000, floats: [], total_minor: 130000, counted_at: '', earlier: [] };
    today = day({ state: 'closed', morning: { ...c, total_minor: 150000 }, evening: c, sums: { start_minor: 150000, put_in_minor: 0, taken_out_minor: 0, expected_minor: 150000, counted_minor: 130000, difference_minor: -20000, result: 'short' } });
    open(counter);
    const answer = await screen.findByRole('status', { name: '' });
    expect(answer.textContent).toBe('UGX 20,000 missing');
    expect(screen.getByText('Expected')).toBeTruthy();
  });

  // JUSTIFICATION-A3: the three first-use faults of the review on a phone (#1878), each failing without its change.
  it('FR-AGB-03: the answer is the key figure of the page, its state said by words and a sign, not by colour alone', async () => {
    const c = { revision: 1, cash_minor: 100000, floats: [], total_minor: 130000, counted_at: '', earlier: [] };
    today = day({ state: 'closed', morning: { ...c, total_minor: 150000 }, evening: c, sums: { start_minor: 150000, put_in_minor: 0, taken_out_minor: 0, expected_minor: 150000, counted_minor: 130000, difference_minor: -20000, result: 'short' } });
    open(counter);
    const answer = await screen.findByRole('status', { name: '' });
    expect(answer.closest('.key-figure-value')).toBeTruthy();
    expect(answer.querySelector('[aria-hidden="true"] svg')).toBeTruthy();
    expect(answer.className).toContain('agency-answer-short');
    cleanup();
    today = { ...today, evening: { ...c, total_minor: 150000 }, sums: { ...today.sums, counted_minor: 150000, difference_minor: 0, result: 'correct' } };
    open(counter);
    const right = await screen.findByRole('status', { name: '' });
    expect(right.textContent).toBe('All correct');
    expect(right.closest('.key-figure-value')).toBeTruthy();
    expect(right.className).toContain('agency-answer-good');
  });

  it('FR-AGB-01: the first page stays after the first bank, lists what was added, and starts the count only on Start counting', async () => {
    lines = [];
    open(owner);
    expect(screen.queryByRole('button', { name: 'Start counting' })).toBeNull();
    fireEvent.change(await screen.findByLabelText(/Bank or network/), { target: { value: 'Test Bank A' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await screen.findByRole('button', { name: 'Start counting' });
    expect(screen.getByRole('list', { name: 'Added so far' }).textContent).toContain('Test Bank A');
    expect(screen.queryByRole('form', { name: 'Morning count' })).toBeNull();
    fireEvent.change(screen.getByLabelText(/Next bank or network/), { target: { value: 'Test Network B' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(screen.getByRole('list', { name: 'Added so far' }).textContent).toContain('Test Network B'));
    expect(added).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'Start counting' }));
    expect(await screen.findByRole('form', { name: 'Morning count' })).toBeTruthy();
    expect(screen.queryByLabelText(/bank or network/i)).toBeNull();
  });

  it('FR-AGB-01: an added name leaves a clean field, not marked wrong, with the cursor in it', async () => {
    lines = [];
    open(owner);
    const field = await screen.findByLabelText(/Bank or network/);
    fireEvent.change(field, { target: { value: 'Test Bank A' } });
    fireEvent.blur(field);
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await screen.findByRole('button', { name: 'Start counting' });
    const next = screen.getByLabelText(/Next bank or network/) as HTMLInputElement;
    expect(next.value).toBe('');
    expect(next.getAttribute('aria-invalid')).not.toBe('true');
    expect(screen.queryByText('Type a name')).toBeNull();
    expect(document.activeElement).toBe(next);
    fireEvent.blur(next);
    expect(screen.queryByText('Type a name')).toBeNull();
  });

  // JUSTIFICATION-A3: three new cases the review asked for (#1879), each failing without its change.
  it('FR-AGB-05: a wrong morning is put right from Today, the form filled with what was counted', async () => {
    const morning = { revision: 1, cash_minor: 500000, floats: [{ line_id: 'l1', amount_minor: 50000 }], total_minor: 550000, counted_at: '', earlier: [] };
    today = day({ state: 'open', morning, sums: { start_minor: 550000, put_in_minor: 0, taken_out_minor: 0, expected_minor: 550000 } });
    open(counter);
    expect(await screen.findByRole('button', { name: 'Count the evening' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Put the morning count right' })).toBeNull();
    cleanup();
    today = { ...today, may_correct_morning: true };
    open(counter);
    fireEvent.click(await screen.findByRole('button', { name: 'Put the morning count right' }));
    expect(screen.getByRole('heading', { name: 'Put the morning count right' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Cash in hand/), { target: { value: '50000' } });
    fireEvent.click(screen.getByRole('button', { name: /Save the change/ }));
    await waitFor(() => expect(counted).toHaveBeenCalledTimes(1));
    expect(counted.mock.calls[0]?.[0]).toMatchObject({ kind: 'morning', revision: 1, cash_minor: 50000, floats: [{ line_id: 'l1', amount_minor: 50000 }] });
  });

  it('FR-AGB-05: on the Day page whoever the server allows puts the morning or the evening right', async () => {
    const c = { revision: 2, cash_minor: 100000, floats: [{ line_id: 'l1', amount_minor: 0 }], total_minor: 100000, counted_at: '2026-12-16T05:00:00Z', earlier: [] };
    today = day({ day_id: 'd1', state: 'closed', morning: { ...c, revision: 1 }, evening: c, may_correct_morning: true, may_correct_evening: true, sums: { start_minor: 100000, put_in_minor: 0, taken_out_minor: 0, expected_minor: 100000, counted_minor: 100000, difference_minor: 0, result: 'correct' } });
    open(owner, '/staff/agency/days/d1');
    expect(await screen.findByRole('button', { name: 'Put the morning count right' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Put the evening count right' }));
    fireEvent.click(screen.getByRole('button', { name: /Save the change/ }));
    await waitFor(() => expect(counted).toHaveBeenCalledTimes(1));
    expect(counted.mock.calls[0]?.[0]).toMatchObject({ kind: 'evening', revision: 2, business_date: '2026-12-16', cash_minor: 100000 });
    cleanup();
    today = { ...today, may_correct_morning: false, may_correct_evening: false };
    open(counter, '/staff/agency/days/d1');
    expect(await screen.findByText('Evening')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /count right/ })).toBeNull();
  });

  it('FR-AGB-03: after the evening the owner still adds money nobody typed, from Today and from the Day page; a counter is not offered it', async () => {
    const c = { revision: 1, cash_minor: 100000, floats: [{ line_id: 'l1', amount_minor: 0 }], total_minor: 100000, counted_at: '2026-12-16T05:00:00Z', earlier: [] };
    today = day({ day_id: 'd1', state: 'closed', morning: c, evening: c, sums: { start_minor: 100000, put_in_minor: 0, taken_out_minor: 0, expected_minor: 100000, counted_minor: 100000, difference_minor: 0, result: 'correct' } });
    for (const at of ['/staff/agency', '/staff/agency/days/d1']) {
      moved.mockClear();
      open(owner, at);
      fireEvent.click(await screen.findByRole('button', { name: 'Money put in or taken out' }));
      fireEvent.change(screen.getByLabelText(/Amount/), { target: { value: '20000' } });
      fireEvent.click(screen.getByText('Own money'));
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(moved).toHaveBeenCalledTimes(1));
      expect(moved.mock.calls[0]?.[0]).toMatchObject({ business_date: '2026-12-16', direction: 'in', amount_minor: 20000, purpose: 'own_money' });
      cleanup();
      open(counter, at);
      await screen.findByText('All correct');
      expect(screen.queryByRole('button', { name: 'Money put in or taken out' })).toBeNull();
      cleanup();
    }
  });

  it('FR-AGB-01: the only line stopped after the morning is still counted that evening, and the next day asks for a line', async () => {
    lines = [{ id: 'l1', name: 'Test Bank A', active: false }];
    const c = { revision: 1, cash_minor: 100000, floats: [{ line_id: 'l1', amount_minor: 0 }], total_minor: 100000, counted_at: '2026-12-16T05:00:00Z', earlier: [] };
    today = day({ day_id: 'd1', state: 'open', lines, morning: c, sums: { start_minor: 100000, put_in_minor: 0, taken_out_minor: 0 } });
    open(counter);
    expect(await screen.findByRole('button', { name: 'Count the evening' })).toBeTruthy();
    expect(screen.queryByText(/has not added a bank/)).toBeNull();
    cleanup();
    today = day({ lines: [] });
    open(counter);
    expect(await screen.findByText(/has not added a bank/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Save the morning count/ })).toBeNull();
  });

  it('FR-AGB-01: the morning after a line was stopped says its float is no longer counted, not missing', async () => {
    today = day({ hint: { business_date: '2026-12-15', cash_minor: 100000, floats: [{ line_id: 'l1', amount_minor: 50000 }, { line_id: 'l2', name: 'Test Network B', amount_minor: 20000 }], total_minor: 170000 } });
    open(counter);
    await screen.findByRole('button', { name: /Save the morning count/ });
    expect(document.body.textContent).toContain("That is UGX 20,000 less than last evening's count.");
    expect(document.body.textContent).toContain('Test Network B was stopped with UGX 20,000 on it. It is no longer counted here, so that money is not missing.');
  });

  it('FR-AGB-07: the menu and the Money page show the row to the owner always and to a counter once a line exists', () => {
    const row = (me: Me, on: boolean) => staffMenu(me, { sells: false, agency: on }).flatMap((g) => g.links).some((l) => l.to === '/staff/agency');
    expect(row(owner, false)).toBe(true);
    expect(row(counter, false)).toBe(false);
    expect(row(counter, true)).toBe(true);
    expect(moneyLinks(counter, true).some((l) => l.to === '/staff/agency')).toBe(true);
  });
});
