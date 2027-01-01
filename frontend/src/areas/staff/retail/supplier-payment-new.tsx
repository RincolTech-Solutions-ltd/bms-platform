import { HowPaid } from '../../../app/ui/HowPaid';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, createLazyRoute, useSearch } from '@tanstack/react-router';
import { retail, type SupplierOpenItem } from '../../../api/retail';
import { useOnTime } from '../../../app/ui/useOnTime';
import { Loading } from '../../../components/states';
import { useStaff } from '../context';
import { ClearForm, SentEarlier } from './clear-form';
import { usePersistedDraft } from './idempotency';
import { useRecordAddress } from './record-address';
import { PAYABLE_MANAGE, branchesWhere } from './permissions';
import {
  KIND_WORDS, PAYMENT_METHODS, allocatedMinor, blankPayment, buildPaymentRequest, itemAmountProblem, itemKey, lateWords, owedOn, paidOnOf, paymentAmount, paymentProblem, remainingMinor,
  type PaymentForm,
} from './payables-state';
import { BranchField, Star, SupplierField, useSuppliers, type SupplierOption } from './purchasing-ui';
import { showDate } from './transfers';
import { Gate, Problem, Money, money, useIsPhone, buttonAmount } from './ui';
import { useLeftBox } from './cash-ui';
import { ActionBar, ActionWords } from '../../../app/ui/ActionBar';
import { DateField } from '../../../app/ui/DateField';
import { BusyButton } from '../../../app/ui/BusyButton';
import { MoneyAmountInput } from '../../../app/ui/MoneyInput';
import { FieldsNeededNote } from '../../../app/ui/Field';
import { WORDS } from '../../../app/glossary';
import { Amounts } from '../../../components/Amounts';
import { useBusinessToday } from '../../../app/ui/useBusinessToday';
import { useNavigateHere } from '../../../app/ui/still-here';
import { NO_BOX, useLateWords, useTypedBox } from '../../../app/ui/late-words';
import { bothForms } from '../../../app/ui/save-press';

// The supplier payment form (ADR-033, issue #198; no capability needed since issue #557): choose the supplier and the branch that
// pays, how it is paid, the amount and the day it was paid (today or before; it pays only what was owed on that day). By default the payment clears the oldest first (an invoice or a credit restock, by its due date). Choosing
// instead lets the person give an amount to each one, and the amounts must add up to the payment. Nothing is kept on account: the
// whole payment clears something the supplier is owed.

function OwedList({ items }: { items: SupplierOpenItem[] }) {
  return (
    <ul style={{ listStyle: 'none', padding: 0 }} data-testid="owed-list">
      {items.map((i) => (
        <li key={itemKey(i)} className="rt-card">
          <strong>{KIND_WORDS[i.kind ?? 'bill']} {i.number}</strong>{i.supplier_ref ? ` (invoice ${i.supplier_ref})` : ''}
          <br />
          Due {showDate(i.due_date)}, {lateWords(i.days_past_due).toLowerCase()}. Owed <strong><Money minor={i.open_minor ?? 0} /></strong>
        </li>
      ))}
    </ul>
  );
}

/** What the payment gives to one thing owed, when the person chooses. */
function PayItem({ item: i, text, onChange }: { item: SupplierOpenItem; text: string; onChange: (v: string) => void }) {
  const typed = useTypedBox();
  const problem = itemAmountProblem(i, text);
  const said = useLateWords(typed, problem, /^amt-/);
  return (
    <div className="rt-card" {...typed.on}>
      <label htmlFor={`amt-${itemKey(i)}`}>
        Pay on {KIND_WORDS[i.kind ?? 'bill']} {i.number}{i.supplier_ref ? ` (invoice ${i.supplier_ref})` : ''}, due {showDate(i.due_date)}, {lateWords(i.days_past_due).toLowerCase()}, owed <Money minor={i.open_minor ?? 0} />
      </label>
      <MoneyAmountInput id={`amt-${itemKey(i)}`} value={text} onChange={onChange} aria-invalid={said !== null} data-needed={problem !== null || undefined} />
      {said && <p role="alert" className="rt-flag num"><Amounts>{said}</Amounts></p>}
    </div>
  );
}

