import { LineTable } from '../../../app/ui/LineTable';
import { HowPaid, MONEY_WAYS, type PaidWay } from '../../../app/ui/HowPaid';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createLazyRoute } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { retail, type Converted, type Product, type Quotation, type RetailDocument } from '../../../api/retail';
import { NoResults, SearchBox, SearchResults } from '../../../app/ui/SearchBox';
import { useLiveSearch } from '../../../app/ui/useLiveSearch';
import { EmptyState } from '../../../components/states';
import { useStaff } from '../context';
import { PdfButton, openDocumentPdf } from './documents-ui';
import { blankConvert, blankQuotation, buildConvertRequest, buildQuotationRequest, convertProblem, quotationProblem, quotedUntil, type ConvertForm, type QuotationDraft } from './documents-state';
import { ClearForm, SentEarlier } from './clear-form';
import { CheckDay } from './cash-ui';
import { newIdempotencyKey, useDayDraft } from './idempotency';
import { showDate } from './maths';
import { DOCUMENTS, DOCUMENT_ISSUE, PRICE_LISTS, PRICE_OVERRIDE, SALE_CREATE, UNITS, capabilityOn, holdsAt } from './permissions';
import { hasNoPrice, pricedLines } from './price-state';
import { askable, defaultPrice, draftTotal, lineFigures, newLine, resolveRequestOf, withUnit, type Pricing } from './sale-state';
import { qtyWords } from './units-state';
import { SaleLineCard } from './sale-line';
import { PricesNotRead } from './sale-price-list';
import { useUnitPrices } from './unit-prices';
import { SEARCH_DELAY_MS, useSettledValue } from '../../../app/ui/useLiveSearch';
import { CustomerPicker, useNewCustomers } from './customer-picker';
import { Gate, Note, Problem, ProductPicker, buttonAmount, money, useBranchName, useBranchView, useIsPhone, useSingleBranch } from './ui';
import { BusyButton } from '../../../app/ui/BusyButton';
import { AddItemBelow } from '../../../app/ui/ItemCombobox';
import { Hint } from '../../../app/ui/Hint';
import { BranchLink, BuyerLink, ItemLink, SaleLink, useBuyerOpens } from './screen-link';
import { AddHere } from './screen-link';
import { Sheet } from '../../../app/ui/Sheet';
import { useBackCloses } from '../../../app/back';
import { RecordHeader, RecordLines, ListFoot, ListPending, chipsFor, keepWithin, useShutWhenGone } from './phone-list';
import { ContactLinks } from './contact-links';
import { ReasonField, reasonGiven, useChangeReasons } from './change-reasons';
import { DateField } from '../../../app/ui/DateField';
import { Amounts } from '../../../components/Amounts';
import { ActionBar, ActionWords } from '../../../app/ui/ActionBar';
import { useBusinessToday } from '../../../app/ui/useBusinessToday';
import { useOnTime } from '../../../app/ui/useOnTime';

// Quotations (documents capability, ADR-033, issue #197): prices offered to a buyer until a date. A quotation reserves no stock and
// posts nothing; it is numbered and its PDF stored like every document, and it can be made into a sale (and its invoice) once,
// while it is valid. It cannot be edited: a change is a new quotation. The server prices the lines as a sale would be priced.

