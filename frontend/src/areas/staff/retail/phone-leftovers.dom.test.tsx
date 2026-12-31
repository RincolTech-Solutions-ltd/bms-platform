// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import type { OpenSale, Product, Sale } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';
import { PaymentPanel, blankPayment as blankCustomerPayment } from './customer-payment';
import { EditSaleFormView } from './edit-sale';
import type { EditForm } from './edit-sale-state';
import { blankPayment, type PaymentForm } from './payables-state';
import { PayFormView } from './sale-actions';
import { SaleLineCard } from './sale-line';
import { newLine, type DraftLine as Row } from './sale-state';
import { AllocationTable } from './landed-costs';
import { MatchPanel } from './supplier-bill-new';
import { PaymentFormView } from './supplier-payment-new';

// Issue #1795 (docs/ui-rules.md rule 10): what was left after #1783. A line pushed down in the middle of a press outside it, words about a date
// that waited for an amount, the words of the lowest price while a corrected sale is typed, and a line that names the one thing it lacks.
// Everything below is invented.

afterEach(cleanup);

const TODAY = '2026-12-19';
const LATER = '2026-12-25';

function typing(box: HTMLElement, ...values: string[]) {
  act(() => box.focus());
  for (const value of values) fireEvent.input(box, { target: { value } });
}
const leave = (box: HTMLElement) => act(() => box.blur());
const $ = (at: string) => document.querySelector(at) as HTMLInputElement;

const pen: Product = { id: 'p1', code: 'T-PEN', description: 'Test pen', unit: 'piece', unit_id: 'u-piece', sell_minor: 100, cost_minor: 30, active: true, qty: '100.000', version: 1 };
const me = mockMe('admin');

function Sell() {
  const [line, setLine] = useState<Row>(newLine(pen));
  const [next, setNext] = useState(0);
  return (
    <QueryClientProvider client={new QueryClient()}>
      <StaffContext.Provider value={{ me, branch: me.branches?.[0]?.id ?? '' }}>
        <SaleLineCard line={line} index={0} unitsOn={false} onQty={(qty) => setLine((l) => ({ ...l, qty }))} onUnit={() => undefined} onPrice={(price) => setLine((l) => ({ ...l, price, typed: true }))} onRemove={() => undefined} />
        <button type="button" onClick={() => setNext((n) => n + 1)}>Next line, {next}</button>
      </StaffContext.Provider>
    </QueryClientProvider>
  );
}

describe('a line of a sale', () => {
  it('waits with its words until a press on a control outside it is over, so that control does not move away', async () => {
    render(<Sell />);
    typing($('#price-0'), '');
    const next = screen.getByRole('button', { name: /^Next line/ });
    fireEvent.pointerDown(next);
    leave($('#price-0'));
    expect(screen.queryByText('Type the selling price')).toBeNull();
    fireEvent.pointerUp(next);
    expect(screen.queryByText('Type the selling price')).toBeNull();
    fireEvent.click(next);
    expect(next.textContent).toBe('Next line, 1');
    expect(await screen.findByText('Type the selling price')).toBeTruthy();
  });

  it('says them once a press slid off what it began on', () => {
    render(<Sell />);
    typing($('#price-0'), '');
    fireEvent.pointerDown(screen.getByRole('button', { name: /^Next line/ }));
    leave($('#price-0'));
    fireEvent.pointerUp(document.body);
    expect(screen.getByText('Type the selling price')).toBeTruthy();
  });

  it.each([
    ['', '1', 'Type the selling price'],
    ['100', '', 'Type the quantity'],
    ['', '', 'Type the quantity and price'],
    // Something is typed that cannot be used.
    ['100', '0', 'Check the quantity'],
    ['100', '1.2345', 'Check the quantity'],
    ['', '0', 'Check the quantity and price'],
  ])('with the price "%s" and the quantity "%s" says %s, and nothing else', (price, qty, words) => {
    render(<Sell />);
    for (const [at, value] of [['#price-0', price], ['#qty-0', qty]] as const) {
      typing($(at), value);
      leave($(at));
    }
    expect(screen.getByTestId('line-total-0').textContent).toBe(words);
    expect([$('#qty-0'), $('#price-0')].map((b) => b.getAttribute('aria-invalid'))).toEqual([String(words.includes('quantity')), String(words.includes('price'))]);
  });
});

