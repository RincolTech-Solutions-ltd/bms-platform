import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createLazyRoute } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { businessToday, retail, type Converted, type Product, type Quotation, type RetailDocument } from '../../../api/retail';
import { NoResults, SearchBox, SearchResults } from '../../../app/ui/SearchBox';
import { useLiveSearch } from '../../../app/ui/useLiveSearch';
import { EmptyState } from '../../../components/states';
import { useStaff } from '../context';
import { PdfButton, openDocumentPdf } from './documents-ui';
import { blankConvert, blankQuotation, buildConvertRequest, buildQuotationRequest, convertProblem, quotationProblem, type ConvertForm, type QuotationDraft } from './documents-state';
import { newIdempotencyKey, usePersistedDraft } from './idempotency';
import { showDate } from './maths';
import { DOCUMENTS, DOCUMENT_ISSUE, UNITS, capabilityOn, holdsAt } from './permissions';
import { draftTotal, newLine, withUnit } from './sale-state';
import { qtyWords } from './units-state';
import { SaleLineCard } from './sale';
import { CustomerPicker } from './customer-picker';
import { Gate, Note, Problem, ProductPicker, money, useBranchName, useBranchView, useSingleBranch } from './ui';
import { BusyButton } from '../../../app/ui/BusyButton';
import { AddItemBelow } from '../../../app/ui/ItemCombobox';
import { Hint } from '../../../app/ui/Hint';
import { BranchLink, BuyerLink, ItemLink, SaleLink, useBuyerOpens } from './screen-link';
import { ContactLinks } from './contact-links';
import { ReasonField, reasonGiven, useChangeReasons } from './change-reasons';

// Quotations (documents capability, ADR-033, issue #197): prices offered to a buyer until a date. A quotation reserves no stock and
// posts nothing; it is numbered and its PDF stored like every document, and it can be made into a sale (and its invoice) once,
// while it is valid. It cannot be edited: a change is a new quotation. The server prices the lines as a sale would be priced.

const METHODS: { value: ConvertForm['method']; label: string }[] = [
  { value: 'cash', label: 'Cash' },
  { value: 'mobile_money', label: 'Mobile money' },
  { value: 'bank', label: 'Bank' },
  { value: 'credit', label: 'Credit (pay later)' },
];

/** The words for where a quotation stands. */
export function quotationState(q: Pick<Quotation, 'status' | 'expired'>): { label: string; tone: 'success' | 'warning' | 'danger' | 'info' } {
  if (q.status === 'converted') return { label: 'Made into a sale', tone: 'success' };
  if (q.status === 'cancelled') return { label: 'Cancelled', tone: 'warning' };
  return q.expired ? { label: 'Expired', tone: 'danger' } : { label: 'Open', tone: 'info' };
}

