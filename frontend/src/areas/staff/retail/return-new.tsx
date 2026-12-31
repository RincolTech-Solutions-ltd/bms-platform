import { HowPaid, MONEY_WAYS } from '../../../app/ui/HowPaid';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { NeedsInternet } from '../../../offline/keep-entry';
import { Link, createLazyRoute, getRouteApi } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { keepSent, sentAs } from '../../../api/sent-keys';
import { retail, type ReturnOutcome, type ReturnRequest, type Sale, type SaleLine } from '../../../api/retail';
import { branchLabel } from '../../../auth/branch';
import { useCrumbLabel } from '../../../components/breadcrumbs';
import { SkeletonList } from '../../../components/states';
import { useStaff } from '../context';
import { qtyString, showQty } from './maths';
import { SentEarlier, UnsureEntry } from './clear-form';
import { usePersistedDraft } from './idempotency';
import { SALE_RETURN, branchesWhere, canOpenAccount, canUse, holdsAt, sellingBranches } from './permissions';
import {
  DISPOSITION_WORDS, NO_QUANTITY, PUT_BACK_WHERE, accountRefundAllowed, REASONS, REFUND_WAYS, backOf, blankReturn, blankRow, buildReturnRequest, lineUnit, plannedLines, refundPlan, remainingMilli,
  resolved, returnProblem, rowProblem, soldMilli, type Back, type Disposition, type ReturnForm, type RowForm,
} from './returns-state';
import { showDate } from './transfers';
import { Problem, Success, buttonAmount, money } from './ui';
import { PageTitle } from '../../../app/ui/PageFrame';
import { ActionBar, ActionWords } from '../../../app/ui/ActionBar';
import { BusyButton } from '../../../app/ui/BusyButton';
import { useSavePress } from '../../../app/ui/save-press';
import { useIsPhone } from '../../../components/side-menu';
import { Hint } from '../../../app/ui/Hint';
import { EmptyChoice } from '../../../app/ui/EmptyChoice';
import { Amounts } from '../../../components/Amounts';
import { RetailRefused } from '../switched-off';
import { useFromTheTop } from '../../../app/ui/kept-place';

// Take goods back against a sale (returns capability, ADR-033, issue #201). Each line of the sale shows what was sold, what has
// come back already and what can still come back; the person enters a quantity, the reason and where the goods go, then how the
// credit is settled. The form shows the credit note it would make before anything is saved. The server decides every rule
// again under the sale's lock: nothing can come back beyond what was sold, the credit is the price actually charged, and an
// account refund only works for a credit sale that still owes.

/** Why "take it off what they owe" is not offered, in the server's terms. */
const accountWhy = (sale: Sale): string =>
  sale.historical === true
    ? 'This is an imported credit sale, so it cannot be taken off the balance. Pay it back instead.'
    : sale.payment_method === 'credit'
      ? 'Nothing is owed on this credit sale any more, so there is no balance to take it off.'
      : 'Taking it off what they owe is only for a credit sale that still owes.';

const qtyWords = (milli: number): string => showQty(qtyString(milli));