const METHODS: PaidWay<ConvertForm['method']>[] = [...MONEY_WAYS, { value: 'credit', label: 'Credit (pay later)', short: 'Credit' }];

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
      <HowPaid id="convert-method" ways={METHODS} value={form.method} onChange={(method) => onChange({ ...form, method })} />
      {form.method === 'credit' && (
        <>
          <DateField id="convert-due" label={<>Buyer will pay by{hasTerms ? ' (leave empty to use their terms)' : ''}</>} value={form.dueDate} onChange={(dueDate) => onChange({ ...form, dueDate })} />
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
export function QuotationCard({ q: listed, branchName, made, onConverted, bare = false }: {
  q: Quotation;
  branchName?: string;
  /** Issue #1217: what this page made of it, so the card says so after the list no longer holds it (Show: Open). */
  made?: Converted;
  onConverted?: (q: Quotation, r: Converted) => void;
  /** In a sheet headed by its number: no card of its own (issue #1402). */
  bare?: boolean;
}) {
  const Box = bare ? 'div' : 'li';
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
    meta: { success: (r: Converted) => `${r.sale_no ? `Sale ${r.sale_no}` : 'Sale'} made from ${q.number ? `quotation ${q.number}` : 'the quotation'}`, what: `The sale from ${q.number ? `quotation ${q.number}` : 'the quotation'}`, key },
  });
  const cancel = useMutation({
    mutationFn: () => retail.cancelQuotation(q.id ?? '', reason),
    onSuccess: () => {
      setPanel(null);
      refresh();
    },
    meta: { success: `${q.number ? `Quotation ${q.number}` : 'Quotation'} cancelled`, what: `The cancelling of ${q.number ? `quotation ${q.number}` : 'the quotation'}` },
  });
  const open = q.status === 'open' && !q.expired;
  // A store never sells (ADR-048), so a quotation made there cannot be turned into a sale.
  const canSell = holdsAt(me, 'retail.sale.create', q.branch_id) && !(me.branches ?? []).some((b) => b.id === q.branch_id && b.sells_goods === false);
  return (
    <Box className={bare ? 'stack' : 'rt-card'} data-testid={`quotation-${q.id}`}>
      <p>
        <strong>{q.number}</strong> <span className={`badge badge-${state.tone}`}>{state.label}</span>
      </p>
      <p className={opens(q.customer_id) ? 'target-line' : undefined}><BuyerLink customerId={q.customer_id}>{q.buyer_name}</BuyerLink>{q.buyer_contact ? `, ${q.buyer_contact}` : ''}</p>
      <ContactLinks contact={q.buyer_contact} name={q.buyer_name} />
      <p className="hint">
        {showDate(q.quote_date)}, valid until <strong>{showDate(q.valid_until)}</strong>, <strong><Amounts>{money(q.total_minor ?? 0)}</Amounts></strong>{branchName ? <>, <BranchLink branchId={q.branch_id}>{branchName}</BranchLink></> : ''}
        {q.price_list ? `, price list ${q.price_list}` : ''}
      </p>
      <div className="table-wrap" tabIndex={0}>
        <LineTable
          rows={q.lines ?? []}
          keyOf={(l, i) => l.line_no ?? i}
          columns={[
            { head: 'Item', is: 'item', cell: (l) => <ItemLink productId={l.product_id}>{l.description}</ItemLink> },
            { head: 'Qty', is: 'qty', cell: (l) => qtyWords(l.qty ?? '0', l.unit) },
            { head: 'Price', is: 'price', cell: (l) => money(l.unit_price_minor ?? 0) },
            { head: 'Total', is: 'total', cell: (l) => money(l.line_total_minor ?? 0) },
          ]}
        />
      </div>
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
    </Box>
  );
}

/**
 * The form that makes a quotation: buyer, last day, notes and lines. One key per draft, kept with it until saved. Issue #1216:
 * with price lists on and a customer from the list, the lines are priced by the server's {@code /prices/resolve}, the call
 * Record a sale makes and the rules the saved quotation is priced by, so the price shown while drafting is the price saved.
 * Without a customer no list applies, and the item's own price for the chosen unit is the server's price too.
 */
