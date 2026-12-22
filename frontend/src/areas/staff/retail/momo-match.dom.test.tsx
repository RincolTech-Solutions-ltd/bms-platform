// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { retail, type MomoMatch } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';
import { MomoMatchScreen } from './momo-match';

// Issue #1147 (FR-RET-124): Check mobile money sends the pasted statement for the chosen shop and shows each payment in plain
// words, a cash sale that matched one as one tap to the sale. Fabricated statement and figures.

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return {
    ...real,
    Link: ({ children, to, className }: { children: unknown; to: string; className?: string }) => <a href={to} className={className}>{children as never}</a>,
  };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const me = mockMe('admin');
const shop = me.branches?.[0]?.id ?? '';
const sale = 'b0000000-0000-4000-8000-000000000001';

function draw(who = me) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me: who, branch: shop }}>
        <MomoMatchScreen />
      </StaffContext.Provider>
    </QueryClientProvider>,
  );
}

const answer: MomoMatch = {
  branch_id: shop,
  currency: 'UGX',
  format: 'sms',
  from: '2026-12-15',
  to: '2026-12-15',
  matched: 1,
  wrong_method: 1,
  unmatched: 0,
  lines: [
    { line: 1, amount_minor: 3000, paid_at: '2026-12-15T08:10:00', sender_name: 'TEST BUYER ONE', sender_phone: '********0101', status: 'matched', record: { kind: 'sale', id: 'b0000000-0000-4000-8000-000000000002', sale_id: 'b0000000-0000-4000-8000-000000000002', ref: 'HQ-000001', method: 'mobile_money', amount_minor: 3000, business_date: '2026-12-15' }, reasons: ['amount', 'day'] },
    { line: 3, amount_minor: 1500, paid_at: '2026-12-15T08:20:00', sender_name: 'TEST BUYER TWO', status: 'wrong_method', record: { kind: 'sale', id: sale, sale_id: sale, ref: 'HQ-000002', method: 'cash', amount_minor: 1500, business_date: '2026-12-15' }, reasons: ['amount', 'day', 'time'] },
  ],
  not_on_statement: [],
  skipped: [{ line: 5, reason: 'not_money_in' }, { line: 6, reason: 'not_completed' }],
};

describe('Check mobile money (issue #1147)', () => {
  it('sends the pasted text for the shop and shows each payment, a cash sale as one tap to the sale', async () => {
    const asked = vi.spyOn(retail, 'momoMatch').mockResolvedValue(answer);
    draw();
    const check = screen.getByRole('button', { name: 'Check' });
    expect(check).toHaveProperty('disabled', true);

    fireEvent.change(screen.getByLabelText(/Paste the MoMo or Airtel Money statement/), { target: { value: 'You have received UGX 3,000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));

    expect(await screen.findByText('1 in the books, 1 maybe saved as cash, 0 not found.')).toBeTruthy();
    expect(asked).toHaveBeenCalledWith({ branchId: shop, text: 'You have received UGX 3,000' });
    expect(screen.getAllByTestId('momo-line')).toHaveLength(2);
    // The masked number shows as its last four digits after an ellipsis, never a row of stars.
    expect(screen.getByText(/from TEST BUYER ONE, …0101/)).toBeTruthy();
    expect(screen.queryByText(/\*\*\*\*/)).toBeNull();
    // A cash sale is a maybe, with what agreed, never stated as fact.
    expect(screen.getByText(/Maybe saved as cash: Sale HQ-000002/)).toBeTruthy();
    expect(screen.getByText('Same amount, day, time. Check with the seller before you change it.')).toBeTruthy();
    const open = screen.getByRole('link', { name: 'Open the sale' });
    expect(open.getAttribute('href')).toBe(`/staff/retail/sales/${sale}`);
    expect(screen.getByText('1 money sent out, not received')).toBeTruthy();
    // A failed, pending or reversed payment is said as such, never as money sent out.
    expect(screen.getByText('1 failed, pending or reversed, not received')).toBeTruthy();
    expect(screen.getAllByText('Line 5')).toHaveLength(1);
  });

  // JUSTIFICATION-A3: the sixth PR 1175 review: lines not read are one counted row per reason, never a run-on sentence.
  it('groups the lines not read by reason with a count, the line numbers on request', async () => {
    const skipped: NonNullable<MomoMatch['skipped']> = [
      ...Array.from({ length: 200 }, (_, i) => ({ line: i + 10, reason: 'not_money_in' as const })),
      { line: 3, reason: 'duplicate' },
      { line: 4, reason: 'duplicate' },
      { line: 5, reason: 'no_date' },
    ];
    vi.spyOn(retail, 'momoMatch').mockResolvedValue({ ...answer, skipped });
    draw();

    fireEvent.change(screen.getByLabelText(/Paste the MoMo or Airtel Money statement/), { target: { value: 'You have received UGX 3,000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));

    expect(await screen.findByRole('heading', { name: 'Lines not read' })).toBeTruthy();
    const rows = screen.getByTestId('momo-skipped').querySelectorAll(':scope > li');
    expect(rows).toHaveLength(3);
    expect(screen.getByText('200 money sent out, not received')).toBeTruthy();
    expect(screen.getByText('2 the same transaction twice')).toBeTruthy();
    expect(screen.getByText('1 with no date')).toBeTruthy();
    // The line numbers sit in a closed disclosure until asked for.
    expect(screen.getByText('Lines 3, 4').closest('details')?.hasAttribute('open')).toBe(false);
    expect(screen.queryByText(/Lines not read:/)).toBeNull();
  });

  // JUSTIFICATION-A3: the eighth PR 1175 review: a date-only line like one above is kept and flagged, never dropped.
  it('keeps a date-only line like one above and says it may be the same payment', async () => {
    const twice: NonNullable<MomoMatch['lines']>[number] = { line: 4, amount_minor: 1500, paid_at: '2026-12-15T00:00:00', has_time: false, sender_name: 'TEST BUYER THREE', status: 'unmatched' };
    vi.spyOn(retail, 'momoMatch').mockResolvedValue({
      ...answer,
      lines: [twice, { ...twice, line: 5, possible_duplicate: true }],
      skipped: [],
    });
    draw();

    fireEvent.change(screen.getByLabelText(/Paste the MoMo or Airtel Money statement/), { target: { value: 'amount,date\n1500,15/12/2026\n1500,15/12/2026' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));

    expect(await screen.findAllByTestId('momo-line')).toHaveLength(2);
    expect(screen.getAllByText(/Maybe the same payment as a line above/)).toHaveLength(1);
    // Issue #1360: the statement gave a date only, so no made-up midnight is shown.
    expect(screen.queryByText(/00:00/)).toBeNull();
  });

  it('tells a till without the sale history to ask the owner instead of offering the sale', async () => {
    vi.spyOn(retail, 'momoMatch').mockResolvedValue(answer);
    draw({ ...me, permissions: (me.permissions ?? []).filter((p) => p !== 'retail.sale.read') });

    fireEvent.change(screen.getByLabelText(/Paste the MoMo or Airtel Money statement/), { target: { value: 'You have received UGX 1,500' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));

    expect(await screen.findByText('Ask the owner to check this sale.')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Open the sale' })).toBeNull();
  });
});
