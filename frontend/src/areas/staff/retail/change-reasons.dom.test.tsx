// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import { RetailError, retail, type Product, type ResolvedLine } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { offlineProblem } from '../../../offline/catalogue';
import { StaffContext } from '../context';
import { EARLIER_DATE, entryDate } from './cash-state';
import { PriceForm } from './catalogue-products';
import { VoidAction } from './cash-ui';
import { blankCredit, creditProblem } from './credits-state';
import { ReasonPanel } from './purchasing-ui';
import { UndoFormView } from './usage-undo';
import { ReasonField, reasonToSend, refusedForReason, useChangeReasons } from './change-reasons';
import { editProblem } from './edit-sale-state';
import { SaleLineCard } from './sale-line';
import { draftProblem, newLine, type Draft } from './sale-state';

// FR-RET-106, ADR-148 (issue #1042): with the Owner's require_change_reasons on, every reason box is shown and required as
// before; off, the box is hidden behind one small "Add a note" link and nothing blocks the change. Names and amounts are
// fabricated.

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const admin = { ...mockMe('admin'), module_capabilities: { retail: ['price_lists'] } };
const asking = { ...admin, require_change_reasons: true };
const notAsking = { ...admin, require_change_reasons: false };
const branch = admin.branches?.[0]?.id ?? '';

const inStaff = (me: Me, node: ReactElement) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <StaffContext.Provider value={{ me, branch }}>{node}</StaffContext.Provider>
    </QueryClientProvider>,
  );

const pen: Product = { id: 'p1', code: 'T-PEN', description: 'Test pen', unit: 'piece', unit_id: 'u-piece', sell_minor: 100, cost_minor: 30, active: true, qty: '100.000', version: 1 };
const resolved: ResolvedLine = { product_id: 'p1', qty: '1.000', unit_price_minor: 100, line_total_minor: 100, price_source: 'retail' };
const typedLine = { ...newLine(pen), price: '85', typed: true };

const saleDraft = (lines = [typedLine]): Draft => ({ branchId: 'b1', method: 'cash', customerId: '', newBuyerName: '', newBuyerContact: '', dueDate: '', lines } as unknown as Draft);

function Asked() {
  return <p data-testid="asked">{String(useChangeReasons())}</p>;
}

describe('the setting on /me', () => {
  it('is off unless the Owner turned it on, also for a profile saved before the field existed', () => {
    inStaff(asking, <Asked />);
    expect(screen.getByTestId('asked').textContent).toBe('true');
    cleanup();
    // The mock business opts in, as its mock routes still refuse a short reason.
    inStaff(mockMe('admin'), <Asked />);
    expect(screen.getByTestId('asked').textContent).toBe('true');
    cleanup();
    const saved = { ...mockMe('admin') } as Record<string, unknown>;
    delete saved.require_change_reasons;
    inStaff(saved as Me, <Asked />);
    expect(screen.getByTestId('asked').textContent).toBe('false');
    cleanup();
    inStaff(notAsking, <Asked />);
    expect(screen.getByTestId('asked').textContent).toBe('false');
    cleanup();
    render(<Asked />);
    expect(screen.getByTestId('asked').textContent).toBe('true');
  });
});

