import { useRouter } from '@tanstack/react-router';
import { useOptionalStaff } from './context';
import { placeOf } from './page-scope';

/** The page's own address, or undefined outside a router (a view drawn by itself). */
export const usePath = (): string | undefined => useRouter({ warn: false })?.state.location.pathname;

// Days that start a heading ("Last 7 days") follow the shop here, so they lose the capital; a month keeps its own.
const midSentence = (days: string) => days.replace(/^(Today|Last|This|Since|All|Chosen|Every|Everything)\b/, (w) => w.toLowerCase());

/**
 * What a total covers, beside it (issue #1401, docs/ui-rules.md rule 53): the shop or shops, then the days, "Test Shop One, today".
 * The shops are the page's own, so a new page writes only the days. `place` is for a figure that covers something else than its
 * page: one shop of a list, or every shop beside figures of one.
 */
export function Covers({ days, place, word }: { days?: string; place?: string; /** The page's words are the shop's, or a lender's; a page that shows both says which. */ word?: 'shops' | 'branches' }) {
  const staff = useOptionalStaff();
  const path = usePath();
  const shops = place ?? (staff ? placeOf(staff.me, staff.branch, path, word) : '');
  const words = [shops, days && shops ? midSentence(days) : days].filter(Boolean).join(', ');
  return words ? <span className="covers">{words}</span> : null;
}