/** The choices for turning a quotation into a sale: how it is paid, whether to keep the quoted prices, and whether to make the invoice. */
export function ConvertPanel({ form, hasTerms, busy, onChange, onConvert }: { form: ConvertForm; hasTerms: boolean; busy?: boolean; onChange: (form: ConvertForm) => void; onConvert: () => void }) {
  const problem = convertProblem(form, hasTerms);
  return (
    <fieldset data-testid="convert-panel">
      <legend>Make it a sale</legend>
      <label htmlFor="convert-method">How is it paid?</label>
      <select id="convert-method" value={form.method} onChange={(e) => onChange({ ...form, method: e.target.value as ConvertForm['method'] })}>
        {METHODS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
      </select>
      {form.method === 'credit' && (
        <>
          <label htmlFor="convert-due">Buyer will pay by{hasTerms ? ' (leave empty to use their terms)' : ''}</label>
          <input id="convert-due" type="date" value={form.dueDate} onChange={(e) => onChange({ ...form, dueDate: e.target.value })} />
        </>
      )}
      <label className="check">
        <input type="checkbox" checked={form.keepPrices} onChange={(e) => onChange({ ...form, keepPrices: e.target.checked })} /> Keep the quoted prices (otherwise today&apos;s prices apply)
      </label>
      <label className="check">
        <input type="checkbox" checked={form.invoice} onChange={(e) => onChange({ ...form, invoice: e.target.checked })} /> Also make the invoice
      </label>
      {problem && <p role="alert" className="rt-flag">{problem}</p>}
      <BusyButton type="button" className="rt-primary" busy={busy === true} notReady={problem !== null} onClick={onConvert}>
        Make the sale
      </BusyButton>
    </fieldset>
  );
}

/**
 * Issue #1217: where a quotation made into a sale went, kept on its card: the sale's number, opening the sale, and its invoice
 * PDF. The invoice is the one the conversion just made, else the sale's own, read when the card shows.
 */
function MadeIntoSale({ saleId, saleNo, invoice, branchId }: { saleId?: string; saleNo?: string; invoice?: RetailDocument; branchId?: string }) {
  const { me } = useStaff();
  // The sale's documents are read only where documents are on and the person may issue them at the branch, as the panel does.
  const mayRead = capabilityOn(me, 'retail', DOCUMENTS) && holdsAt(me, DOCUMENT_ISSUE, branchId);
  const docs = useQuery({
    queryKey: ['retail', 'sale-documents', saleId],
    queryFn: () => retail.listSaleDocuments(saleId ?? ''),
    enabled: mayRead && invoice === undefined && saleId !== undefined,
  });
  const bill = invoice ?? (docs.data ?? []).find((d) => d.type === 'invoice' && d.status !== 'void');
  return (
    <div className="rt-row" data-testid="made-into-sale">
      <p>Made into sale <SaleLink saleId={saleId}>{saleNo ?? 'the sale'}</SaleLink></p>
      {bill && <button type="button" className="btn-sm" onClick={() => void openDocumentPdf(bill)}>Open invoice {bill.number}</button>}
    </div>
  );
}

/** One quotation: who it is for, until when, what it comes to, its lines, and what can still be done with it. */
export function QuotationCard({ q: listed, branchName, made, onConverted }: {
  q: Quotation;
  branchName?: string;
  /** Issue #1217: what this page made of it, so the card says so after the list no longer holds it (Show: Open). */
  made?: Converted;
  onConverted?: (q: Quotation, r: Converted) => void;
}) {
  const { me } = useStaff();
  const opens = useBuyerOpens();
  const queryClient = useQueryClient();
  const [panel, setPanel] = useState<'convert' | 'cancel' | null>(null);
  const [form, setForm] = useState<ConvertForm>(blankConvert());
  const [key, setKey] = useState(newIdempotencyKey);
  const [reason, setReason] = useState('');
  const reasonsAsked = useChangeReasons();
  const [converted, setConverted] = useState<Converted | null>(made ?? null);
  const done = made ?? converted;
  const q: Quotation = done ? { ...listed, status: 'converted', converted_sale_id: done.sale_id, converted_sale_no: done.sale_no } : listed;
  const state = quotationState(q);
  const customers = useQuery({ queryKey: ['retail', 'customers'], queryFn: () => retail.listCustomers(), enabled: panel === 'convert' && q.customer_id !== undefined });
  const hasTerms = (customers.data ?? []).find((c) => c.id === q.customer_id)?.terms_days !== undefined;
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['retail', 'quotations'] });
    void queryClient.invalidateQueries({ queryKey: ['retail', 'documents'] });
  };
  const convert = useMutation({
    mutationFn: () => retail.convertQuotation(q.id ?? '', buildConvertRequest(form), key),
    onSuccess: (r) => {
      setConverted(r);
      onConverted?.(listed, r);
      setPanel(null);
      setKey(newIdempotencyKey());
      void queryClient.invalidateQueries({ queryKey: ['retail', 'products'] });
      void queryClient.invalidateQueries({ queryKey: ['retail', 'stock'] });
      refresh();
    },
    meta: { success: (r: Converted) => `${r.sale_no ? `Sale ${r.sale_no}` : 'Sale'} made from ${q.number ? `quotation ${q.number}` : 'the quotation'}` },
  });
  const cancel = useMutation({
    mutationFn: () => retail.cancelQuotation(q.id ?? '', reason),
    onSuccess: () => {
      setPanel(null);
      refresh();
    },
    meta: { success: `${q.number ? `Quotation ${q.number}` : 'Quotation'} cancelled` },
  });
  const open = q.status === 'open' && !q.expired;
  // A store never sells (ADR-048), so a quotation made there cannot be turned into a sale.
  const canSell = holdsAt(me, 'retail.sale.create', q.branch_id) && !(me.branches ?? []).some((b) => b.id === q.branch_id && b.sells_goods === false);
  return (
    <li className="rt-card" data-testid={`quotation-${q.id}`}>
      <p>
        <strong>{q.number}</strong> <span className={`badge badge-${state.tone}`}>{state.label}</span>
      </p>
      <p className={opens(q.customer_id) ? 'target-line' : undefined}><BuyerLink customerId={q.customer_id}>{q.buyer_name}</BuyerLink>{q.buyer_contact ? `, ${q.buyer_contact}` : ''}</p>
      <ContactLinks contact={q.buyer_contact} name={q.buyer_name} />
      <p className="hint">
        {showDate(q.quote_date)}, valid until <strong>{showDate(q.valid_until)}</strong>, <strong>{money(q.total_minor ?? 0)}</strong>{branchName ? <>, <BranchLink branchId={q.branch_id}>{branchName}</BranchLink></> : ''}
        {q.price_list ? `, price list ${q.price_list}` : ''}
      </p>
      <ul style={{ listStyle: 'none', padding: 0 }}>
        {(q.lines ?? []).map((l) => (
          <li key={l.line_no} className="hint">{qtyWords(l.qty ?? '0', l.unit)} <ItemLink productId={l.product_id}>{l.description}</ItemLink> at {money(l.unit_price_minor ?? 0)} = {money(l.line_total_minor ?? 0)}</li>
        ))}
      </ul>
      {q.notes && <p className="hint">{q.notes}</p>}
      {q.status === 'converted' && <MadeIntoSale saleId={q.converted_sale_id} saleNo={q.converted_sale_no} invoice={done?.invoice} branchId={q.branch_id} />}
      {q.status === 'cancelled' && q.cancel_reason && <p className="hint">Cancelled because: {q.cancel_reason}</p>}
      <div className="rt-row">
        <PdfButton doc={{ id: q.document_id, pdf_document_id: q.pdf_document_id, number: q.number }} />
        {open && canSell && <button type="button" className="btn-sm" onClick={() => setPanel(panel === 'convert' ? null : 'convert')}>Make it a sale</button>}
        {open && <button type="button" className="btn-sm" onClick={() => setPanel(panel === 'cancel' ? null : 'cancel')}>Cancel</button>}
      </div>
      {q.expired && <Hint full>The last day has passed, so it cannot be made into a sale. Make a new quotation.</Hint>}
      {panel === 'convert' && <ConvertPanel form={form} hasTerms={hasTerms} busy={convert.isPending} onChange={setForm} onConvert={() => convert.mutate()} />}
      {panel === 'cancel' && (
        <fieldset>
          <legend>Cancel this quotation</legend>
          <ReasonField id={`cancel-${q.id}`} label="Why? (it stays on record)" value={reason} onChange={setReason} asked={reasonsAsked} />
          <BusyButton type="button" busy={cancel.isPending} disabled={!reasonGiven(reasonsAsked, reason.trim() !== '')} onClick={() => cancel.mutate()}>
            Cancel the quotation
          </BusyButton>
        </fieldset>
      )}
      <Problem error={convert.error ?? cancel.error} />
      {done?.note && <p className="hint" data-testid="convert-note">{done.note}</p>}
    </li>
  );
}

