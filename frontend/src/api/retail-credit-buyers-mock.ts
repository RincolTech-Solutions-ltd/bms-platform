import { daysBefore, type CreditBuyers, type CreditDebtor, type CreditDue, type Sale } from './retail';

// The mock of GET /retail/sales/credit-buyers (issue #1509): the server's rules (CreditBuyersRepository) over the mock's own open debts.

const SOON_DAYS = 7;
const PAGE = 50;

/** One row a buyer, the first due first; the parts and the totals over every buyer, whatever part or page was asked for. */
export function creditBuyersOf(debts: Sale[], { due, offset, today }: { due?: CreditDue; offset: number; today: string }): CreditBuyers {
  const soonest = daysBefore(today, -SOON_DAYS);
  const buyers = new Map<string, CreditDebtor>();
  for (const s of debts) {
    const key = s.customer_id ?? `n:${(s.buyer_name ?? '').trim().toLowerCase()}`;
    const owed = s.balance_minor ?? 0;
    const b = buyers.get(key) ?? { key, customer_id: s.customer_id, name: s.buyer_name, contact: s.buyer_contact, sales_count: 0, owed_minor: 0, late_minor: 0 };
    b.sales_count = (b.sales_count ?? 0) + 1;
    b.owed_minor = (b.owed_minor ?? 0) + owed;
    if (s.due_date && s.due_date < today) b.late_minor = (b.late_minor ?? 0) + owed;
    if (s.due_date && (!b.due_date || s.due_date < b.due_date)) b.due_date = s.due_date;
    if (b.due_date) b.days_left = Math.round((Date.parse(b.due_date) - Date.parse(today)) / 86_400_000);
    buyers.set(key, b);
  }
  const partOf = (b: CreditDebtor): CreditDue => (b.due_date && b.due_date < today ? 'late' : b.due_date && b.due_date <= soonest ? 'soon' : 'later');
  const all = [...buyers.values()].sort((a, b) => (a.due_date ?? '9').localeCompare(b.due_date ?? '9') || (b.owed_minor ?? 0) - (a.owed_minor ?? 0));
  const sum = (list: CreditDebtor[]) => ({ buyers: list.length, sales: list.reduce((n, b) => n + (b.sales_count ?? 0), 0), owed_minor: list.reduce((n, b) => n + (b.owed_minor ?? 0), 0) });
  const wanted = due ? all.filter((b) => partOf(b) === due) : all;
  const more = wanted.length > offset + PAGE;
  return {
    as_of: today, currency: 'UGX', soon_days: SOON_DAYS, all: sum(all),
    late: sum(all.filter((b) => partOf(b) === 'late')), soon: sum(all.filter((b) => partOf(b) === 'soon')), later: sum(all.filter((b) => partOf(b) === 'later')),
    late_minor: all.reduce((n, b) => n + (b.late_minor ?? 0), 0),
    items: wanted.slice(offset, offset + PAGE), has_more: more, ...(more ? { next_offset: offset + PAGE } : {}),
  };
}