describe('ReasonField', () => {
  it('asked, shows the question and the box', () => {
    render(<ReasonField id="r" label="Why is it voided?" value="" onChange={() => undefined} asked />);
    expect(screen.getByLabelText('Why is it voided?')).toBeTruthy();
    expect(screen.queryByText('Add a note')).toBeNull();
  });

  it('not asked, shows one small Add a note link that opens an optional box', () => {
    const typed: string[] = [];
    render(<ReasonField id="r" label="Why is it voided?" value="" onChange={(v) => typed.push(v)} asked={false} />);
    expect(screen.queryByLabelText('Why is it voided?')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add a note' }));
    fireEvent.change(screen.getByLabelText('Note (optional)'), { target: { value: 'Agreed with the buyer' } });
    expect(typed).toEqual(['Agreed with the buyer']);
  });

  it('sends what is typed, or nothing, when not asked; asked, only a full reason', () => {
    expect(reasonToSend(true, 'ok', 5)).toBeNull();
    expect(reasonToSend(true, '  Entered twice ', 5)).toBe('Entered twice');
    expect(reasonToSend(false, '', 5)).toBe('');
    expect(reasonToSend(false, 'ok', 5)).toBe('ok');
  });
});

describe('a sale line sold at another price (the screen of issue #1042)', () => {
  const card = (me: Me) =>
    inStaff(me, <SaleLineCard line={typedLine} index={0} unitsOn={false} price={{ resolved, canOverride: true, listName: 'Retail' }} onQty={() => undefined} onPrice={() => undefined} onUnit={() => undefined} onReason={() => undefined} onReset={() => undefined} onRemove={() => undefined} />);

  it('asks why while the setting is on, and the sale waits for it', () => {
    card(asking);
    expect(screen.getByLabelText('Why is the price changed? (at least 5 characters)')).toBeTruthy();
    expect(draftProblem(saleDraft(), true, { resolved: [resolved], checking: false }, undefined, true)).toBe('Give a reason for each changed price.');
    expect(offlineProblem(saleDraft(), true, true)).toMatch(/Say why the price of Test pen is changed/);
  });

  it('shows no required box when the Owner turned it off, and the sale can be saved', () => {
    card(notAsking);
    expect(screen.queryByLabelText('Why is the price changed? (at least 5 characters)')).toBeNull();
    // Nothing in the price stops the sale, so it is folded until the amount is tapped (issue #1502).
    expect(screen.queryByRole('button', { name: 'Add a note' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /edit price$/ }));
    expect(screen.getByRole('button', { name: 'Add a note' })).toBeTruthy();
    expect(screen.getByText('Use the list price')).toBeTruthy();
    expect(draftProblem(saleDraft(), true, { resolved: [resolved], checking: false }, undefined, false)).toBeNull();
    expect(offlineProblem(saleDraft(), true, false)).toBeNull();
    // Who may change a price is still the rule.
    expect(offlineProblem(saleDraft(), false, false)).toMatch(/you may not change prices/);
  });
});

describe('a list price change', () => {
  it('asked, Save waits for a reason; not asked, it does not', () => {
    vi.spyOn(retail, 'priceHistory').mockResolvedValue([]);
    inStaff(asking, <PriceForm product={pen} onSaved={() => undefined} onCancel={() => undefined} />);
    expect(screen.getByLabelText('Why is the price changing?')).toBeTruthy();
    cleanup();
    inStaff(notAsking, <PriceForm product={pen} onSaved={() => undefined} onCancel={() => undefined} />);
    expect(screen.queryByLabelText('Why is the price changing?')).toBeNull();
    expect(screen.getByRole('button', { name: 'Add a note' })).toBeTruthy();
  });
});

describe('an earlier date and a sale edit', () => {
  it('asked, an earlier day needs its reason; not asked, it sends Earlier date', () => {
    const on = entryDate(true, '2026-11-20', '', '2026-12-06');
    expect(on.reasonMissing).toBe(true);
    const off = entryDate(true, '2026-11-20', '', '2026-12-06', false, false);
    expect(off.reasonMissing).toBe(false);
    expect(off.sent).toEqual({ date: '2026-11-20', reason: EARLIER_DATE });
    // What is typed is sent as typed.
    expect(entryDate(true, '2026-11-20', 'Late receipt', '2026-12-06', false, false).sent?.reason).toBe('Late receipt');
  });

  it('asked, an edit needs five characters; not asked, none', () => {
    const sale = { payment_method: 'cash', lines: [{ line_no: 1, qty: '1.000', unit_price_minor: 100 }] } as Parameters<typeof editProblem>[1];
    const form = { reason: '', method: 'cash', lines: [{ lineNo: 1, qty: '1', price: '90' }] } as unknown as Parameters<typeof editProblem>[0];
    expect(editProblem(form, sale, true)).toMatch(/Say why/);
    expect(editProblem(form, sale, false)).toBeNull();
  });
});

describe('the void, cancel and undo panels', () => {
  it('the purchasing panel waits for five characters while asked, and sends an empty note when not', () => {
    const sent: string[] = [];
    const panel = (me: Me) => inStaff(me, <ReasonPanel openLabel="Void this invoice" question="Why is it voided?" confirmLabel="Void it" onSubmit={(r) => sent.push(r)} />);
    panel(asking);
    fireEvent.click(screen.getByRole('button', { name: 'Void this invoice' }));
    expect(screen.getByLabelText('Why is it voided? (at least 5 characters)')).toBeTruthy();
    fireEvent.submit(screen.getByRole('form', { name: 'Void this invoice' }));
    expect(sent).toEqual([]);
    cleanup();
    panel(notAsking);
    fireEvent.click(screen.getByRole('button', { name: 'Void this invoice' }));
    expect(screen.queryByLabelText('Why is it voided? (at least 5 characters)')).toBeNull();
    expect(screen.getByRole('button', { name: 'Add a note' })).toBeTruthy();
    fireEvent.submit(screen.getByRole('form', { name: 'Void this invoice' }));
    expect(sent).toEqual(['']);
  });

  it('the cash book Void needs words while asked, and none when not', async () => {
    const run = vi.fn().mockResolvedValue({});
    inStaff(asking, <VoidAction what="expense" run={run} />);
    fireEvent.click(screen.getByRole('button', { name: 'Void' }));
    expect(screen.getByLabelText('Why is this expense being voided?')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Confirm void' }) as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    inStaff(notAsking, <VoidAction what="expense" run={run} />);
    fireEvent.click(screen.getByRole('button', { name: 'Void' }));
    expect(screen.queryByLabelText('Why is this expense being voided?')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm void' }));
    await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    expect(run.mock.calls[0]?.[0]).toBe('');
  });

  it('undoing a usage entry needs words while asked, and none when not', () => {
    const undone: string[] = [];
    inStaff(asking, <UndoFormView onUndo={(r) => undone.push(r)} onCancel={() => undefined} />);
    expect(screen.getByLabelText('Why is this entry wrong?')).toBeTruthy();
    fireEvent.submit(screen.getByRole('form', { name: 'Undo this entry' }));
    expect(undone).toEqual([]);
    cleanup();
    inStaff(notAsking, <UndoFormView onUndo={(r) => undone.push(r)} onCancel={() => undefined} />);
    expect(screen.queryByLabelText('Why is this entry wrong?')).toBeNull();
    fireEvent.submit(screen.getByRole('form', { name: 'Undo this entry' }));
    expect(undone).toEqual(['']);
  });

  it('a supplier credit asks why only while asked', () => {
    const form = { ...blankCredit('2026-12-06', 'bill-1'), supplierRef: 'SC-01' };
    expect(creditProblem(form, 1_000, true)).toMatch(/Say why/);
    expect(creditProblem(form, 1_000, false) ?? '').not.toMatch(/Say why/);
  });
});

describe('a refusal for want of a reason', () => {
  it('is told from other refusals, so /me is read again after the Owner turns reasons on', () => {
    expect(refusedForReason(new RetailError('x', 422, 'override_reason_required'))).toBe(true);
    expect(refusedForReason(new RetailError('x', 422, 'validation_failed', { errors: [{ field: 'reason', code: 'invalid' }] }))).toBe(true);
    expect(refusedForReason(new RetailError('x', 422, 'validation_failed', { errors: [{ field: 'date_reason', code: 'reason_required' }] }))).toBe(true);
    expect(refusedForReason(new RetailError('x', 422, 'validation_failed', { errors: [{ field: 'qty', code: 'invalid' }] }))).toBe(false);
    expect(refusedForReason(new RetailError('x', 422, 'price_below_cost'))).toBe(false);
    expect(refusedForReason(new Error('offline'))).toBe(false);
  });
});