describe('words about a date', () => {
  const sale = { id: 's1', sale_no: 'S-0001', sale_date: '2026-12-01', status: 'completed', payment_method: 'credit', total_minor: 9000, paid_minor: 0, balance_minor: 9000, historical: false } as Sale;

  it('are said at once while the amount of a payment on a sale is typed', () => {
    render(<PayFormView sale={sale} today={TODAY} form={{ amount: '4000', method: 'cash', paidOn: LATER }} full={false} onChange={() => undefined} onSubmit={() => undefined} onCancel={() => undefined} />);
    act(() => $('[id$="-amount"]').focus());
    fireEvent.input($('[id$="-amount"]'), { target: { value: '400' } });
    expect(screen.getByText('The date cannot be in the future.')).toBeTruthy();
  });

  it('are said at once while the amount of a payment from a customer is typed', () => {
    const open = [{ id: 's1', sale_no: 'S-0001', sale_date: '2026-12-01', balance_minor: 9000, days_past_due: 0 }] as unknown as OpenSale[];
    function Panel() {
      const [form, setForm] = useState({ ...blankCustomerPayment('b1', TODAY), paidOn: LATER });
      return <PaymentPanel form={form} open={open} branches={[{ id: 'b1', code: 'BR1', name: 'Test Branch A' }]} today={TODAY} onChange={setForm} onSubmit={() => undefined} />;
    }
    render(<Panel />);
    typing($('#pay-amount'), '4', '40');
    expect(screen.getByText('The date cannot be in the future.')).toBeTruthy();
  });

  it('are said at once while the amount of a payment to a supplier is typed', () => {
    function Pay() {
      const [form, setForm] = useState<PaymentForm>({ ...blankPayment('s1', 'b1'), paidOn: '2099-01-01', amount: '40' });
      return <PaymentFormView form={form} suppliers={[]} branches={[{ id: 'b1', name: 'Test Branch A', code: 'BR1' }]} items={[]} owed={4000} onChange={setForm} onSubmit={() => undefined} />;
    }
    render(<Pay />);
    leave($('#pay-amount'));
    typing($('#pay-amount'), '4', '40');
    expect(screen.getByText('A payment cannot be dated in the future.')).toBeTruthy();
  });
});

describe('a figure with no "2 x UGX 1,000" under it says its own name on a phone, in the total row too', () => {
  const named = (name: string) => [...document.querySelectorAll('.line-table td')].filter((c) => c.getAttribute('data-label') === name).map((c) => c.textContent);

  it('what the invoice says, beside what the goods were received at', () => {
    const match = { lines: [{ receipt_line_id: 'r1', description: 'Test pen', line_total_minor: 9000, cleared_minor: 8000, variance_minor: 1000 }], total_minor: 9000, cleared_minor: 8000, variance_minor: 1000, tolerance_minor: 0 };
    render(<MatchPanel match={match as never} typed={{ box: null, on: {} as never }} />);
    expect(named('Invoice says')).toEqual(['UGX 9,000', 'UGX 9,000']);
    expect(named('Received at')).toEqual(['UGX 8,000', 'UGX 8,000']);
    expect(named('Difference')).toEqual(['UGX 1,000', 'UGX 1,000']);
  });

  it('the share of the charges', () => {
    render(<AllocationTable lines={[{ receipt_line_id: 'r1', receipt_no: 'GR-0001', description: 'Test pen', qty: '2.000', allocated_minor: 6000 }] as never} total={6000} />);
    expect(named('Share of the charges')).toEqual(['UGX 6,000', 'UGX 6,000']);
  });
});

