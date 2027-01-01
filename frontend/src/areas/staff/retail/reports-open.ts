import { useCallback, useMemo, useState } from 'react';
import type { Me } from '../../../api/client';
import { readParam, useAddressValue } from '../../../app/back';
import { ALL_BRANCHES } from '../../../auth/branch';
import { useOptionalStaff } from '../context';
import { useCountsEveryShop } from '../covers';
import { allPlaces } from '../page-scope';
import { listUser } from './list-chain-state';
import { branchesWhere } from './permissions';
import { keep, readKept } from './remembered';

// How a dated report opens (issue #1873, ADR-259 as amended): on the days, as always, until this person taps "By shop" (or "By year",
// where the shops are passed over) on this phone; then on its steps, until they tap "By day" again. The tap is kept for each report as
// `<name>.by` on the phone, so it is in hand with no internet too; the business has no setting for it. On the steps a change of order or
// of days is for that visit only, so it lives in the address and nowhere else (issue #1868).

/** The report opens on its steps for this person on this phone: their last tap, read once as the page opens. */
export function useOpensOnSteps(name: string): boolean {
  const staff = useOptionalStaff();
  const [on] = useState(() => staff !== null && readKept(listUser(staff.me), `${name}.by`) === 'levels');
  return on;
}

/** Keeps the tap of the switch for the next time this report opens on this phone. */
export const keepSteps = (me: Pick<Me, 'user_id'>, name: string, steps: boolean) => keep(listUser(me), `${name}.by`, steps ? 'levels' : 'days');

/**
 * The first step's name for the switch (issue #1873), the same on the days as on the steps: the shops for whoever may see more than one of
 * those `reads` lets them read, else the step after them (the years).
 */
export function useFirstStep(reads: string, order: readonly string[], names: Record<string, string>): string {
  const staff = useOptionalStaff();
  const several = staff !== null && branchesWhere(staff.me, reads).length > 1;
  const first = order.find((l) => several || l !== 'branch') ?? 'year';
  return (names[first] ?? first).toLowerCase();
}

/** Which shops a report reads (`reads`: its permission) on its steps. */
export interface ReportShops {
  /** Every shop the person may see, whichever is chosen at the top: the shops are the first step. */
  every: boolean;
  /** The step of the shops is passed over: the person may see one. */
  passed: boolean;
}

/**
 * On the steps (`on`) the shops come first with the totals of all of them, also while one shop is chosen at the top, for whoever may see
 * more than one; the place of the picker then says so, for the choice up there counts nothing here. By day follows the choice again.
 */
export function useReportShops(reads: string, on: boolean): ReportShops {
  const staff = useOptionalStaff();
  const several = staff !== null && branchesWhere(staff.me, reads).length > 1;
  const every = on && several;
  useCountsEveryShop(every && staff !== null && staff.branch !== ALL_BRANCHES ? allPlaces(staff.me, reads) : null);
  return { every, passed: on && !several };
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
