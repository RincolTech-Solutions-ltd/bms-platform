import type { ProfitBand, ProfitBandSet, ProfitBands, ProfitBandsUpdate } from '../../../api/retail';

// The minimum profit bands screen's own logic (issues #1022 and #1064, ADR-020 decision 5 as amended): the general bands
// and the named sets, each a list of rows (cost from, minimum profit) whose "to" is derived, never typed: the next row's
// start less one, the last row "and above". The server checks the same rules and is the authority; these only spare a
// round trip and give the same words.

export interface Row { key: number; fromCostMinor: number | null; minProfitMinor: number | null }

export interface SetDraft {
  key: number;
  /** The saved set this is; absent for a set added on this screen and not yet saved. */
  id?: string;
  name: string;
  rows: Row[];
  categoryIds: string[];
  priceListIds: string[];
}

/** Whether a set asks for a profit at any buying price. One of 0 alone leaves a price list to its own prices, as the server has it (issue #1789). */
export const asksProfit = (set: Pick<ProfitBandSet, 'bands'>): boolean => !set.bands?.length || set.bands.some((b) => b.min_profit_minor > 0);

/** The name the screen gives the general bands; no set may take it (the server refuses it too). */
export const GENERAL = 'General';

export const rowsOf = (bands: ProfitBand[], first = 0): Row[] =>
  bands.map((b, i) => ({ key: first + i, fromCostMinor: b.from_cost_minor, minProfitMinor: b.min_profit_minor }));

export function setsOf(sets: ProfitBandSet[] | undefined, firstKey: number): SetDraft[] {
  let next = firstKey;
  return (sets ?? []).map((s) => {
    const rows = rowsOf(s.bands ?? [], next);
    next += rows.length;
    return {
      key: next++,
      id: s.id,
      name: s.name ?? '',
      rows,
      categoryIds: [...(s.category_ids ?? [])],
      priceListIds: [...(s.price_list_ids ?? [])],
    };
  });
}

/**
 * What a row's "to" reads: the start of the next band up less one, or "and above" for the top band. Empty while the row
 * has no start yet. Rows are judged in cost order whatever order they were typed in.
 */
export function toWords(rows: Row[], key: number, money: (minor: number) => string): string {
  const row = rows.find((r) => r.key === key);
  if (!row || row.fromCostMinor === null) return '';
  const from = row.fromCostMinor;
  const above = rows.map((r) => r.fromCostMinor).filter((f): f is number => f !== null && f > from);
  if (above.length === 0) return 'and above';
  return money(Math.min(...above) - 1);
}

/** null: valid; otherwise what is wrong, in the server's own words. `set` names a named set, absent for the general bands. */
export function bandsProblem(rows: Row[], set?: string): string | null {
  if (rows.length === 0) {
    return set === undefined ? null : `The ${set} set has no bands. Add a band that starts at 0, or remove the set.`;
  }
  const starts = new Set<number>();
  let fromZero = false;
  for (const r of rows) {
    if (r.fromCostMinor === null || r.minProfitMinor === null) return 'Fill in every band before saving.';
    if (starts.has(r.fromCostMinor)) {
      return `${set === undefined ? 'Two bands' : `In the ${set} set, two bands`} start at the same cost. Each band must start at its own cost.`;
    }
    starts.add(r.fromCostMinor);
    fromZero ||= r.fromCostMinor === 0;
  }
  if (!fromZero) return `${set === undefined ? 'The bands' : `The ${set} bands`} must cover every cost from 0 upward. Add a band that starts at 0.`;
  return null;
}

/** What is wrong and where: the general bands under GENERAL, a set under its key. The rows of the screen are folded (issue #1787), and one with an error stays open. */
export function problemsOf(general: Row[], sets: SetDraft[]): Map<number | typeof GENERAL, string> {
  const found = new Map<number | typeof GENERAL, string>();
  const g = bandsProblem(general);
  if (g) found.set(GENERAL, g);
  const names = new Set<string>();
  for (const s of sets) {
    const name = s.name.trim();
    const key = name.toLowerCase();
    const p = name === '' ? 'Give every set a name.'
      : key === GENERAL.toLowerCase() || names.has(key) ? `Another set is already called ${name}. Give each set its own name.`
        : bandsProblem(s.rows, name);
    names.add(key);
    if (p) found.set(s.key, p);
  }
  return found;
}

/** The first thing wrong with the whole screen, general bands first, then each set in order; null when it can be saved. */
export const problemWith = (general: Row[], sets: SetDraft[]): string | null => problemsOf(general, sets).values().next().value ?? null;

const bandsOf = (rows: Row[]) => rows.map((r) => ({ from_cost_minor: r.fromCostMinor ?? 0, min_profit_minor: r.minProfitMinor ?? 0 }));

/** The body of the save: the general bands and every set, a set left out being removed. */
export function updateOf(general: Row[], sets: SetDraft[]): ProfitBandsUpdate {
  return {
    bands: bandsOf(general),
    sets: sets.map((s) => ({
      ...(s.id ? { id: s.id } : {}),
      name: s.name.trim(),
      bands: bandsOf(s.rows),
      category_ids: s.categoryIds,
      price_list_ids: s.priceListIds,
    })),
  };
}

/** Whether the draft differs from what was saved: compared as the save would send it. */
export function changed(saved: ProfitBands, general: Row[], sets: SetDraft[]): boolean {
  const before = updateOf(rowsOf(saved.bands ?? []), setsOf(saved.sets, 0));
  return JSON.stringify(before) !== JSON.stringify(updateOf(general, sets));
}

/** The set a category or a price list is in on this draft, other than `except`: one set each (the server's rule too). */
export function takenBy(sets: SetDraft[], kind: 'categoryIds' | 'priceListIds', id: string, except: number): SetDraft | undefined {
  return sets.find((s) => s.key !== except && s[kind].includes(id));
}
