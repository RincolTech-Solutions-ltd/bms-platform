import type { OpenSale } from '../../../api/retail';
import type { OutboxItem } from '../../../offline/outbox';
import { oldestFirst } from './account-state';

// Payments taken with no internet wait on the phone (issue #1055, ADR-152), so what the server last said is still owed is too much by
// them. They come off here, so a second payment is never more than what is left and refused once it is sent.

/** Kept on this phone and still to be sent: a refused one is not (it shows in the bar with Fix), nor one sent or thrown away. */
export const waitsToBeSent = (item: OutboxItem): boolean => item.state !== 'sent' && item.state !== 'discarded' && item.state !== 'failed';

const saleOf = (item: OutboxItem): string | undefined =>
  item.entry?.kind === 'sale-payment' ? /^\/api\/v1\/retail\/sales\/([^/]+)\/payments$/.exec(item.entry.path)?.[1] : undefined;

const isOnAccount = (item: OutboxItem, customerId: string): boolean =>
  item.entry?.kind === 'account-payment' && item.entry.path === `/api/v1/retail/customers/${customerId}/payments`;

/** What waits on this phone for one sale. */
export const keptOnSale = (items: readonly OutboxItem[], saleId: string | undefined): number =>
  items.filter((i) => waitsToBeSent(i) && saleId !== undefined && saleOf(i) === saleId).reduce((sum, i) => sum + i.totalMinor, 0);

/** What waits on this phone for a customer: on their account, and on any of these sales of theirs. */
export function keptForCustomer(items: readonly OutboxItem[], customerId: string, saleIds: readonly (string | undefined)[]): number {
  return items
    .filter((i) => waitsToBeSent(i) && (isOnAccount(i, customerId) || saleIds.includes(saleOf(i) ?? '')))
    .reduce((sum, i) => sum + i.totalMinor, 0);
}

/**
 * The open sales with the payments that wait on this phone taken off, in the order they were taken: from the sale paid, from the sales
 * chosen, or from the oldest first, as the server will place them.
 */
export function lessKept(open: readonly OpenSale[], items: readonly OutboxItem[], customerId: string): OpenSale[] {
  let sales = [...open];
  const off = (saleId: string, amount: number) => {
    sales = sales.map((s) => (s.sale_id === saleId ? { ...s, balance_minor: Math.max(0, (s.balance_minor ?? 0) - amount) } : s));
  };
  for (const item of items.filter(waitsToBeSent).sort((a, b) => a.occurredAt.localeCompare(b.occurredAt))) {
    const saleId = saleOf(item);
    if (saleId) off(saleId, item.totalMinor);
    if (!isOnAccount(item, customerId)) continue;
    const chosen = item.entry?.body.allocations as { sale_id: string; amount_minor: number }[] | undefined;
    if (chosen && chosen.length > 0) chosen.forEach((a) => off(a.sale_id, a.amount_minor));
    else oldestFirst(sales, item.totalMinor, String(item.entry?.body.paid_on ?? '9')).parts.forEach((p) => off(p.saleId, p.amountMinor));
  }
  return sales;
}
