import { useMutation } from '@tanstack/react-query';
import { Link, createLazyRoute } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { lending, type LendingMomoLine, type LendingMomoMatch, type LendingMomoRecord } from '../../../api/lending';
import { ActionBar } from '../../../app/ui/ActionBar';
import { BusyButton } from '../../../app/ui/BusyButton';
import { NoAccess } from '../../../app/ui/EmptyState';
import { icons } from '../../../components/icons';
import { useStaff } from '../context';
import { SkippedLines } from '../retail/momo-match';
import { showDate } from '../retail/transfers';
import { useBranchName } from '../retail/ui';
import { money } from './loan-state';
import { showLending } from './permissions';

// Issue #1355 (part of #1147, ADR-175, FR-SAV-09): Check mobile money for a lender. The person pastes the business's MTN MoMo
// or Airtel Money statement (the CSV export as text, or the SMS lines) and the server says, for each payment into the line,
// which borrower's loan repayment or savings deposit it is, whether a cash one of the same amount may have been this payment
// (fixed by reversing it and recording it again, never here), or that nothing matches. Nothing is kept: leaving the page
// forgets the statement. The lines are shown in three groups, the ones to act on first.

export const LENDING_MOMO_MATCH = '/staff/lending/momo';

type Status = 'wrong_method' | 'unmatched' | 'matched';

// The groups in the order a lender acts on them, each with its heading and the words under it.
const GROUPS: { status: Status; title: string; hint: string }[] = [
  { status: 'wrong_method', title: 'Maybe saved as cash', hint: 'A cash payment of the same amount was recorded: check with the borrower or the cashier.' },
  { status: 'unmatched', title: 'Not found', hint: 'No repayment or deposit of this amount within a day of it.' },
  { status: 'matched', title: 'In the books', hint: 'Recorded as mobile money.' },
];

const KIND_WORDS: Record<string, string> = { loan_repayment: 'Loan repayment', savings_deposit: 'Savings deposit' };
const REASON_WORDS: Record<string, string> = { amount: 'amount', day: 'day', phone: 'phone number', name: 'name', time: 'time' };
const PROVIDER_WORDS: Record<string, string> = { mtn: 'MTN MoMo', airtel: 'Airtel Money' };

/** "Loan repayment RC-000001, Test Borrower 01 (M000001)". */
function recordWords(r: LendingMomoRecord): string {
  const who = r.member_name ? `, ${r.member_name}${r.member_no ? ` (${r.member_no})` : ''}` : '';
  return `${KIND_WORDS[r.kind ?? ''] ?? 'Record'} ${r.ref ?? ''}${who}`;
}

/** The loan or the savings account the record belongs to, where its reversal and a new record are made. */
function OpenRecord({ r }: { r: LendingMomoRecord }) {
  if (!r.parent_id) return null;
  return r.kind === 'savings_deposit'
    ? <Link className="btn" to="/staff/lending/savings/accounts/$accountId" params={{ accountId: r.parent_id }}>Open the account</Link>
    : <Link className="btn" to="/staff/lending/loans/$loanId" params={{ loanId: r.parent_id }}>Open the loan</Link>;
}

