// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { retailLeakage, type LeakageFinding, type LeakageReport } from '../../../api/retail-leakage';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';
import { LeakageCard } from './leakage-card';

// Issue #1152 (ADR-195, FR-RET-136): the Where money is leaking card shows the server's findings, each one tap to its records; the top
// three with what to do next; and "Nothing unusual in the last 4 weeks" with none.
// Every name and figure is fabricated.

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return {
    ...real,
    Link: ({ children, to, search, className }: { children: unknown; to: string; search?: Record<string, string>; className?: string }) => (
      <a href={search && Object.keys(search).length > 0 ? `${to}?${new URLSearchParams(search)}` : to} className={className}>{children as never}</a>
    ),
  };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const owner = mockMe('admin');

function draw(who = owner) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me: who, branch: null }}>
        <LeakageCard />
      </StaffContext.Provider>
    </QueryClientProvider>,
  );
}

const DISCOUNTS = 'Test Shop North: sales by Test Seller had UGX 200,000 off the usual prices on 10 lines in the last 4 weeks.';
const TRANSPORT = 'Test Shop North: Transport expenses were UGX 300,000 in the last 4 weeks, 50% above the usual UGX 200,000.';
const discounts: LeakageFinding = {
  kind: 'seller_discounts',
  area: 'sellers',
  severity: 'high',
  impact_minor: 180000,
  sentence: DISCOUNTS,
  link: '/staff/retail/controls',
};
const transport: LeakageFinding = {
  kind: 'expense_growth',
  area: 'expenses',
  severity: 'medium',
  impact_minor: 120000,
  sentence: TRANSPORT,
  link: '/staff/retail/expenses-report',
};

function report(findings: LeakageFinding[]): LeakageReport {
  return {
    recent_from: '2026-11-21',
    recent_to: '2026-12-18',
    base_from: '2026-09-26',
    base_to: '2026-11-20',
    currency: 'UGX',
    findings,
    write_up: { lines: findings.slice(0, 3).map((f) => ({ text: `${f.sentence} Next: look at it.`, link: f.link ?? '', kind: f.kind ?? '', opens: f.opens })) },
  };
}

describe('the Where money is leaking card (issue #1152)', () => {
  it('says nothing unusual when the rules found nothing', async () => {
    vi.spyOn(retailLeakage, 'report').mockResolvedValue(report([]));
    draw();
    expect(await screen.findByText('Nothing unusual in the last 4 weeks.')).toBeTruthy();
  });

  it('lists every finding with a link to its records, the biggest on top with what to do next', async () => {
    vi.spyOn(retailLeakage, 'report').mockResolvedValue(report([discounts, transport]));
    draw();
    expect(await screen.findByText(DISCOUNTS)).toBeTruthy();
    expect(screen.getByText(`${DISCOUNTS} Next: look at it.`)).toBeTruthy();
    const links = screen.getAllByRole('link').map((a) => a.getAttribute('href'));
    expect(links).toContain('/staff/retail/controls');
    expect(links).toContain('/staff/retail/expenses-report');
    expect(screen.getByText('Large amount, see the records')).toBeTruthy();
    expect(screen.queryByText(/AI assistant/)).toBeNull();
  });

  it('opens the cash summary on each day the cash was short (issue #1382)', async () => {
    const short: LeakageFinding = {
      kind: 'cash_short',
      area: 'cash',
      severity: 'low',
      impact_minor: 90000,
      sentence: 'Test Shop North: at least UGX 90,000 that should be banked by now is not. Less than the day\'s own amount was banked on 3 days (12, 14 and 15 Dec). Open those days in the Cash summary to compare the cash book with the bank slips.',
      link: '/staff/retail/cash-summary',
      opens: ['12', '14', '15'].map((d) => ({ label: `${d} Dec, Test Shop North`, link: `/staff/retail/cash-summary?day=2026-12-${d}` })),
    };
    vi.spyOn(retailLeakage, 'report').mockResolvedValue(report([short]));
    draw();
    expect(await screen.findByText(short.sentence ?? '')).toBeTruthy();
    const all = within(screen.getByRole('list', { name: 'Everything found' })).getAllByRole('link').map((a) => a.getAttribute('href'));
    expect(all).toEqual(['12', '14', '15'].map((d) => `/staff/retail/cash-summary?day=2026-12-${d}`));
    expect(screen.getAllByText('Open 12 Dec, Test Shop North')).toHaveLength(2);
    cleanup();
    draw({ ...owner, permissions: (owner.permissions ?? []).filter((p) => p !== 'retail.cashbook.read') } as typeof owner);
    expect(await screen.findByText(short.sentence ?? '')).toBeTruthy();
    expect(screen.queryAllByRole('link')).toEqual([]);
  });

  it('keeps its help text to one sentence (design-guard item 15)', async () => {
    vi.spyOn(retailLeakage, 'report').mockResolvedValue(report([discounts]));
    draw();
    const hint = await screen.findByText(/^From your own records/);
    const text = hint.textContent ?? '';
    expect(text).toBe('From your own records: the last 4 weeks set against the 8 weeks before.');
    expect(text.match(/[.!?](\s|$)/g)?.length).toBe(1);
    expect(screen.queryByText(/amount\. See the records/)).toBeNull();
  });

  it('gives no tap into Controls to a profit reader who may not open it (review of ab6b754, item 3)', async () => {
    vi.spyOn(retailLeakage, 'report').mockResolvedValue(report([discounts, transport]));
    draw({ ...owner, permissions: (owner.permissions ?? []).filter((p) => p !== 'retail.controls.read') } as typeof owner);
    expect(await screen.findByText(DISCOUNTS)).toBeTruthy();
    expect(screen.getByText(`${DISCOUNTS} Next: look at it.`)).toBeTruthy();
    const links = screen.getAllByRole('link').map((a) => a.getAttribute('href'));
    expect(links).not.toContain('/staff/retail/controls');
    expect(links).toContain('/staff/retail/expenses-report');
  });

  it('is not drawn for someone who may not read profit', () => {
    const report = vi.spyOn(retailLeakage, 'report');
    draw({ ...owner, permissions: ['retail.sale.read'] } as typeof owner);
    expect(screen.queryByText('Where money is leaking')).toBeNull();
    expect(report).not.toHaveBeenCalled();
  });
});
