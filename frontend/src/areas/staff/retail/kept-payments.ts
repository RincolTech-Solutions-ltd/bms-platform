import type { OpenSale } from '../../../api/retail';
import { sumOf } from '../../../offline/kept-money';
import type { OutboxItem } from '../../../offline/outbox';
import { oldestFirst } from './account-state';

// What payments kept on this phone take off the sales of a customer (ADR-152 decision 7). `items` are the entries that count, from
// `keptEntries` or `notInRead` (offline/kept-money): which ones those are is decided there alone.

const saleOf = (item: OutboxItem): string | undefined =>
  item.entry?.kind === 'sale-payment' ? /^\/api\/v1\/retail\/sales\/([^/]+)\/payments$/.exec(item.entry.path)?.[1] : undefined;

const isOnAccount = (item: OutboxItem, customerId: string): boolean =>
  item.entry?.kind === 'account-payment' && item.entry.path === `/api/v1/retail/customers/${customerId}/payments`;

/** Paid on one sale. */
export const keptOnSale = (items: readonly OutboxItem[], saleId: string | undefined): number =>
  sumOf(items.filter((i) => saleId !== undefined && saleOf(i) === saleId));

/** Paid by a customer: on their account, and on any of these sales of theirs. */
export const keptForCustomer = (items: readonly OutboxItem[], customerId: string, saleIds: readonly (string | undefined)[]): number =>
  sumOf(items.filter((i) => isOnAccount(i, customerId) || saleIds.includes(saleOf(i) ?? '')));

/**
 * The open sales with those payments taken off, in the order they were taken: from the sale paid, from the sales chosen, or from the
 * oldest first, as the server places them.
 */
export function lessKept(open: readonly OpenSale[], items: readonly OutboxItem[], customerId: string): OpenSale[] {
  let sales = [...open];
  const off = (saleId: string, amount: number) => {
    sales = sales.map((s) => (s.sale_id === saleId ? { ...s, balance_minor: Math.max(0, (s.balance_minor ?? 0) - amount) } : s));
  };
  for (const item of [...items].sort((a, b) => a.occurredAt.localeCompare(b.occurredAt))) {
    const saleId = saleOf(item);
    if (saleId) off(saleId, item.totalMinor);
    if (!isOnAccount(item, customerId)) continue;
    const chosen = item.entry?.body.allocations as { sale_id: string; amount_minor: number }[] | undefined;
    if (chosen && chosen.length > 0) chosen.forEach((a) => off(a.sale_id, a.amount_minor));
    else oldestFirst(sales, item.totalMinor, String(item.entry?.body.paid_on ?? '9')).parts.forEach((p) => off(p.saleId, p.amountMinor));
  }
  return sales;
}
