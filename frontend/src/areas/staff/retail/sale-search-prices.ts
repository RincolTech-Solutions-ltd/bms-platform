import { useQueries } from '@tanstack/react-query';
import { createContext, useContext } from 'react';
import { RETAIL_CURRENCY, type PriceResolution, type Product, type ResolvedLine, type ResolveRequest } from '../../../api/retail';
import { formatMinor } from '../../../components/money';
import { qtyString } from './maths';
import { PRICE_WORDS, answeredPrice, type PriceState } from './price-state';
import { askPricesAs } from './unit-prices';

// The prices the item search and the pictures show on Sell while a price list, or a customer who may have one, is on the sale (issue #1610):
// the same answer the line gets, from the same call, for one of the item's own unit, which is how a pick goes on the sale. Only the items
// drawn are asked for, together in one call, so a phone that holds thousands of items asks for a handful. With no list and no customer, and
// for a sale kept on the phone (offline, or with an item not sent yet), the sale takes the item's own price, so that is what shows.

/** The sale the search prices for, and the items the server does not know yet, which keep their own price. */
export interface SalePricedFor {
  asked: Pick<ResolveRequest, 'branch_id' | 'customer_id' | 'price_list_id'>;
  unsent: ReadonlySet<string>;
}

/** Given by Sell round its search; without it every item shows its own price. */
export const SalePrices = createContext<SalePricedFor | null>(null);

/** `normal`: the list in use has no price for this item, so the sale takes the item's own. */
export type SearchPrice = { minor: number; normal: boolean } | PriceState;

const readPrice = (line: ResolvedLine | undefined, answer: PriceResolution): SearchPrice => {
  const price = answeredPrice(line);
  return typeof price === 'number' ? { minor: price, normal: answer.price_list_id !== undefined && line?.price_source === 'retail' } : price;
};

/** What a row says of the price: the figure, that it is the item's normal price, or why there is none. `each` stands after a figure. */
export function searchPriceWords(price: SearchPrice, each = ''): string {
  if (typeof price === 'string') return PRICE_WORDS[price];
  return `${formatMinor(price.minor, RETAIL_CURRENCY)}${each}${price.normal ? ' (normal price)' : ''}`;
}

/** The rows of a list are drawn together, and so asked for together: every item asked for within this time goes in one call. */
const TOGETHER_MS = 30;
/** An answer is used this long, so scrolling back up asks nothing again. */
const FRESH_MS = 30_000;

type Waiting = Map<string, ((price: SearchPrice) => void)[]>;
const waiting = new Map<string, Waiting>();

function askTogether(asked: SalePricedFor['asked'], productId: string): Promise<SearchPrice> {
  const key = JSON.stringify(asked);
  return new Promise((answer) => {
    let batch = waiting.get(key);
    if (!batch) {
      const made: Waiting = new Map();
      batch = made;
      waiting.set(key, made);
      setTimeout(() => {
        waiting.delete(key);
        const ids = [...made.keys()];
        void askPricesAs({ ...asked, lines: ids.map((id) => ({ product_id: id, qty: qtyString(1000) })) }, readPrice)
          .then((prices) => ids.forEach((id, i) => made.get(id)?.forEach((tell) => tell(prices[i] ?? 'failed'))));
      }, TOGETHER_MS);
    }
    batch.set(productId, [...(batch.get(productId) ?? []), answer]);
  });
}

/** What each item costs on the sale being made; undefined where the item's own price is the one it takes. */
export function useSearchPrices(items: readonly Product[]): (SearchPrice | undefined)[] {
  const sale = useContext(SalePrices);
  const ask = sale ? items.filter((p) => p.id !== undefined && !sale.unsent.has(p.id)) : [];
  const answers = useQueries({
    queries: ask.map((p) => ({
      queryKey: ['retail', 'prices', 'search', sale?.asked, p.id],
      queryFn: async () => {
        const price = await askTogether(sale?.asked ?? {}, p.id ?? '');
        // Not kept as an answer: the next time the item is drawn it is asked for again.
        if (price === 'failed') throw new Error('The price could not be read');
        return price;
      },
      retry: false,
      staleTime: FRESH_MS,
    })),
  });
  return items.map((p) => {
    const at = ask.indexOf(p);
    if (at < 0) return undefined;
    const a = answers[at];
    return a?.data ?? (a?.isError && !a.isFetching ? 'failed' : 'checking');
  });
}
