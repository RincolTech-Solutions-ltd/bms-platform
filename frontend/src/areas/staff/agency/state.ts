import { useQuery } from '@tanstack/react-query';
import { agencyApi, type AgencyDay, type AgencySums, type Purpose } from '../../../api/agency';
import type { Me } from '../../../api/client';
import { formatMinor } from '../../../components/money';

// What the agent banking pages decide without drawing anything (issue #1878, ADR-260): who may do what, the one thing to do next, and
// the answer of a day in plain words. The server decides the same; this only chooses what to show.

export const COUNT = 'core.agency.count';
export const READ_ALL = 'core.agency.read_all';

/** The page's one name, in the menu and on the page. */
export const AGENCY_NAME = 'Agent banking';
export const AGENCY_HINT = 'Bank and mobile money floats, counted morning and evening';

export const mayCount = (me: Me) => (me.permissions ?? []).includes(COUNT);
/** Sees every person's days and sets up the lines; asks for the count permission too, as every route does. */
export const maySeeAll = (me: Me) => mayCount(me) && (me.permissions ?? []).includes(READ_ALL);

/** The menu row: whoever sets up the lines always (so she can switch it on), whoever counts once a line exists. */
export const showAgency = (me: Me, hasLines: boolean) => maySeeAll(me) || (mayCount(me) && hasLines);

export const LINES_KEY = ['agency', 'lines'] as const;

/** The lines, read once for the menu and the pages, fresh for five minutes; only for whoever counts. */
export function useAgencyLines(me: Me) {
  return useQuery({ queryKey: LINES_KEY, queryFn: () => agencyApi.lines(), enabled: mayCount(me), staleTime: 5 * 60_000 });
}

/** Whether a line is in use: agent banking is on in this business. */
export const useAgencyOn = (me: Me) => (useAgencyLines(me).data ?? []).some((l) => l.active);

/** The menu row of the page, under Money. */
export const agencyLink = (me: Me, on: boolean) => showAgency(me, on) && { to: '/staff/agency', label: AGENCY_NAME, hint: AGENCY_HINT };

export type Step = 'close_yesterday' | 'morning' | 'during' | 'closed';

/** The one thing to do next on Today. Yesterday's open evening comes first until the morning of today is counted. */
export function nextStep(day: AgencyDay, today: string): Step {
  if (day.business_date !== today) return day.evening ? 'closed' : 'close_yesterday';
  if (!day.morning) return 'morning';
  return day.evening ? 'closed' : 'during';
}

/** The answer in big words: All correct, UGX 20,000 missing, UGX 5,000 extra. */
export function answerWords(sums: AgencySums, currency: string): string | null {
  const d = sums.difference_minor;
  if (d === null || d === undefined) return null;
  if (d === 0) return 'All correct';
  return d < 0 ? `${formatMinor(-d, currency)} missing` : `${formatMinor(d, currency)} extra`;
}

export const IN_PURPOSES: { value: Purpose; label: string }[] = [
  { value: 'own_money', label: 'Own money' },
  { value: 'from_bank', label: 'From the bank' },
  { value: 'commission', label: 'Commission' },
  { value: 'other', label: 'Other' },
];

export const OUT_PURPOSES: { value: Purpose; label: string }[] = [
  { value: 'to_owner', label: 'To the owner' },
  { value: 'to_bank', label: 'To the bank' },
  { value: 'expense', label: 'Expense' },
  { value: 'other', label: 'Other' },
];

export const purposeWords = (p: Purpose) => [...IN_PURPOSES, ...OUT_PURPOSES].find((x) => x.value === p)?.label ?? p;

/** The amounts a count form starts with: the last evening's count where there is one, else empty. Nothing is saved until confirmed. */
export function startingAmounts(day: AgencyDay, kind: 'morning' | 'evening'): { cash: number | null; floats: Record<string, number | null> } {
  const from = kind === 'morning' ? (day.morning ?? day.hint ?? null) : (day.evening ?? null);
  const floats: Record<string, number | null> = {};
  for (const line of day.lines) floats[line.id] = from?.floats.find((f) => f.line_id === line.id)?.amount_minor ?? null;
  return { cash: from?.cash_minor ?? null, floats };
}

/** What last evening counted on lines stopped since: not counted this morning, so not money lost. */
export function stoppedSince(day: AgencyDay): { names: string[]; minor: number } {
  const stopped = (day.hint?.floats ?? []).filter((f) => f.amount_minor > 0 && !day.lines.some((l) => l.id === f.line_id));
  return { names: stopped.map((f) => f.name ?? 'A line'), minor: stopped.reduce((sum, f) => sum + f.amount_minor, 0) };
}

/** Cash plus every float, or null while one is still empty. */
export function totalOf(cash: number | null, floats: Record<string, number | null>): number | null {
  if (cash === null) return null;
  let total = cash;
  for (const v of Object.values(floats)) {
    if (v === null) return null;
    total += v;
  }
  return total;
}

/** The month of a business day, as the history asks for it (2026-12). */
export const monthOf = (day: string) => day.slice(0, 7);
