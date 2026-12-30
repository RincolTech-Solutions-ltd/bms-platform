import { useQueryClient, type QueryCache } from '@tanstack/react-query';
import type { StockByLocation, StockRow } from '../api/retail';
import { businessZone } from '../api/retail';
import { useOffline } from './offline-context';
import { figuresTime } from './read-cache';

// What a shop held when the phone last read it, for a form that says a quantity with no network. Two copies are on the phone: the reads
// of My stock (read-cache.ts), for one shop or every shop, and the items copy a seller's phone keeps for selling offline (store.ts).
// Neither counts what is kept on this phone and not sent yet, and neither does My stock, so the figure is always said with its time.

/** A saved quantity (as the server writes it) and when it was read (epoch milliseconds). */
export interface SavedStock { qty: string; at: number }

/** The newest saved quantity of an item in a shop among My stock's reads, or null when none of them holds it. */
export function stockInReads(cache: QueryCache, productId: string, branchId: string): SavedStock | null {
  let best: SavedStock | null = null;
  for (const { queryKey, state } of cache.findAll({ queryKey: ['retail', 'stock'] })) {
    if (state.data === undefined || (best && state.dataUpdatedAt <= best.at)) continue;
    const data = state.data as StockRow[] | StockByLocation;
    // One shop's stock is a list of rows and says which shop only in its key; every shop's names its shops.
    const qty = Array.isArray(data)
      ? (queryKey[2] === branchId ? data.find((r) => r.product_id === productId)?.qty : undefined)
      : everyShop(data, productId, branchId);
    if (qty !== undefined) best = { qty, at: state.dataUpdatedAt };
  }
  return best;
}

function everyShop(data: StockByLocation, productId: string, branchId: string): string | undefined {
  // A shop that is not on the page is not known, and is never taken to hold none.
  if (!(data.branches ?? []).some((b) => b.id === branchId)) return undefined;
  return (data.items ?? []).find((i) => i.product_id === productId)?.balances?.find((b) => b.branch_id === branchId)?.qty;
}

/** Reads the newest quantity saved on this phone: null when the shop was never read on it. */
export function useSavedStock(): (productId: string | undefined, branchId: string) => SavedStock | null {
  const cache = useQueryClient().getQueryCache();
  const copy = useOffline()?.catalogue;
  return (productId, branchId) => {
    if (!productId) return null;
    const read = stockInReads(cache, productId, branchId);
    const qty = copy?.products[branchId]?.find((p) => p.id === productId)?.qty;
    const at = copy ? Date.parse(copy.pricesAsOf) : Number.NaN;
    return qty !== undefined && !Number.isNaN(at) && at > (read?.at ?? 0) ? { qty, at } : read;
  };
}

/** "10:30 today", or "10:30 on 5 Dec". */
export function asOfWords(at: number, now: number = Date.now(), zone: string = businessZone()): string {
  const [day, time] = figuresTime(at, now, zone).split(' at ');
  // date-ok: figuresTime gives the day in words
  return day === 'today' ? `${time} today` : `${time} on ${day}`;
}
