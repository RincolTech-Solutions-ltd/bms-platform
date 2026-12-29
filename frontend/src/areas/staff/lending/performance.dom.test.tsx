// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import type { Grain, IncomePeriod, IncomePeriods, LendingExplanation, LendingStatement, PortfolioCards } from '../../../api/lending-performance';
import { StaffContext } from '../context';
import { bestAndLowest, keyOf, rangeOf, shortRange } from './performance-state';

// How my lending is doing (issue #1256, ADR-199, FR-INS-12 to FR-INS-15, FR-AIA-13): the cards per branch and together (Your
// branch for a person of one branch), the drill from the years down to a day by a row or a bar of the chart, the Gross | Net
// switch, the statement with a "?" on each line, and Explain this with the assistant on and off. Every figure is the server's
// answer (mocked here); branch names and amounts are invented.

const cards = vi.fn();
const periods = vi.fn();
const statement = vi.fn();
const explain = vi.fn();

vi.mock('../../../api/lending-performance', async (original) => {
  const real = await original<typeof import('../../../api/lending-performance')>();
  return { ...real, lendingPerformance: { cards, periods, statement, explain } };
});

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return { ...real, Link: ({ children, to }: { children: unknown; to?: string }) => <a href={to}>{children as never}</a> };
});

const { LendingPerformancePage } = await import('./performance');
const { exportsClient } = await import('../../../app/ui/ExportButton');

const BRANCH_A = '00000000-0000-4000-8000-0000000000a1';
const BRANCH_B = '00000000-0000-4000-8000-0000000000a2';

const owner = {
  user_id: 'u1',
  full_name: 'Test Owner 01',
  kind: 'staff',
  modules: ['lending'],
  permissions: ['lending.reports.portfolio', 'lending.insights.read', 'lending.loans.read'],
  branches: [],
} as unknown as Me;

function card(over: Partial<PortfolioCards['together']> = {}): PortfolioCards['together'] {
  return {
    branch_id: null, name: null, principal_outstanding_minor: 12_000_000, interest_expected_minor: 2_400_000, to_collect_minor: 14_400_000,
    par30_minor: 500_000, par30_bp: 417, active_loans: 40, active_borrowers: 38, collected_this_month_minor: 3_100_000, arrears_minor: 900_000,
    arrears_loans: 6, ...over,
  };
}

const CARDS: PortfolioCards = {
  as_of: '2026-12-18',
  currency: 'UGX',
  together_label: 'all',
  together: card(),
  branches: [
    card({ branch_id: BRANCH_A, name: 'Hillside', principal_outstanding_minor: 7_000_000 }),
    card({ branch_id: BRANCH_B, name: 'Riverside', principal_outstanding_minor: 5_000_000 }),
  ],
};

function period(start: string, end: string, interest: number, fees: number, net: number): IncomePeriod {
  return {
    start, end, interest_minor: interest, fees_minor: fees, penalties_minor: 0, gross_minor: interest + fees, recovered_minor: 0,
    written_off_minor: 0, expenses_minor: interest + fees - net, net_minor: net, collected_minor: 0, disbursed_minor: 0, disbursed_loans: 0,
  };
}

const LEVELS: Record<Grain, IncomePeriod[]> = {
  year: [period('2025-01-01', '2025-12-31', 9_000_000, 1_000_000, 8_000_000), period('2026-01-01', '2026-12-18', 12_000_000, 2_000_000, 11_000_000)],
  month: [period('2026-11-01', '2026-11-30', 1_000_000, 200_000, 1_100_000), period('2026-12-01', '2026-12-18', 700_000, 100_000, -50_000)],
  week: [period('2026-12-01', '2026-12-06', 300_000, 50_000, 320_000), period('2026-12-07', '2026-12-13', 250_000, 30_000, 260_000)],
  day: [period('2026-12-07', '2026-12-07', 40_000, 0, 40_000), period('2026-12-08', '2026-12-08', 60_000, 10_000, 70_000)],
};

