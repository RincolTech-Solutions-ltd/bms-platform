import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createLazyRoute, useSearch } from '@tanstack/react-router';
import { SearchBox, SearchResults } from '../../../app/ui/SearchBox';
import { useLiveSearch } from '../../../app/ui/useLiveSearch';
import { RETAIL_CURRENCY, retail, type SupplierBill } from '../../../api/retail';
import { useOnTime } from '../../../app/ui/useOnTime';
import { Loading } from '../../../components/states';
import { useStaff } from '../context';
import { MIN_REASON } from './account-state';
import {
  CREDIT_KINDS, blankCredit, buildCreditRequest, canCredit, creditLineProblem, creditLinesFrom, creditProblem, creditTotal, leftMinor, leftQtyMilli, lineCredit, lineUsed, usedLines,
  type CreditForm, type CreditLineForm,
} from './credits-state';
import { mayForget } from '../../../offline/keep-entry';
import { ClearForm, SentEarlier } from './clear-form';
import { CheckDay } from './cash-ui';
import { useDayDraft } from './idempotency';
import { useRecordAddress } from './record-address';
import { qtyString } from './maths';
import { qtyWords } from './units-state';
import { showDate } from './transfers';
import { Gate, Problem, buttonAmount, money } from './ui';
import { BusyButton } from '../../../app/ui/BusyButton';
import { MoneyAmountInput } from '../../../app/ui/MoneyInput';
import { Hint } from '../../../app/ui/Hint';
import { ReasonField, useChangeReasons } from './change-reasons';
import { DateField } from '../../../app/ui/DateField';
import { Amounts } from '../../../components/Amounts';
import { parseMinor } from '../../../components/money';
import { ActionBar, ActionWords } from '../../../app/ui/ActionBar';
import { useNavigateHere } from '../../../app/ui/still-here';
import { useLateWords, useTypedBox } from '../../../app/ui/late-words';

// The supplier credit note form (the purchasing capability, issue #199). Choose the supplier invoice the credit note is against, say
// whether goods are sent back or a price is adjusted, and type, line by line, how many are sent back (or how much is taken off), then
// the supplier's credit note number, the date, the reason and the total as printed. The page shows the limits as the server will
// apply them: what the invoice billed, what earlier credit notes took, and what the invoice still has to pay. The server decides.

/** Find a supplier invoice that can take a credit note. */
export function InvoicePicker({ onPick }: { onPick: (bill: SupplierBill) => void }) {
  const search = useLiveSearch();
  const term = search.term;
  const found = useQuery({ queryKey: ['retail', 'supplier-bills', 'credit-pick', term], queryFn: ({ signal }) => retail.listSupplierBills({ query: term, openOnly: true, signal }) });
  const rows = (found.data?.items ?? []).filter(canCredit);
  return (
    <div className="stack" data-tour="credit-invoice">
      <SearchBox id="credit-bill-search" label="Find the supplier invoice" hint="Type our invoice number, the supplier's invoice number or the supplier." search={search} fetching={found.isFetching} count={found.data ? rows.length : undefined} />
      {found.isPending && <Loading />}
      <Problem error={found.error} />
      <SearchResults fetching={found.isFetching}>
        <ul style={{ listStyle: 'none', padding: 0 }}>
          {rows.map((b) => (
            <li key={b.id} className="rt-card" data-testid={`pick-${b.bill_no}`}>
              <p>
                <strong>{b.bill_no}</strong> (invoice {b.supplier_ref}) from {b.supplier_name}, {showDate(b.bill_date)}, still owed <strong><Amounts>{money(b.open_minor ?? 0)}</Amounts></strong>
              </p>
              <button type="button" className="btn-sm" onClick={() => onPick(b)} aria-label={`Credit invoice ${b.bill_no}`}>Credit this invoice</button>
            </li>
          ))}
        </ul>
      </SearchResults>
      {found.data && rows.length === 0 && <p className="empty-state">{term ? 'No invoice that can take a credit note matches.' : 'No supplier invoice can take a credit note: each is paid in full or already voided.'}</p>}
    </div>
  );
}

