// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// Loans to watch (issue #1154, ADR-193): the empty state, the findings with their links and the money at risk, the priority in
// words, and the week's note by the AI assistant shown first under its advisory label, or not at all when there is none. Loan
// numbers, names and figures are invented.

const loanWatch = vi.fn();

vi.mock('../../../api/lending', async (original) => {
  const real = await original<typeof import('../../../api/lending')>();
  return { ...real, lending: { ...real.lending, loanWatch } };
});

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return {
    ...real,
    Link: ({ children, to, params }: { children: unknown; to: string; params?: Record<string, string> }) => {
      const href = Object.entries(params ?? {}).reduce((path, [k, v]) => path.replace(`$${k}`, v), to);
      return <a href={href}>{children as never}</a>;
    },
  };
});

const { LoanWatchCard } = await import('./loan-watch-card');

const LOAN = '55555555-5555-4555-8555-555555555555';
const MEMBER = '66666666-6666-4666-8666-666666666666';

function shell() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <LoanWatchCard />
    </QueryClientProvider>,
  );
}

const findings = [
  {
    kind: 'ending_with_balance',
    check: 'slipping',
    severity: 'high',
    sentence: 'Loan LN000041 is due to finish on 28 Dec with UGX 900,000 still owed, 90% of the UGX 1,000,000 lent.',
    at_risk_minor: 900_000,
    count: 1,
    link_kind: 'loan',
    link_id: LOAN,
  },
  {
    kind: 'several_loans',
    check: 'risk',
    severity: 'low',
    sentence: 'Test Borrower 07 has 2 active loans at once, owing UGX 500,000 in all.',
    at_risk_minor: 500_000,
    count: 2,
    link_kind: 'member',
    link_id: MEMBER,
  },
  {
    kind: 'officer_facts',
    check: 'officer',
    severity: 'medium',
    sentence: 'Test Officer 01 collected UGX 100,000 of UGX 400,000 due in the last 4 weeks (25%; the business as a whole 67%).',
    at_risk_minor: 300_000,
    count: 3,
    link_kind: 'insights',
  },
];

afterEach(() => {
  cleanup();
  loanWatch.mockReset();
});

describe('Loans to watch', () => {
  it('says there is nothing to worry about on a clean book', async () => {
    loanWatch.mockResolvedValue({ as_of: '2026-12-18', currency: 'UGX', findings: [], more: 0, note: null });
    shell();
    expect(await screen.findByText('No loans to worry about this week.')).toBeTruthy();
    expect(screen.queryByRole('list')).toBeNull();
  });

  it('lists each finding with its link, the money at risk and the priority in words', async () => {
    loanWatch.mockResolvedValue({ as_of: '2026-12-18', currency: 'UGX', findings, more: 0, note: null });
    shell();
    const list = await screen.findByRole('list', { name: 'Findings, most money at risk first' });
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(within(items[0] as HTMLElement).getByRole('link').getAttribute('href')).toBe(`/staff/lending/loans/${LOAN}`);
    expect(items[0]?.textContent).toContain('UGX 900,000');
    expect(items[0]?.textContent).toContain('Look at this first');
    expect(within(items[1] as HTMLElement).getByRole('link').getAttribute('href')).toBe(`/staff/lending/members/${MEMBER}`);
    expect(items[1]?.textContent).toContain('Keep an eye on it');
    expect(within(items[2] as HTMLElement).getByRole('link').getAttribute('href')).toBe('/staff/insights');
    expect(screen.queryByText(/AI assistant/)).toBeNull();
    expect(screen.getByText(/not who is at fault/)).toBeTruthy();
  });

  it('shows the AI write-up first, under its advisory label, when the week has one', async () => {
    loanWatch.mockResolvedValue({
      as_of: '2026-12-18',
      currency: 'UGX',
      findings,
      more: 0,
      note: {
        week_of: '2026-12-14',
        written_at: '2026-12-14T04:30:00Z',
        lines: [{ text: 'Loan LN000041 ends on 28 Dec with UGX 900,000 still owed.', link_kind: 'loan', link_id: LOAN }],
      },
    });
    shell();
    const note = await screen.findByRole('region', { name: /This week in plain words, by the AI assistant \(advisory\)/ });
    expect(note.textContent).toContain('week of 14 Dec 2026');
    expect(within(note).getByRole('link', { name: 'Loan LN000041 ends on 28 Dec with UGX 900,000 still owed.' }).getAttribute('href')).toBe(
      `/staff/lending/loans/${LOAN}`,
    );
    // The deterministic sentences are still there below it.
    expect(screen.getByRole('list', { name: 'Findings, most money at risk first' })).toBeTruthy();
  });

  it('shows five and counts the rest', async () => {
    const many = Array.from({ length: 7 }, (_, i) => ({ ...findings[0], sentence: `Finding ${i + 1}.`, link_id: `${LOAN.slice(0, -1)}${i}` }));
    loanWatch.mockResolvedValue({ as_of: '2026-12-18', currency: 'UGX', findings: many, more: 3, note: null });
    shell();
    const list = await screen.findByRole('list', { name: 'Findings, most money at risk first' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(5);
    expect(screen.getByText(/5 more findings\./)).toBeTruthy();
  });
});