function levelAnswer(grain: Grain, range: { from?: string; to?: string }): IncomePeriods {
  const rows = LEVELS[grain];
  const total = period(range.from ?? '2025-01-01', range.to ?? '2026-12-18', 1, 1, 1);
  return { grain, from: range.from ?? '2025-01-01', to: range.to ?? '2026-12-18', currency: 'UGX', rows, total };
}

function statementOf(range: { from?: string; to?: string }): LendingStatement {
  return {
    from: range.from ?? '2025-01-01',
    to: range.to ?? '2026-12-18',
    currency: 'UGX',
    figures: { ...period(range.from ?? '2025-01-01', range.to ?? '2026-12-18', 1_500_000, 300_000, 1_200_000), penalties_minor: 20_000, gross_minor: 1_820_000, written_off_minor: 400_000, expenses_minor: 220_000, disbursed_minor: 6_000_000, disbursed_loans: 9 },
    expense_kinds: [{ name: 'Savings interest expense', amount_minor: 150_000 }, { name: 'Payment gateway charges', amount_minor: 70_000 }],
    arrears_now_minor: 900_000,
    arrears_now_loans: 6,
  };
}

function shell(me: Me = owner) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch: null }}>
        <LendingPerformancePage />
      </StaffContext.Provider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  window.history.replaceState(null, '', '/staff/lending/performance');
  cards.mockResolvedValue(CARDS);
  periods.mockImplementation((grain: Grain, range: { from?: string; to?: string }) => Promise.resolve(levelAnswer(grain, range)));
  statement.mockImplementation((range: { from?: string; to?: string }) => Promise.resolve(statementOf(range)));
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const tip = (label: string) => screen.queryAllByRole('button', { name: `More about ${label}` });

