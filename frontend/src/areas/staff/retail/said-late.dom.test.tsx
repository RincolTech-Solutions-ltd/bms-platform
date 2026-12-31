// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import type { Product } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';
import { LandedFormView } from './landed-cost-new';
import { blankLanded, type LandedForm } from './landed-state';
import { SaleLineCard } from './sale-line';
import { newLine, type DraftLine as Row } from './sale-state';

// Issue #1783 (docs/ui-rules.md rule 10): the three lines that called a half typed amount wrong. Invite someone is in users.dom.test.tsx.
// Everything below is invented.

afterEach(cleanup);

/** A person typing: the box has the cursor, and each key is an input event of its own. */
function typing(box: HTMLElement, ...values: string[]) {
  act(() => box.focus());
  for (const value of values) fireEvent.input(box, { target: { value } });
}
const leave = (box: HTMLElement) => act(() => box.blur());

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