function CreditLineCard({ line, kind, index, onChange }: { line: CreditLineForm; kind: CreditForm['kind']; index: number; onChange: (l: CreditLineForm) => void }) {
  const used = lineUsed(line, kind);
  const wrong = used ? creditLineProblem(line, kind) : null;
  // With the credit the invoice charged, what is still wrong is the quantity.
  const noQty = wrong !== null && kind === 'goods' && creditLineProblem({ ...line, unitCredit: String(line.unitPriceMinor) }, kind) !== null;
  const typed = useTypedBox();
  const problem = useLateWords(typed, wrong, kind === 'price' ? /^ca-/ : noQty ? /^cq-/ : /^cu-/);
  return (
    <li className="rt-card" data-testid={`credit-line-${index}`} {...typed.on}>
      <p>
        <strong>{line.description}</strong> from {line.receiptNo}
        <span className="hint">
          {' '}The invoice billed {qtyWords(line.billedQty, line.unit)} at <Amounts>{money(line.unitPriceMinor)}</Amounts> each, <Amounts>{money(line.lineTotalMinor)}</Amounts> in all.
          <Amounts>{line.creditedMilli > 0 || line.creditedMinor > 0 ? ` Earlier credit notes took ${qtyWords(qtyString(line.creditedMilli), line.unit)} and ${money(line.creditedMinor)}.` : ''}</Amounts>
          <Amounts>{kind === 'goods' ? ` Up to ${qtyWords(qtyString(leftQtyMilli(line)), line.unit)} can still be sent back.` : ` Up to ${money(leftMinor(line))} can still be taken off.`}</Amounts>
        </span>
      </p>
      {kind === 'goods' ? (
        <div className="rt-row">
          <div>
            <label htmlFor={`cq-${index}`}>Quantity of {line.description} sent back</label>
            <input id={`cq-${index}`} inputMode="decimal" value={line.qty} placeholder="0" onChange={(e) => onChange({ ...line, qty: e.target.value })} aria-invalid={problem !== null && noQty} data-needed={noQty || undefined} />
          </div>
          <div>
            <label htmlFor={`cu-${index}`}>Credit for one {line.unit} of {line.description}</label>
            <MoneyAmountInput id={`cu-${index}`} value={line.unitCredit} onChange={(v) => onChange({ ...line, unitCredit: v })} aria-invalid={problem !== null && !noQty} data-needed={(wrong !== null && !noQty) || undefined} />
          </div>
        </div>
      ) : (
        <>
          <label htmlFor={`ca-${index}`}>Amount to take off {line.description}</label>
          <MoneyAmountInput id={`ca-${index}`} value={line.amount} placeholder="0" onChange={(v) => onChange({ ...line, amount: v })} aria-invalid={problem !== null} data-needed={wrong !== null || undefined} />
        </>
      )}
      {problem && <p role="alert" className="rt-flag"><Amounts>{problem}</Amounts></p>}
      {used && wrong === null && <p data-testid={`credit-line-total-${index}`}>Credit <strong><Amounts>{money(lineCredit(line, kind))}</Amounts></strong></p>}
    </li>
  );
}

