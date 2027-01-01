import { useQuery } from '@tanstack/react-query';
import { Link, createLazyRoute, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { businessToday, retail, type CashDailyRow, type CashGapCause } from '../../../api/retail';
import { RowChevron } from '../../../app/ui/ListRow';
import { Amounts } from '../../../components/Amounts';
import { Loading } from '../../../components/states';
import { useOptionalStaff, useStaff } from '../context';
import { CASH_WHY, dayClosing, dayInOut, gapFix, looksWrong, signalWords } from './cash-state';
import { canUse } from './permissions';
import { showDate } from './transfers';
import { Gate, Problem, money, useBranchName } from './ui';

// Issue #1146 (ADR-172, FR-RET-123): why a shop's cash looks wrong on a day. The cash book day and the banking done screen show
// one small Why? only when the server found something wrong; it opens this page: what looks wrong, then a short list of the
// likely causes the server's rules found, each one tap from the record to fix. The server writes every word from the records;
// no AI is asked (ADR-214) and nothing here works out a figure.

/**
 * The one small Why? control of a day (issue #1146): drawn only when the server's `checks` say something looks wrong and the
 * person may open the why page. `words`: the question under the cash of a day (Why this amount?, issue #1511), asked of every day.
 */
export function WhyLink({ branchId, day, checks, shop, words }: { branchId: string | undefined; day: string | undefined; checks: readonly string[] | undefined; shop: string; words?: string }) {
  const me = useOptionalStaff()?.me;
  // No router (a card drawn on its own, the saved reports offline): nothing to open.
  const router = useRouter({ warn: false });
  if (!router || !me || !branchId || !day || (!words && !looksWrong(checks)) || !canUse(me, 'cashWhy')) return null;
  return (
    <Link className="why-link" to={CASH_WHY as never} search={{ branch: branchId, day } as never} aria-label={words ? `${words} ${shop}, ${showDate(day)}` : `Why does the cash of ${shop} on ${showDate(day)} look wrong?`} data-tour="cash-why-link">
      {words ?? 'Why?'}
    </Link>
  );
}

/** One cause: its words, and when the person may open the record, the whole row is the one tap to it. */
function CauseRow({ cause, branchId }: { cause: CashGapCause; branchId: string }) {
  const { me } = useStaff();
  const fix = gapFix(cause, branchId);
  if (!fix || !canUse(me, fix.screen)) {
    return <li className="why-cause"><p>{cause.words}</p></li>;
  }
  return (
    <li className="why-cause">
      <Link className="why-fix" to={fix.to as never} {...(fix.search ? { search: fix.search as never } : {})}>
        <span className="stack">
          <span>{cause.words}</span>
          <strong>{fix.label}</strong>
        </span>
        <RowChevron />
      </Link>
    </li>
  );
}

/**
 * How the cash of the day was worked out, in one sentence, from the day's own row of the cash book (issue #1511): what every day has,
 * also one that adds up. Nothing for a reader who is not sent the closing.
 */
export function amountWords(row: CashDailyRow | undefined, show: (minor: number) => string): string | null {
  const closing = row && dayClosing(row);
  const flows = row && dayInOut(row);
  if (closing === undefined || flows === undefined || row?.opening_minor === undefined) return null;
  const other = row.other_movements_minor ? ` Other changes in the books: ${show(row.other_movements_minor)}.` : '';
  return `The day started with ${show(row.opening_minor)}. ${show(flows.inMinor)} came in and ${show(flows.outMinor)} went out.${other} That leaves ${show(closing)}.`;
}

/** The why page of `?branch=` and `?day=` (today when absent or after today). */
export function CashWhyScreen() {
  const shopName = useBranchName();
  // Read from the address, so the page also draws with no router (as the Cash summary does).
  const [where] = useState(() => {
    const q = new URLSearchParams(globalThis.location?.search ?? '');
    const asked = q.get('day') ?? '';
    const today = businessToday();
    return { branch: q.get('branch') ?? '', day: /^\d{4}-\d{2}-\d{2}$/.test(asked) && asked <= today ? asked : today };
  });
  const answer = useQuery({
    queryKey: ['retail', 'cash-why', where.branch, where.day],
    queryFn: () => retail.cashGaps({ branchId: where.branch, date: where.day }),
    enabled: where.branch !== '',
  });
  // The day's own row, the same read as the cash book of that shop and day, so it is there at once when opened from it.
  const book = useQuery({
    queryKey: ['retail', 'cash-daily', [where.branch], where.day, where.day],
    queryFn: () => retail.cashDaily({ branchIds: [where.branch], from: where.day, to: where.day }),
    enabled: where.branch !== '',
  });
  const row = (book.data?.items ?? []).find((r) => r.branch_id === where.branch && r.business_date === where.day);
  const how = amountWords(row, money);
  const below = row !== undefined && (dayClosing(row) ?? 0) < 0;
  const data = answer.data;
  const signals = (data?.signals ?? []).map((s) => signalWords(s, money)).filter((w): w is string => w !== null);
  return (
    <Gate screen="cashWhy" title="Why the cash looks wrong">
      <p className="hint" data-tour="cash-why-day">{where.branch ? `${shopName(where.branch)}, ${showDate(where.day)}` : 'Open it from a day of the Cash book.'}</p>
      <div className="stack" data-tour="cash-why-result">
        {answer.isPending && where.branch !== '' && <Loading />}
        <Problem error={answer.error} />
        {how && <p><Amounts>{how}</Amounts></p>}
        {data && signals.length === 0 && (below ? (
          <p role="note" className="alert alert-warning">The cash cannot be below zero, so something was entered wrongly on this day. Look for a sale not recorded, an expense or a banking entered twice, or money that was not paid from the shop&apos;s cash.</p>
        ) : <p className="empty-state">Nothing looks wrong on this day.</p>)}
        {data && signals.length > 0 && (
          <>
            <div role="note" className="alert alert-warning">
              <ul className="why-signals">{signals.map((w) => <li key={w}>{w}</li>)}</ul>
            </div>
            <h2>Likely causes</h2>
            {(data.causes ?? []).length === 0 ? (
              <p className="empty-state">No record stands out. Check the day's entries on the Cash book.</p>
            ) : (
              <ol className="why-causes">
                {(data.causes ?? []).map((c) => <CauseRow key={`${c.code}-${c.record_kind}-${c.record_id ?? ''}`} cause={c} branchId={where.branch} />)}
              </ol>
            )}
          </>
        )}
      </div>
    </Gate>
  );
}

export const Route = createLazyRoute(CASH_WHY)({ component: CashWhyScreen });
