import { useQuery } from '@tanstack/react-query';
import { Link, createLazyRoute, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { businessToday, retail, type CashGapCause } from '../../../api/retail';
import { RowChevron } from '../../../app/ui/ListRow';
import { useOptionalStaff, useStaff } from '../context';
import { CASH_WHY, gapFix, looksWrong, signalWords } from './cash-state';
import { canUse } from './permissions';
import { showDate } from './transfers';
import { Gate, Problem, money, useBranchName } from './ui';

// Issue #1146 (ADR-172, FR-RET-123): why a shop's cash looks wrong on a day. The cash book day and the banking done screen show
// one small Why? only when the server found something wrong; it opens this page: what looks wrong, then a short list of the
// likely causes the server's rules found, each one tap from the record to fix. An optional sentence from Ask BMS's providers
// is asked after the causes show and sits above them only when the server sent one (it checked every number in it). Nothing
// here works out a figure.

/**
 * The one small Why? control of a day (issue #1146): drawn only when the server's `checks` say something looks wrong and the
 * person may open the why page. `label` names the shop and day for a screen reader.
 */
export function WhyLink({ branchId, day, checks, shop }: { branchId: string | undefined; day: string | undefined; checks: readonly string[] | undefined; shop: string }) {
  const me = useOptionalStaff()?.me;
  // No router (a card drawn on its own, the saved reports offline): nothing to open.
  const router = useRouter({ warn: false });
  if (!router || !me || !branchId || !day || !looksWrong(checks) || !canUse(me, 'cashWhy')) return null;
  return (
    <Link className="why-link" to={CASH_WHY as never} search={{ branch: branchId, day } as never} aria-label={`Why does the cash of ${shop} on ${showDate(day)} look wrong?`} data-tour="cash-why-link">
      Why?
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
  const data = answer.data;
  // Issue #1146 review: the rules show at once; the optional sentence is asked after them and added when it arrives.
  const hasCauses = (data?.causes ?? []).length > 0;
  const said = useQuery({
    queryKey: ['retail', 'cash-why-sentence', where.branch, where.day],
    queryFn: () => retail.cashGapSentence({ branchId: where.branch, date: where.day }),
    enabled: hasCauses,
    retry: false,
    staleTime: Infinity,
  });
  const sentence = hasCauses ? said.data?.sentence : undefined;
  const signals = (data?.signals ?? []).map((s) => signalWords(s, money)).filter((w): w is string => w !== null);
  return (
    <Gate screen="cashWhy" title="Why the cash looks wrong">
      <p className="hint" data-tour="cash-why-day">{where.branch ? `${shopName(where.branch)}, ${showDate(where.day)}` : 'Open it from a day of the Cash summary.'}</p>
      <div className="stack" data-tour="cash-why-result">
        {answer.isPending && where.branch !== '' && <p className="loading">Loading</p>}
        <Problem error={answer.error} />
        {data && signals.length === 0 && <p className="empty-state">Nothing looks wrong on this day.</p>}
        {data && signals.length > 0 && (
          <>
            <div role="note" className="alert alert-warning">
              <ul className="why-signals">{signals.map((w) => <li key={w}>{w}</li>)}</ul>
            </div>
            {sentence && <p className="why-sentence" data-testid="why-sentence"><strong>In short:</strong> {sentence}</p>}
            <h2>Likely causes</h2>
            {(data.causes ?? []).length === 0 ? (
              <p className="empty-state">No record stands out. Check the day's entries on the Cash summary.</p>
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