describe('Choose which sales it pays', () => {
  const open = [['s1', 'S-0001', 9000], ['s2', 'S-0002', 5000]].map(([sale_id, sale_no, balance_minor]) => ({ sale_id, sale_no, sale_date: '2026-12-01', balance_minor, days_past_due: 0 })) as unknown as OpenSale[];
  const NONE = 'Enter an amount against at least one sale.';
  function Panel() {
    const [form, setForm] = useState({ ...blankCustomerPayment('b1', TODAY), amount: '4000' });
    return <PaymentPanel form={form} open={open} branches={[{ id: 'b1', code: 'BR1', name: 'Test Branch A' }]} today={TODAY} onChange={setForm} onSubmit={() => undefined} />;
  }
  const tick = () => fireEvent.click(screen.getByLabelText('Choose which sales it pays'));

  it('says nothing as it is ticked, and does once the box of a sale is left empty', () => {
    render(<Panel />);
    tick();
    expect(screen.queryByRole('alert')).toBeNull();
    act(() => $('#alloc-s1').focus());
    expect(screen.queryByRole('alert')).toBeNull();
    leave($('#alloc-s1'));
    expect(screen.getByRole('alert').textContent).toBe(NONE);
    // Ticked anew, it starts anew.
    tick();
    tick();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('goes to the box of the first sale on Save, and says it then', () => {
    render(<Panel />);
    tick();
    const save = screen.getByRole('button', { name: /^Save payment/ });
    fireEvent.pointerDown(save);
    act(() => save.focus());
    fireEvent.click(save);
    expect(document.activeElement).toBe($('#alloc-s1'));
    expect(screen.getByRole('alert').textContent).toBe(NONE);
  });

  it('goes to the box that is wrong, not to the first', () => {
    render(<Panel />);
    tick();
    typing($('#alloc-s1'), '1000');
    typing($('#alloc-s2'), '5001');
    fireEvent.click(screen.getByRole('button', { name: /^Save payment/ }));
    expect(document.activeElement).toBe($('#alloc-s2'));
    expect(screen.getByRole('alert').textContent).toContain('S-0002 owes only');
  });
});

describe('Edit this sale', () => {
  const sale = { id: 's1', sale_no: 'S-0001', sale_date: '2026-12-01', status: 'completed', payment_method: 'cash', total_minor: 300, lines: [{ line_no: 1, product_id: 'p1', description: 'Test pen', qty: '3', unit_price_minor: 100, line_total_minor: 300 }] } as unknown as Sale;

  function Edit() {
    const [form, setForm] = useState<EditForm>({ lines: [{ lineNo: 1, qty: '3', price: '100' }], method: 'cash', reason: '' } as unknown as EditForm);
    const low = Number(form.lines[0]?.price) < 50;
    return <EditSaleFormView sale={sale} form={form} today={TODAY} floorOk={[!low]} floorAskable={[true]} floorWords={[low ? 'The selling price is too low.' : null]} onChange={setForm} onSubmit={() => undefined} onCancel={() => undefined} />;
  }

  it('does not call a price too low while it is typed, and does once it is left', () => {
    render(<QueryClientProvider client={new QueryClient()}><Edit /></QueryClientProvider>);
    const price = $('#edit-s1-price-1');
    typing(price, '1', '12');
    expect(screen.queryByTestId('edit-price-floor-0')).toBeNull();
    expect(price.getAttribute('aria-invalid')).toBe('false');
    // The first press of Save still finds it.
    expect(price.getAttribute('data-needed')).not.toBeNull();
    leave(price);
    expect(screen.getByTestId('edit-price-floor-0').textContent).toBe('The selling price is too low.');
    expect(price.getAttribute('aria-invalid')).toBe('true');
  });
});
