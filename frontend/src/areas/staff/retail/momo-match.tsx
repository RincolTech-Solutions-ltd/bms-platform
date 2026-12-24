import { useMutation } from '@tanstack/react-query';
import { Link, createLazyRoute } from '@tanstack/react-router';
import { useState } from 'react';
import { BusyButton } from '../../../app/ui/BusyButton';
import { retail, type MomoLine, type MomoMatch } from '../../../api/retail';
import { useStaff } from '../context';
import { canUse } from './permissions';
import { showDate } from './transfers';
import { Gate, Problem, money, useBranchName } from './ui';
import { Amounts } from '../../../components/Amounts';
import { ActionBar } from '../../../app/ui/ActionBar';

// Issue #1147 (ADR-175, FR-RET-124): Check mobile money. The person pastes the shop's MTN MoMo or Airtel Money statement (the
// CSV export as text, or the SMS lines) and the server says, for each payment into the line, whether a sale or payment of
// the shop matches it, whether a cash sale of the same amount, with the same phone or within 15 minutes, may have been mobile money
// (one tap to the sale, where Edit this sale changes how it was paid; a till without sale history is told to ask the owner),
// or nothing matches. Nothing is kept: leaving the page forgets the statement.

export const MOMO_MATCH = '/staff/retail/cash-summary/momo';

// A cash sale is only ever a maybe: the server offers one only when the phone agrees, or the time is within 15 minutes, as
// well as the amount and the day (a shared name alone never does), and the screen says what agreed so the owner decides.
const STATUS_WORDS: Record<string, string> = {
  matched: 'In the books',
  wrong_method: 'Maybe saved as cash',
  unmatched: 'Not found',
};

const REASON_WORDS: Record<string, string> = { amount: 'amount', day: 'day', phone: 'phone number', name: 'name', time: 'time' };

// Read after a count: "3 money sent out, not received".
const SKIP_WORDS: Record<string, string> = {
  not_money_in: 'money sent out, not received',
  not_completed: 'failed, pending or reversed, not received',
  unreadable: 'could not be read',
  no_date: 'with no date',
  future_date: 'dated after today',
  duplicate: 'the same transaction twice',
};

// JUSTIFICATION-A3: the sixth PR 1175 review: the run-on "Lines not read" sentence becomes one counted row per reason.
/**
 * The lines not read, one row per reason with its count; the line numbers open on request, so a long paste stays short. Shared
 * with the lender's Check mobile money (issue #1355), whose skipped lines have the same reasons.
 */
export function SkippedLines({ skipped }: { skipped: readonly { line?: number; reason?: string }[] }) {
  const byReason = new Map<string, number[]>();
  for (const s of skipped) {
    const reason = SKIP_WORDS[s.reason ?? ''] ? (s.reason as string) : 'unreadable';
    byReason.set(reason, [...(byReason.get(reason) ?? []), s.line ?? 0]);
  }
  return (
    <>
      <h2>Lines not read</h2>
      <ul className="stack momo-skipped" data-testid="momo-skipped">
        {[...byReason].map(([reason, lines]) => (
          <li key={reason}>
            <details>
              <summary>{lines.length} {SKIP_WORDS[reason]}</summary>
              <p className="hint">{lines.length === 1 ? 'Line' : 'Lines'} {lines.join(', ')}</p>
            </details>
          </li>
        ))}
      </ul>
    </>
  );
}

const KIND_WORDS: Record<string, string> = { sale: 'Sale', credit_payment: 'Payment on a credit sale', account_payment: 'Payment on account' };

/** One payment: what came in, from whom, and what it matched. A cash sale that may be this payment opens in one tap. */
function LineRow({ line }: { line: MomoLine }) {
  const { me } = useStaff();
  const rec = line.record;
  // The server sends the number masked to its last four digits; show them after an ellipsis, not a row of stars.
  const phone = line.sender_phone ? `…${line.sender_phone.slice(-4)}` : undefined;
  const who = [line.sender_name, phone].filter(Boolean).join(', ');
  const maybe = line.status === 'wrong_method';
  const mayOpen = canUse(me, 'salesHistory');
  const agreed = (line.reasons ?? []).map((r) => REASON_WORDS[r] ?? r).join(', ');
  return (
    <li className={`momo-line momo-${line.status ?? 'unmatched'}`} data-testid="momo-line">
      <span className="stack">
        <strong><Amounts>{money(line.amount_minor ?? 0)}</Amounts> {who && `from ${who}`}</strong>
        {/* A line the statement gave a date only shows the day alone, never a made-up 00:00 (issue #1360). */}
        <span className="hint">{line.paid_at ? showDate(line.paid_at.slice(0, 10)) : ''} {line.paid_at && line.has_time !== false ? line.paid_at.slice(11, 16) : ''}</span>
        <span>{STATUS_WORDS[line.status ?? 'unmatched']}{rec ? `: ${KIND_WORDS[rec.kind ?? 'sale'] ?? ''} ${rec.ref ?? ''}` : ''}</span>
        {line.possible_duplicate && <span className="hint">Maybe the same payment as a line above: the statement gives no time or transaction id. Check it.</span>}
        {maybe && agreed && <span className="hint">Same {agreed}. Check with the seller before you change it.</span>}
        {maybe && !mayOpen && <span className="hint">Ask the owner to check this sale.</span>}
      </span>
      {maybe && mayOpen && rec?.sale_id && (
        <Link className="btn" to={`/staff/retail/sales/${rec.sale_id}` as never}>Open the sale</Link>
      )}
    </li>
  );
}

function Result({ data }: { data: MomoMatch }) {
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
      {lines.length > 0 && <ul className="momo-lines">{lines.map((l) => <LineRow key={`${l.line}`} line={l} />)}</ul>}
      {notOn.length > 0 && (
        <>
          <h2>Saved as mobile money, not on the statement</h2>
          <ul>{notOn.map((r) => <li key={r.id}>{KIND_WORDS[r.kind ?? 'sale']} {r.ref}, <Amounts>{money(r.amount_minor ?? 0)}</Amounts>, {r.business_date ? showDate(r.business_date) : ''}</li>)}</ul>
        </>
      )}
      {skipped.length > 0 && <SkippedLines skipped={skipped} />}
    </div>
  );
}

export function MomoMatchScreen() {
  const { branch } = useStaff();
  const shopName = useBranchName();
  const [text, setText] = useState('');
  // toast-exempt: saves nothing: the check only reads the pasted statement against the books; the answer is drawn below
  const check = useMutation({ mutationFn: () => retail.momoMatch({ branchId: branch ?? '', text }) });
  return (
    <Gate screen="momoMatch" title="Check mobile money">
      <p className="hint" data-tour="momo-shop">{branch ? shopName(branch) : 'Choose a shop first.'}</p>
      <div className="stack" data-tour="momo-paste">
        <label htmlFor="momo-text">Paste the MoMo or Airtel Money statement, or copy the payment messages from the phone</label>
        <textarea id="momo-text" rows={8} value={text} spellCheck={false} onChange={(e) => { setText(e.target.value); check.reset(); }} />
        <ActionBar>
          <BusyButton type="button" className="btn rt-primary" busy={check.isPending} disabled={text.trim() === '' || !branch} onClick={() => check.mutate()}>
            Check
          </BusyButton>
        </ActionBar>
      </div>
      <Problem error={check.error} />
      {/* The anchor of the tour's result step is drawn before any check, where the answer appears. */}
      <div data-tour="momo-result">{check.data && <Result data={check.data} />}</div>
    </Gate>
  );
}

export const Route = createLazyRoute(MOMO_MATCH)({ component: MomoMatchScreen });
