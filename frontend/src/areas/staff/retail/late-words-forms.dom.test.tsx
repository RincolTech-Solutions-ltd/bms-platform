// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import type { UnallocatedReceipt } from '../../../api/payments';
import type { CustomerAccount, Product } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';
import { ReceiptActionForm } from '../payments/unallocated';
import { AccountSummary } from './account';
import { LandedFormView } from './landed-cost-new';
import { blankLanded, type LandedForm } from './landed-state';
import { billLinesFrom, blankBill, blankPayment, type BillForm, type PaymentForm } from './payables-state';
import { SaleLineCard } from './sale-line';
import { newLine, type DraftLine as Row } from './sale-state';
import { BillFormView } from './supplier-bill-new';
import { PaymentFormView } from './supplier-payment-new';

// Issue #1783 (docs/ui-rules.md rule 10): the lines that called a half typed amount wrong, the first press of Save, and Enter. Invite someone is in users.dom.test.tsx.
// Everything below is invented.

afterEach(cleanup);

/** A person typing: the box has the cursor, and each key is an input event of its own. */
function typing(box: HTMLElement, ...values: string[]) {
  act(() => box.focus());
  for (const value of values) fireEvent.input(box, { target: { value } });
}
const leave = (box: HTMLElement) => act(() => box.blur());
const save = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
/** Enter in a box, as a browser does it: the key, then a click on the form's send button, unless that is off. */
function enter(box: HTMLInputElement) {
  act(() => box.focus());
  fireEvent.keyDown(box, { key: 'Enter' });
  const send = box.form?.querySelector<HTMLButtonElement>('button:not([type=button])');
  if (send && !send.disabled) fireEvent.click(send);
}

describe('a total beside its parts', () => {
  function Landed() {
    const [form, setForm] = useState<LandedForm>({ ...blankLanded('2026-10-12'), charges: [{ kind: 'freight', amount: '6000' }] } as LandedForm);
    return <LandedFormView form={form} suppliers={[]} picker={null} onChange={setForm} onReview={() => undefined} />;
  }

  it('is called wrong once it is left, not at its first digit', () => {
    render(<Landed />);
    const total = screen.getByLabelText('Invoice total, as printed');
    typing(total, '5', '50', '500');
    expect(screen.queryByTestId('landed-total-mismatch')).toBeNull();
    leave(total);
    expect(screen.getByTestId('landed-total-mismatch').textContent).toMatch(/not the sum of the charges/);
    typing(total, '6000');
    expect(screen.queryByTestId('landed-total-mismatch')).toBeNull();
  });

  it('is called wrong on Enter, with the cursor on it', () => {
    render(<Landed />);
    const total = screen.getByLabelText<HTMLInputElement>('Invoice total, as printed');
    typing(total, '500');
    enter(total);
    expect(screen.getByTestId('landed-total-mismatch')).toBeTruthy();
    expect(document.activeElement).toBe(total);
  });
});

describe('Enter in a form that cannot be sent', () => {
  it('says why on the credit limit and terms of a customer', () => {
    render(<AccountSummary account={{ customer_id: 'c1', name: 'Test Buyer 01', version: 1, terms_days: 30 } as CustomerAccount} canManage onSave={async () => undefined} />);
    fireEvent.click(save('Change the limit and terms'));
    const terms = screen.getByLabelText<HTMLInputElement>(/Payment terms/);
    typing(terms, '4', '40', '400');
    expect(screen.queryByRole('alert')).toBeNull();
    enter(terms);
    expect(screen.getByRole('alert').textContent).toBe('The terms are at most 365 days.');
    expect(document.activeElement).toBe(terms);
  });

  it('says why on a payment that is on no loan yet', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ReceiptActionForm receipt={{ id: 'r1', amount_minor: 5000, currency: 'UGX' } as UnallocatedReceipt} action="allocate" onDone={() => undefined} onCancel={() => undefined} />
      </QueryClientProvider>,
    );
    const subject = screen.getByLabelText<HTMLInputElement>('Loan or savings account identifier');
    typing(subject, 'abc');
    expect(screen.queryByRole('alert')).toBeNull();
    enter(subject);
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(document.activeElement).toBe(subject);
  });
});

