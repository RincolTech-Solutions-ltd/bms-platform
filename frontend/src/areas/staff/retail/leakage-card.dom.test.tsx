// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RetailError } from '../../../api/retail';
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
    Link: ({ children, to, className }: { children: unknown; to: string; className?: string }) => (
      <a href={to} className={className}>{children as never}</a>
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

  it('opens each cancelled sale on its own, and the cash summary for cash not banked (issue #1382)', async () => {
    const cancelled: LeakageFinding = {
      kind: 'seller_late_voids',
      area: 'sellers',
      severity: 'low',
      impact_minor: 90000,
      sentence: 'Test Shop North: Test Seller cancelled 3 sales more than 30 minutes after the sale in the last 4 weeks, worth UGX 22,500 a week on average; before that it was UGX 0 a week.',
      link: '/staff/retail/sales',
      opens: ['1', '2', '3'].map((n) => ({ label: `sale T-${n}`, link: `/staff/retail/sales/${n}` })),
    };
    const cash: LeakageFinding = {
      kind: 'cash_not_banked',
      area: 'cash',
      severity: 'medium',
      impact_minor: 340000,
      sentence: 'Test Shop North: by the cash book, UGX 340,000 in cash has not been banked. The last banking recorded was on 14 Dec. Check that the money is in the shop. If it was banked, record the banking.',
      link: '/staff/retail/cash-summary',
    };
    vi.spyOn(retailLeakage, 'report').mockResolvedValue(report([cancelled, cash]));
    draw();
    expect(await screen.findByText(cancelled.sentence ?? '')).toBeTruthy();
    const all = within(screen.getByRole('list', { name: 'Everything found' })).getAllByRole('link').map((a) => a.getAttribute('href'));
    expect(all).toEqual(['/staff/retail/sales/1', '/staff/retail/sales/2', '/staff/retail/sales/3', '/staff/retail/cash-summary']);
    expect(screen.getAllByText('Open sale T-1')).toHaveLength(2);
    cleanup();
    draw({ ...owner, permissions: (owner.permissions ?? []).filter((p) => p !== 'retail.cashbook.read') } as typeof owner);
    expect(await screen.findByText(cash.sentence ?? '')).toBeTruthy();
    expect(screen.queryAllByRole('link').map((a) => a.getAttribute('href'))).not.toContain('/staff/retail/cash-summary');
  });

  it('names no size on a line without an amount (review of #1383)', async () => {
    const none: LeakageFinding = {
      kind: 'cash_no_bankings',
      area: 'cash',
      severity: 'low',
      impact_minor: 0,
      sentence: "Test Shop North: no banking is recorded in the app, so the cash book can't show how much of the cash is banked.",
      link: '/staff/retail/cash-summary',
    };
    vi.spyOn(retailLeakage, 'report').mockResolvedValue(report([none]));
    draw();
    expect(await screen.findByText(none.sentence ?? '')).toBeTruthy();
    expect(screen.queryByText(/amount, see the records/)).toBeNull();
    expect(screen.getAllByText('See the records')).toHaveLength(2);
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

  it('is left out, never a red box, when the server says it is not for this person or not there (issue #1774)', async () => {
    for (const status of [403, 404]) {
      const asked = vi.spyOn(retailLeakage, 'report').mockRejectedValue(new RetailError('Not here.', status));
      draw(owner);
      await waitFor(() => expect(screen.queryByText('Where money is leaking')).toBeNull());
      expect(asked).toHaveBeenCalled();
      expect(screen.queryByRole('alert')).toBeNull();
      cleanup();
    }
  });

  it('still says a failure that is one', async () => {
    vi.spyOn(retailLeakage, 'report').mockRejectedValue(new RetailError('The report could not be made.', 500));
    draw(owner);
    expect((await screen.findByRole('alert')).textContent).toBe('The report could not be made.');
  });

  it('is not drawn for someone who may not read profit', () => {
    const report = vi.spyOn(retailLeakage, 'report');
    draw({ ...owner, permissions: ['retail.sale.read'] } as typeof owner);
    expect(screen.queryByText('Where money is leaking')).toBeNull();
    expect(report).not.toHaveBeenCalled();
  });
});
