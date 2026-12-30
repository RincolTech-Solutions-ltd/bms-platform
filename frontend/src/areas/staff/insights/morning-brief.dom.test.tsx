// @vitest-environment jsdom
import { says } from '../../../components/amounts-test-kit';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MorningBrief } from '../../../api/advisor';

// A lender's morning brief (issue #1377, ADR-215): each point with its one thing to do as a link to the screen, one line on a
// quiet day, the advisory line under it, and nothing when the assistant is off. Names, numbers and amounts are invented.

const load = vi.fn();

vi.mock('../../../api/advisor', async (original) => {
  const real = await original<typeof import('../../../api/advisor')>();
  return { ...real, advisor: { ...real.advisor, brief: load } };
});

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return {
    ...real,
    Link: ({ children, to, params, search, className }: { children: unknown; to: string; params?: Record<string, string>; search?: Record<string, string>; className?: string }) => {
      const path = Object.entries(params ?? {}).reduce((at, [k, v]) => at.replace(`$${k}`, v), to);
      return <a className={className} href={search ? `${path}?${new URLSearchParams(search)}` : path}>{children as never}</a>;
    },
  };
});

const { MorningBriefCard, MorningBriefView } = await import('./morning-brief');

const LOAN = '55555555-5555-4555-8555-555555555555';

const brief: MorningBrief = {
  label: 'Your morning brief',
  as_of: '2026-12-22T05:05:00Z',
  facts_as_of: '2026-12-22',
  summary: '',
  points: [
    {
      code: 'due_today',
      happening: 'UGX 500,000 is due today on 2 loans and is not paid yet.',
      why: 'Any loan not paid today is late tomorrow.',
      action: 'See who to remind today',
      link: { screen: 'rows', table: 'expected', params: { date: '2026-12-22' }, title: 'Due today', from: '2026-12-22', to: '2026-12-22' },
    },
    {
      code: 'late',
      happening: 'UGX 910,000 is late on 2 loans.',
      why: 'UGX 650,000 of it is with Test Borrower 01, 12 days late.',
      action: 'Start with Test Borrower 01',
      link: { screen: 'loan', loan_id: LOAN },
    },
    {
      code: 'money_out',
      happening: 'Investments worth UGX 300,000 end by 29 December, to pay back or renew.',
      why: 'Nothing falls due from borrowers by 29 December.',
      action: 'Plan the cash for them',
      link: null,
    },
  ],
  note: 'Written by BMS from your loan records, penalties not counted. Check before you act. It changes no record.',
};

function shell(card: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return { client, ...render(<QueryClientProvider client={client}>{card}</QueryClientProvider>) };
}

// Tuesday 22 December 2026, 08:05 in Kampala; only the date is held, so the waits of the tests run as usual.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-22T05:05:00Z') });
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  load.mockReset();
});

