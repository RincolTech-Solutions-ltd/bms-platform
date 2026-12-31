import type { ReactNode } from 'react';
import type { Sale } from '../../../api/retail';
import { ListRow } from '../../../app/ui/ListRow';
import { shortRange } from '../../../app/ui/ReportHead';
import { saleTime } from './sales-grouped-state';
import { goodsOf, methodLabel, saleState } from './sale-words';
import { money } from './ui';

// One sale as a row (issue #1509): what was sold, when and by whom, the amount, and how it was paid. The whole row opens the sale, where
// Record payment is the first thing on a debt. Every list of sales draws it, so a sale looks the same wherever it is found.

/** The small line under a sale's amount: how it was paid, as a badge while somebody has something to do about it. */
export function saleTag(sale: Sale, today: string): { tag: string; act: boolean } {
  const state = saleState(sale, today).label;
  const way = methodLabel(sale.payment_method);
  if (state === 'Deleted' || state === 'Written off') return { tag: state, act: true };
  if (state === 'Overdue') return { tag: `${way}, late`, act: true };
  if (state === 'Part paid') return { tag: `${way}, part paid`, act: true };
  if (state === 'Unpaid') return { tag: way, act: true };
  return { tag: sale.payment_method === 'credit' ? `${way}, paid` : way, act: false };
}

/**
 * The small word on a sale with something sold at a price list (issue #1817): "Wholesale", or "part Wholesale" when other goods in it
 * went at the shop's own price. Nothing for a sale all at Retail.
 */
export function soldAsWord(sale: Sale): string {
  const names = (sale.lines ?? []).map((l) => (l.price?.price_list_id ? (l.price.price_list ?? '') : ''));
  const lists = [...new Set(names.filter((n) => n !== ''))];
  return lists.length === 0 ? '' : `${names.includes('') ? 'part ' : ''}${lists.join(' and ')}`;
}

export function SaleRow({ sale, today, onOpen, amount, seller = false, dated = false, buyer = true, due, branchOf }: {
  sale: Sale;
  today: string;
  onOpen: (id: string) => void;
  /** The amount to show in place of the sale's total (its profit, what is still owed); null where the server sent none. */
  amount?: number | null;
  /** Names who sold: only for a person who may see every seller's sales. */
  seller?: boolean;
  /** Says the day too: the row does not stand under one. */
  dated?: boolean;
  /** False under the buyer's own name. */
  buyer?: boolean;
  /** In place of how it was paid: when a debt is due. */
  due?: { tag: string; act: boolean };
  branchOf?: (id: string | undefined) => string;
}) {
  const { tag, act } = due ?? saleTag(sale, today);
  const about: ReactNode = [
    dated ? shortRange(sale.sale_date ?? '', sale.sale_date ?? '', today) : saleTime(sale.created_at),
    soldAsWord(sale),
    seller && sale.seller_name,
    buyer && sale.buyer_name && `for ${sale.buyer_name}`,
    branchOf?.(sale.branch_id),
  ].filter(Boolean).join(', ');
  const shown = amount === undefined ? (sale.total_minor ?? 0) : amount;
  return (
    <ListRow
      title={goodsOf(sale) || (sale.sale_no ? `Sale ${sale.sale_no}` : 'Sale')}
      meta={about}
      amount={shown === null ? undefined : money(shown)}
      tag={tag}
      tone={act ? 'warning' : undefined}
      onClick={() => onOpen(sale.id ?? '')}
    />
  );
}