/** The form that makes a quotation: buyer, last day, notes and lines. One key per draft, kept with it until saved. */
export function QuotationForm({ branchId, onSaved }: { branchId: string; onSaved: (q: Quotation) => void }) {
  const { me } = useStaff();
  const today = businessToday();
  const { key, draft, setDraft, finish, discard } = usePersistedDraft<QuotationDraft>(`quotation:${me.user_id ?? ''}:${branchId}`, blankQuotation(branchId, today));
  const unitsOn = capabilityOn(me, 'retail', UNITS);
  const customers = useQuery({ queryKey: ['retail', 'customers'], queryFn: () => retail.listCustomers() });
  const save = useMutation({
    mutationFn: () => retail.createQuotation(buildQuotationRequest(draft), key),
    onSuccess: (q) => {
      finish();
      onSaved(q);
    },
    meta: { success: (saved: { number?: string }) => (saved?.number ? `Quotation ${saved.number} saved` : 'Quotation saved') },
  });
  const update = (patch: Partial<QuotationDraft>) => setDraft((d) => ({ ...d, ...patch }));
  const setLine = (i: number, patch: { qty?: string; price?: string }) => setDraft((d) => ({ ...d, lines: d.lines.map((l, n) => (n === i ? { ...l, ...patch } : l)) }));
  const add = (p: Product) => setDraft((d) => (d.lines.some((l) => l.product.id === p.id) ? d : { ...d, lines: [...d.lines, newLine(p)] }));
  const problem = quotationProblem(draft, today);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!problem && !save.isPending) save.mutate();
      }}
    >
      <fieldset data-tour="quotation-buyer">
        <legend>Who is it for?</legend>
        <CustomerPicker id="quote-customer" label="Customer from the list" placeholder="Not on the list: type their name" customers={customers}
          value={draft.customerId} onChange={(customerId) => update({ customerId, buyerName: '', buyerContact: '' })} quietWhenEmpty />
        {draft.customerId === '' && (
          <>
            <label htmlFor="quote-name">Buyer name</label>
            <input id="quote-name" value={draft.buyerName} maxLength={200} onChange={(e) => update({ buyerName: e.target.value })} />
            <label htmlFor="quote-contact">Phone (optional)</label>
            <input id="quote-contact" inputMode="tel" value={draft.buyerContact} maxLength={100} onChange={(e) => update({ buyerContact: e.target.value })} />
          </>
        )}
        <label htmlFor="quote-valid">Prices are offered until</label>
        <input id="quote-valid" type="date" min={today} value={draft.validUntil} onChange={(e) => update({ validUntil: e.target.value })} />
        <label htmlFor="quote-notes">Notes (optional, printed on the quotation)</label>
        <input id="quote-notes" value={draft.notes} maxLength={300} onChange={(e) => update({ notes: e.target.value })} />
      </fieldset>

      <div data-tour="quotation-items">
        <ProductPicker id="quote-search" showPrice showStock={false} onAdd={add} />
      </div>
      <h2>Items</h2>
      {draft.lines.length === 0 && <EmptyState title="No items yet.">Type an item above and tap it in the list.</EmptyState>}
      {draft.lines.map((l, i) => (
        <SaleLineCard
          key={`${l.product.id}-${i}`}
          line={l}
          index={i}
          unitsOn={unitsOn}
          onQty={(v) => setLine(i, { qty: v })}
          onPrice={(v) => setLine(i, { price: v })}
          onUnit={(unitId) => setDraft((d) => ({ ...d, lines: d.lines.map((x, n) => (n === i ? withUnit(x, unitId) : x)) }))}
          onRemove={() => setDraft((d) => ({ ...d, lines: d.lines.filter((_, n) => n !== i) }))}
        />
      ))}
      {/* Issue #1048: the next item is added right here. */}
      <AddItemBelow picker="quote-search" lines={draft.lines.map((l) => l.product.id ?? '')} focus={(i) => `qty-${i}`} />
      <p className="rt-total" aria-live="polite">Total {money(draftTotal(draft.lines))}</p>
      <Hint full>Stock is not reserved. A price list, if the buyer has one, prices the items as it would on a sale.</Hint>
      {problem && draft.lines.length > 0 && <Note>{problem}</Note>}
      <Problem error={save.error} />
      <BusyButton type="submit" className="rt-primary" busy={save.isPending} notReady={problem !== null} data-tour="quotation-save">
        Save quotation
      </BusyButton>

      {draft.lines.length > 0 && !save.isPending && <button type="button" onClick={() => { discard(); save.reset(); }}>Clear this quotation</button>}
    </form>
  );
}

