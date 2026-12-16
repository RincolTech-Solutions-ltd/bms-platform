import { useMutation } from '@tanstack/react-query';
import { Link, createLazyRoute } from '@tanstack/react-router';
import { useState } from 'react';
import { retail, type MomoLine, type MomoMatch } from '../../../api/retail';
import { useStaff } from '../context';
import { canUse } from './permissions';
import { showDate } from './transfers';
import { Gate, Problem, money, useBranchName } from './ui';

// Issue #1147 (ADR-175, FR-RET-124): Check mobile money. The person pastes the shop's MTN MoMo or Airtel Money statement (the
// CSV export as text, or the SMS lines) and the server says, for each payment into the line, whether a sale or payment of
// the shop matches it, whether a cash sale of the same amount was probably mobile money (one tap to the sale, where Edit
// this sale changes how it was paid), or nothing matches. Nothing is kept: leaving the page forgets the statement.

export const MOMO_MATCH = '/staff/retail/cash-summary/momo';

const STATUS_WORDS: Record<string, string> = {
  matched: 'In the books',
  wrong_method: 'Saved as cash',
  unmatched: 'Not found',
};

const SKIP_WORDS: Record<string, string> = {
  not_money_in: 'money sent out, not received',
  unreadable: 'could not be read',
  no_date: 'has no date',
  future_date: 'is dated after today',
  duplicate: 'the same transaction twice',
};

const KIND_WORDS: Record<string, string> = { sale: 'Sale', credit_payment: 'Payment on a credit sale', account_payment: 'Payment on account' };

/** One payment: what came in, from whom, and what it matched. A cash sale opens in one tap. */
function LineRow({ line }: { line: MomoLine }) {
  const { me } = useStaff();
  const rec = line.record;
  const who = [line.sender_name, line.sender_phone].filter(Boolean).join(', ');
  const openSale = rec && rec.kind !== 'account_payment' && canUse(me, 'salesHistory');
  return (
    <li className={`momo-line momo-${line.status ?? 'unmatched'}`} data-testid="momo-line">
      <span className="stack">
        <strong>{money(line.amount_minor ?? 0)} {who && `from ${who}`}</strong>
        <span className="hint">{line.paid_at ? showDate(line.paid_at.slice(0, 10)) : ''} {line.paid_at ? line.paid_at.slice(11, 16) : ''}</span>
        <span>{STATUS_WORDS[line.status ?? 'unmatched']}{rec ? `: ${KIND_WORDS[rec.kind ?? 'sale'] ?? ''} ${rec.ref ?? ''}` : ''}</span>
      </span>
      {line.status === 'wrong_method' && openSale && (
        <Link className="btn" to={`/staff/retail/sales/${rec?.id ?? ''}` as never}>Open the sale to change it to mobile money</Link>
      )}
    </li>
  );
}

function Result({ data }: { data: MomoMatch }) {
  const lines = data.lines ?? [];
  const notOn = data.not_on_statement ?? [];
  const skipped = data.skipped ?? [];
  return (
    <div className="stack" data-tour="momo-result">
      <p role="status">
        {lines.length === 0
          ? 'No money received was found in what you pasted.'
          : `${data.matched ?? 0} in the books, ${data.wrong_method ?? 0} saved as cash, ${data.unmatched ?? 0} not found.`}
      </p>
      {lines.length > 0 && <ul className="momo-lines">{lines.map((l) => <LineRow key={`${l.line}`} line={l} />)}</ul>}
      {notOn.length > 0 && (
        <>
          <h2>Saved as mobile money, not on the statement</h2>
          <ul>{notOn.map((r) => <li key={r.id}>{KIND_WORDS[r.kind ?? 'sale']} {r.ref}, {money(r.amount_minor ?? 0)}, {r.business_date ? showDate(r.business_date) : ''}</li>)}</ul>
        </>
      )}
      {skipped.length > 0 && (
        <p className="hint">Lines not read: {skipped.map((s) => `line ${s.line} ${SKIP_WORDS[s.reason ?? 'unreadable']}`).join('; ')}.</p>
      )}
    </div>
  );
}

export function MomoMatchScreen() {
  const { branch } = useStaff();
  const shopName = useBranchName();
  const [text, setText] = useState('');
  const check = useMutation({ mutationFn: () => retail.momoMatch({ branchId: branch ?? '', text }) });
  return (
    <Gate screen="momoMatch" title="Check mobile money">
      <p className="hint" data-tour="momo-shop">{branch ? shopName(branch) : 'Choose a shop first.'}</p>
      <div className="stack" data-tour="momo-paste">
        <label htmlFor="momo-text">Paste the MoMo or Airtel Money statement, or copy the payment messages from the phone</label>
        <textarea id="momo-text" rows={8} value={text} spellCheck={false} onChange={(e) => { setText(e.target.value); check.reset(); }} />
        <p className="cluster">
          <button type="button" className="btn btn-primary" disabled={text.trim() === '' || !branch || check.isPending} onClick={() => check.mutate()}>
            {check.isPending ? 'Checking' : 'Check'}
          </button>
        </p>
      </div>
      <Problem error={check.error} />
      {check.data && <Result data={check.data} />}
    </Gate>
  );
}

export const Route = createLazyRoute(MOMO_MATCH)({ component: MomoMatchScreen });
