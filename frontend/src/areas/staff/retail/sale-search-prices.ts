import { useQueries } from '@tanstack/react-query';
import { createContext, useContext } from 'react';
import { RETAIL_CURRENCY, type PriceResolution, type Product, type ResolvedLine, type ResolveRequest } from '../../../api/retail';
import { formatMinor } from '../../../components/money';
import { qtyString } from './maths';
import { PRICE_WORDS, answeredPrice, type PriceState } from './price-state';
import { askPricesAs } from './unit-prices';

// The prices the item search and the pictures show on Sell while a price list, or a customer who may have one, is on the sale (issue #1610):
// the same answer the line gets, from the same call, for one of the item's own unit, which is how a pick goes on the sale. Only the items
// drawn are asked for, together in one call, so a phone that holds thousands of items asks for a handful. A sale kept on the phone (offline, or
// with an item not sent yet) takes the prices of the chosen list from the phone's copy (issue #1613), so those show and nobody is asked. With
// no list and no customer, or a list the phone does not hold, the sale takes the item's own price, so that is what shows.

/** The sale the search prices for, and the items the server does not know yet, which keep their own price. */
export interface SalePricedFor {
  asked: Pick<ResolveRequest, 'branch_id' | 'customer_id' | 'price_list_id'>;
  unsent: ReadonlySet<string>;
  /** Kept on the phone at a list it holds: the price of an item from the copy, undefined where it has none at all. The server is not asked. */
  here?: (item: Product) => ResolvedLine | undefined;
}

/** Given by Sell round its search; without it every item shows its own price. */
export const SalePrices = createContext<SalePricedFor | null>(null);

/** `normal`: the list in use has no price for this item, so the sale takes the item's own. */
export type SearchPrice = { minor: number; normal: boolean } | PriceState;

const priceSaid = (line: ResolvedLine | undefined, atList: boolean): SearchPrice => {
  const price = answeredPrice(line);
  return typeof price === 'number' ? { minor: price, normal: atList && line?.price_source === 'retail' } : price;
};
const readPrice = (line: ResolvedLine | undefined, answer: PriceResolution): SearchPrice => priceSaid(line, answer.price_list_id !== undefined);

/** What a row says of the price: the figure, that it is the item's normal price, or why there is none. `each` stands after a figure. */
export function searchPriceWords(price: SearchPrice, each = ''): string {
  if (typeof price === 'string') return PRICE_WORDS[price];
  return `${formatMinor(price.minor, RETAIL_CURRENCY)}${each}${price.normal ? ' (normal price)' : ''}`;
}

/**
 * The rows drawn are asked for in one call once no new row has come for this long: a list flicked past asks for nothing, only for the
 * rows it stops at (a shop may have a thousand items and a slow connection).
 */
const STILL_MS = 150;
/** An answer is used this long, so scrolling back up asks nothing again. */
const FRESH_MS = 30_000;

type Tell = (price: SearchPrice) => void;
interface Waiting { rows: Map<string, Set<Tell>>; timer?: ReturnType<typeof setTimeout> }
const waiting = new Map<string, Waiting>();

/** `gone` says the row has left the screen: one not asked for yet is then not asked for at all. */
function askWhenStill(asked: SalePricedFor['asked'], productId: string, gone: AbortSignal): Promise<SearchPrice> {
  const key = JSON.stringify(asked);
  return new Promise((tell) => {
    const batch: Waiting = waiting.get(key) ?? { rows: new Map<string, Set<Tell>>() };
    waiting.set(key, batch);
    const tells = batch.rows.get(productId) ?? new Set<Tell>();
    batch.rows.set(productId, tells.add(tell));
    gone.addEventListener('abort', () => {
      tells.delete(tell);
      if (tells.size === 0 && batch.rows.get(productId) === tells) batch.rows.delete(productId);
    });
    clearTimeout(batch.timer);
    batch.timer = setTimeout(() => {
      waiting.delete(key);
      const rows = [...batch.rows];
      if (rows.length === 0) return;
      void askPricesAs({ ...asked, lines: rows.map(([id]) => ({ product_id: id, qty: qtyString(1000) })) }, readPrice)
        .then((prices) => rows.forEach(([, tellAll], i) => tellAll.forEach((t) => t(prices[i] ?? 'failed'))));
    }, STILL_MS);
  });
}

/** What each item costs on the sale being made; undefined where the item's own price is the one it takes. */
export function useSearchPrices(items: readonly Product[]): (SearchPrice | undefined)[] {
  const sale = useContext(SalePrices);
  const ask = sale && !sale.here ? items.filter((p) => p.id !== undefined && !sale.unsent.has(p.id)) : [];
  const answers = useQueries({
    queries: ask.map((p) => ({
      queryKey: ['retail', 'prices', 'search', sale?.asked, p.id],
      queryFn: async ({ signal }) => {
        const price = await askWhenStill(sale?.asked ?? {}, p.id ?? '', signal);
        // Not kept as an answer: the next time the item is drawn it is asked for again.
        if (price === 'failed') throw new Error('The price could not be read');
        return price;
      },
      retry: false,
      staleTime: FRESH_MS,
    })),
  });
  return items.map((p) => {
    if (sale?.here) {
      const line = sale.here(p);
      return line && priceSaid(line, true);
    }
    const at = ask.indexOf(p);
    if (at < 0) return undefined;
    const a = answers[at];
    return a?.data ?? (a?.isError && !a.isFetching ? 'failed' : 'checking');
  });
}