/** The whole form, controlled by the page so a draft survives a reload. `bill` is the chosen invoice once it has loaded. */
export function CreditFormView({ form, askDay = false, bill, loadingLines, busy, error, onChange, onSubmit, onOtherInvoice }: {
  form: CreditForm;
  bill?: SupplierBill;
  loadingLines?: boolean;
  busy?: boolean;
  error?: unknown;
  /** The form asks to look at its day (`useDayDraft`). */
  askDay?: boolean;
  onChange: (form: CreditForm) => void;
  onSubmit: () => void;
  /** None while this form can only be sent again or cleared. */
  onOtherInvoice?: () => void;
}) {
  const reasonsAsked = useChangeReasons();
  const problem = creditProblem(form, bill?.open_minor, reasonsAsked);
  const used = usedLines(form);
  const typed = useTypedBox();
  const about = form.supplierRef.trim() === '' ? /^credit-ref$/ : reasonsAsked && form.reason.trim().length < MIN_REASON ? /^credit-reason$/ : /^(credit-total$|c[qua]-)/;
  const said = useLateWords(typed, form.billId !== '' && used.length > 0 ? problem : null, about);
  const setLine = (i: number, line: CreditLineForm) => onChange({ ...form, lines: form.lines.map((l, n) => (n === i ? line : l)) });
  return (
    <form className="stack" {...typed.on} onSubmit={(e) => { e.preventDefault(); if (!problem && !busy) onSubmit(); }} data-tour="credit-form">
      {bill && (
        <section className="rt-card" aria-label="The invoice" data-testid="credit-invoice">
          <p>
            Credit note against <strong>{bill.bill_no}</strong> (invoice {bill.supplier_ref}) from {bill.supplier_name}. The invoice is for <Amounts>{money(bill.total_minor ?? 0)}</Amounts> and still has <strong><Amounts>{money(bill.open_minor ?? 0)}</Amounts></strong> to pay.
          </p>
          {onOtherInvoice && <button type="button" className="btn-ghost" /* busy-exempt: sends nothing, only waits for the save */ disabled={busy === true} onClick={onOtherInvoice}>Choose another invoice</button>}
        </section>
      )}
      <fieldset data-tour="credit-kind">
        <legend>What the credit note is for</legend>
        {CREDIT_KINDS.map((k) => (
          <p key={k.value}>
            <label>
              <input type="radio" name="credit-kind" checked={form.kind === k.value} onChange={() => onChange({ ...form, kind: k.value })} />
              <span><strong>{k.label}.</strong> {k.sentence}</span>
            </label>
          </p>
        ))}
      </fieldset>
      <h2>The lines</h2>
      {loadingLines && <Loading />}
      {!loadingLines && form.lines.length === 0 && <p className="empty-state">This invoice has no lines to credit.</p>}
      <ul style={{ listStyle: 'none', padding: 0 }} data-tour="credit-lines">
        {form.lines.map((l, i) => <CreditLineCard key={l.billLineId} line={l} kind={form.kind} index={i} onChange={(x) => setLine(i, x)} />)}
      </ul>
      {used.length > 0 && <p className="hint" data-testid="credit-lines-total">The lines come to <Amounts>{money(creditTotal(form))}</Amounts>.</p>}
      <label htmlFor="credit-ref">Supplier&apos;s credit note number</label>
      <input id="credit-ref" value={form.supplierRef} maxLength={60} onChange={(e) => onChange({ ...form, supplierRef: e.target.value })} />
      <DateField id="credit-date" label="Date of the credit note" value={form.creditDate} onChange={(creditDate) => onChange({ ...form, creditDate })} />
      {askDay && <CheckDay day={form.creditDate} />}
      <ReasonField id="credit-reason" label={`Why is it given? (at least ${MIN_REASON} characters)`} value={form.reason} onChange={(reason) => onChange({ ...form, reason })} asked={reasonsAsked} />
      <label htmlFor="credit-total">Credit total, as printed</label>
      <MoneyAmountInput id="credit-total" value={form.total} onChange={(v) => onChange({ ...form, total: v })} />
      <label htmlFor="credit-note">Note (optional)</label>
      <input id="credit-note" value={form.note} maxLength={300} onChange={(e) => onChange({ ...form, note: e.target.value })} />
      {said && <p role="alert" className="rt-flag" data-testid="credit-problem"><Amounts>{said}</Amounts></p>}
      <Problem error={error} />
      <ActionBar>
        <BusyButton type="submit" className="rt-primary" busy={busy === true} notReady={problem !== null} data-tour="credit-save"><ActionWords amount={buttonAmount(parseMinor(form.total, RETAIL_CURRENCY))}>Save credit note</ActionWords></BusyButton>
      </ActionBar>
    </form>
  );
}

