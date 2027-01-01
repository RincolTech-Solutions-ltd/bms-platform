import { useCallback, useMemo, useState } from 'react';
import type { Me } from '../../../api/client';
import { readParam, useAddressValue } from '../../../app/back';
import { ALL_BRANCHES } from '../../../auth/branch';
import { useOptionalStaff } from '../context';
import { useCountsEveryShop } from '../covers';
import { allPlaces } from '../page-scope';
import { branchesWhere, capabilityOn } from './permissions';

// How a business's dated reports open (issue #1861, ADR-259): its own choice, kept with its settings and told to every phone in /me, so it
// is in hand with no internet too. By the levels, All sales, Credit sales, Past purchases, Past usage and the Cash book open at their first
// level over every day, for everyone, whatever a phone kept from before, and so do the cash lists, whose steps the server adds up (issue
// #1868, cash-steps.tsx). What a person changes then is for that visit only, so it lives in the address and nowhere else.

/** The name /me lists while the business's reports open by shop, year, month and day. */
export const REPORTS_BY_LEVELS = 'reports_by_levels';

export const opensByLevels = (me: Pick<Me, 'module_capabilities'>): boolean => capabilityOn(me, 'retail', REPORTS_BY_LEVELS);

/** The business's choice as it was when the page opened: a page that is open never changes under the person. */
export function useReportsByLevels(): boolean {
  const staff = useOptionalStaff();
  const [on] = useState(() => staff !== null && opensByLevels(staff.me));
  return on;
}

/** Which shops a report reads (`reads`: its permission), by the business's choice. */
export interface ReportShops {
  /** Every shop the person may see, whichever is chosen at the top: the shops are the first step. */
  every: boolean;
  /** The step of the shops is passed over: the person may see one. */
  passed: boolean;
}

/**
 * On the levels (`on`) the shops come first with the totals of all of them, also while one shop is chosen at the top, for whoever may see
 * more than one; the place of the picker then says so, for the choice up there counts nothing here. Day by day follows the choice again.
 */
export function useReportShops(reads: string, on: boolean): ReportShops {
  const staff = useOptionalStaff();
  const levels = useReportsByLevels() && on;
  const several = staff !== null && branchesWhere(staff.me, reads).length > 1;
  const every = levels && several;
  useCountsEveryShop(every && staff !== null && staff.branch !== ALL_BRANCHES ? allPlaces(staff.me, reads) : null);
  return { every, passed: levels && !several };
}

const ORDER = 'order';

/** The levels an address names, each one the list has and once; undefined for anything else. */
function levelsIn<L extends string>(text: string | null, known: readonly L[]): L[] | undefined {
  const levels = (text ?? '').split('.') as L[];
  return levels.every((l) => known.includes(l)) && new Set(levels).size === levels.length ? levels : undefined;
}

/** The order of the levels chosen in this visit, read once from the address; the usual order when none was. */
export const orderInAddress = <L extends string>(known: readonly L[], usual: readonly L[]): L[] => levelsIn(readParam(ORDER), known) ?? [...usual];

/**
 * As {@link orderInAddress}, kept in step with the address. A change is a step of its own (issue #1868), so Back finds the order and the place
 * the person left; chosen in the sheet of Group by, it takes the place of the sheet's own step. `push: false` where the same tap already took
 * one (Day by day back to the levels).
 */
export function useVisitOrder<L extends string>(known: readonly L[], usual: readonly L[]): [L[], (next: readonly L[], options?: { push?: boolean }) => void] {
  const all = known.join('.');
  const start = usual.join('.');
  const [text, setText] = useAddressValue<string>(ORDER, '', (v) => v || null, (raw) => (levelsIn(raw, known) ? raw : undefined));
  const order = useMemo(() => levelsIn(text, all.split('.')) ?? start.split('.'), [text, all, start]) as L[];
  const set = useCallback((next: readonly L[], options?: { push?: boolean }) => {
    const words = next.join('.');
    setText(words === start ? '' : words, options);
  }, [setText, start]);
  return [order, set];
}

/** Flat list or Grouped for this visit (Past purchases, Past usage): grouped unless the person took the flat list; a step of its own, as the order. */
export function useVisitView(): ['flat' | 'grouped', (next: 'flat' | 'grouped') => void] {
  const [view, setView] = useAddressValue<'flat' | 'grouped'>('as', 'grouped', (v) => (v === 'flat' ? 'flat' : null), (raw) => (raw === 'flat' ? 'flat' : undefined));
  return [view, setView];
}