/** The whole form, controlled by the page so a draft survives a reload. `items` is what the supplier is owed, oldest due first. */
export function PaymentFormView({ form, suppliers, branches, items, owed, loadingItems, busy, error, onChange, onSubmit }: {
  form: PaymentForm;
  suppliers: SupplierOption[];
  branches: { id?: string; name?: string; code?: string }[];
  items?: SupplierOpenItem[];
  owed?: number;
  loadingItems?: boolean;
  busy?: boolean;
  error?: unknown;
  onChange: (form: PaymentForm) => void;
  onSubmit: () => void;
}) {
  const problem = paymentProblem(form, items, owed);
  const left = remainingMinor(form);
  const phone = useIsPhone();
  const today = useBusinessToday();
  const leftBox = useLeftBox(form.amount.trim() !== '');
  const typed = useTypedBox();
  // No amount, or more than the supplier is owed: the first press of Save goes to it.
  const paid = paymentAmount(form);
  // The supplier, the branch and the date are chosen, not typed: with a right amount typed the words would be the same (issue #1795).
  const chosen = problem !== null && problem === paymentProblem({ ...form, amount: '1', allocation: 'oldest_first' }, items, undefined);
  const said = useLateWords(typed, leftBox.left && (form.amount.trim() !== '' || form.supplierId !== '') ? problem : null, chosen ? NO_BOX : /^(pay-amount$|amt-)/);
  const bad = form.amount.trim() !== '' && (paid === null || (form.allocation === 'oldest_first' && owed !== undefined && paid > owed));
  // Issue #1407: on a phone the amount comes right after the supplier, so it is on the first screen.
  const amount = (
    <>
      <label htmlFor="pay-amount">Amount paid<Star /></label>
      <MoneyAmountInput id="pay-amount" aria-required value={form.amount} onChange={(v) => onChange({ ...form, amount: v })} {...leftBox.box} aria-invalid={leftBox.left && bad} data-needed={bad || undefined} />
    </>
  );
  return (
    <form className="stack form-flow" {...typed.on} {...bothForms(typed.on, leftBox.form)} onSubmit={(e) => { e.preventDefault(); if (!problem && !busy) onSubmit(); }} data-tour="payment-form">
      <FieldsNeededNote />
      <div className="stack" data-tour="payment-supplier">
        <SupplierField id="pay-supplier" required value={form.supplierId} suppliers={suppliers} disabled={busy === true} onChange={(supplierId) => onChange({ ...form, supplierId, amounts: {} })} />
        {form.supplierId !== '' && loadingItems && <Loading />}
        {form.supplierId !== '' && items && (
          <section aria-label="What is owed">
            {items.length === 0 ? <p className="empty-state">This supplier is owed nothing.</p> : <p data-testid="owed-total">This supplier is owed <strong><Money minor={owed ?? 0} /></strong>.</p>}
            {form.allocation === 'oldest_first' && items.length > 0 && <OwedList items={items} />}
          </section>
        )}
      </div>
      <div className="stack" data-tour="payment-amount">
        {phone && amount}
        <BranchField id="pay-branch" required label="Paid from the till or bank of" value={form.branchId} branches={branches} onChange={(branchId) => onChange({ ...form, branchId })} />
        <HowPaid id="pay-method" required ways={PAYMENT_METHODS} value={form.method} onChange={(method) => onChange({ ...form, method })} />
        {!phone && amount}
        <DateField id="pay-date" label={<>Date paid<Star /></>} required max={today} value={paidOnOf(form)}
          onChange={(day) => onChange({ ...form, paidOn: day === today ? '' : day, amounts: {} })} />
        <p className="hint">Today or an earlier day; it pays what was owed that day.</p>
      </div>
      <label htmlFor="pay-ref">Reference, such as a bank or mobile money number (optional)</label>
      <input id="pay-ref" value={form.reference} maxLength={60} onChange={(e) => onChange({ ...form, reference: e.target.value })} />
      <label htmlFor="pay-note">Note (optional)</label>
      <input id="pay-note" value={form.note} maxLength={300} onChange={(e) => onChange({ ...form, note: e.target.value })} />
      <fieldset data-tour="payment-allocation">
        <legend>What does this payment pay?</legend>
        <label>
          <input type="radio" name="pay-allocation" checked={form.allocation === 'oldest_first'} onChange={() => onChange({ ...form, allocation: 'oldest_first' })} />
          <span>The oldest first <span className="hint">(recommended)</span></span>
        </label>
        <label>
          <input type="radio" name="pay-allocation" checked={form.allocation === 'manual'} onChange={() => onChange({ ...form, allocation: 'manual' })} />
          <span>Let me choose</span>
        </label>
      </fieldset>
      {form.allocation === 'manual' && (
        <section aria-label="Choose what it pays" data-testid="pay-manual" className="stack">
          {!items && <p className="hint">Choose a supplier to see what is owed.</p>}
          {items?.map((i) => <PayItem key={itemKey(i)} item={i} text={form.amounts[itemKey(i)] ?? ''} onChange={(v) => onChange({ ...form, amounts: { ...form.amounts, [itemKey(i)]: v } })} />)}
          <p className="num" data-testid="pay-remaining" aria-live="polite">
            Given out <Money minor={allocatedMinor(form.amounts)} /> of <Money minor={paymentAmount(form) ?? 0} />. <Amounts>{left === 0 ? 'Nothing is left to give out.' : left > 0 ? `${money(left)} is left to give out.` : `${money(-left)} too much is given out.`}</Amounts>
          </p>
        </section>
      )}
      {said && <p role="alert" className="rt-flag num"><Amounts>{said}</Amounts></p>}
      <Problem error={error} />
      <ActionBar>
        <BusyButton type="submit" className="rt-primary" busy={busy === true} notReady={problem !== null} data-tour="payment-save"><ActionWords amount={buttonAmount(paymentAmount(form))}>Save payment</ActionWords></BusyButton>
      </ActionBar>
    </form>
  );
}

