import type { Sale, SalePayment } from '../../../api/retail';

// What a sale is in words, shared by every list of sales and the sale itself (#145, issue #1509).

export const METHODS: { value: SalePayment; label: string }[] = [
  { value: 'cash', label: 'Cash' },
  { value: 'mobile_money', label: 'Mobile money' },
  { value: 'bank', label: 'Bank' },
  { value: 'credit', label: 'Credit' },
];
export const methodLabel = (m: string | undefined) => METHODS.find((x) => x.value === m)?.label ?? m ?? '';

export type SaleState = { label: 'Paid' | 'Part paid' | 'Unpaid' | 'Overdue' | 'Deleted' | 'Written off'; tone: 'success' | 'warning' | 'danger' | 'info' };

/**
 * What a sale is, in words: deleted (a voided sale, issue #830 uses the old app's word; it is kept), paid, or (credit) unpaid, part paid
 * or overdue on the business date `today`.
 */
export function saleState(sale: Sale, today: string): SaleState {
  if (sale.status === 'voided') return { label: 'Deleted', tone: 'warning' };
  if (sale.write_off) return { label: 'Written off', tone: 'warning' };
  const owed = sale.balance_minor ?? 0;
  if (sale.payment_method !== 'credit' || owed <= 0) return { label: 'Paid', tone: 'success' };
  if (sale.due_date && sale.due_date < today) return { label: 'Overdue', tone: 'danger' };
  return (sale.paid_minor ?? 0) > 0 ? { label: 'Part paid', tone: 'warning' } : { label: 'Unpaid', tone: 'info' };
}

/** What a sale is known by in a list (issue #1509): its first item, and how many more it has. */
export function goodsOf(sale: Pick<Sale, 'lines'>): string {
  const lines = sale.lines ?? [];
  const first = lines[0]?.description ?? '';
  return lines.length > 1 && first ? `${first} and ${lines.length - 1} more` : first;
}
