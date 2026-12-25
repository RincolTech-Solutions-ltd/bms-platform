import type { CreditDebtor, Sale } from '../../../api/retail';

// The words of what customers owe, buyer by buyer (issue #1509).

const DAY_MS = 86_400_000;

/** Whole days from `today` to `day`; below zero once it has passed. */
export const daysTo = (day: string, today: string): number => Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / DAY_MS);

/** "12 days late", "Due today", "In 4 days"; a late one is for the person to act on. */
export function dueWords(daysLeft: number | undefined): { tag: string; act: boolean } {
  if (daysLeft === undefined) return { tag: 'No due date', act: false };
  if (daysLeft < 0) return { tag: daysLeft === -1 ? '1 day late' : `${-daysLeft} days late`, act: true };
  if (daysLeft === 0) return { tag: 'Due today', act: false };
  return { tag: daysLeft === 1 ? 'Tomorrow' : `In ${daysLeft} days`, act: false };
}

const plain = (name: string | undefined) => (name ?? '').trim().toLowerCase();

/** The sales of one buyer among those a search found: by their record, else by the very name typed in with the sale, as the server groups them. The first due comes first. */
export function salesOf(buyer: CreditDebtor, sales: readonly Sale[]): Sale[] {
  return sales
    .filter((s) => (buyer.customer_id ? s.customer_id === buyer.customer_id : !s.customer_id && plain(s.buyer_name) === plain(buyer.name)))
    .sort((a, b) => (a.due_date ?? '9').localeCompare(b.due_date ?? '9'));
}

export const customersWord = (n: number) => (n === 1 ? '1 customer' : `${n} customers`);