/** One payment: what came in, from whom and when, and what it matched in plain words. */
function LineRow({ line, currency }: { line: LendingMomoLine; currency: string | undefined }) {
  const rec = line.record;
  // The server sends the number masked to its last four digits; show them after an ellipsis, not a row of stars.
  const phone = line.sender_phone ? `…${line.sender_phone.slice(-4)}` : undefined;
  const who = [line.sender_name, phone].filter(Boolean).join(', ');
  const when = line.paid_at ? `${showDate(line.paid_at.slice(0, 10))} ${line.paid_at.slice(11, 16)}`.trim() : '';
  const by = PROVIDER_WORDS[line.provider ?? ''];
  const agreed = (line.reasons ?? []).map((r) => REASON_WORDS[r] ?? r).join(', ');
  const deposit = rec?.kind === 'savings_deposit';
  return (
    <li data-testid="lending-momo-line">
      <strong className="num">{money(line.amount_minor ?? 0, currency)}{who && ` from ${who}`}</strong>
      <span className="hint">{[when, by].filter(Boolean).join(', ')}</span>
      {line.status === 'matched' && rec && <span>{recordWords(rec)}</span>}
      {line.status === 'wrong_method' && rec && (
        <>
          <span>Saved as cash: {recordWords(rec)}</span>
          {agreed && <span className="hint">Same {agreed}.</span>}
          <span>
            If it came by mobile money, reverse this {deposit ? 'deposit on the account' : 'repayment on the loan'} and record it
            again as mobile money.
          </span>
        </>
      )}
      {line.status === 'unmatched' && <span>If it is a borrower's payment, record it on their loan or savings.</span>}
      {line.possible_duplicate && <span className="hint">Maybe the same payment as a line above: the statement gives no time or transaction id. Check it.</span>}
      {rec && line.status !== 'unmatched' && <span className="cluster"><OpenRecord r={rec} /></span>}
    </li>
  );
}

function Result({ data }: { data: LendingMomoMatch }) {
  const lines = data.lines ?? [];
  const notOn = data.not_on_statement ?? [];
  const skipped = data.skipped ?? [];
  return (
    <div className="stack">
      <p role="status">
        {lines.length === 0
          ? 'No money received was found in what you pasted.'
          : `${data.matched ?? 0} in the books, ${data.wrong_method ?? 0} maybe saved as cash, ${data.unmatched ?? 0} not found.`}
      </p>
      {GROUPS.map((g) => {
        const these = lines.filter((l) => (l.status ?? 'unmatched') === g.status);
        if (these.length === 0) return null;
        return (
          <section key={g.status} aria-labelledby={`lending-momo-${g.status}`} data-testid={`lending-momo-${g.status}`}>
            <h2 id={`lending-momo-${g.status}`}>{g.title} ({these.length})</h2>
            <p className="hint">{g.hint}</p>
            <ul className="ln-momo">{these.map((l) => <LineRow key={`${l.line}`} line={l} currency={data.currency} />)}</ul>
          </section>
        );
      })}
      {notOn.length > 0 && (
        <section aria-labelledby="lending-momo-not-on">
          <h2 id="lending-momo-not-on">Saved as mobile money, not on the statement ({notOn.length})</h2>
          <p className="hint">Check these with the borrower: the money may not have come in.</p>
          <ul className="ln-momo">
            {notOn.map((r) => (
              <li key={r.id}>
                <strong className="num">{money(r.amount_minor ?? 0, data.currency)}</strong>
                <span>{recordWords(r)}</span>
                <span className="hint">{r.value_date ? showDate(r.value_date) : ''}</span>
                <span className="cluster"><OpenRecord r={r} /></span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {skipped.length > 0 && <SkippedLines skipped={skipped} />}
    </div>
  );
}

export function LendingMomoMatchScreen() {
  const { me, branch } = useStaff();
  const branchName = useBranchName();
  const [text, setText] = useState('');
  const [missing, setMissing] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  // toast-exempt: saves nothing: the check only reads the pasted statement against the books; the answer is drawn below
  const check = useMutation({ mutationFn: () => lending.momoMatch({ branchId: branch ?? undefined, text }) });
  // The button stays enabled (product-ui-craft): an empty paste says what to do under the box and puts the cursor there.
  const send = () => {
    if (text.trim() === '') {
      setMissing(true);
      box.current?.focus();
      return;
    }
    check.mutate();
  };
  if (!showLending(me)) {
    return (
      <main className="rt ln">
        <h1>Check mobile money</h1>
        <NoAccess />
      </main>
    );
  }
  return (
    <main className="rt ln">
      <h1>Check mobile money</h1>
      <p className="hint" data-tour="lending-momo-branch">
        {branch ? `Checked against the loans and savings of ${branchName(branch)}.` : 'Checked against the loans and savings of all your branches.'}
      </p>
      <div className="stack" data-tour="lending-momo-paste">
        <label htmlFor="lending-momo-text">Paste the MoMo or Airtel Money statement, or copy the payment messages from the phone</label>
        <textarea
          id="lending-momo-text"
          ref={box}
          rows={8}
          value={text}
          spellCheck={false}
          aria-invalid={missing || undefined}
          aria-describedby={missing ? 'lending-momo-missing' : undefined}
          onChange={(e) => { setText(e.target.value); setMissing(false); check.reset(); }}
        />
        {missing && <span id="lending-momo-missing" className="field-error">{icons.error}Paste the statement or the payment messages first.</span>}
        <p className="hint">Nothing is kept or changed.</p>
      </div>
      <ActionBar>
        <BusyButton type="button" className="btn btn-primary btn-block" busy={check.isPending} onClick={send}>
          Check
        </BusyButton>
      </ActionBar>
      {check.error && <p role="alert" className="alert alert-danger">{check.error instanceof Error ? check.error.message : 'Something went wrong.'}</p>}
      {/* The anchor of the tour's result step is drawn before any check, where the answer appears. */}
      <div data-tour="lending-momo-result">{check.data && <Result data={check.data} />}</div>
    </main>
  );
}

export const Route = createLazyRoute(LENDING_MOMO_MATCH)({ component: LendingMomoMatchScreen });
