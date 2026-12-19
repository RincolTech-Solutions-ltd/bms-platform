// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { retailLeakage, type LeakageFinding, type LeakageReport, type LeakageWriteUp } from '../../../api/retail-leakage';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';
import { LeakageCard } from './leakage-card';

// Issue #1152 (ADR-195, FR-RET-136): the Where money is leaking card shows the server's findings, each one tap to its records; the top
// three in the AI assistant's words when it wrote them, else the rules' own; and "Nothing unusual in the last 4 weeks" with none.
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
    write_up: { source: 'rules', lines: findings.slice(0, 3).map((f) => ({ text: f.sentence ?? '', link: f.link ?? '', kind: f.kind ?? '' })) },
  };
}

describe('the Where money is leaking card (issue #1152)', () => {
  it('says nothing unusual when the rules found nothing, and asks no AI', async () => {
    vi.spyOn(retailLeakage, 'report').mockResolvedValue(report([]));
    const asked = vi.spyOn(retailLeakage, 'writeUp');
    draw();
    expect(await screen.findByText('Nothing unusual in the last 4 weeks.')).toBeTruthy();
    expect(asked).not.toHaveBeenCalled();
  });

  it('lists every finding with a link to its records, in the rules words when the AI is off', async () => {
    vi.spyOn(retailLeakage, 'report').mockResolvedValue(report([discounts, transport]));
    vi.spyOn(retailLeakage, 'writeUp').mockResolvedValue({ source: 'rules', status: 'off', lines: report([discounts, transport]).write_up?.lines ?? [] } as LeakageWriteUp);
    draw();
    expect((await screen.findAllByText(DISCOUNTS)).length).toBe(2);
    const links = screen.getAllByRole('link').map((a) => a.getAttribute('href'));
    expect(links).toContain('/staff/retail/controls');
    expect(links).toContain('/staff/retail/expenses-report');
    expect(screen.getByText('Large amount, see the records')).toBeTruthy();
    expect(screen.queryByText(/Written by the AI assistant/)).toBeNull();
  });

  it('keeps its help text to one sentence (design-guard item 15)', async () => {
    vi.spyOn(retailLeakage, 'report').mockResolvedValue(report([discounts]));
    vi.spyOn(retailLeakage, 'writeUp').mockResolvedValue({ source: 'rules', status: 'off', lines: [] } as LeakageWriteUp);
    draw();
    const hint = await screen.findByText(/^From your own records/);
    const text = hint.textContent ?? '';
    expect(text).toBe('From your own records: the last 4 weeks set against the 8 weeks before.');
    expect(text.match(/[.!?](\s|$)/g)?.length).toBe(1);
    expect(screen.queryByText(/amount\. See the records/)).toBeNull();
  });

  it('shows the AI assistant lines on top when it wrote them, with the same links', async () => {
    vi.spyOn(retailLeakage, 'report').mockResolvedValue(report([discounts, transport]));
    vi.spyOn(retailLeakage, 'writeUp').mockResolvedValue({
      source: 'ai',
      lines: [
        { text: 'Test Seller gave UGX 200,000 off the usual prices at Test Shop North.', link: '/staff/retail/controls', kind: 'seller_discounts' },
        { text: TRANSPORT, link: '/staff/retail/expenses-report', kind: 'expense_growth' },
      ],
    });
    draw();
    expect(await screen.findByText('Test Seller gave UGX 200,000 off the usual prices at Test Shop North.')).toBeTruthy();
    expect(screen.getByText(/Written by the AI assistant/)).toBeTruthy();
    // The full list below still carries the rules' own sentence.
    expect(screen.getByText(DISCOUNTS)).toBeTruthy();
  });

  it('gives no tap into Controls to a profit reader who may not open it (review of ab6b754, item 3)', async () => {
    vi.spyOn(retailLeakage, 'report').mockResolvedValue(report([discounts, transport]));
    vi.spyOn(retailLeakage, 'writeUp').mockResolvedValue({ source: 'rules', status: 'off', lines: [] } as LeakageWriteUp);
    draw({ ...owner, permissions: (owner.permissions ?? []).filter((p) => p !== 'retail.controls.read') } as typeof owner);
    expect((await screen.findAllByText(DISCOUNTS)).length).toBe(2);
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
