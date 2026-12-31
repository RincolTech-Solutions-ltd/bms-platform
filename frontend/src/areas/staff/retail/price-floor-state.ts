import { useQueries } from '@tanstack/react-query';
import { retail, type PriceFloorCheckRequest, type PriceFloorCheckResult } from '../../../api/retail';
import { useSettledValue } from '../../../app/ui/useLiveSearch';
import { money } from './ui';

// The minimum profit floor (issue #1022, ADR-020 decision 5 as amended): the live yes or no check the Sell screen and
// Edit this sale both call, debounced about 300ms while a price is typed. Shared so the two screens ask the same
// question and show the same words; the server is the one authority (SalesService.priceLines), this only saves a
// round trip. Never carries or infers the cost: the server's answer is the only source of "too low".
// Issue #1064: the words follow the rule the server applied. Under a minimum profit band they never say "above the
// buying price" (that is not the rule): they name the lowest price allowed when the server sent it (only to a caller
// who may see profit), otherwise only that the price is below the owner's minimum profit.
// Issue #1787: a line priced from a price list with no set of its own is held to the price in the list (`list_price`, named to anyone, who
// sees it on the line already) or, for whoever may go below that, to the buying price (`at_cost`). A price typed on a line that is not priced
// from a list is held for staff to the lowest price the owner's lists have (`owner_price`), named only to whoever may see it.

export const PRICE_FLOOR_DELAY_MS = 300;
export const PRICE_FLOOR_MESSAGE = 'The selling price is too low. It must be above the buying price.';
/** Issue #1022 review: a below_cost holder's confirm when the check never actually answered (rate limited or unreachable), so the price is not known to be too low, only unchecked. */
export const PRICE_FLOOR_UNKNOWN_MESSAGE = 'The selling price could not be checked.';
export const PRICE_FLOOR_CONFIRM = 'Sell below the buying price anyway';
/** Issue #1064: a band refused the price and the caller may not see the figure. */
export const PRICE_FLOOR_BAND_MESSAGE = 'The selling price is below the minimum profit set by the owner.';
export const PRICE_FLOOR_BAND_CONFIRM = 'Sell below the minimum profit anyway';
export const PRICE_FLOOR_LIST_CONFIRM = 'Sell below the price in the list anyway';
export const PRICE_FLOOR_OWNER_MESSAGE = 'The selling price is below the lowest price the owner allows.';
export const PRICE_FLOOR_OWNER_CONFIRM = 'Sell below the lowest price anyway';
/** Issue #1789: a rule of a later server that this version of the app does not know, so it says no more than is true. */
export const PRICE_FLOOR_OTHER_MESSAGE = 'The selling price is too low.';
export const PRICE_FLOOR_OTHER_CONFIRM = 'Sell at this price anyway';

/** The words under a refused price, by the rule the server applied (issue #1064). */
export function floorWords(result: Pick<PriceFloorCheckResult, 'rule' | 'lowest_price_minor'> | null | undefined): string {
  const rule = result?.rule;
  if (!result || rule === undefined || rule === 'above_cost') return PRICE_FLOOR_MESSAGE;
  const lowest = result.lowest_price_minor;
  if (lowest !== undefined) return `The selling price is too low. The lowest price ${rule === 'list_price' ? 'in this price list' : 'allowed'} is ${money(lowest)}.`;
  switch (rule) {
    case 'owner_price': return PRICE_FLOOR_OWNER_MESSAGE;
    case 'minimum_profit': return PRICE_FLOOR_BAND_MESSAGE;
    case 'at_cost': return 'The selling price is below the buying price.';
    case 'list_price': return 'The selling price is below the price in the list.';
    default: return PRICE_FLOOR_OTHER_MESSAGE;
  }
}

/** What a holder of retail.price.below_cost confirms, by the first rule that refused a line. */
function confirmWords(rule: PriceFloorCheckResult['rule']): string {
  switch (rule) {
    case 'minimum_profit': return PRICE_FLOOR_BAND_CONFIRM;
    case 'list_price': return PRICE_FLOOR_LIST_CONFIRM;
    case 'owner_price': return PRICE_FLOOR_OWNER_CONFIRM;
    case 'above_cost': case 'at_cost': case undefined: return PRICE_FLOOR_CONFIRM;
    default: return PRICE_FLOOR_OTHER_CONFIRM;
  }
}

export type FloorCheckLine = Omit<PriceFloorCheckRequest, 'branch_id'>;

/**
 * Issue #1073: who the sale is for and the day it is priced at, as the sale itself is judged. The buyer lets a seller
 * without retail.pricelist.use be checked against the buyer's own or group list; Edit this sale sends the sale's date.
 */
export type FloorCheckSale = Pick<PriceFloorCheckRequest, 'customer_id' | 'sale_date'>;