/** One line of the sale: what was sold and returned, and the fields for what is coming back. */
export function ReturnRow({ line, row, back, branches, onChange, chosen = false, said = true, onLeave, wanted = false, again = false }: {
  line: SaleLine;
  /** The return as it was sent, which may be recorded: what can still come back may be less by this very return, so the row has no problem. */
  again?: boolean;
  /** What is wrong with the row is said: its box was left, or Save was pressed (issue #1407). Never while the person types. */
  said?: boolean;
  onLeave?: () => void;
  /** Save was pressed with no quantity on any line: this first line asks for one. */
  wanted?: boolean;
  /** Issue #1287: the line a Return goods button on a line was pressed for: its quantity box takes the cursor. */
  chosen?: boolean;
  row: RowForm;
  back: Back;
  branches: { id?: string; name?: string; code?: string; stocks_goods?: boolean }[];
  onChange: (row: RowForm) => void;
}) {
  const id = line.id ?? '';
  const left = remainingMilli(line, back);
  const problem = again ? null : rowProblem(line, row, back) ?? (wanted ? NO_QUANTITY : null);
  const place = problem === PUT_BACK_WHERE;
  const flaw = said && problem !== null;
  const unit = lineUnit(line);
  useEffect(() => {
    if (chosen) document.getElementById(`qty-${id}`)?.focus();
  }, [chosen, id]);
  const planned = !again && problem === null && row.qty.trim() !== '' ? plannedLines({ lines: [line] }, { ...blankReturn(), rows: { [id]: row } }, back)[0] : undefined;
  // Issue #1407: on a phone what was sold stands under the quantity, and the label does not say the item's name again, so the box comes first.
  const phone = useIsPhone();
  const under = phone && left > 0;
  const sold = (
    <p className="hint">
      Sold {qtyWords(soldMilli(line))}{unit ? ` (${showQty(line.sale_qty ?? '')} ${unit})` : ''}, at <Amounts>{money(line.line_total_minor ?? 0)}</Amounts> in all.
      {' '}{left <= 0 ? 'All of it has come back.' : `${qtyWords(left)} can still come back.`}
    </p>
  );
  return (
    <li className="rt-card" data-testid={`return-row-${id}`}>
      <p><strong>{line.description}</strong></p>
      {!under && sold}
      {left > 0 && (
        <div className="stack">
          <label htmlFor={`qty-${id}`}>Quantity to return<span className={phone ? 'visually-hidden' : undefined}> of {line.description}</span></label>
          <input id={`qty-${id}`} inputMode="decimal" value={row.qty} onChange={(e) => onChange({ ...row, qty: e.target.value })} onBlur={onLeave}
            aria-invalid={flaw && !place} aria-describedby={flaw && !place ? `flaw-${id}` : undefined} data-needed={(problem !== null && !place) || undefined} />
          {under && sold}
          {unit && (
            <>
              <label htmlFor={`unit-${id}`}>Returned in</label>
              <select id={`unit-${id}`} value={row.entered} onChange={(e) => onChange({ ...row, entered: e.target.value as RowForm['entered'] })}>
                <option value="line">{unit}</option>
                <option value="base">single units</option>
              </select>
            </>
          )}
          {row.qty.trim() !== '' && (
            <>
              <label htmlFor={`reason-${id}`}>Why is it coming back</label>
              <select id={`reason-${id}`} value={row.reason} onChange={(e) => onChange({ ...row, reason: e.target.value })}>
                {REASONS.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
              </select>
              <label htmlFor={`disposition-${id}`}>What happens to the goods</label>
              <select id={`disposition-${id}`} value={row.disposition} onChange={(e) => onChange({ ...row, disposition: e.target.value as Disposition })}>
                {(Object.keys(DISPOSITION_WORDS) as Disposition[]).map((d) => <option key={d} value={d}>{DISPOSITION_WORDS[d]}</option>)}
              </select>
              {row.disposition === 'restock' && (
                <>
                  {branches.some((b) => b.stocks_goods !== false) ? (
                  <>
                  <label htmlFor={`branch-${id}`}>Put them back at</label>
                  <select id={`branch-${id}`} value={row.restockBranchId} onChange={(e) => onChange({ ...row, restockBranchId: e.target.value })} onBlur={onLeave}
                    aria-invalid={flaw && place} aria-describedby={flaw && place ? `flaw-${id}` : undefined} data-needed={place || undefined}>
                    <option value="">Choose a branch or store</option>
                    {branches.filter((b) => b.stocks_goods !== false).map((b) => <option key={b.id} value={b.id}>{branchLabel(b)}</option>)}
                  </select>
                  </>
                  ) : (
                    <EmptyChoice id={`branch-${id}`} label="Put them back at" text="No branch or store where you may put stock back." ask="Ask the owner to give you one first." />
                  )}
                </>
              )}
              {row.disposition === 'write_off' && <Hint full>Damaged goods never go back into stock. Their cost is written off.</Hint>}
            </>
          )}
          {flaw && <p id={`flaw-${id}`} role="alert" className="rt-flag"><Amounts>{problem}</Amounts></p>}
          {planned && <p data-testid={`credit-${id}`}>Credit for this line: <strong><Amounts>{money(planned.creditMinor)}</Amounts></strong></p>}
        </div>
      )}
    </li>
  );
}

/** The whole form for one sale, controlled by the page so a draft can survive a reload. */
export function ReturnFormView({ sale, back, form: chosen, branches, usualIsStore = false, busy, error, onChange, onSubmit, firstLine, again = null }: {
  sale: Sale;
  /** Issue #1287: the sale line chosen where the return was started; it is listed first with its quantity box ready. */
  firstLine?: string;
  back: Back;
  form: ReturnForm;
  branches: { id?: string; name?: string; code?: string; sells_goods?: boolean }[];
  /** The sale was made at a store (ADR-048): its till is not the usual one, so the person (or the only shop) chooses. */
  usualIsStore?: boolean;
  busy?: boolean;
  error?: unknown;
  /** The form is as it was sent and may be recorded (issue #1576): it goes again as this, whatever the sale has come to since. */
  again?: ReturnRequest | null;
  onChange: (form: ReturnForm) => void;
  onSubmit: () => void;
}) {
  // The way it was sent: an account refund that settled the sale would otherwise read as cash now.
  const form = resolved(sale, again ? { ...chosen, refund: (again.refund_method ?? '') as ReturnForm['refund'] } : chosen);
  // The refund is paid out of a till, and a store (ADR-048) has none.
  const tills = sellingBranches(branches, undefined);
  const planned = again ? [] : plannedLines(sale, form, back);
  const total = planned.reduce((sum, p) => sum + p.creditMinor, 0);
  const plan = refundPlan(sale, total, form, back);
  const problem = again ? null : returnProblem(sale, chosen, back);
  const askHow = plan.problem === null && plan.needsMoneyMethod && form.moneyMethod === '';
  // Issue #1407: what is wrong is said once its box was left or Save was pressed; the first press of Save goes to the first wrong box.
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set(Object.keys(chosen.rows)));
  const [pressed, setPressed] = useState(false);
  const press = useSavePress(() => setPressed(true));
  const leave = (name: string) => press.leave(() => setLeft((was) => (was.has(name) ? was : new Set(was).add(name))));
  const told = pressed || left.size > 0;
  const lines = [...(sale.lines ?? [])].sort((a, b) => Number(b.id === firstLine) - Number(a.id === firstLine));
  const none = !(sale.lines ?? []).some((l) => (form.rows[l.id ?? '']?.qty ?? '').trim() !== '');
  const first = none && !again ? lines.find((l) => remainingMilli(l, back) > 0)?.id : undefined;
  const setRow = (lineId: string, row: RowForm) => onChange({ ...form, rows: { ...form.rows, [lineId]: row } });
  return (
    <form className="stack form-flow" {...press.form} onSubmit={(e) => { e.preventDefault(); if (!problem && !busy) onSubmit(); }} data-tour="return-form">
      <ul style={{ listStyle: 'none', padding: 0 }} data-tour="return-lines">
        {lines.map((l) => (
          <ReturnRow key={l.id} line={l} row={form.rows[l.id ?? ''] ?? blankRow(sale.branch_id ?? '')} again={again !== null} back={back} branches={branches} onChange={(row) => setRow(l.id ?? '', row)} chosen={firstLine !== undefined && l.id === firstLine}
            said={pressed || (left.has(l.id ?? '') && (form.rows[l.id ?? '']?.qty ?? '').trim() !== '')} onLeave={() => leave(l.id ?? '')} wanted={l.id !== undefined && l.id === first} />
        ))}
      </ul>
      <section aria-label="How it is settled" className="rt-card" data-tour="return-refund">
        <h2>How the customer is repaid</h2>
        <HowPaid id="refund-choice" label="Repay by" ways={REFUND_WAYS.map((w) => ({ ...w, disabled: w.value === 'account' && !accountRefundAllowed(sale) }))} value={form.refund}
          onChange={(refund) => onChange({ ...form, refund })}
          // How the rest is paid back is forgotten once the question is gone, not while an arrow key passes over a way; it is never sent then.
          onBlur={() => { if (!plan.needsMoneyMethod && form.moneyMethod !== '') onChange({ ...form, moneyMethod: '' }); }} invalid={told && plan.problem !== null} describedBy={told && plan.problem !== null ? 'return-problem' : undefined} needed={plan.problem !== null} />
        {!again && !accountRefundAllowed(sale) && <p className="hint">{accountWhy(sale)}</p>}
        {plan.moneyMinor > 0 && (tills.length > 1 || (usualIsStore && tills.length > 0)) && (
          <>
            <label htmlFor="refund-branch">Pay the money out of the till of</label>
            {/* empty: drawn only when there is a till to choose. */}
            <select id="refund-branch" value={form.refundBranchId} onChange={(e) => onChange({ ...form, refundBranchId: e.target.value })}>
              <option value="">{sale.branch_id && !usualIsStore ? 'The usual branch' : 'Choose a branch'}</option>
              {tills.map((b) => <option key={b.id} value={b.id}>{branchLabel(b)}</option>)}
            </select>
          </>
        )}
        {plan.needsMoneyMethod && (
          <>
            <HowPaid id="money-method" label="The part that is not taken off the balance is paid back by" ways={MONEY_WAYS} value={form.moneyMethod} onChange={(moneyMethod) => onChange({ ...form, moneyMethod })} onBlur={() => leave('money-method')}
              invalid={askHow && (pressed || left.has('money-method'))} describedBy={told && askHow ? 'return-problem' : undefined} needed={askHow} />
          </>
        )}
        {total > 0 && (
          <p data-testid="return-plan">
            Credit note total <strong><Amounts>{money(total)}</Amounts></strong>
            <Amounts>{plan.accountMinor > 0 ? `, ${money(plan.accountMinor)} taken off what they owe` : ''}</Amounts>
            <Amounts>{plan.moneyMinor > 0 ? `, ${money(plan.moneyMinor)} paid back` : ''}</Amounts>.
          </p>
        )}
        <label htmlFor="return-note">Note (optional)</label>
        <input id="return-note" value={form.note} maxLength={300} onChange={(e) => onChange({ ...form, note: e.target.value })} />
      </section>
      {told && (plan.problem !== null || askHow) && <p id="return-problem" role="alert" className="rt-flag"><Amounts>{problem}</Amounts></p>}
      <Problem error={error} />
      <ActionBar>
        <BusyButton type="submit" className="rt-primary" busy={busy === true} notReady={problem !== null} data-tour="return-save"><ActionWords amount={buttonAmount(total)}>Record the return</ActionWords></BusyButton>
      </ActionBar>
    </form>
  );
}