export function SupplierPaymentNewPage() {
  const { me, branch } = useStaff();
  const queryClient = useQueryClient();
  const navigate = useNavigateHere();
  const params = useSearch({ strict: false }) as { supplier?: string };
  const branches = branchesWhere(me, PAYABLE_MANAGE).filter((b) => b.id);
  const defaultBranch = branches.find((b) => b.id === branch)?.id ?? (branches.length === 1 ? (branches[0]?.id ?? '') : '');
  // "Pay this supplier" from the payables report or an invoice arrives with the supplier chosen. Each has a draft of its own (issue #1565).
  const wanted = typeof params.supplier === 'string' ? params.supplier : '';
  const draftOf = (supplier: string) => `supplier-payment:${me.user_id ?? ''}${supplier && `:${supplier}`}`;
  const { key, draft, setDraft, finish, discard, sending, handTo } = usePersistedDraft<PaymentForm>(draftOf(wanted), blankPayment(wanted, defaultBranch));
  // Another supplier chosen in the form is that supplier's page: what is typed goes there with its key, and the address names it.
  const goTo = useRecordAddress('/staff/retail/supplier-payments/new', 'supplier', 'pay-supplier');
  const change = (f: PaymentForm) => {
    if (f.supplierId === draft.supplierId || !goTo) return setDraft(() => f);
    handTo(draftOf(f.supplierId), f);
    goTo(f.supplierId);
  };
  const suppliers = useSuppliers(draft.supplierId);
  const open = useQuery({ queryKey: ['retail', 'supplier-open-items', draft.supplierId], queryFn: () => retail.supplierOpenItems(draft.supplierId), enabled: draft.supplierId !== '' });
  // An untouched day is today, also past midnight, so what is owed is read again for it.
  useBusinessToday();
  // A payment dated earlier pays only what was bought on or before that day (issue #557).
  const items = draft.supplierId !== '' && open.data?.items ? owedOn(open.data.items, paidOnOf(draft)) : undefined;
  const owed = items?.reduce((sum, i) => sum + (i.open_minor ?? 0), 0);
  const what = `The payment to ${suppliers.find((s) => s.id === draft.supplierId)?.name ?? 'the supplier'}`;
  const save = useOnTime(useMutation({
    mutationFn: () => {
      sending();
      return retail.createSupplierPayment(buildPaymentRequest(draft, items ?? []), key);
    },
    onSuccess: (payment) => {
      finish();
      void queryClient.invalidateQueries({ queryKey: ['retail'] });
      void navigate({ to: '/staff/retail/supplier-payments/$paymentId', params: { paymentId: payment.id ?? '' } });
    },
    meta: { success: (payment: { payment_no?: string; amount_minor?: number }) => `${payment?.payment_no ? `Supplier payment ${payment.payment_no}` : 'Supplier payment'}${payment?.amount_minor !== undefined ? ` of ${money(payment.amount_minor)}` : ''} recorded`, what, key },
  }), { what });
  // Issue #1407: on a phone the supplier comes first and the ways to other pages stand after the form.
  const phone = useIsPhone();
  const links = (
    <p className="cluster">
      <Link className="btn btn-sm" to="/staff/retail/supplier-payables">{WORDS.whatIOweSuppliers}</Link>
      <Link className="btn btn-sm" to="/staff/retail/supplier-payments">Supplier payments</Link>
      {draft.supplierId !== '' && <Link className="btn btn-sm" to="/staff/retail/suppliers/$supplierId/statement" params={{ supplierId: draft.supplierId }}>Statement</Link>}
    </p>
  );
  return (
    <Gate screen="supplierPayments" title={WORDS.payASupplier}>
      <SentEarlier formKey={key} />
      {!phone && links}
      <PaymentFormView
        form={draft}
        suppliers={suppliers}
        branches={branches}
        items={items}
        owed={owed}
        loadingItems={open.isFetching && !open.data}
        busy={save.isPending}
        error={save.error ?? open.error}
        onChange={change}
        onSubmit={() => save.mutate()}
      />
      {draft.amount !== '' && <ClearForm className="btn-ghost" save={save} formKey={key} onClear={() => { discard(); save.reset(); }} />}
      {phone && links}
    </Gate>
  );
}

export const Route = createLazyRoute('/staff/retail/supplier-payments/new')({ component: SupplierPaymentNewPage });
