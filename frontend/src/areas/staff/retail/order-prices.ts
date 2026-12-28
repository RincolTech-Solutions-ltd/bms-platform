import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { retail, type PriceResolution } from '../../../api/retail';
import { SEARCH_DELAY_MS, useSettledValue } from '../../../app/ui/useLiveSearch';
import { useStaff } from '../context';
import { DOCUMENT_ISSUE, PRICE_LISTS, SALE_CREATE, UNITS, capabilityOn, holdsAt } from './permissions';
import { hasNoPrice } from './price-state';
import { askable, resolveRequestOf, type DraftLine, type Pricing } from './sale-state';
import type { SalePricedFor } from './sale-search-prices';
import { useUnitPrices, type UnitPrices } from './unit-prices';

// The prices of a customer order while it is typed (issue #1654): with price lists on and a customer from the list, the server says what
// each line is saved at, by the call Sell and New quotation make, so the price shown is the price saved. Without a customer no list applies.

export interface OrderPrices {
  /** Set while the server gives the prices. */
  pricing?: Pricing;
  answer?: PriceResolution;
  /** Priced from the customer's list when saved, and this person may not ask for the prices: no figure is shown. */
  unpriced: boolean;
  error: unknown;
  /** What the search shows prices for; null where the item's own price is the one taken. */
  search: SalePricedFor | null;
  units: UnitPrices;
  /** Whether a line's price is not known yet, or could not be read. */
  stateOf: (index: number) => 'checking' | 'refused' | 'failed' | undefined;
  again: () => void;
}

/** What stands in the place of a total while a price in it is not known, or null; `kept`: the lines at a price agreed before. */
export function totalInstead(p: OrderPrices, lines: DraftLine[], kept: (l: DraftLine) => boolean = () => false): string | null {
  const open = lines.map((l, i) => ({ l, i })).filter(({ l }) => !kept(l));
  if (p.unpriced && open.some(({ l }) => !l.typed)) return "Priced from the customer's list when saved";
  const states = open.filter(({ l }) => !l.typed).map(({ i }) => p.stateOf(i));
  if (states.includes('checking')) return 'Checking the prices';
  return states.includes('failed') || states.includes('refused') || open.some(({ i }) => hasNoPrice(p.pricing?.resolved?.[i])) ? 'Not known yet' : null;
}

const NONE = () => false;

/**
 * `kept`: the lines at a price agreed before; `closed`: those that cannot be sold as they are now. Neither is asked for: one item switched off
 * since would refuse the prices of all the others (issue #1654). Every answer is put back at the place of its line.
 */
export function useOrderPrices(branchId: string, customerId: string, lines: DraftLine[], { open = true, kept = NONE, closed = NONE }: {
  open?: boolean; kept?: (l: DraftLine) => boolean; closed?: (l: DraftLine) => boolean;
} = {}): OrderPrices {
  const { me } = useStaff();
  const listed = open && capabilityOn(me, 'retail', PRICE_LISTS) && customerId !== '';
  const mayAsk = holdsAt(me, SALE_CREATE, branchId) || holdsAt(me, DOCUMENT_ISSUE, branchId);
  const on = listed && mayAsk;
  const placesOf = (ask: (l: DraftLine) => boolean) => lines.flatMap((l, i) => (ask(l) ? [i] : []));
  const at = (places: number[]) => places.flatMap((i) => lines[i] ?? []);
  const places = placesOf((l) => !kept(l) && !closed(l));
  const asked = on ? JSON.stringify(resolveRequestOf({ branchId, customerId, lines: askable(at(places)) })) : 'null';
  const settled = useSettledValue(asked, SEARCH_DELAY_MS);
  const answer = useQuery({
    queryKey: ['retail', 'prices', settled],
    queryFn: () => retail.resolvePrices(JSON.parse(settled)),
    enabled: settled !== 'null',
    retry: false,
    // Asked with no network too, so it fails, and the screen says so and offers to ask again instead of waiting without a word.
    networkMode: 'always',
    refetchOnReconnect: true,
  });
  const checking = asked !== 'null' && (settled !== asked || answer.isFetching);
  const answered = asked === 'null' ? [] : checking ? undefined : answer.data?.lines;
  const resolved = answered && lines.map((_, i) => answered[places.indexOf(i)]);
  // The other units of an item switched off are not sold either, so they are not asked for.
  const sold = placesOf((l) => l.product.active !== false);
  const others = useUnitPrices({ branchId, customerId, lines: at(sold) }, on, capabilityOn(me, 'retail', UNITS));
  const units: UnitPrices = { ...others, of: (i, unitId) => (sold.includes(i) ? others.of(sold.indexOf(i), unitId) : 'refused') };
  const search = useMemo<SalePricedFor | null>(() => (on ? { asked: { branch_id: branchId, customer_id: customerId }, unsent: new Set() } : null), [on, branchId, customerId]);
  const error = checking ? null : answer.error;
  return {
    ...(on ? { pricing: { resolved, checking } } : {}),
    answer: checking || !on ? undefined : answer.data,
    unpriced: listed && !mayAsk,
    error,
    search,
    units,
    stateOf: (i) => {
      const line = lines[i];
      if (!on || !line || kept(line) || resolved?.[i]) return undefined;
      if (closed(line)) return 'refused';
      return answer.isError && !checking ? 'failed' : 'checking';
    },
    again: () => {
      if (answer.error) void answer.refetch();
      if (units.failed) units.again();
    },
  };
}
