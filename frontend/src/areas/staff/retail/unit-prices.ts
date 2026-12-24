import { useQuery } from '@tanstack/react-query';
import { retail, type ResolveRequest } from '../../../api/retail';
import { SEARCH_DELAY_MS, useSettledValue } from '../../../app/ui/useLiveSearch';
import { defaultPrice, resolveRequestOf, type Draft } from './sale-state';
import { chosenPack, sellingPacks } from './units-state';

// The price of every unit an item is sold in, for the sale being made (issue #1502): what the line would cost in that unit at the same
// quantity, for the same customer and list. With price lists on the server answers, by the call that prices the lines themselves, so
// the choice never shows a price the sale would not take; without them it is the item's or the pack's own price, as on the line.

/** The most lines the server prices in one question. */
const MOST = 200;

/** The units not chosen of each line, asked as lines of their own; null when there is nothing to ask. */
export function otherUnitsOf(draft: Pick<Draft, 'branchId' | 'customerId' | 'priceListId' | 'lines'>): { request: ResolveRequest; keys: string[] } | null {
  const others = draft.lines.flatMap((line, i) => {
    const packs = sellingPacks(line.product);
    if (packs.length === 0) return [];
    const now = chosenPack(line.product, line.unitId)?.unit_id ?? '';
    return ['', ...packs.map((k) => k.unit_id ?? '')].filter((u) => u !== now).map((u) => ({ key: `${i}:${u}`, line: { ...line, unitId: u || undefined } }));
  }).slice(0, MOST);
  const request = resolveRequestOf({ ...draft, lines: others.map((o) => o.line) });
  return request && { request, keys: others.map((o) => o.key) };
}

/** The price of a unit on a line, or undefined while the server has not said it. `on`: price lists are in use. */
export function useUnitPrices(draft: Pick<Draft, 'branchId' | 'customerId' | 'priceListId' | 'lines'>, on: boolean, unitsOn: boolean): (index: number, unitId: string) => number | undefined {
  const others = on && unitsOn ? otherUnitsOf(draft) : null;
  const asked = others ? JSON.stringify(others.request) : 'null';
  const settled = useSettledValue(asked, SEARCH_DELAY_MS);
  const answer = useQuery({
    queryKey: ['retail', 'prices', settled],
    queryFn: () => retail.resolvePrices(JSON.parse(settled)),
    enabled: settled !== 'null',
    retry: false,
  });
  return (index, unitId) => {
    if (!on) {
      const line = draft.lines[index];
      return line && defaultPrice(line.product, unitId || undefined);
    }
    if (settled !== asked || answer.isFetching) return undefined;
    const at = others?.keys.indexOf(`${index}:${unitId}`) ?? -1;
    return at < 0 ? undefined : answer.data?.lines?.[at]?.unit_price_minor;
  };
}