/** One line's question to the live check, or null when the line is not yet complete enough to ask. */
export function floorCheckLine(productId: string | undefined, unitId: string | undefined, qty: string | null, priceMinor: number | null, priceListId?: string, sale?: FloorCheckSale): FloorCheckLine | null {
  if (!productId || qty === null || priceMinor === null) return null;
  // Issue #1064: the price list the line is priced from, whose band set then applies, as on the sale itself.
  return {
    product_id: productId, ...(unitId ? { unit_id: unitId } : {}), qty, price_minor: priceMinor, ...(priceListId ? { price_list_id: priceListId } : {}),
    ...(sale?.customer_id ? { customer_id: sale.customer_id } : {}), ...(sale?.sale_date ? { sale_date: sale.sale_date } : {}),
  };
}

export interface FloorChecks {
  /** Per line, by position: true clears the floor, false fails it, null while unknown (not yet asked, still checking, or the check could not be reached, spec step 3). */
  ok: (boolean | null)[];
  checking: boolean;
  /**
   * Per line, by position: true when this line is actually meant to be checked (the branch is known, the hook is
   * enabled, and the line itself is complete). A caller deciding whether a below_cost holder may go ahead without
   * asking once more reads this alongside `ok`: a line with nothing to ask (false here) is never a reason to ask,
   * but an askable line whose `ok` came back null (the check failed or was rate limited, not merely still settling)
   * is not the same as a line the check cleared, so it must not be let through as silently as one.
   */
  askable: boolean[];
  /** Per line, by position: the words to show under a price the check refused (issue #1064), null otherwise. */
  words: (string | null)[];
  /** The words of the button that sells it all the same, by the rule that refused the first refused line (issues #1064 and #1787). */
  confirm: string;
}

const noneYet = (lines: unknown[]): (boolean | null)[] => lines.map(() => null);
const noWords = (lines: unknown[]): (string | null)[] => lines.map(() => null);

/**
 * The live check for every line (issue #1022): debounced, so a flood of keystrokes asks once, and every caller never
 * sees the cost, only yes or no. Each line is its own query, keyed on that line's own settled content, so editing one
 * line re-asks only that line; a multi-line sale no longer spends its rate limit re-asking lines nobody touched.
 * Disabled while offline, the branch is not known, or no line is askable, and then never shows a stale cached answer.
 * Issue #1073: `hold` is true while the lines' prices are still being worked out (a price list re-price in flight):
 * nothing is asked, since a line would be asked without the list it is about to be priced from, and the answer is
 * "still checking", as while the debounce settles.
 */
export function useFloorChecks(branchId: string, lines: (FloorCheckLine | null)[], enabled: boolean, hold = false): FloorChecks {
  // A held line is not let settle, so the line as it was during the hold is never asked once the hold ends.
  const asked = JSON.stringify(hold ? lines.map(() => null) : lines);
  const settledJson = useSettledValue(asked, PRICE_FLOOR_DELAY_MS, '[]');
  const settled: (FloorCheckLine | null)[] = JSON.parse(settledJson);
  const gate = enabled && branchId !== '';
  const queries = useQueries({
    queries: lines.map((_, i) => {
      const line = settled[i] ?? null;
      return {
        queryKey: ['retail', 'price-floor', branchId, JSON.stringify(line)],
        queryFn: async (): Promise<PriceFloorCheckResult | null> => {
          if (line === null) return null;
          try {
            return await retail.checkPriceFloor({ branch_id: branchId, ...line });
          } catch {
            // Unreachable or rate limited: no message, as an offline clash already behaves (spec step 3).
            return null;
          }
        },
        enabled: gate && line !== null,
        retry: false,
        // Long enough that switching tabs and straight back does not re-ask every line on a multi-line sale (the
        // earlier complaint); short enough that a cached answer is never trusted for long: a rate-limited or
        // unreachable null (spec step 3's catch below) gets a fresh try the next time the line is looked at, rather
        // than staying null until the line is edited, and a cached true a below_cost holder relied on cannot outlive
        // a changed band or cost for more than this. No automatic retry here: retrying immediately on a 429 would
        // add load during the exact burst the rate limit exists to shed; refetchOnWindowFocus (the default) is the
        // natural, paced trigger that revisits a line once this has passed, not a retry loop.
        staleTime: 15_000,
      };
    }),
  });
  const askablePerLine = lines.map((l) => gate && l !== null);
  if (!askablePerLine.some(Boolean)) return { ok: noneYet(lines), checking: false, askable: askablePerLine, words: noWords(lines), confirm: PRICE_FLOOR_CONFIRM };
  const checking = hold || settledJson !== asked || queries.some((q) => q.isFetching);
  if (checking) return { ok: noneYet(lines), checking, askable: askablePerLine, words: noWords(lines), confirm: PRICE_FLOOR_CONFIRM };
  const results = queries.map((q) => q.data ?? null);
  const refused = (r: PriceFloorCheckResult | null) => r !== null && r.ok === false;
  return {
    ok: results.map((r) => (r === null ? null : (r.ok ?? null))),
    checking,
    askable: askablePerLine,
    words: results.map((r) => (refused(r) ? floorWords(r) : null)),
    confirm: confirmWords(results.find(refused)?.rule),
  };
}
