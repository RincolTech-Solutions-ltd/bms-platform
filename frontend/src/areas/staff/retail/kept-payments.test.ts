import { describe, expect, it } from 'vitest';
import type { OpenSale } from '../../../api/retail';
import { keptEntries } from '../../../offline/kept-money';
import type { OutboxItem } from '../../../offline/outbox';
import { allocatableMinor } from './account-state';
import { keptForCustomer, keptOnSale, lessKept } from './kept-payments';

// Payments kept on the phone come off what may be paid (issue #1510), as the server will place them. Fabricated amounts.

const open: OpenSale[] = [
  { sale_id: 'a', sale_no: 'RS-a', branch_id: 'b1', sale_date: '2026-01-05', balance_minor: 1000 },
  { sale_id: 'b', sale_no: 'RS-b', branch_id: 'b1', sale_date: '2026-02-05', balance_minor: 800 },
];
const kept = (at: number, kind: string, path: string, totalMinor: number, body: object = {}, state = 'queued') =>
  ({ id: `k${at}`, state, occurredAt: `2026-04-01T08:0${at}:00Z`, totalMinor, entry: { kind, path, body: { paid_on: '2026-04-01', ...body }, words: '' } }) as unknown as OutboxItem;
const onAccount = (at: number, amount: number, body?: object, state?: string) => kept(at, 'account-payment', '/api/v1/retail/customers/c1/payments', amount, body, state);
const onSale = (at: number, sale: string, amount: number, state?: string) => kept(at, 'sale-payment', `/api/v1/retail/sales/${sale}/payments`, amount, {}, state);
const left = (items: OutboxItem[]) => lessKept(open, items, 'c1').map((s) => s.balance_minor);

describe('payments that wait on the phone', () => {
  it('come off the oldest sale first, the chosen sales, or the sale paid', () => {
    expect(left([])).toEqual([1000, 800]);
    expect(left([onAccount(1, 1200)])).toEqual([0, 600]);
    expect(left([onAccount(1, 300, { allocations: [{ sale_id: 'b', amount_minor: 300 }] })])).toEqual([1000, 500]);
    expect(left([onSale(1, 'a', 400)])).toEqual([600, 800]);
    expect(left([onAccount(2, 700), onSale(1, 'a', 400)])).toEqual([0, 700]);
  });

  it('never make a sale owe less than nothing', () => {
    expect(allocatableMinor(lessKept(open, [onSale(1, 'a', 5000), onAccount(2, 5000)], 'c1'))).toBe(0);
  });

  it('leave out one refused, sent or thrown away, and another customer’s', () => {
    const others = [onAccount(1, 500, {}, 'failed'), onAccount(2, 500, {}, 'sent'), onSale(3, 'a', 500, 'discarded'), kept(4, 'account-payment', '/api/v1/retail/customers/c2/payments', 500), kept(5, 'payment-reversal', '/api/v1/retail/customers/c1/payments/r1/reverse', 500)];
    const waiting = [...keptEntries({ items: others, formHeld: [] } as unknown as Parameters<typeof keptEntries>[0])];
    expect(left(waiting)).toEqual([1000, 800]);
    expect(keptForCustomer(waiting, 'c1', ['a', 'b'])).toBe(0);
  });

  it('are added up for the customer and for one sale', () => {
    const items = [onAccount(1, 200), onSale(2, 'a', 300), onSale(3, 'elsewhere', 900)];
    expect(keptForCustomer(items, 'c1', ['a', 'b'])).toBe(500);
    expect(keptOnSale(items, 'a')).toBe(300);
    expect(keptOnSale(items, undefined)).toBe(0);
  });
});