export function SupplierCreditNewPage() {
  const { me } = useStaff();
  const queryClient = useQueryClient();
  const navigate = useNavigateHere();
  const params = useSearch({ strict: false }) as { bill?: string };
  // "Credit note" from an invoice arrives with the invoice chosen. Each has a draft of its own (issue #1563).
  const wanted = typeof params.bill === 'string' ? params.bill : '';
  const draftOf = (invoice: string) => `supplier-credit:${me.user_id ?? ''}${invoice && `:${invoice}`}`;
  const { key, draft, setDraft, finish, discard, sending, handTo, filled, keep, dayNow, askDay } = useDayDraft<'creditDate', CreditForm>(draftOf(wanted), 'creditDate', { ...blankCredit(''), billId: wanted });
  // An invoice picked here is that invoice's page: the draft goes there with its key, and the address names it.
  const goTo = useRecordAddress('/staff/retail/supplier-credits/new', 'bill');
  const pick = (id: string) => {
    const next = { ...draft, billId: id, lines: [], total: '' };
    if (!goTo) return setDraft(() => next);
    handTo(draftOf(id), next);
    goTo(id);
  };
  const billId = draft.billId;
  const bill = useQuery({ queryKey: ['retail', 'supplier-bill', billId], queryFn: () => retail.getSupplierBill(billId), enabled: billId !== '' });
  // What earlier credit notes that stand have taken from each line, so the limits shown are the real ones.
  const earlier = useQuery({
    queryKey: ['retail', 'supplier-credits', 'of-bill', billId],
    queryFn: async () => {
      const page = await retail.listSupplierCredits({ billId, status: 'posted' });
      return Promise.all((page.items ?? []).map((c) => retail.getSupplierCredit(c.id ?? '')));
    },
    enabled: billId !== '',
  });
  // Until the person types, the lines are the invoice's own; the first change keeps the whole form.
  const form = filled(draft.lines.length === 0 && bill.data && earlier.data && billId !== '' ? { ...draft, lines: creditLinesFrom(bill.data, earlier.data) } : draft);
  const what = `The credit note${bill.data?.bill_no ? ` against invoice ${bill.data.bill_no}` : ''}`;
  const save = useOnTime(useMutation({
    mutationFn: () => {
      sending();
      return retail.createSupplierCredit(buildCreditRequest(form), key);
    },
    onSuccess: (made) => {
      finish();
      void queryClient.invalidateQueries({ queryKey: ['retail'] });
      void navigate({ to: '/staff/retail/supplier-credits/$creditId', params: { creditId: made.id ?? '' } });
    },
    meta: { success: (made: { credit_no?: string }) => (made?.credit_no ? `Supplier credit note ${made.credit_no} saved` : 'Supplier credit note saved'), what, key },
  }), { dayNow, what });
  // Back to the search for an invoice, with nothing typed.
  const startOver = () => {
    discard();
    save.reset();
    if (wanted) goTo?.('');
  };
  // What was sent may be saved: it stays on this invoice's page with its key, and the search opens a form of its own (issue #1571).
  const settled = mayForget(save.error, key);
  const leave = wanted && goTo ? () => goTo('') : undefined;
  return (
    <Gate screen="supplierCredits" title="New supplier credit note">
      <SentEarlier formKey={key} />
      <Hint>Record a credit note the supplier gave you. Use the number, the date and the total printed on it.</Hint>
      {billId === '' ? (
        <InvoicePicker onPick={(b) => pick(b.id ?? '')} />
      ) : (
        <>
          <Problem error={bill.error ?? earlier.error} />
          <CreditFormView
            form={form}
            askDay={askDay}
            bill={bill.data}
            loadingLines={(bill.isFetching || earlier.isFetching) && form.lines.length === 0}
            busy={save.isPending}
            error={save.error}
            onChange={keep}
            onSubmit={() => save.mutate()}
            onOtherInvoice={save.isPending || settled ? startOver : leave}
          />
        </>
      )}
      {billId !== '' && <ClearForm className="btn-ghost" save={save} formKey={key} onClear={startOver} />}
    </Gate>
  );
}

export const Route = createLazyRoute('/staff/retail/supplier-credits/new')({ component: SupplierCreditNewPage });