type Status = 'all' | 'open' | 'converted' | 'cancelled';

export function QuotationsPage() {
  const { all, branchId } = useBranchView();
  const nameOf = useBranchName();
  const single = useSingleBranch();
  const { me } = useStaff();
  const atStore = (me.branches ?? []).some((b) => b.id === single.branchId && b.sells_goods === false);
  const queryClient = useQueryClient();
  const search = useLiveSearch();
  const [status, setStatus] = useState<Status>('open');
  // Issue #1217: the quotations made into a sale here, kept in the list where they were (Show: Open no longer holds them).
  const [madeHere, setMadeHere] = useState<{ q: Quotation; r: Converted; at: number }[]>([]);
  useEffect(() => setMadeHere([]), [status, search.term, branchId, all]);
  const [making, setMaking] = useState(false);
  const [formKey, setFormKey] = useState(0);
  const list = useInfiniteQuery({
    queryKey: ['retail', 'quotations', all ? 'all' : branchId, status, search.term],
    queryFn: ({ pageParam, signal }) => retail.listQuotations({ branchId: all ? undefined : (branchId ?? undefined), status: status === 'all' ? undefined : status, query: search.term, cursor: pageParam, signal }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor,
    enabled: all || branchId !== null,
    placeholderData: keepPreviousData,
  });
  const listed = (list.data?.pages ?? []).flatMap((p) => p.items ?? []);
  const items = [...listed];
  for (const m of [...madeHere].sort((a, b) => a.at - b.at)) {
    if (!items.some((x) => x.id === m.q.id)) items.splice(Math.min(m.at, items.length), 0, m.q);
  }
  const madeOf = (id: string | undefined) => madeHere.find((m) => m.q.id === id)?.r;
  const fetching = list.isPlaceholderData || (list.isFetching && !list.isFetchingNextPage && list.fetchStatus !== 'idle');
  return (
    <Gate screen="quotations" title="Quotations" wide>
      <Hint tour="quotations-help">A quotation offers prices until a date. It reserves no stock and posts nothing. When the buyer says yes, make it a sale here.</Hint>
      {atStore && <p className="hint">{single.branchName} is a store, and a store does not sell or quote. Choose a shop to make a quotation.</p>}
      {!making && !atStore && (
        <button type="button" className="rt-primary" disabled={single.branchId === null} data-tour="quotation-new" onClick={() => setMaking(true)}>
          New quotation
        </button>
      )}
      {!making && !atStore && single.branchId === null && <p className="hint">Choose one branch at the top of the page to make a quotation.</p>}
      {making && !atStore && single.branchId !== null && (
        <section aria-label="New quotation">
          <h2>New quotation for {single.branchName}</h2>
          <QuotationForm
            key={formKey}
            branchId={single.branchId}
            onSaved={() => {
              setMaking(false);
              setFormKey((k) => k + 1);
              void queryClient.invalidateQueries({ queryKey: ['retail', 'quotations'] });
              void queryClient.invalidateQueries({ queryKey: ['retail', 'documents'] });
            }}
          />
          <button type="button" onClick={() => setMaking(false)}>Close the form</button>
        </section>
      )}
      <div data-tour="quotations-list">
        <SearchBox id="search-quotations" label="Number or buyer" search={search} fetching={fetching} count={list.data ? items.length : undefined} more={list.hasNextPage} />
        <label htmlFor="quotation-status">Show</label>
        <select id="quotation-status" value={status} onChange={(e) => setStatus(e.target.value as Status)}>
          <option value="open">Open</option>
          <option value="converted">Made into a sale</option>
          <option value="cancelled">Cancelled</option>
          <option value="all">All</option>
        </select>
        {list.isPending && list.fetchStatus !== 'idle' && <p className="loading">Loading</p>}
        <Problem error={list.error} />
        {list.data && (
          <SearchResults fetching={fetching}>
            {items.length === 0 ? (
              search.term ? <NoResults term={search.term} onClear={search.clear} noun="quotations" /> : <p className="empty-state">No quotations here. Make one with New quotation.</p>
            ) : (
              <ul style={{ listStyle: 'none', padding: 0 }}>
                {items.map((q) => (
                  <QuotationCard key={q.id} q={q} branchName={all ? nameOf(q.branch_id) : undefined} made={madeOf(q.id)}
                    onConverted={(made, r) => setMadeHere((m) => [...m.filter((x) => x.q.id !== made.id), { q: made, r, at: Math.max(0, items.findIndex((x) => x.id === made.id)) }])} />
                ))}
              </ul>
            )}
          </SearchResults>
        )}
        {list.hasNextPage && (
          <button type="button" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
            {list.isFetchingNextPage ? 'Loading' : 'Show more'}
          </button>
        )}
      </div>
    </Gate>
  );
}

export const Route = createLazyRoute('/staff/retail/quotations')({ component: QuotationsPage });
