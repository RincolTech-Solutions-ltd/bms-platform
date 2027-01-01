import type { ReactNode } from 'react';
import { Segmented } from '../../../app/ui/Segmented';
import type { Me } from '../../../api/client';
import { branchLabel } from '../../../auth/branch';
import { branchesWhere } from './permissions';
import { money } from './ui';
import { Amounts } from '../../../components/Amounts';
import { Reach } from '../../../offline/not-the-internet';

// The shop list and the cash or profit switch of the sales reports (issue #975), in the shape of the owner's old app: "All" and
// one entry per shop, each with that shop's total, and a tap on a shop shows only that shop. On a phone it is a row of 48px chips
// with the total under the name; on a laptop (from 1024px) it is a rail at the left of the report. The look is .shop-rail in
// src/app/ui/retail.css. The figures are the ones the report already reads; nothing here adds or computes a new one.

/** Whether a report shows the money taken (cash) or the profit on it. */
export type ReportView = 'cash' | 'profit';

/** One shop's figures as the report's own query sent them: sales, and profit only with retail.profit.read. */
export interface ShopFigures {
  id: string;
  name: string;
  salesMinor: number;
  profitMinor?: number;
}

/** One shop's figures as the server sent them, by shop id; `name` is the server's label, for a shop the session no longer lists. */
export type FoundFigures = Map<string, { name?: string; salesMinor: number; profitMinor?: number }>;

/** Whether the figures are whole and current, still coming, or did not come: only `ready` shows amounts (review of #979). */
/** `unsaved`: offline with no copy of the totals on this phone (issue #976, ADR-133). */
export type FiguresState = 'ready' | 'loading' | 'failed' | 'unsaved';

/** One entry of the rail: `id` null is All. `minor` undefined means the figure is not there (no profit to show). */
export interface RailEntry {
  id: string | null;
  name: string;
  minor: number | undefined;
}

/**
 * The rail's entries for a view: All first, with the sum of the shops, then every shop in the order given. In the profit view a
 * shop with no profit figure shows none, and All shows a sum only when every shop has one, so it is never a part read as the whole.
 */
export function railEntries(shops: ShopFigures[], view: ReportView): RailEntry[] {
  const figure = (s: ShopFigures) => (view === 'cash' ? s.salesMinor : s.profitMinor);
  const each = shops.map((s) => ({ id: s.id, name: s.name, minor: figure(s) }));
  const whole = each.every((e) => e.minor !== undefined) ? each.reduce((sum, e) => sum + (e.minor ?? 0), 0) : undefined;
  return [{ id: null, name: 'All', minor: whole }, ...each];
}

/**
 * The shops a report lists (review of #979): the branches where every one of `permissions` holds, which are the branches the
 * report's own endpoint reads, so a shop out of the person's reach is never shown at UGX 0 nor asked for. A store (a branch that
 * does not sell) is left out unless the figures hold sales for it.
 */
export function reportShops(
  me: Pick<Me, 'permission_scopes' | 'branches'>,
  permissions: string[],
  found: Map<string, unknown>,
): { id: string; name: string }[] {
  const inScope = permissions.reduce((list, p) => {
    const ids = new Set(branchesWhere(me, p).map((b) => b.id));
    return list.filter((b) => ids.has(b.id));
  }, me.branches ?? []);
  return inScope
    .filter((b): b is typeof b & { id: string } => Boolean(b.id))
    .filter((b) => b.sells_goods !== false || found.has(b.id))
    .map((b) => ({ id: b.id, name: branchLabel(b) }));
}

/**
 * Every shop of `branches` with the figures `found` holds for it (by shop id) and nothing sold where it holds none, so a shop with
 * no sale in the range still shows, at UGX 0, as it did in the old app. A shop the server sent figures for that the session does not
 * list (a closed shop: the session lists active branches only) follows under the server's name, so its sales are never dropped
 * from All; a closed shop with no sale in the range does not show (review of #979).
 */
