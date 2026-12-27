import { useQuery } from '@tanstack/react-query';
import { RetailError, retail, type PriceResolution, type ResolvedLine, type ResolveRequest } from '../../../api/retail';
import { SEARCH_DELAY_MS, useSettledValue } from '../../../app/ui/useLiveSearch';
import { answeredPrice, type PriceState } from './price-state';
import { askable, defaultPrice, resolveRequestOf, type Draft } from './sale-state';
import { parseQty } from './maths';
import { baseQtyMilli, chosenPack, sellingPacks } from './units-state';

// The price of every unit an item is sold in, for the sale being made (issue #1502): what the line would cost in that unit at the same
// quantity, for the same customer and list. With price lists on the server answers, by the call that prices the lines themselves, so
// the choice never shows a price the sale would not take; without them it is the item's or the pack's own price, as on the line.

type Priced = Pick<Draft, 'branchId' | 'customerId' | 'priceListId' | 'lines'>;

/** The most lines the server prices in one question; more are asked in parts. */
export const MOST = 200;

/**
 * The units not chosen of each line, as lines of their own; null when there is nothing to ask. A pack whose size does not come to exact
 * single items at this quantity is left out: the server refuses it without naming the line, and the whole question with it.
 */
export function otherUnitsOf(draft: Priced): { request: ResolveRequest; keys: string[] } | null {
  const others = askable(draft.lines).flatMap((line, i) => {
    const packs = sellingPacks(line.product);
    if (packs.length === 0) return [];
    const now = chosenPack(line.product, line.unitId)?.unit_id ?? '';
    return ['', ...packs.map((k) => k.unit_id ?? '')].filter((u) => {
      const pack = chosenPack(line.product, u || undefined);
      return u !== now && (!pack || baseQtyMilli(parseQty(line.qty) ?? 0, pack.factor) !== null);
    }).map((u) => ({ key: `${i}:${u}`, line: { ...line, unitId: u || undefined } }));
  });
  const request = resolveRequestOf({ ...draft, lines: others.map((o) => o.line) });
  return request && { request, keys: others.map((o) => o.key) };
}

/** The places of the lines a refusal names (`lines[3].qty`), or null when it is about anything else. */
function refusedLines(e: unknown): Set<number> | null {
  const errors = e instanceof RetailError && e.status === 422 ? e.problem?.errors : undefined;
  if (!Array.isArray(errors) || errors.length === 0) return null;
  const places = errors.map((x: { field?: string }) => /^lines\[(\d+)\]/.exec(x.field ?? '')?.[1]);
  return places.every((p) => p !== undefined) ? new Set(places.map(Number)) : null;
}

/**
 * The price of each line asked for, in parts the server takes. A unit the server refuses (a pack switched off since the item was picked, a
 * quantity it cannot be sold in) is said on that unit alone, and the rest is asked once more without it. It never throws.
 */
export const askPrices = (request: ResolveRequest): Promise<(number | PriceState)[]> => askPricesAs(request, answeredPrice);

/** The same, with `read` saying what is kept of each line's answer (the item search keeps more than the figure, issue #1610). */
export async function askPricesAs<T>(request: ResolveRequest, read: (line: ResolvedLine | undefined, answer: PriceResolution) => T | PriceState): Promise<(T | PriceState)[]> {
  const part = async (lines: ResolveRequest['lines'], again: boolean): Promise<(T | PriceState)[]> => {
    try {
      const answer = await retail.resolvePrices({ ...request, lines });
      return lines.map((_, i) => read(answer.lines?.[i], answer));
    } catch (e) {
      const bad = again ? refusedLines(e) : null;
      if (bad === null) return lines.map(() => 'failed');
      const good = lines.filter((_, i) => !bad.has(i));
      const rest = good.length > 0 ? await part(good, false) : [];
      return lines.map((_, i) => (bad.has(i) ? 'refused' : rest.shift() ?? 'failed'));
    }
  };
  const parts: Promise<(T | PriceState)[]>[] = [];
  for (let at = 0; at < request.lines.length; at += MOST) parts.push(part(request.lines.slice(at, at + MOST), true));
  return (await Promise.all(parts)).flat();
}

export interface UnitPrices {
  /** The price of a unit on a line, or why there is none. */
  of: (index: number, unitId: string) => number | PriceState;
  /** Some prices could not be read: the screen offers `again`. */
  failed: boolean;
  again: () => void;
}

/** `on`: price lists are in use. */
export function useUnitPrices(draft: Priced, on: boolean, unitsOn: boolean): UnitPrices {
  const others = on && unitsOn ? otherUnitsOf(draft) : null;
  const asked = others ? JSON.stringify(others.request) : 'null';
  const settled = useSettledValue(asked, SEARCH_DELAY_MS);
  const answer = useQuery({
    queryKey: ['retail', 'prices', 'units', settled],
    queryFn: () => askPrices(JSON.parse(settled) as ResolveRequest),
    enabled: settled !== 'null',
    retry: false,
  });
  const own = (index: number, unitId: string) => {
    const line = draft.lines[index];
    return line ? defaultPrice(line.product, unitId || undefined) : 'checking';
  };
  const checking = settled !== asked || answer.isFetching;
  return {
    of: (index, unitId) => {
      if (!on) return own(index, unitId);
      // With no customer and no list the item's own price is the one the sale takes, so it shows while the server is asked.
      if (checking) return draft.customerId || draft.priceListId ? 'checking' : own(index, unitId);
      // Not asked for: a unit it cannot be sold in at this quantity (otherUnitsOf).
      const at = others?.keys.indexOf(`${index}:${unitId}`) ?? -1;
      return at < 0 ? 'refused' : answer.data?.[at] ?? 'failed';
    },
    failed: others !== null && !checking && (answer.isError || answer.data?.includes('failed') === true),
    again: () => void answer.refetch(),
  };
}