export function QuotationForm({ branchId, onSaved }: { branchId: string; onSaved: (q: Quotation) => void }) {
  const { me } = useStaff();
  const today = useBusinessToday();
  const { key, draft: typed, setDraft, finish, discard, sending, filled, chooseDay, dayNow, askDay } = useDayDraft<'validUntil', QuotationDraft>(`quotation:${me.user_id ?? ''}:${branchId}`, 'validUntil', { ...blankQuotation(branchId, today), validUntil: '' }, undefined, { from: quotedUntil });
  const draft = filled(typed);
  const unitsOn = capabilityOn(me, 'retail', UNITS);
  const reasonsAsked = useChangeReasons();
  const customers = useQuery({ queryKey: ['retail', 'customers'], queryFn: () => retail.listCustomers() });
  // The price check answers whoever may sell or quote at the branch (review of #1225). With neither, no figure is shown that
  // the server would not save: the lines are priced from the customer's list when the quotation is saved.
  const listCustomer = capabilityOn(me, 'retail', PRICE_LISTS) && draft.customerId !== '';
  const canCheck = holdsAt(me, SALE_CREATE, branchId) || holdsAt(me, DOCUMENT_ISSUE, branchId);
  const pricesOn = listCustomer && canCheck;
  const unpriced = listCustomer && !canCheck;
  const asked = pricesOn ? JSON.stringify(resolveRequestOf({ ...draft, lines: askable(draft.lines) })) : 'null';
  const settled = useSettledValue(asked, SEARCH_DELAY_MS);
  const resolution = useQuery({
    queryKey: ['retail', 'prices', settled],
    queryFn: () => retail.resolvePrices(JSON.parse(settled)),
    enabled: settled !== 'null',
    retry: false,
  });
  const checking = asked !== 'null' && (settled !== asked || resolution.isFetching);
  const resolved = pricesOn && asked !== 'null' && !checking ? resolution.data?.lines : undefined;
  const pricing: Pricing | undefined = pricesOn ? { resolved, checking } : undefined;
  const unitPrices = useUnitPrices(draft, pricesOn, unitsOn);
  const shown: QuotationDraft = { ...draft, lines: pricedLines(draft.lines, resolved) };
  const priceState = (i: number) => (!pricesOn || draft.lines[i]?.typed || resolved?.[i] ? undefined : resolution.isError && !checking ? 'failed' as const : 'checking' as const);
  // No total while a price in it is not known (issue #1502): the item's normal price is never shown as the customer's.
  const unknown = shown.lines.some((_, i) => priceState(i) !== undefined || hasNoPrice(resolved?.[i]));
  // The server's own line totals while it has priced the lines, so the total shown is the one it saves to the shilling.
  const total = resolved
    ? shown.lines.reduce((sum, l, i) => sum + (l.typed ? (lineFigures(l)?.totalMinor ?? 0) : (lineFigures(l) === null ? 0 : resolved[i]?.line_total_minor ?? 0)), 0)
    : draftTotal(shown.lines);
  const what = 'The new quotation';
  const save = useOnTime(useMutation({
    mutationFn: () => {
      sending();
      return retail.createQuotation(buildQuotationRequest(shown, pricing), key);
    },
    onSuccess: (q) => {
      finish();
      onSaved(q);
    },
    meta: { success: (saved: { number?: string }) => (saved?.number ? `Quotation ${saved.number} saved` : 'Quotation saved'), what, key },
  }), { blocked: () => problem !== null, dayNow, what });
  const newCustomers = useNewCustomers(key);
  const update = (patch: Partial<QuotationDraft>) => setDraft((d) => ({ ...d, ...patch }));
  const setLine = (i: number, patch: { qty?: string; price?: string; typed?: boolean; reason?: string }) => setDraft((d) => ({ ...d, lines: d.lines.map((l, n) => (n === i ? { ...l, ...patch } : l)) }));
  const add = (p: Product) => setDraft((d) => (d.lines.some((l) => l.product.id === p.id) ? d : { ...d, lines: [...d.lines, newLine(p)] }));
  const problem = quotationProblem(shown, today, pricing, reasonsAsked);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!problem && !save.isPending) save.mutate();
      }}
    >
      <SentEarlier formKey={key} />
      <fieldset data-tour="quotation-buyer">
        <legend>Who is it for?</legend>
        <CustomerPicker id="quote-customer" label="Customer from the list" placeholder="Not on the list: type their name" customers={customers}
          value={draft.customerId}
          // Issue #1216: another customer reprices every line from their list, a price typed for the last one included.
          onChange={(customerId) => setDraft((d) => ({ ...d, customerId, buyerName: '', buyerContact: '', lines: d.lines.map((l) => ({ ...l, price: String(defaultPrice(l.product, l.unitId)), typed: false, reason: undefined })) }))}
          newCustomers={newCustomers} quietWhenEmpty />
        {draft.customerId === '' && (
          <>
            <label htmlFor="quote-name">Buyer name</label>
            <input id="quote-name" value={draft.buyerName} maxLength={200} onChange={(e) => update({ buyerName: e.target.value })} />
            <label htmlFor="quote-contact">Phone (optional)</label>
            <input id="quote-contact" inputMode="tel" value={draft.buyerContact} maxLength={100} onChange={(e) => update({ buyerContact: e.target.value })} />
          </>
        )}
        <DateField id="quote-valid" label="Prices are offered until" min={today} value={draft.validUntil} onChange={chooseDay} />
        {askDay && <CheckDay day={draft.validUntil} words="The prices are offered until" />}
        <label htmlFor="quote-notes">Notes (optional, printed on the quotation)</label>
        <input id="quote-notes" value={draft.notes} maxLength={300} onChange={(e) => update({ notes: e.target.value })} />
      </fieldset>

      <div data-tour="quotation-items">
        <ProductPicker id="quote-search" showPrice showStock={false} onAdd={add} />
      </div>
      <h2>Items</h2>
      {draft.lines.length === 0 && <EmptyState title="No items yet.">Type an item above and tap it in the list.</EmptyState>}
      {pricesOn && resolution.data?.price_list && !checking && (
        <p className="hint" data-testid="price-list-in-force">
          Priced from the list {resolution.data.price_list}{resolution.data.origin === 'customer_group' ? ' (the customer group)' : resolution.data.origin === 'customer' ? ' (the customer)' : ''}.
        </p>
      )}
      {pricesOn && !checking && (resolution.error || unitPrices.failed) && (
        <PricesNotRead error={resolution.error} onAgain={() => { if (resolution.error) void resolution.refetch(); if (unitPrices.failed) unitPrices.again(); }} />
      )}
      {shown.lines.length > 0 && <div className="line-cards">{shown.lines.map((l, i) => (
        <SaleLineCard
          key={`${l.product.id}-${i}`}
          line={l}
          index={i}
          unitsOn={unitsOn}
          price={pricesOn ? { resolved: resolved?.[i], listName: resolution.data?.price_list, canOverride: holdsAt(me, PRICE_OVERRIDE, branchId), state: priceState(i) } : unpriced ? { canOverride: false } : undefined}
          unpriced={unpriced}
          unitPrice={(unitId) => unitPrices.of(i, unitId)}
          onQty={(v) => setLine(i, { qty: v })}
          onPrice={(v) => setLine(i, { price: v, typed: true })}
          onReason={pricesOn ? (v) => setLine(i, { reason: v }) : undefined}
          onReset={pricesOn ? () => setLine(i, { typed: false, reason: '' }) : undefined}
          onUnit={(unitId) => setDraft((d) => ({ ...d, lines: d.lines.map((x, n) => (n === i ? withUnit(x, unitId) : x)) }))}
          onRemove={() => setDraft((d) => ({ ...d, lines: d.lines.filter((_, n) => n !== i) }))}
        />
      ))}</div>}
      {/* Issue #1048: the next item is added right here. */}
      <AddItemBelow picker="quote-search" lines={draft.lines.map((l) => l.product.id ?? '')} focus={(i) => `qty-${i}`} />
      <p className="rt-total" aria-live="polite" data-testid="quote-total"><Amounts>{unpriced ? "Priced from the customer's list when saved" : pricing?.checking ? 'Checking the prices' : unknown ? 'The total is not known yet' : `Total ${money(total)}`}</Amounts></p>
      <Hint full>Stock is not reserved. A price list, if the buyer has one, prices the items as it would on a sale.</Hint>
      {problem && draft.lines.length > 0 && <Note>{problem}</Note>}
      <Problem error={save.error} />
      <ActionBar>
        <BusyButton type="submit" className="rt-primary" busy={save.isPending} notReady={problem !== null} data-tour="quotation-save">
          <ActionWords amount={unpriced || pricing?.checking || unknown ? undefined : buttonAmount(total)}>Save quotation</ActionWords>
        </BusyButton>
      </ActionBar>
      {draft.lines.length > 0 && <ClearForm save={save} formKey={key} onClear={() => { discard(); save.reset(); }}>Clear this quotation</ClearForm>}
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
  const phone = useIsPhone();
  // On a phone a quotation opens in a sheet, and the form takes the list's place (issue #1402).
  const [opened, setOpened] = useState('');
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
    placeholderData: keepWithin(2, all ? 'all' : branchId),
  });
  const listed = (list.data?.pages ?? []).flatMap((p) => p.items ?? []);
  const items = [...listed];
  for (const m of [...madeHere].sort((a, b) => a.at - b.at)) {
    if (!items.some((x) => x.id === m.q.id)) items.splice(Math.min(m.at, items.length), 0, m.q);
  }
  const madeOf = (id: string | undefined) => madeHere.find((m) => m.q.id === id)?.r;
  const fetching = list.isPlaceholderData || (list.isFetching && !list.isFetchingNextPage && list.fetchStatus !== 'idle');
  useBackCloses(phone && making, () => setMaking(false));
  useShutWhenGone(opened, items.some((q) => q.id === opened), list.data !== undefined && !fetching, () => setOpened(''));
  const help = 'A quotation offers prices until a date. It reserves no stock and posts nothing. When the buyer says yes, make it a sale here.';
  const store = atStore && <p className="hint">{single.branchName} is a store, and a store does not sell or quote. Choose a shop to make a quotation.</p>;
  const chooseOne = <p className="hint">Choose one branch at the top to make a quotation.</p>;
  const card = (q: Quotation, bare = false) => (
    <QuotationCard key={q.id} q={q} bare={bare} branchName={all ? nameOf(q.branch_id) : undefined} made={madeOf(q.id)}
      onConverted={(made, r) => setMadeHere((m) => [...m.filter((x) => x.q.id !== made.id), { q: made, r, at: Math.max(0, items.findIndex((x) => x.id === made.id)) }])} />
  );
  const form = single.branchId !== null && (
    <section aria-label="New quotation">
      <h2>New quotation for {single.branchName}</h2>
      <QuotationForm
        key={`${single.branchId}-${formKey}`}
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
  );
  const more = list.hasNextPage && (
    <button type="button" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
      {list.isFetchingNextPage ? 'Loading' : 'Show more'}
    </button>
  );
  if (phone) {
    const heads: [string, string, string] = ['Status', 'Valid until', 'Total'];
    const shown = items.find((q) => q.id === opened);
    return (
      <Gate screen="quotations" title="Quotations">
        {making && !atStore && form ? form : (
          <>
            {store}
            {making && !atStore && chooseOne}
            <RecordHeader
              id="search-quotations" label="Number or buyer" nouns={['quotation', 'quotations']} search={search} fetching={fetching} count={list.data ? items.length : undefined} more={list.hasNextPage}
              chips={chipsFor<Status>([{ value: 'open', label: 'Open' }, { value: 'converted', label: 'Made into a sale' }, { value: 'cancelled', label: 'Cancelled' }], status, 'all', setStatus)}
              where={all ? undefined : single.branchName} heads={heads} tour="quotations-list"
            />
            {list.isPending && list.fetchStatus !== 'idle' && <ListPending paused={list.fetchStatus === 'paused'} />}
            <Problem error={list.error} />
            {list.data && items.length === 0 && (search.term ? <NoResults term={search.term} onClear={search.clear} noun="quotations" /> : <p className="empty-state">{atStore ? 'No quotations here.' : 'No quotations here. Make one with New quotation.'}</p>)}
            <SearchResults fetching={fetching}>
              <RecordLines
                label="Quotations" heads={heads} onOpen={setOpened}
                lines={items.map((q) => ({
                  id: q.id ?? '', name: q.buyer_name || 'No buyer named', note: q.number ?? '', more: all ? nameOf(q.branch_id) : undefined,
                  first: quotationState(madeOf(q.id) ? { status: 'converted', expired: false } : q).label, second: showDate(q.valid_until), amount: q.total_minor ?? 0,
                }))}
              />
            </SearchResults>
            {more}
            <ListFoot><Hint full tour="quotations-help">{help}</Hint></ListFoot>
            {!atStore && <AddHere label="New quotation" onClick={() => setMaking(true)} tour="quotation-new" />}
            <Sheet open={shown !== undefined} onClose={() => setOpened('')} title={shown?.number ?? ''}>{shown && card(shown, true)}</Sheet>
          </>
        )}
      </Gate>
    );
  }
  return (
    <Gate screen="quotations" title="Quotations">
      <Hint tour="quotations-help">{help}</Hint>
      {store}
      {!making && !atStore && <AddHere label="New quotation" onClick={() => setMaking(true)} tour="quotation-new" disabled={single.branchId === null} />}
      {!making && !atStore && single.branchId === null && chooseOne}
      {making && !atStore && form}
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
                {items.map((q) => card(q))}
              </ul>
            )}
          </SearchResults>
        )}
        {more}
      </div>
    </Gate>
  );
}

export const Route = createLazyRoute('/staff/retail/quotations')({ component: QuotationsPage });
