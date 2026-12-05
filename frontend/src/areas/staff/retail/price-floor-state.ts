import { useQueries } from '@tanstack/react-query';
import { retail, type PriceFloorCheckRequest } from '../../../api/retail';
import { useSettledValue } from '../../../app/ui/useLiveSearch';

// The minimum profit floor (issue #1022, ADR-020 decision 5 as amended): the live yes or no check the Sell screen and
// Edit this sale both call, debounced about 300ms while a price is typed. Shared so the two screens ask the same
// question and show the same words; the server is the one authority (SalesService.priceLines), this only saves a
// round trip. Never carries or infers the cost: the server's answer is the only source of "too low".

export const PRICE_FLOOR_DELAY_MS = 300;
export const PRICE_FLOOR_MESSAGE = 'The selling price is too low. It must be above the buying price.';
export const PRICE_FLOOR_CONFIRM = 'Sell below the buying price anyway';

export type FloorCheckLine = Omit<PriceFloorCheckRequest, 'branch_id'>;

/** One line's question to the live check, or null when the line is not yet complete enough to ask. */
export function floorCheckLine(productId: string | undefined, unitId: string | undefined, qty: string | null, priceMinor: number | null): FloorCheckLine | null {
  if (!productId || qty === null || priceMinor === null) return null;
  return { product_id: productId, ...(unitId ? { unit_id: unitId } : {}), qty, price_minor: priceMinor };
}

export interface FloorChecks {
  /** Per line, by position: true clears the floor, false fails it, null while unknown (not yet asked, still checking, or the check could not be reached, spec step 3). */
  ok: (boolean | null)[];
  checking: boolean;
}

const noneYet = (lines: unknown[]): (boolean | null)[] => lines.map(() => null);

/**
 * The live check for every line (issue #1022): debounced, so a flood of keystrokes asks once, and every caller never
 * sees the cost, only yes or no. Each line is its own query, keyed on that line's own settled content, so editing one
 * line re-asks only that line; a multi-line sale no longer spends its rate limit re-asking lines nobody touched.
 * Disabled while offline, the branch is not known, or no line is askable, and then never shows a stale cached answer.
 */
export function useFloorChecks(branchId: string, lines: (FloorCheckLine | null)[], enabled: boolean): FloorChecks {
  const asked = JSON.stringify(lines);
  const settledJson = useSettledValue(asked, PRICE_FLOOR_DELAY_MS, '[]');
  const settled: (FloorCheckLine | null)[] = JSON.parse(settledJson);
  const gate = enabled && branchId !== '';
  const queries = useQueries({
    queries: lines.map((_, i) => {
      const line = settled[i] ?? null;
      return {
        queryKey: ['retail', 'price-floor', branchId, JSON.stringify(line)],
        queryFn: async (): Promise<boolean | null> => {
          if (line === null) return null;
          try {
            return (await retail.checkPriceFloor({ branch_id: branchId, ...line })).ok ?? null;
          } catch {
            // Unreachable or rate limited: no message, as an offline clash already behaves (spec step 3).
            return null;
          }
        },
        enabled: gate && line !== null,
        retry: false,
      };
    }),
  });
  const askable = gate && lines.some((l) => l !== null);
  if (!askable) return { ok: noneYet(lines), checking: false };
  const checking = settledJson !== asked || queries.some((q) => q.isFetching);
  return { ok: checking ? noneYet(lines) : queries.map((q) => q.data ?? null), checking };
}
