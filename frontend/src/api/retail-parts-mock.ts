import { businessToday, daysBefore } from './business-day';
import type { LeakageReport } from './retail-leakage';
import type { MinimumSuggestions, QuietItems } from './selling-stock';

// The parts of a page that ask the server themselves, beside the one retail client that retail-mock.ts stands in for (issue #1774): the
// suggested minimums and the items not selling under My stock (ADR-203), and Where money is leaking under What my stock is worth
// (ADR-195). The made-up shop had no answer for them, so a help video showed the recorder's own refusal, "Not here.", in red. It has
// nothing to suggest, nothing quiet and nothing unusual, and each part says so in its own words. Loaded only when VITE_RETAIL_MOCK is on.

const WINDOW_DAYS = 30;

export const quietItems = (branchId: string): QuietItems => ({ branch_id: branchId, window_days: WINDOW_DAYS, since: daysBefore(businessToday(), WINDOW_DAYS - 1), can_hide: true, more: false, items: [] });

export const minimumSuggestions = (branchId: string): MinimumSuggestions => ({ branch_id: branchId, window_days: WINDOW_DAYS, can_set: true, items: [] });

/** The last 4 weeks against the 8 before them, as the server's rules read them. */
export function leakageReport(): LeakageReport {
  const to = daysBefore(businessToday(), 1);
  const from = daysBefore(to, 27);
  return { recent_from: from, recent_to: to, base_from: daysBefore(from, 56), base_to: daysBefore(from, 1), currency: 'UGX', findings: [], write_up: { lines: [] } };
}