describe('the morning brief', () => {
  it('tells each point in order, with its one thing to do as the link to the screen', async () => {
    load.mockResolvedValue(brief);
    shell(<MorningBriefCard />);
    await screen.findByRole('list');
    const card = screen.getByRole('region', { name: 'Your morning brief' });
    expect(within(card).getAllByRole('listitem').map((li) => li.querySelector('p')?.textContent)).toEqual(brief.points.map((p) => p.happening));

    const due = new URL(within(card).getByRole('link', { name: 'See who to remind today' }).getAttribute('href') ?? '', 'https://demo.example');
    expect(due.pathname).toBe('/staff/insights');
    expect(JSON.parse(due.searchParams.get('rows') ?? '')).toEqual({
      target: { table: 'expected', params: { date: '2026-12-22' }, title: 'Due today' },
      filter: { from: '2026-12-22', to: '2026-12-22' },
    });
    expect(within(card).getByRole('link', { name: 'Start with Test Borrower 01' }).getAttribute('href')).toBe(`/staff/lending/loans/${LOAN}`);
    // No screen the person may open: said, not linked.
    expect(within(card).getAllByRole('link')).toHaveLength(2);
    expect(within(card).getByText('Plan the cash for them')).toBeTruthy();
    // The day and time of the business under the title; the advisory line is the last and small one.
    expect(within(card).getByText('Tuesday 22 December, 08:05')).toBeTruthy();
    expect(card.lastElementChild?.className).toBe('hint');
    expect(card.lastElementChild?.textContent).toBe(brief.note);
    expect(card.textContent).not.toMatch(/priority|PAR|AI/);
  });

  it('opens the rows in place on the Insights page', async () => {
    load.mockResolvedValue(brief);
    const onRows = vi.fn();
    shell(<MorningBriefCard onRows={onRows} />);
    fireEvent.click(await screen.findByRole('button', { name: 'See who to remind today' }));
    expect(onRows).toHaveBeenCalledWith({
      target: { table: 'expected', params: { date: '2026-12-22' }, title: 'Due today' },
      filter: { from: '2026-12-22', to: '2026-12-22' },
    });
  });

  /** The brief taken in hand on 21 December, then the night passes with the page left open. */
  async function overnight() {
    vi.setSystemTime(new Date('2026-12-21T05:00:00Z'));
    load.mockResolvedValue({ ...brief, as_of: '2026-12-21T05:00:00Z', facts_as_of: '2026-12-21' });
    const page = shell(<MorningBriefCard />);
    await screen.findByRole('list');
    vi.setSystemTime(new Date('2026-12-22T05:05:00Z'));
    return page;
  }

  /** Draws the page again, as its half-minute look does. */
  const lookAgain = (page: ReturnType<typeof shell>) => page.rerender(
    <QueryClientProvider client={page.client}><MorningBriefCard /></QueryClientProvider>,
  );

  it("never reads yesterday's today as today, and says it could not load only once it has failed", async () => {
    const page = await overnight();
    let fail: (e: Error) => void = () => {};
    load.mockImplementation(() => new Promise((_, no) => { fail = no; }));
    lookAgain(page);
    const card = await screen.findByRole('region', { name: "Yesterday's brief" });
    expect(card.textContent).toContain('This brief was for Monday 21 December, so it is not shown. Loading the new one.');
    expect(card.textContent).not.toMatch(/due today|UGX|Test Borrower|could not/);
    expect(within(card).queryByRole('button')).toBeNull();
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    fail(new Error('no network'));
    expect(await screen.findByText(/could not be loaded yet/)).toBeTruthy();
    load.mockResolvedValue(brief);
    fireEvent.click(screen.getByRole('button', { name: "Load today's brief" }));
    expect(await screen.findByText(says(brief.points[0]?.happening ?? ''))).toBeTruthy();
    expect(screen.queryByRole('region', { name: "Yesterday's brief" })).toBeNull();
  });

  it('names the day of an older brief', () => {
    render(<MorningBriefView brief={{ ...brief, facts_as_of: '2026-12-18' }} today="2026-12-22" failed />);
    expect(screen.getByRole('region', { name: 'Brief of Friday 18 December' })).toBeTruthy();
  });

  it("shows today's brief on a phone set to the wrong date", async () => {
    for (const wrong of ['2026-12-25T05:05:00Z', '2025-01-01T05:05:00Z']) {
      vi.setSystemTime(new Date(wrong));
      load.mockResolvedValue(brief);
      shell(<MorningBriefCard />);
      expect(await screen.findByText(says(brief.points[0]?.happening ?? ''))).toBeTruthy();
      expect(screen.getByRole('region', { name: 'Your morning brief' })).toBeTruthy();
      cleanup();
    }
  });

  it('says old debts under the points', async () => {
    const old = 'Another UGX 4,000,000 is on 2 loans more than 90 days late.';
    load.mockResolvedValue({ ...brief, summary: old });
    shell(<MorningBriefCard />);
    const line = await screen.findByText(says(old));
    expect(line.closest('p')?.previousElementSibling?.tagName).toBe('OL');
  });

  it('is one line on a day that needs nothing', async () => {
    const quiet = 'Nothing needs you today: no payment is late or due. Next is UGX 260,000 on Thursday 24 December.';
    load.mockResolvedValue({ ...brief, summary: quiet, points: [] });
    shell(<MorningBriefCard />);
    expect(await screen.findByText(says(quiet))).toBeTruthy();
    expect(screen.queryByRole('list')).toBeNull();
  });

  it('draws nothing when the assistant is off, and one quiet line when it cannot be loaded', async () => {
    load.mockResolvedValue(null);
    const off = shell(<MorningBriefCard />);
    await vi.waitFor(() => expect(off.container.innerHTML).toBe(''));
    cleanup();
    load.mockRejectedValue(new Error('no'));
    shell(<MorningBriefCard />);
    expect(await screen.findByText(/could not be loaded/)).toBeTruthy();
  });
});