const route = getRouteApi('/staff/retail/returns/new/$saleId');

export function ReturnNewPage() {
  const { saleId } = route.useParams();
  const { line } = route.useSearch();
  const { me, branch } = useStaff();
  const queryClient = useQueryClient();
  const phone = useIsPhone();
  const allowed = canUse(me, 'returns');
  const [outcome, setOutcome] = useState<ReturnOutcome | null>(null);
  useFromTheTop(outcome);
  const sale = useQuery({ queryKey: ['retail', 'sale', saleId], queryFn: () => retail.getSale(saleId), enabled: allowed });
  const earlier = useQuery({ queryKey: ['retail', 'sale-returns', saleId], queryFn: () => retail.listSaleReturns(saleId), enabled: allowed });
  useCrumbLabel(sale.data?.sale_no ? `Take goods back from ${sale.data.sale_no}` : undefined);
  const branches = branchesWhere(me, SALE_RETURN);
  const { key, draft, setDraft, discard } = usePersistedDraft<ReturnForm>(`sale-return:${me.user_id ?? ''}:${saleId}`, blankReturn());
  const back = backOf(earlier.data ?? []);
  // A sale made at a store has no till of its own to pay from (ADR-048): with exactly one shop to pay from it is chosen and sent.
  const usualIsStore = (me.branches ?? []).some((b) => b.id === sale.data?.branch_id && b.sells_goods === false);
  const tills = sellingBranches(branches, undefined);
  const form = usualIsStore && draft.refundBranchId === '' && tills.length === 1 ? { ...draft, refundBranchId: tills[0]?.id ?? '' } : draft;
  const again = sentAs<ReturnRequest>(key, draft);
  // success-screen: the return outcome; one that waits for approval says so there and raises no toast
  const send = useMutation({
    mutationFn: (s: Sale) => {
      const body = again ?? buildReturnRequest(s, form, back);
      keepSent(key, draft, body);
      return retail.createSaleReturn(saleId, body, key);
    },
    meta: { success: (r: ReturnOutcome) => (!r?.executed ? null : r.sale_return?.credit_note_no ? `Goods taken back, credit note ${r.sale_return.credit_note_no}` : 'Goods taken back'), what: `The goods taken back${sale.data?.sale_no ? ` from sale ${sale.data.sale_no}` : ''}`, key },
    onSuccess: (r) => {
      discard();
      setOutcome(r);
      void queryClient.invalidateQueries({ queryKey: ['retail'] });
    },
  });
  if (!allowed) return <RetailRefused title="Take goods back" screen="returns" />;
  const s = sale.data;
  // Issue #1407: on a phone the sale's number stands beside the title and the rest about the sale under the form, so the first box comes first.
  const about = s && <p className="hint">Sale {s.sale_no}, {showDate(s.sale_date)}{s.buyer_name ? <>, {canOpenAccount(me) && s.customer_id ? <Link to="/staff/retail/accounts/$customerId" params={{ customerId: s.customer_id }} aria-label={`Open the account of ${s.buyer_name}`}>{s.buyer_name}</Link> : s.buyer_name}</> : ''}, <Amounts>{money(s.total_minor ?? 0)}</Amounts>. Branch {branchLabel((me.branches ?? []).find((b) => b.id === s.branch_id)) || (branch ?? '')}.</p>;
  return (
    <main className="rt">
      <PageTitle title="Take goods back">{phone && s?.sale_no && <span className="hint">{s.sale_no}</span>}</PageTitle>
      <NeedsInternet what="Taking goods back on a sale" />
      {(sale.isPending || earlier.isPending) && <SkeletonList label="Loading the sale" />}
      <Problem error={sale.error ?? earlier.error} />
      {outcome?.executed && outcome.sale_return && (
        <Success>
          Recorded credit note {outcome.sale_return.credit_note_no} for <Amounts>{money(outcome.sale_return.total_minor ?? 0)}</Amounts>.{' '}
          <Link to="/staff/retail/returns/$returnId" params={{ returnId: outcome.sale_return.id ?? '' }}>Open the credit note</Link>
        </Success>
      )}
      {outcome && !outcome.executed && (
        <Success>This return is large enough to need a second administrator. It will be recorded when they approve it in Approvals.</Success>
      )}
      {s && s.status === 'voided' && <p className="empty-state">This sale was voided, which already took everything back.</p>}
      {s && s.status !== 'voided' && !holdsAt(me, SALE_RETURN, s.branch_id) && <p className="empty-state">You cannot take goods back for the branch of this sale.</p>}
      {s && s.status !== 'voided' && holdsAt(me, SALE_RETURN, s.branch_id) && (
        <>
          {!phone && about}
          <SentEarlier formKey={key} />
          <ReturnFormView
            key={key}
            sale={s}
            back={back}
            form={form}
            branches={branches}
            usualIsStore={usualIsStore}
            busy={send.isPending}
            error={send.error}
            again={again}
            onChange={(f) => setDraft(f)}
            onSubmit={() => send.mutate(s)}
            {...(line ? { firstLine: line } : {})}
          />
          <UnsureEntry save={send} formKey={key} onClear={() => { discard(); send.reset(); }} />
          {phone && about}
        </>
      )}
    </main>
  );
}

export const Route = createLazyRoute('/staff/retail/returns/new/$saleId')({ component: ReturnNewPage });