describe('the portfolio cards (FR-INS-12)', () => {
  it('shows a card per branch and all branches together, the principal big, PAR30 as an amount and a percent', async () => {
    shell();
    const together = await screen.findByRole('article', { name: 'All branches together' });
    expect(screen.getByRole('article', { name: 'Hillside' }).textContent).toContain('UGX 7,000,000');
    expect(screen.getByRole('article', { name: 'Riverside' })).toBeTruthy();
    expect(together.querySelector('.key-figure-value')?.textContent).toBe('UGX 12,000,000');
    const text = together.textContent ?? '';
    expect(text).toContain('Still to collect');
    expect(text).toContain('UGX 14,400,000');
    expect(text).toContain('Interest expected');
    expect(text).toContain('UGX 500,000 (4.2%)');
    expect(text).toContain('38 borrowers');
    expect(text).toContain('Collected this month');
    expect(text).toContain('UGX 3,100,000');
    // One "?" per card for each hard word.
    expect(tip('Principal out on loan')).toHaveLength(3);
    expect(tip('Still to collect')).toHaveLength(3);
    expect(tip('Interest expected')).toHaveLength(3);
    expect(tip('PAR30')).toHaveLength(3);
  });

  it('calls the one card of a person of one branch Your branch', async () => {
    cards.mockResolvedValue({ ...CARDS, together_label: 'yours', branches: [] });
    shell();
    expect(await screen.findByRole('article', { name: 'Your branch' })).toBeTruthy();
    expect(screen.queryByRole('article', { name: 'All branches together' })).toBeNull();
  });

  it('narrows the drill and the statement to a branch when its card is chosen', async () => {
    shell();
    fireEvent.click(await screen.findByRole('button', { name: 'Hillside' }));
    await vi.waitFor(() => expect(periods).toHaveBeenCalledWith('year', {}, [BRANCH_A], expect.anything()));
    expect(screen.getByRole('button', { name: 'Hillside' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('is not offered without the lending reports', () => {
    shell({ ...owner, permissions: ['lending.loans.read'] } as Me);
    expect(screen.getByText('How my lending is doing')).toBeTruthy();
    expect(cards).not.toHaveBeenCalled();
  });
});

describe('Made so far while a period just opened loads (issue #1731)', () => {
  const never = () => new Promise<never>(() => undefined);
  const openYear = async () => {
    shell();
    fireEvent.click(within(await screen.findByRole('list', { name: 'Each year' })).getByText('2026'));
    await waitFor(() => expect(screen.getByRole('navigation', { name: 'Where you are' }).textContent).toContain('2026'));
  };

  it('shows no money of the period before under the name of the new one', async () => {
    shell();
    const years = await screen.findByRole('list', { name: 'Each year' });
    expect((await screen.findByText('What these mean')).closest('.lp-statement')?.textContent).toContain('UGX 1,820,000');
    periods.mockImplementation(never);
    statement.mockImplementation(never);
    fireEvent.click(within(years).getByText('2026'));
    await waitFor(() => expect(screen.getByRole('navigation', { name: 'Where you are' }).textContent).toContain('2026'));
    expect(document.querySelector('.lp-made')?.textContent).not.toMatch(/UGX/);
    expect(screen.getByText('Loading the periods')).toBeTruthy();
  });

  it('says Loading while only the statement is still to come', async () => {
    statement.mockImplementation((range: { from?: string }) => (range.from ? never() : Promise.resolve(statementOf(range))));
    await openYear();
    expect(await screen.findByRole('list', { name: 'Each month' })).toBeTruthy();
    expect(document.querySelector('.lp-statement')).toBeNull();
    expect(screen.getByText('Loading')).toBeTruthy();
  });

  it('says once that it needs the internet, with none', async () => {
    shell();
    const years = await screen.findByRole('list', { name: 'Each year' });
    await screen.findByText('What these mean');
    onlineManager.setOnline(false);
    try {
      fireEvent.click(within(years).getByText('2026'));
      expect(await screen.findAllByText('You are offline. This report opens when you are back online.')).toHaveLength(1);
      expect(document.querySelector('.lp-made')?.textContent).not.toMatch(/UGX/);
    } finally {
      onlineManager.setOnline(true);
    }
  });
});

describe('Made so far: the drill (FR-INS-13)', () => {
  it('goes from the years to a month, a week and a day by the rows, the statement following each level', async () => {
    shell();
    const years = await screen.findByRole('list', { name: 'Each year' });
    expect(within(years).getByText('2026')).toBeTruthy();
    fireEvent.click(within(years).getByText('2026'));
    await vi.waitFor(() => expect(periods).toHaveBeenCalledWith('month', { from: '2026-01-01', to: '2026-12-31' }, undefined, expect.anything()));
    const months = await screen.findByRole('list', { name: 'Each month' });
    expect(screen.getByRole('navigation', { name: 'Where you are' }).textContent).toContain('2026');
    fireEvent.click(within(months).getByText('December 2026'));
    await vi.waitFor(() => expect(periods).toHaveBeenCalledWith('week', { from: '2026-12-01', to: '2026-12-31' }, undefined, expect.anything()));
    const weeks = await screen.findByRole('list', { name: 'Each week' });
    fireEvent.click(within(weeks).getByText('Week from 7 Dec'));
    await vi.waitFor(() => expect(periods).toHaveBeenCalledWith('day', { from: '2026-12-07', to: '2026-12-13' }, undefined, expect.anything()));
    const days = await screen.findByRole('list', { name: 'Each day' });
    fireEvent.click(within(days).getByText('Tue 8 Dec'));
    await vi.waitFor(() => expect(statement).toHaveBeenCalledWith({ from: '2026-12-08', to: '2026-12-08' }, undefined, expect.anything()));
    // A day has no rows under it, only its statement; the address holds the path, so Back goes up one level.
    expect(await screen.findByRole('heading', { name: 'Tue 8 Dec' })).toBeTruthy();
    expect(screen.queryByRole('list', { name: /^Each / })).toBeNull();
    expect(new URLSearchParams(window.location.search).get('drill')).toContain('day:2026-12-08');
  });

  it('opens a period by tapping its bar, and names the best and the lowest in words', async () => {
    shell();
    await screen.findByRole('list', { name: 'Each year' });
    expect(screen.getByTestId('best-lowest').textContent).toBe('Best: 2026, UGX 11,000,000. Lowest: 2025, UGX 8,000,000.');
    fireEvent.click(screen.getByTestId('bar-0'));
    await vi.waitFor(() => expect(periods).toHaveBeenCalledWith('month', { from: '2025-01-01', to: '2025-12-31' }, undefined, expect.anything()));
  });

  it('keeps the read-out a press draws from catching the tap, so the bar still opens its months', async () => {
    shell();
    await screen.findByRole('list', { name: 'Each year' });
    const bar = screen.getByTestId('bar-1');
    // The press reads the column out: its crosshair stands where the finger is, so it must let the release through to the bar.
    fireEvent.pointerDown(bar);
    const readout = document.querySelector('.iv-readout');
    expect(readout).not.toBeNull();
    expect(readout?.getAttribute('pointer-events')).toBe('none');
    fireEvent.click(bar);
    await vi.waitFor(() => expect(periods).toHaveBeenCalledWith('month', { from: '2026-01-01', to: '2026-12-31' }, undefined, expect.anything()));
    expect(await screen.findByRole('list', { name: 'Each month' })).toBeTruthy();
  });

  it('switches every row and bar between Gross and Net, a loss said in words', async () => {
    window.history.replaceState(null, '', '/staff/lending/performance?drill=' + encodeURIComponent(JSON.stringify([['year:2026', '2026']])));
    shell();
    const months = await screen.findByRole('list', { name: 'Each month' });
    expect(months.textContent).toContain('Loss UGX 50,000');
    fireEvent.click(screen.getByRole('radio', { name: 'Gross' }));
    expect(months.textContent).toContain('UGX 800,000');
    expect(months.textContent).not.toContain('Loss');
    expect(screen.getByTestId('best-lowest').textContent).toBe('Best: November 2026, UGX 1,200,000. Lowest: December 2026, UGX 800,000.');
  });
});

describe('the statement of a period (FR-INS-14)', () => {
  it('takes write-offs and expenses off the income, shows arrears now and the money lent as context, with a ? on each line', async () => {
    shell();
    const heading = await screen.findByRole('heading', { name: /^Everything so far/ });
    const statementBox = heading.closest('.lp-statement') as HTMLElement;
    const text = statementBox.textContent ?? '';
    expect(text).toContain('UGX 1,500,000');
    expect(text).toContain('Penalties collected');
    expect(text).toContain('less UGX 400,000');
    expect(text).toContain('less UGX 220,000');
    expect(text).toContain('Savings interest expense: UGX 150,000');
    expect(text).toContain('UGX 900,000 across 6 loans');
    expect(text).toContain('UGX 6,000,000');
    expect(text).toContain('not income');
    for (const label of ['Interest collected', 'Fees collected', 'Penalties collected', 'Gross income', 'Written off', 'Expenses', 'Net income', 'In arrears now', 'Disbursed in the period']) {
      expect(tip(label).length, label).toBeGreaterThan(0);
    }
    const meaning = screen.getByText('What these mean').closest('details') as HTMLDetailsElement;
    expect(meaning.open).toBe(false);
    expect(meaning.textContent).toContain('It is not income: it comes back as repayments.');
  });

  it('shows the money that came back on written-off loans only when there is some', async () => {
    statement.mockImplementation((range: { from?: string; to?: string }) => {
      const s = statementOf(range);
      return Promise.resolve({ ...s, figures: { ...s.figures, recovered_minor: 30_000 } });
    });
    shell();
    await screen.findByRole('heading', { name: /^Everything so far/ });
    expect(tip('Recovered on loans written off')).toHaveLength(1);
  });
});

describe('Explain this (FR-AIA-13)', () => {
  const answer = (over: Partial<LendingExplanation>): LendingExplanation => ({
    from: '2025-01-01', to: '2026-12-18', compared_from: '2023-01-01', compared_to: '2024-12-31', kept: false, reason: null, source: 'ai',
    sentences: ['Interest rose.', 'Write-offs took some of it.', 'Cash collected is not income.'], ...over,
  });

  it('asks only when tapped, then shows the sentences, who wrote them and our own links', async () => {
    explain.mockResolvedValue(answer({}));
    shell();
    const button = await screen.findByRole('button', { name: 'Explain this' });
    expect(explain).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(await screen.findByText('Interest rose.')).toBeTruthy();
    expect(explain).toHaveBeenCalledWith('2025-01-01', '2026-12-18', undefined);
    expect(screen.getByText(/The AI assistant chose these points; the app wrote them/)).toBeTruthy();
    expect(screen.getByText('Compared with 1 Jan 2023 to 31 Dec 2024')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'See collections and arrears' }).getAttribute('href')).toBe('/staff/insights');
  });

  it('asks again only on a new tap after moving to another period', async () => {
    explain.mockResolvedValue(answer({}));
    shell();
    fireEvent.click(await screen.findByRole('button', { name: 'Explain this' }));
    await screen.findByText('Interest rose.');
    fireEvent.click(within(await screen.findByRole('list', { name: 'Each year' })).getByText('2026'));
    expect(await screen.findByRole('button', { name: 'Explain this' })).toBeTruthy();
    expect(explain).toHaveBeenCalledTimes(1);
  });

  it('says when the assistant is off and the words are the app\'s own', async () => {
    explain.mockResolvedValue(answer({ source: 'template', reason: 'off', sentences: ['Interest, fees and penalties collected came to UGX 1,820,000.', 'b', 'c'] }));
    shell();
    fireEvent.click(await screen.findByRole('button', { name: 'Explain this' }));
    expect(await screen.findByText(/The AI assistant is off for your business/)).toBeTruthy();
  });
});

describe('the help tips of the page (issue #707 guard)', () => {
  it('draws a ? beside every word of the cards and the statement', async () => {
    statement.mockImplementation((range: { from?: string; to?: string }) => {
      const s = statementOf(range);
      return Promise.resolve({ ...s, figures: { ...s.figures, recovered_minor: 30_000 } });
    });
    shell();
    await screen.findByRole('heading', { name: /^Everything so far/ });
    // The names exactly as src/app/ui/help-tips-guard.dom.test.tsx looks for them.
    const names = [
      'More about Principal out on loan', 'More about Still to collect', 'More about Interest expected', 'More about PAR30',
      'More about Interest collected', 'More about Fees collected', 'More about Penalties collected', 'More about Gross income',
      'More about Recovered on loans written off', 'More about Written off', 'More about Expenses', 'More about Net income',
      'More about In arrears now', 'More about Disbursed in the period',
    ];
    for (const name of names) expect(screen.getAllByRole('button', { name }).length, name).toBeGreaterThan(0);
  });
});

describe('the drill helpers', () => {
  it('turn a period into its key and back into its days', () => {
    expect(keyOf('week', { start: '2026-12-01', end: '2026-12-06' })).toBe('2026-12-01~2026-12-06');
    expect(rangeOf('month', '2026-02')).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(rangeOf('month', '2026-13')).toBeUndefined();
    expect(rangeOf('week', '2026-12-06~2026-12-01')).toBeUndefined();
    expect(shortRange('2026-11-01', '2026-11-18')).toBe('1 Nov to 18 Nov 2026');
    expect(bestAndLowest('year', [LEVELS.year[0] as IncomePeriod], 'net', String)).toBe('');
  });
});

describe('the Export (issue #1317, ADR-196)', () => {
  it('sends the level, days, shop and income shown on screen', async () => {
    shell();
    await screen.findByRole('article', { name: 'All branches together' });
    fireEvent.click(screen.getByRole('radio', { name: 'Gross' }));
    const run = { id: 'run-1', export_key: 'lending.export.performance', format: 'xlsx', status: 'queued', file_name: 'File.xlsx' };
    const create = vi.spyOn(exportsClient, 'create').mockResolvedValue(run);
    vi.spyOn(exportsClient, 'get').mockResolvedValue(run);
    fireEvent.click(await screen.findByRole('button', { name: 'Export' }));
    fireEvent.click(await screen.findByRole('button', { name: /Excel/ }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0]?.[0]).toBe('lending.export.performance');
    expect(create.mock.calls[0]?.[2]).toMatchObject({ level: 'year', basis: 'gross' });
    vi.restoreAllMocks();
  });
});