export function shopsWithFigures(branches: { id: string; name: string }[], found: FoundFigures, profit: boolean): ShopFigures[] {
  const listed = branches.map((b) => {
    const f = found.get(b.id);
    return { id: b.id, name: b.name, salesMinor: f?.salesMinor ?? 0, profitMinor: f ? f.profitMinor : profit ? 0 : undefined };
  });
  const ids = new Set(branches.map((b) => b.id));
  const others = [...found.entries()]
    .filter(([id]) => id !== '' && !ids.has(id))
    .map(([id, f]) => ({ id, name: f.name ?? 'Closed shop', salesMinor: f.salesMinor, profitMinor: f.profitMinor }));
  return [...listed, ...others];
}

/**
 * The shop chosen in the list, kept with the top bar's choice it was made under (`key`): a change of branch at the top starts
 * the report on All again (review of #979).
 */
export function chosenUnder(pick: { key: string; id: string | null }, key: string): string | null {
  return pick.key === key ? pick.id : null;
}

/** Cash or Profit, offered only to someone who may see profit. */
export function ReportViewSwitch({ view, onChange }: { view: ReportView; onChange: (view: ReportView) => void }) {
  return (
    <Segmented
      label="Show"
      value={view}
      onChange={onChange}
      options={[{ value: 'cash', label: 'Sales' }, { value: 'profit', label: 'Profit' }]}
    />
  );
}

/**
 * Issue #1873: one button with words in the place of the old Group by button, in its look without the arrow. On the days it says
 * "By shop" (`first`: "year" for a person who may see one shop) and opens the steps; anywhere else it says "By day" and brings the days back.
 */
export function DaysOrSteps({ days, first = 'shop', onChange }: { /** The days are on screen. */ days: boolean; first?: string; onChange: (steps: boolean) => void }) {
  // The name starts with the words on the button and says what the tap does (review of #1880).
  const name = days ? `By ${first}: see totals by ${first === 'year' || first === 'month' ? 'year and month' : `${first}, year and month`}` : 'By day: see the list day by day again';
  return (
    <button type="button" className="btn-ghost pick-menu" data-tour="days-or-steps" aria-label={name} onClick={() => onChange(days)}>
      <span>{days ? `By ${first}` : 'By day'}</span>
    </button>
  );
}

/** The shop list beside (laptop) or above (phone) the report. `chosen` null is All. */
export function ShopRail({ shops, view, chosen, onChoose, state = 'ready', children }: {
  shops: ShopFigures[];
  view: ReportView;
  /** Until the figures are whole and current, no amount shows: never UGX 0 nor an older range's totals read as now. */
  state?: FiguresState;
  chosen: string | null;
  onChoose: (id: string | null) => void;
  children: ReactNode;
}) {
  const word = view === 'cash' ? 'sales' : 'profit';
  const shown = (minor: number | undefined) => (state === 'loading' ? 'Loading' : state === 'unsaved' ? 'Not saved' : state === 'failed' || minor === undefined ? 'Not shown' : money(minor));
  return (
    <div className="shop-split">
      <div role="group" aria-label="Shops" className="shop-rail" data-tour="shop-rail">
        {railEntries(shops, view).map((e) => (
          <button
            key={e.id ?? 'all'}
            type="button"
            className="shop-chip"
            aria-pressed={chosen === e.id}
            title={e.name}
            aria-label={`${e.name}, ${word} ${state === 'ready' && e.minor !== undefined ? money(e.minor) : shown(e.minor).toLowerCase()}`}
            onClick={() => onChoose(e.id)}
          >
            <span className="shop-chip-name">{e.name}</span>
            <span className="shop-chip-total num"><Amounts>{shown(e.minor)}</Amounts></span>
          </button>
        ))}
      </div>
      <div className="shop-split-main">
        {state === 'failed' && <p className="hint" role="status">The shop totals could not be loaded. Refresh to try again.</p>}
        {state === 'unsaved' && <p className="hint" role="status"><Reach>The shop totals are not saved on this phone. They show when you are back online.</Reach></p>}{children}</div>
    </div>
  );
}