describe('the first press of Save', () => {
  /** The box still has the cursor when Save is pressed, as on a phone that leaves it there, then the cursor is on the button. */
  function pressSave(box: HTMLElement, button: HTMLElement) {
    fireEvent.pointerDown(button);
    act(() => button.focus());
    fireEvent.click(button);
    expect(document.activeElement).toBe(box);
    expect(box.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getAllByRole('alert').length).toBeGreaterThan(0);
  }

  it('goes to the wrong line of a supplier invoice', () => {
    function Bill() {
      const [form, setForm] = useState<BillForm>({
        ...blankBill('2026-10-12'), supplierId: 's1',
        lines: billLinesFrom([{ receipt_line_id: 'rl1', receipt_no: 'GR-0001', description: 'Test bulb', unit: 'piece', unbilled_qty: '10.000', unit_cost_minor: 3500 }]).map((l) => ({ ...l, ticked: true })),
      });
      return <BillFormView form={form} suppliers={[]} onChange={setForm} onSubmit={() => undefined} />;
    }
    render(<Bill />);
    const price = screen.getByLabelText(/Supplier's price for one piece/);
    typing(price, '');
    expect(screen.queryByText("Enter the supplier's price for one, in whole shillings.")).toBeNull();
    pressSave(price, save(/Save supplier invoice/));
    const qty = screen.getByLabelText(/Quantity billed of Test bulb/);
    typing(price, '3500');
    typing(qty, '11');
    pressSave(qty, save(/Save supplier invoice/));
  });

  function Pay({ start }: { start: Partial<PaymentForm> }) {
    const [form, setForm] = useState<PaymentForm>({ ...blankPayment('s1', 'b1'), ...start });
    return <PaymentFormView form={form} suppliers={[]} branches={[{ id: 'b1', name: 'Test Branch A', code: 'BR1' }]} items={[{ kind: 'bill', id: 'x1', number: 'SB-0001', open_minor: 4000, due_date: '2026-10-01', days_past_due: 0 }]} owed={4000} onChange={setForm} onSubmit={() => undefined} />;
  }

  it('goes to the wrong amount of a supplier payment', () => {
    render(<Pay start={{ amount: '5000', allocation: 'manual' }} />);
    const amount = document.querySelector('[id^="amt-"]') as HTMLInputElement;
    typing(amount, '4', '45', '4500');
    expect(screen.queryByText(/is owed on this one/)).toBeNull();
    pressSave(amount, save(/Save payment/));
    expect(screen.getByText(/is owed on this one/)).toBeTruthy();
  });

  // The payment form listens twice: for the box typed in, and for the amount being left. Each must hear the press.
  it.each([
    ['what is not given out', { amount: '5000', allocation: 'manual' } as const, '[id^="amt-"]', '3000', /is not given/],
    ['more than is owed', { allocation: 'oldest_first' } as const, '#pay-amount', '4500', /owed/],
  ])('of a supplier payment says %s with the click, not under the finger', (_, start, at, value, words) => {
    render(<Pay start={start} />);
    typing(document.querySelector(at) as HTMLInputElement, value);
    const amount = document.querySelector('#pay-amount') as HTMLInputElement;
    const button = save(/Save payment/);
    fireEvent.pointerDown(button);
    act(() => button.focus());
    expect(screen.queryByRole('alert')).toBeNull();
    expect(amount.getAttribute('aria-invalid')).toBe('false');
    fireEvent.click(button);
    expect(screen.getByRole('alert').textContent).toMatch(words);
    expect(amount.getAttribute('aria-invalid')).toBe(String(at === '#pay-amount'));
  });
});

describe('a line of a sale', () => {
  const pen: Product = { id: 'p1', code: 'T-PEN', description: 'Test pen', unit: 'piece', unit_id: 'u-piece', sell_minor: 100, cost_minor: 30, active: true, qty: '100.000', version: 1 };
  const me = mockMe('admin');

  function Line() {
    const [line, setLine] = useState<Row>(newLine(pen));
    return (
      <QueryClientProvider client={new QueryClient()}>
        <StaffContext.Provider value={{ me, branch: me.branches?.[0]?.id ?? '' }}>
          <SaleLineCard line={line} index={0} unitsOn={false} onQty={(qty) => setLine((l) => ({ ...l, qty }))} onUnit={() => undefined} onPrice={(price) => setLine((l) => ({ ...l, price, typed: true }))} onRemove={() => undefined} />
        </StaffContext.Provider>
      </QueryClientProvider>
    );
  }

  it('does not say Check quantity and price while the old price is wiped for a new one', () => {
    render(<Line />);
    const price = document.querySelector('#price-0') as HTMLInputElement;
    typing(price, '');
    expect(screen.queryByText('Check quantity and price')).toBeNull();
    expect(price.getAttribute('aria-invalid')).toBe('false');
    leave(price);
    expect(screen.getByText('Check quantity and price')).toBeTruthy();
    expect(price.getAttribute('aria-invalid')).toBe('true');
    typing(price, '1', '12', '120');
    leave(price);
    expect(screen.queryByText('Check quantity and price')).toBeNull();
    expect(screen.getByTestId('line-total-0').textContent).toContain('120');
  });
});
