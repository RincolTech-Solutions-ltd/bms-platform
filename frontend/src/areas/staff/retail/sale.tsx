import { LineTable } from '../../../app/ui/LineTable';
import { HowPaid, MONEY_WAYS, type PaidWay } from '../../../app/ui/HowPaid';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createLazyRoute, useNavigate, useSearch } from '@tanstack/react-router';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { BusyButton } from '../../../app/ui/BusyButton';
import { SEARCH_DELAY_MS, useSettledValue } from '../../../app/ui/useLiveSearch';
import { FoldedRow, FoldedRows } from '../../../app/ui/FoldedRow';
import { ListRow } from '../../../app/ui/ListRow';
import { AddItemBelow } from '../../../app/ui/ItemCombobox';
import { LIST_PRICE_KEYS, RetailError, retail, type Customer, type Product, type Sale, type SalePayment, type SaleRequest } from '../../../api/retail';
import { droppedConnection } from '../../../api/client';
import { clashOf, retailMessage } from '../../../api/retail-errors';
import { getAccessToken, refreshFailedOffline } from '../../../auth/session';
import { mayKeepOnPhone, offlineProblem, offlineSale, sentOnline } from '../../../offline/catalogue';
import { NoAnswer, SALE_ANSWER_MS, answerWithin } from '../../../offline/connectivity';
import { useCatalogue, useKeptRecords, useOffline, useOnline, useOutbox } from '../../../offline/offline-context';
import { listPrice, listRefOf, listsToOffer, realListId, resolvedHere, takesAnyList } from '../../../offline/price-lists';
import { useBusinessToday } from '../../../app/ui/useBusinessToday';
import { keptWords } from '../../../offline/entries';
import { keyMayBeRecorded } from '../../../api/sent-keys';
import { businessNow } from '../../../api/server-time';
import { NamesDiscarded, NotSaved, buyerNote, type Buyer, heldFor, keepSale, mayForget, saleKeptAs, useRecordAdd, useKeptShown } from '../../../offline/keep-entry';
import { OfflineNote, OfflineProductPicker, ProvisionalReceipt } from '../../../offline/offline-sale';
import { formMayHold, newItemRef, type OutboxItem } from '../../../offline/outbox';
import { SaleFirst, useHeldInOutbox, useSentEarlier } from './clear-form';
import { newIdempotencyKey } from './idempotency';
import { useStaff } from '../context';
import { usePersistedDraft } from './idempotency';
import { bigDrop, parseQty, qtyString, showQty } from './maths';
import { askable, buildSaleRequest, defaultPrice, draftProblem, draftTotal, lineFigures, newLine, oldestRead, resolveRequestOf, withUnit, type Accounts, type Draft, type DraftLine, type Pricing } from './sale-state';
import { answeredPrice, hasNoPrice, pricedLines, receiptNote } from './price-state';
import { ReasonField, useChangeReasons } from './change-reasons';
import { chosenPack, enteredPriceMinor, enteredQty, sellingPacks } from './units-state';
import { EmptyState } from '../../../components/states';
import { BranchRequired, Gate, NoStockHere, Note, ProductPicker, Problem, money, type NotFound, useBranchRoles, useProfitAccess, useStockingBranch, buttonAmount } from './ui';
import { branchLabel } from '../../../auth/branch';
import type { BranchRole } from '../../../api/retail';
import { BRANCH_ROLES, CREDIT_OVERRIDE, CUSTOMER_ACCOUNTS, PRICE_BELOW_COST, PRICE_LISTS, SALE_CREATE, PRICE_OVERRIDE, UNITS, branchesWhere, canUse, capabilityOn, holdsAt, needsOf, sellingBranches } from './permissions';
import { PRICE_FLOOR_MESSAGE, PRICE_FLOOR_UNKNOWN_MESSAGE, floorCheckLine, useFloorChecks } from './price-floor-state';
import { exceededBy, isConfirmRefusal, isLimitRefusal, limitWords, termsWords } from './account-state';
import { SaleDocuments } from './documents-ui';
import { ShareReceipt, useShareReady } from './receipt-share';
import { ChangePanel, ReceiptChange } from './sale-change';
import { changeDue, readReceived, receivedFor, receivedProblem, takesCash } from './sale-change-state';
import { LinesTitle } from './entry-lines';
import { ScanBar } from './scan';
import { PACK_UNUSABLE, plusOne, scanInto, touchedLine } from './barcode-state';
import { ScreenToast, addedMessage, useSayDone, useToast } from './toast';
import { AddMissingItem, NewItemHere, type AddedItem } from './new-item-here';
import { ActionBar, ActionWords, Answers } from '../../../app/ui/ActionBar';
import { showDate } from './maths';
import { Hint } from '../../../app/ui/Hint';
import { WORDS } from '../../../app/glossary';
import { useUnsavedWork } from '../../../app/unsaved-work';
import { entryWarnings, type EntryWarning } from './entry-checks-state';
import { useEntryChecks, useEntryNorms } from './entry-checks';
import { FirstItemsCard, useNoItemsYet } from './first-items';
import { EmptyChoice, showsEmptyChoice } from '../../../app/ui/EmptyChoice';
import { BuyerLink, ScreenLink, useBuyerOpens } from './screen-link';
import { CustomerFound, CustomerPicker, useNewCustomers } from './customer-picker';
import { isSure, type Press } from './unanswered-customers';
import { PickViewSwitch, PictureGrid, usePickView, type PickView } from './sale-pictures';
import { CashCustomerName } from './cash-customer';
import { SaleLineCard } from './sale-line';
import { PriceListChoice, PricesNotRead, listRefused } from './sale-price-list';
import { SalePrices, type SalePricedFor } from './sale-search-prices';
import { useUnitPrices } from './unit-prices';
import { dropWords } from './stocktake';
import { useBranchHold } from '../branch-picker';
import { SELL_COUNT_NOTE, savingCount, unfinishedKey } from './unfinished-counts';
import { icons } from '../../../components/icons';
import { LocationAskAfterSale, useWhereNow } from './entry-location';
import { RECEIPT_KEPT, RECEIPT_KEPT_NOTE, ReceiptPhotoChoice, receiptRowValue, sendReceiptPhotoAfter } from './receipt-photo';
import { DateField } from '../../../app/ui/DateField';
import { Amounts } from '../../../components/Amounts';
import { Reach } from '../../../offline/not-the-internet';
import { useFromTheTop } from '../../../app/ui/kept-place';

// Record a sale (FR-RET-04, FR-RET-05). One idempotency key per draft, kept with the draft in this
// tab until the sale is saved or the draft is cleared: a double tap, a retry after a lost answer or a
// reload posts once (#77). After saving, the receipt summary replaces the form.

const METHODS: PaidWay<SalePayment>[] = [
  ...MONEY_WAYS,
  { value: 'credit', label: 'Credit (pay later)', short: 'Credit' },
];

/** What someone who may not add items reads under a search that found nothing (issue #615). */
export const ASK_OWNER_ITEM = 'Ask the owner to add it.';
/** Issue #1746: a count is sent to the server at once, so a new item kept on the phone goes without it. */
export const COUNT_NOT_KEPT = `The quantity was not kept. Once the item is sent, add it on ${WORDS.countStock}.`;
/** The same on the open form, where nothing is saved yet: two short lines. */
export const COUNT_NOT_KEPT_YET = ['The quantity will not be kept if you save now.', `Add it on ${WORDS.countStock} once the item is sent.`];
/** Issue #1055: a credit sale is never kept on the phone, so one of a new item not sent yet waits for the item. */
export const UNSENT_CREDIT = 'This sale has a new item added on this phone. Sell it on credit once the items are refreshed, in a few minutes; for now choose cash, mobile money or bank.';

export function Receipt({ sale, received }: { sale: Sale; /** Cash the customer gave, for the change line; display only. */ received?: number }) {
  const canProfit = useProfitAccess();
  const opens = useBuyerOpens();
  return (
    <section aria-label="Sale receipt">
      <h2>Sale saved</h2>
      <p>
        Paid by {METHODS.find((m) => m.value === sale.payment_method)?.label ?? sale.payment_method} on {showDate(sale.sale_date)}
      </p>
      {/* On a line of its own, so the name that opens the account (issue #936) is a whole target and never wraps a sentence. */}
      {sale.buyer_name && <p className={opens(sale.customer_id) ? 'target-line' : undefined}>Buyer: <BuyerLink customerId={sale.customer_id}>{sale.buyer_name}</BuyerLink></p>}
      <div className="table-wrap" tabIndex={0}>
        <LineTable
          rows={sale.lines ?? []}
          keyOf={(l, i) => l.id ?? i}
          columns={[
            { head: 'Item', is: 'item', cell: (l) => <>{l.description}{l.price && <small className="hint" data-testid="price-note"><br /><Amounts>{receiptNote(l, money)}</Amounts></small>}</> },
            { head: 'Qty', is: 'qty', cell: enteredQty },
            { head: 'Selling price', is: 'price', cell: (l) => money(enteredPriceMinor(l)) },
            { head: 'Total', is: 'total', cell: (l) => money(l.line_total_minor ?? 0) },
          ]}
        />
      </div>
      <p className="rt-total">Total <Amounts>{money(sale.total_minor ?? 0)}</Amounts></p>
      <ReceiptChange sale={sale} received={received} />
      {(sale.balance_minor ?? 0) > 0 && (
        <p>
          Still to pay: <strong><Amounts>{money(sale.balance_minor ?? 0)}</Amounts></strong>
          {sale.due_date ? ` by ${showDate(sale.due_date)}` : ''}
        </p>
      )}
      {canProfit && sale.profit_minor !== undefined && <p>Profit on this sale: <Amounts>{money(sale.profit_minor)}</Amounts></p>}
    </section>
  );
}

/** A short buzz on a phone that has one when an item goes on the sale (#508); nothing elsewhere. */
export function tapFeedback() {
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') navigator.vibrate(10);
}

/** The sale's one primary action (#508): the kit's ActionBar, its button carrying the live total. */
export function SaleBar({ children }: { children: ReactNode }) {
  return (
    <ActionBar testId="sale-bar">
      {children}
    </ActionBar>
  );
}

/**
 * A credit sale refused for the customer's credit limit: by how much, and the override for whoever holds it. Issue #1215: one
 * column (the message, then the reason with its label, then the hint), never the alert's icon row, so a 412px phone reads it.
 */
export function CreditLimitRefusal({ overBy, customer, confirm, reasonNeeded, canOverride, reason, onReason, reasonsAsked, busy, onSellAnyway }: {
  overBy: number;
  customer?: string;
  /** The owner asks no reason (ADR-148): one more tap sells anyway. */
  confirm: boolean;
  reasonNeeded: boolean;
  canOverride: boolean;
  reason: string;
  onReason: (reason: string) => void;
  reasonsAsked: boolean;
  busy: boolean;
  onSellAnyway: () => void;
}) {
  return (
    <div role="alert" className="alert alert-danger alert-stack" data-testid="limit-refusal">
      {confirm ? (
        <>
          <p>This sale is over {customer ? `${customer}'s` : "the customer's"} limit by <Amounts>{money(overBy)}</Amounts>. Sell anyway?</p>
          <p><BusyButton type="button" className="btn-danger" busy={busy} onClick={onSellAnyway}>Sell anyway</BusyButton></p>
        </>
      ) : (
        <p>
          This sale takes {customer ?? 'the customer'} <Amounts>{money(overBy)}</Amounts> above their credit limit{reasonNeeded ? ', and a reason is needed' : ''}.
        </p>
      )}
      {confirm ? null : canOverride ? (
        <>
          <ReasonField id="credit-reason" label="Why is this sale allowed? (at least 5 characters)" value={reason} onChange={onReason} asked={reasonsAsked} />
          <Hint full>Save the sale again to sell above the limit. The reason is kept with the sale.</Hint>
        </>
      ) : (
        <p>Ask someone who may allow it, take a payment first, or sell for less.</p>
      )}
    </div>
  );
}

/** The sale form's draft: once sent with a client sale id, the request and when it was sent (ADR-067 decision 5). */
/** `pricesAt` (issue #769): the oldest time the sale's items and prices were read from the server, for a copy kept on the phone. */
/** `lines` (issue #1502): the lines as they were priced when it was sent, so the amount shown stays the amount of that request. */
type SaleDraft = Draft & { sent?: { body: SaleRequest; at: string; pricesAt?: string; lines?: Draft['lines'] } };

export function SaleForm({ branchId, branchName = '', pickView = 'search', onSaved, onQueued, startItem, onStarted, onFirst }: {
  branchId: string;
  /** Search or Pictures, chosen beside the screen's title (issue #1502). */
  pickView?: PickView;
  branchName?: string;
  /** Issue #632, Sell it: the item Quick add just made, put on the sale once the form opens. */
  startItem?: string;
  /** Told once the start item is on the sale, or could not be put on it. */
  onStarted?: () => void;
  onSaved?: (sale: Sale, received?: number) => void;
  /** ADR-067: the sale was kept on this phone to send later. */
  /** The sale is kept on the phone; `note`: what stayed behind, its photo (issue #1739) or a changed buyer (issue #1793). */
  onQueued?: (item: OutboxItem, note: string | null) => void;
  /** Told while the form shows only what became of an earlier sale, so the page hides what does nothing then. */
  onFirst?: (shown: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const { me } = useStaff();
  // ADR-067: with no network a cash, mobile money or bank sale is kept on this phone; online the form is as before.
  const offline = useOffline();
  const online = useOnline();
  const offlineMode = offline !== null && !online;
  const outbox = useOutbox();
  const where = useWhereNow();
  const { key, draft, setDraft, finish, discard } = usePersistedDraft<SaleDraft>(`sale:${me.user_id ?? ''}:${branchId}`, {
    branchId, method: 'cash', customerId: '', newBuyerName: '', newBuyerContact: '', dueDate: '', lines: [],
  });
  const [addingBuyer, setAddingBuyer] = useState(draft.newBuyerName !== '');
  // Issue #1746: a search that found nothing, and whether Add it here is open or still says something.
  const [missing, setMissing] = useState<NotFound | null>(null);
  const [newItemHeld, setNewItemHeld] = useState(false);
  // On a phone the search covers the page, so the offer stands in it too: a tap closes the search and opens the form with what was typed.
  const [startNew, setStartNew] = useState<{ name: string } | null>(null);
  const offerInSearch = (typed: string, close: () => void) => (
    <AddMissingItem ask={ASK_OWNER_ITEM} keepsOffline onAdd={() => { setStartNew({ name: typed }); close(); }} />
  );
  // Issue #1055 (ADR-153): offline, a buyer typed here may be kept as a new customer on this phone, under a temporary id the
  // sale route resolves, and is listed with the customers saved on this phone until it is sent.
  const phoneCustomers = offline?.catalogue?.customers ?? [];
  const keptCustomers = useKeptRecords('customer', phoneCustomers);
  const offlineCustomers = keptCustomers.length === 0 ? phoneCustomers : [...phoneCustomers, ...keptCustomers.map((r) => ({ id: r.id, name: r.name }))];
  const addCustomer = useRecordAdd('customer');
  const newCustomers = useNewCustomers(key);
  // What an answer finds here when it comes (issue #1756): the draft as it stands, or null once this form has gone.
  const draftNow = useRef<SaleDraft | null>(draft);
  useEffect(() => {
    draftNow.current = draft;
    return () => { draftNow.current = null; };
  }, [draft]);
  const [keptBuyer, setKeptBuyer] = useState('');
  // Review of #1058: one customer per tap however fast the taps (a second tap waits for the first), and a failure said plainly.
  const keepingBuyer = useRef(false);
  const keepBuyer = async () => {
    const name = draft.newBuyerName.trim();
    if (name === '' || keepingBuyer.current) return;
    keepingBuyer.current = true;
    try {
      // Issue #1756: under the id it was sent with online, if it was, so the server makes one customer of both.
      const press = newCustomers.press(name, draft.newBuyerContact.trim(), true);
      const a = await addCustomer({ body: { name }, shown: { name }, ref: press.ref }, (ref) => retail.createCustomer({ name, client_ref: ref }));
      const stands = newCustomers.stands(press);
      newCustomers.settled(press.ref);
      setKeptBuyer(a.kept ? keptWords(a.kept) : `Customer ${name} added`);
      if (stands) setDraft((d) => ({ ...d, customerId: a.row.id ?? '', newBuyerName: '' }));
    } catch {
      setKeptBuyer(`${name} could not be added as a customer. Check the name and tap again.`);
    } finally {
      keepingBuyer.current = false;
    }
  };
  // What the customer handed over (cash only): kept in this form's state, never in the draft, so it goes with the form (#346).
  const [received, setReceived] = useState('');
  // Clearing a sale whose answer was lost is asked first: it may already be recorded (ADR-067 decision 5).
  const [confirmClear, setConfirmClear] = useState(false);

  // Issue #1055, review of #1056: a line of a new item added on this phone that the server does not have yet. Online, such a
  // sale is kept on the phone and goes after the item, never sent before it; a credit sale, which is never kept, waits.
  // A sent one counts too until the next refresh brings the real item (review of #1056): its line still names the
  // temporary id, which only the sale route resolves, and its stock and floor on this phone are not the server's.
  const unsent = new Set(outbox.items.filter((i) => i.state !== 'discarded').map(newItemRef).filter((r): r is string => r !== undefined));
  // A customer added on this phone and not sent yet counts the same (issue #1055, ADR-153).
  // So does the list Wholesale made on this phone with the first wholesale price (issue #1613).
  const usesUnsent = !offlineMode && (draft.lines.some((l) => unsent.has(l.product.id ?? '')) || unsent.has(draft.customerId)
    || outbox.items.some((i) => i.state !== 'discarded' && i.state !== 'sent' && draft.priceListId !== undefined && listRefOf(i) === draft.priceListId));
  // The sale is kept on this phone, not sent: it is priced as it is kept, from the prices on the phone, and the server is not asked for
  // prices, which it could not give for a temporary id (review of #1503). What is shown is always what is kept.
  const keptHere = offlineMode || usesUnsent;
  const listsOn = capabilityOn(me, 'retail', PRICE_LISTS) && !offlineMode;
  const pricesOn = listsOn && !keptHere;
  const customers = useQuery({ queryKey: ['retail', 'customers'], queryFn: () => retail.listCustomers(), enabled: !offlineMode && (draft.method === 'credit' || listsOn) });
  // Issue #1808 (ADR-254): the owner takes any list, whoever else sells here one opened to staff; the checks are the server's, per branch.
  const anyList = takesAnyList(me, branchId);
  const sellsHere = holdsAt(me, SALE_CREATE, branchId);
  const canChooseList = pricesOn && (anyList || sellsHere);
  // Issue #1613 (ADR-243): kept on the phone, the sale takes the prices of the list from the copy on the phone, the one saved a moment ago
  // too. A list the phone does not hold leaves the sale at the normal prices, as before.
  const today = useBusinessToday();
  const copy = useCatalogue();
  const listsHere = keptHere && capabilityOn(me, 'retail', PRICE_LISTS) && (anyList || sellsHere) ? listsToOffer(anyList ? copy?.priceLists : copy?.priceLists?.filter((l) => l.staff), today) : [];
  // A sale already sent keeps the prices it was sent with.
  const listHere = draft.sent ? undefined : listsHere.find((l) => l.id === draft.priceListId);
  const hereOf = (l: DraftLine, unitId: string | undefined) => (listHere ? resolvedHere(listHere, l.product, chosenPack(l.product, unitId)?.unit_id, parseQty(l.qty) ?? 1000, defaultPrice(l.product, unitId), today) : undefined);
  // The list made on this phone is the server's own once it is sent.
  const realList = realListId(draft.priceListId, outbox.items, copy?.priceLists);
  useEffect(() => {
    if (realList !== draft.priceListId && draft.sent === undefined) setDraft((d) => ({ ...d, priceListId: realList }));
  }, [realList, draft.priceListId, draft.sent, setDraft]);
  // Price lists on: the server prices every line (the customer's list, the group's, the quantity break) and the form shows it.
  const asked = pricesOn ? JSON.stringify(resolveRequestOf({ ...draft, lines: askable(draft.lines) })) : 'null';
  const settled = useSettledValue(asked, SEARCH_DELAY_MS);
  const resolution = useQuery({
    queryKey: ['retail', 'prices', settled],
    queryFn: () => retail.resolvePrices(JSON.parse(settled)),
    enabled: settled !== 'null',
    retry: false,
  });
  const checking = asked !== 'null' && (settled !== asked || resolution.isFetching);
  const refusedList = !checking && draft.priceListId !== undefined && listRefused(resolution.error);
  // Issue #1808: a seller who chose a list cannot be told from its answer which list the customer has, so that is asked beside it, for one line.
  const askedFor = !anyList && draft.priceListId !== undefined && draft.customerId ? draft.lines[0] : undefined;
  const ownAsked = pricesOn && askedFor ? JSON.stringify(resolveRequestOf({ ...draft, priceListId: undefined, lines: [{ ...askedFor, qty: '1', unitId: undefined }] })) : null;
  const ownList = useQuery({ queryKey: ['retail', 'prices', ownAsked], queryFn: () => retail.resolvePrices(JSON.parse(ownAsked ?? 'null')), enabled: ownAsked !== null, retry: false });
  const inForce = pricesOn && !checking && resolution.data?.price_list ? resolution.data : null;
  const pricedFrom = inForce && (
    <p className="hint" data-tour="sale-price-list" data-testid="price-list-in-force">
      Priced from the list {inForce.price_list}{inForce.origin === 'customer_group' ? ' (the customer group)' : inForce.origin === 'customer' ? ' (the customer)' : ''}.
    </p>
  );
  const resolved = listHere ? draft.lines.map((l) => hereOf(l, l.unitId) ?? {}) : pricesOn && asked !== 'null' && !checking ? resolution.data?.lines : undefined;
  const pricing: Pricing | undefined = pricesOn ? { resolved, checking } : undefined;
  // A request already sent is all that can go again, so its own prices are shown, whatever is answered since.
  const sentLines = draft.sent?.lines;
  const shown: Draft = { ...draft, lines: sentLines ?? pricedLines(draft.lines, resolved) };
  // The price the sale takes is not known while the server is asked, or when it did not answer: then no figure is shown for it (#1502).
  // It is known with no customer and no list (the item's own price), and for a price the seller typed.
  const priceState = (i: number) => (!pricesOn || sentLines || (!draft.customerId && !draft.priceListId) || draft.lines[i]?.typed || resolved?.[i] ? undefined : resolution.isError && !checking ? 'failed' as const : 'checking' as const);
  const listName = listHere?.name ?? resolution.data?.price_list;
  const serverPrices = useUnitPrices(draft, pricesOn, capabilityOn(me, 'retail', UNITS));
  const unitPrices = listHere ? { ...serverPrices, of: (i: number, unitId: string) => { const l = draft.lines[i]; return l ? answeredPrice(hereOf(l, unitId)) : 'checking' as const; } } : serverPrices;
  // Issue #1610: the search and the pictures show the price the sale will take, not the item's own, once a list may be in use.
  const unsentIds = [...unsent].join(' ');
  // Kept on the phone at a list it holds, the price is the list's in the copy, the one the kept sale takes (issue #1613).
  const searchPrices = useMemo<SalePricedFor | null>(() => (listHere ? {
    asked: {}, unsent: new Set(),
    here: (p) => (p.sell_minor === undefined && !listPrice(listHere, p, undefined, 1000, today) ? undefined : resolvedHere(listHere, p, undefined, 1000, defaultPrice(p, undefined), today)),
  } : pricesOn && (draft.customerId || draft.priceListId) ? {
    asked: { branch_id: branchId, ...(draft.customerId ? { customer_id: draft.customerId } : {}), ...(draft.priceListId ? { price_list_id: draft.priceListId } : {}) },
    unsent: new Set(unsentIds.split(' ')),
  } : null), [listHere, today, pricesOn, branchId, draft.customerId, draft.priceListId, unsentIds]);
  // Issue #1022: the live floor check, debounced, one question per line at the price the sale would actually charge
  // (after price lists). Disabled offline: spec step 3, no message, the existing offline clash is unchanged.
  const floorChecks = useFloorChecks(
    branchId,
    shown.lines.map((l, i) => {
      const f = lineFigures(l);
      const pack = chosenPack(l.product, l.unitId);
      // Issue #1064: a list's band set applies only to a line priced from that list, so each line sends its own list,
      // and none when it fell back to the item's own selling price (the decision of 12 Dec 2026 on #1067).
      // Issue #1073: the buyer too, so a seller without retail.pricelist.use is checked against the buyer's own list as the sale is.
      return floorCheckLine(l.product.id, pack?.unit_id, f ? qtyString(f.qtyMilli) : null, priceState(i) ? null : f?.priceMinor ?? null, pricesOn ? resolved?.[i]?.price_list_id : undefined, { customer_id: draft.customerId || undefined });
    }),
    !offlineMode,
    // Issue #1073: while a re-price is in flight the lines have no list yet; asking then would check the wrong band set.
    pricesOn && checking,
  );
  const mayBelowCost = holdsAt(me, PRICE_BELOW_COST, branchId);
  const floorBadCount = floorChecks.ok.filter((ok) => ok === false).length;
  // Issue #1022: a below_cost holder must confirm once more for an askable line the check could not clear, not only
  // one it clearly failed: a rate-limited or unreachable answer (null, settled) is never a reason to go ahead silently.
  const floorUnresolvedCount = floorChecks.ok.filter((ok, i) => floorChecks.askable[i] && ok !== true).length;
  // Customer accounts on: a credit sale names a buyer from the list; the buyer's terms date it when no date is typed.
  const accountsOn = capabilityOn(me, 'retail', CUSTOMER_ACCOUNTS);
  const buyerRow = (customers.data ?? []).find((c) => c.id === draft.customerId);
  // Issue #1502: a customer on the sale is always said, by name or, while it is not known here, in words; the row never says None then.
  const buyerName = buyerRow?.name ?? offlineCustomers.find((c) => c.id === draft.customerId)?.name
    // Added on this phone and not sent yet: named as it was typed.
    ?? outbox.items.find((i) => draft.customerId !== '' && newItemRef(i) === draft.customerId)?.entry?.body.name?.toString() ?? 'Chosen, name not loaded';
  // The copy on the phone applies the list chosen here, not the customer's own (issue #1613), so a sale to such a customer says it is at the
  // normal prices. A customer the phone cannot look up may have a list too.
  const buyerHere = phoneCustomers.find((c) => c.id === draft.customerId) ?? buyerRow;
  const buyerHasList = draft.customerId !== '' && (buyerHere === undefined ? !keptCustomers.some((r) => r.id === draft.customerId) : Boolean(buyerHere.price_list_id ?? buyerHere.customer_group_id));
  // A customer the read list does not hold (kept on this phone, not sent yet) is still in the choice, so it shows and can be taken off.
  const buyerNotListed = customers.data !== undefined && draft.customerId !== '' && !buyerRow;
  const buyers = buyerNotListed && customers.data ? [...customers.data, { id: draft.customerId, name: buyerName }] : customers.data;
  const accounts: Accounts | undefined = accountsOn ? { termsDays: buyerRow?.terms_days } : undefined;

  // The client sale id is the draft's key, so a sale whose answer was lost and that is kept to send later is never twice.
  // The request is kept with the draft once sent: until the server answers, the same request is all that can go again.
  // success-screen: the sale complete screen headed Sale saved through onSaved
  // Issue #769: on a weak connection a cash, mobile money or bank sale with no answer within SALE_ANSWER_MS, or lost on the
  // network, goes to the outbox at once under the same key, with when it was taken (recorded offline), and the provisional
  // receipt shows. The answer that comes later is ignored here; the server finds the sale by its client sale id, or answers
  // from the key, whose hash leaves the delivery fields out, so the sale is recorded once (ADR-067 decision 5).
  // Issue #819: the optional receipt photo goes after the sale is recorded and said, never holding the form, and never with a
  // sale kept on the phone; it is cleared on every save, kept or sent, so it never goes with the next sale.
  const [receipt, setReceipt] = useState<File | null>(null);
  const [photoRefused, setPhotoRefused] = useState(false);
  const sayPhoto = useSayDone();
  /** Another tab saved another sale under this key, and nothing of this one went: it goes on under a new one (issue #1793). */
  const notSent = (e: unknown) => (e instanceof NamesDiscarded && !keyMayBeRecorded(key)) || (e instanceof NotSaved && !keyMayBeRecorded(e.earlier.id));
  /** What the receipt of a kept sale says beside it: its photo, and the buyer. */
  const keptNote = (buyer: string | null) => [receipt ? RECEIPT_KEPT_NOTE : null, buyer].filter(Boolean).join(' ') || null;
  /** The name and phone typed for a sale paid now, in either field. */
  const typedBuyer: Buyer = { buyer_name: draft.newBuyerName.trim() || (draft.cashName ?? '').trim(), buyer_contact: draft.newBuyerName.trim() ? undefined : draft.cashPhone?.trim() };
  /** Who buys by the form: an online request may leave it out (issue #1801). */
  const formBuyer = (): Buyer => (draft.customerId ? { customer_id: draft.customerId } : typedBuyer);
  const save = useMutation({
    meta: { success: (r: { sale: Sale } | { kept: OutboxItem }) => (r && 'kept' in r ? 'Sale saved on this phone' : r?.sale?.total_minor !== undefined ? `Sale of ${money(r.sale.total_minor)} saved` : 'Sale saved'), what: () => `The sale of ${money(draftTotal(shown.lines))}`, key },
    mutationFn: async ({ body, at, pricesAt }: { body: SaleRequest; at: string; pricesAt?: string }): Promise<{ sale: Sale } | { kept: OutboxItem; note: string | null }> => {
      if (!offline || !mayKeepOnPhone({ body })) return { sale: await retail.createSale(body, key) };
      // Priced online from the items as they were read (`pricesAt`), never from Save's time or the copy on the phone; absent
      // when not known, and the server then holds each price to today's.
      const item = offlineSale({ draft: shown, clientSaleId: key, sent: { body, at }, key, scope: offline.scope, branchName, pricesAsOf: pricesAt, now: new Date(businessNow()) });
      // Issue #844: the sale is on the phone before its request goes, in flight from this form, so the sync engine leaves it
      // alone, the dot does not count it, and a phone that dies during the wait sends it on its next start. A phone that
      // cannot write it now still sends it online.
      saleKeptAs(offline.engine, item);
      const held = await heldFor(offline.engine, item, SALE_ANSWER_MS);
      // Issue #1798: another tab has this very sale on the phone. Its request may be written otherwise (made offline it has every price), and the server
      // would call the second one to arrive another sale. So the outbox sends it. While the form of the other tab still waits, its request goes as it went there.
      const there = held ? undefined : saleKeptAs(offline.engine, item);
      if (there && !formMayHold(there, Date.now())) {
        // Waited for, so that the run asked for next does not read it as refused meanwhile. The receipt shows how it stands.
        if (there.state === 'failed') await answerWithin(offline.engine.sendAgain(there.id), SALE_ANSWER_MS).catch(() => undefined);
        return { kept: there, note: buyerNote(there, formBuyer()) };
      }
      const answered = () => (held ? offline.engine.formAnswered(item.id).catch(() => undefined) : Promise.resolve());
      try {
        const sale = await answerWithin(retail.createSale(there?.request ? sentOnline(there.request) : body, key), SALE_ANSWER_MS);
        await answered();
        return { sale };
      } catch (e) {
        // Only no answer in time, a network failure (fetch's TypeError) or our server not being there (ADR-222); a 401 or any refusal is a RetailError and stays here,
        // shown in the form as today, and the sale is taken off the phone.
        // Issue #1347: a 401 is refreshed and the sale sent once more inside the client, under the same key, so the race covers
        // both; a refused refresh comes back here as the 401's RetailError.
        // Issue #1710: a server busy with other work saved nothing and refused nothing, so the sale is kept and sent like one with no answer.
        const busy = clashOf(e) === 'busy';
        if (!(e instanceof NoAnswer || e instanceof TypeError || droppedConnection(e) || busy)) {
          await answered();
          throw e;
        }
        // Only a session our server refused (or a sign-out) asks for a sign-in, and then the sale is never kept as saved. The request
        // may still be recorded, so the form stays locked (`sent` kept) and Try again sends the same sale. A refresh still running, or
        // one with no real answer (ADR-222), refused nothing: the sale is kept, as in the other forms, and a late answer is one sale.
        if (!getAccessToken() && !refreshFailedOffline()) {
          await answered();
          throw new Error(`${retailMessage({ code: 'unauthenticated' }, 401)} Then tap Try again: the same sale is sent, never twice.`);
        }
        if (!held) {
          const { kept } = await keepSale(offline.engine, there ? { ...there, formUntil: undefined } : item);
          return { kept, note: buyerNote(kept, formBuyer()) };
        }
        await offline.engine.formUnanswered(item.id);
        return { kept: item, note: null };
      }
    },
    onError: (e) => {
      // A clear answer means the sale was not recorded, so the form opens again.
      if (e instanceof RetailError || notSent(e)) setDraft((d) => ({ ...d, sent: undefined }));
      // The list was closed since the prices were read: they are asked for again, and Sell then says so with the way out (issue #1808).
      if (draft.priceListId !== undefined && listRefused(e)) for (const key of LIST_PRICE_KEYS) void queryClient.invalidateQueries({ queryKey: [...key] });
    },
    onSuccess: (done) => {
      setReceipt(null);
      if (!('kept' in done)) sendReceiptPhotoAfter('sale', done.sale.id, receipt, sayPhoto);
      if ('kept' in done) {
        if (receipt) sayPhoto(RECEIPT_KEPT);
        // The sale goes to the server from the outbox: its confirmed warnings are recorded and forgotten, as for a sent sale.
        entry.saved();
        finish();
        // The connection is weak: the check says so at once, and the outbox sends as soon as it answers.
        if (offline) void offline.connectivity.check().then((ok) => (ok ? offline.engine.sync() : undefined));
        onQueued?.(done.kept, keptNote(done.note));
        return;
      }
      const { sale } = done;
      entry.saved();
      finish();
      void queryClient.invalidateQueries({ queryKey: ['retail', 'products'] });
      void queryClient.invalidateQueries({ queryKey: ['retail', 'stock'] });
      // Home's shop figures (issue #485) count the sale at once.
      void queryClient.invalidateQueries({ queryKey: ['retail', 'home'] });
      // The shop's first step (issue #1153): a sale is made, so Record your first sale goes from Retail and Home.
      queryClient.setQueryData(['retail', 'sales', 'first-sale'], true);
      onSaved?.(sale, receivedFor(draft.method, sale.total_minor ?? 0, received));
    },
  });

  // Issue #1756: the customer the server already had under this add's id: the person says who it is.
  const [found, setFound] = useState<{ customer: Customer; press: Press } | null>(null);
  const chooseBuyer = (c: Customer, press: Press) => {
    newCustomers.settled(press.ref);
    void queryClient.invalidateQueries({ queryKey: ['retail', 'customers'] });
    setDraft((d) => ({ ...d, customerId: c.id ?? '', newBuyerName: '', newBuyerContact: '' }));
    setAddingBuyer(false);
    setFound(null);
  };
  const addBuyer = useMutation({
    mutationFn: async (press: Press) => {
      const customer = await retail.createCustomer({ name: press.name, ...(press.phone ? { contact: press.phone } : {}), client_ref: press.ref });
      const d = draftNow.current;
      const shown = d !== null && newCustomers.stands(press) && (d.method === 'credit' || wasOffline.current);
      const is = !shown ? 'listed' : isSure(press, customer) ? 'chosen' : wasOffline.current ? 'listed' : 'found';
      return { is, customer, news: newCustomers.isNews(press) && d?.customerId !== customer.id, gone: d === null } as const;
    },
    onSuccess: ({ is, customer, news, gone }, press) => {
      if (is === 'chosen') return chooseBuyer(customer, press);
      void queryClient.invalidateQueries({ queryKey: ['retail', 'customers'] });
      if (is === 'found') setFound({ customer, press });
      else if (news) sayListed(`${customer.name ?? ''} is now in your customers${gone ? '' : ', but not chosen here'}.`, undefined, 'info');
    },
    meta: {
      success: ({ is, customer }: { is: string; customer: Customer }) => (is === 'chosen' ? `Customer ${customer.name ?? ''} added` : null),
      what: `The new customer ${draft.newBuyerName.trim()}`,
    },
  });
  const sayListed = useSayDone();
  const addTyped = (name: string, contact: string) => addBuyer.mutate(newCustomers.press(name, contact));
  const inDoubt = found !== null && newCustomers.stands(found.press) ? found : null;
  const update = (patch: Partial<Draft>) => {
    // Issue #1756: any change to who buys ends the press that stood, whichever field it came from.
    if (['customerId', 'newBuyerName', 'newBuyerContact', 'cashName'].some((field) => field in patch)) newCustomers.touched();
    setDraft((d) => ({ ...d, ...patch }));
  };
  const setLine = (i: number, patch: { qty?: string; price?: string; typed?: boolean; reason?: string }) =>
    setDraft((d) => ({ ...d, lines: d.lines.map((l, n) => (n === i ? { ...l, ...patch } : l)) }));
  const setUnit = (i: number, unitId: string) =>
    setDraft((d) => ({ ...d, lines: d.lines.map((l, n) => (n === i ? withUnit(l, unitId) : l)) }));
  const unitsOn = capabilityOn(me, 'retail', UNITS);
  // An item can be on the sale twice (cartons and loose pieces) only while it has pack sizes to choose from.
  // Every add says so on screen (Hillary, 23 Oct 2026): a short toast, and the new line flashes once.
  const { show, toast } = useToast(2500);
  // The line just added or topped up flashes once; `n` changes on every add so a repeat scan flashes again. A line just
  // appended (`created`) also slides in (#508).
  const [fresh, setFresh] = useState<{ index: number; n: number; created: boolean } | null>(null);
  // Counts the adds and top-ups, so the count beside Items pops on each and never on a removal (#508).
  const [pops, setPops] = useState(0);
  // The lines as of the last add, so two taps or scans before React renders again see each other.
  const lines = useRef(draft.lines);
  lines.current = draft.lines;
  const mark = (index: number, created: boolean) => {
    tapFeedback();
    setPops((n) => n + 1);
    setFresh((f) => ({ index, n: (f?.n ?? 0) + 1, created }));
  };
  // `readAt` (#769): when the item and its price were read, as each way in knows it (the picker's answer, the copy on the phone,
  // a fresh read); absent when it is not known, and then a sale kept on the phone says no prices_as_of rather than a later time.
  const add = (p: Product, readAt: string | undefined) => {
    const now = lines.current;
    if (now.some((l) => l.product.id === p.id) && !(unitsOn && sellingPacks(p).length > 0)) {
      show(`${p.description} is already on the sale. Change its quantity below.`, 'info');
      return;
    }
    const next = [...now, newLine(p, readAt)];
    lines.current = next;
    setDraft((d) => ({ ...d, lines: next }));
    mark(next.length - 1, true);
    show(addedMessage(p.description, next[next.length - 1]?.qty), 'success');
  };
  // Issue #632, Sell it: the item Quick add made goes on the sale once, read with what this branch holds, as a search would.
  const started = useRef(false);
  useEffect(() => {
    if (!startItem || started.current) return;
    started.current = true;
    void retail.getProduct(startItem)
      .then(async (item) => {
        const found = await retail.listProducts({ query: item.code ?? item.description ?? '', branchId });
        const p = found.find((x) => x.id === startItem);
        // Not in what this branch's list returns (issue #641): said, never dropped in silence.
        if (p) add(p, new Date().toISOString());
        else show(`${item.description ?? 'The item'} did not come up here. Search for it to add it.`, 'info');
      })
      .catch(() => show('The item could not be read. Search for it to add it.', 'error'))
      .finally(() => onStarted?.());
    // Once per form: a later change of the search parameter is the route's, not a second add.
  }, [startItem]);
  // Issue #615: an item the search did not find, added here. The server never sells what the branch does not hold, so a new
  // item goes on the sale only with stock: whoever may count stock here types how many there are (more than 0), kept as a
  // one-line stock count; anyone else is told to put stock in first. Only an item made here is counted: an existing item chosen
  // from a name warning (Use this item) keeps its stock and goes on the sale as a picked one would.
  const profit = useProfitAccess();
  const mayCount = holdsAt(me, 'retail.stocktake.commit', branchId);
  // Issue #656: a count that would be a big drop asks its tick before any draft is made. Each item has its own tick, its own
  // count and its own press. A draft made on Commit the count and not committed (its answer lost) is discarded when the sale is
  // cleared, the screen left or the branch switched; offline, Clear this sale, Not now and the branch switch wait until it is.
  const [held, setHeld] = useState<HeldCount[]>([]);
  const drop = (id: string | undefined) => setHeld((l) => l.filter((x) => x.product.id !== id));
  // The drafts made here and not committed or discarded yet, by item.
  const drafts = useRef(new Map<string, string>());
  const [stuck, setStuck] = useState(false);
  // A count pressed before Clear this sale (`round`) or before the screen closed (`gone`; a branch switch makes this form again)
  // is stale: its answer is ignored and its draft discarded.
  const round = useRef(0);
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      for (const id of drafts.current.values()) discardCount(id);
      drafts.current.clear();
    };
  }, []);
  // A discard that could not be sent (the screen left offline, a reload) is sent again once Sell is open and online.
  useEffect(() => {
    if (!online) return;
    setStuck(false);
    const live = [...drafts.current.values(), ...sending];
    for (const id of keptCounts()) if (!live.includes(id)) discardCount(id);
  }, [online]);
  const holdsDraft = () => {
    if (drafts.current.size === 0 || online) return false;
    setStuck(true);
    return true;
  };
  useBranchHold(holdsDraft);
  const commitCount = async (h: HeldCount) => {
    const id = h.product.id ?? '';
    const startedIn = round.current;
    const stale = () => gone.current || round.current !== startedIn;
    try {
      // A draft whose commit was lost is sent again, never made twice.
      let draftId = drafts.current.get(id);
      if (draftId === undefined) {
        draftId = (await retail.createStocktake({ branch_id: branchId, lines: [{ product_id: id, counted_qty: qtyString(h.counted) }], note: SELL_COUNT_NOTE })).id ?? '';
        keepCount(draftId, true);
        drafts.current.set(id, draftId);
      }
      if (stale()) {
        drafts.current.delete(id);
        discardCount(draftId);
        throw new StaleCount();
      }
      await commitMade(draftId, [id]);
      drafts.current.delete(id);
      keepCount(draftId, false);
    } catch (e) {
      throw stale() ? new StaleCount() : e;
    }
    // Committed after the sale was cleared or the screen closed: the count stands, the item goes on no sale.
    if (stale()) throw new StaleCount();
  };
  // Issue #728, review of #729: a count saved or thrown away here leaves the list of counts not saved.
  const countsChanged = () => void queryClient.invalidateQueries({ queryKey: unfinishedKey(branchId) });
  const countCommitted = (h: HeldCount) => {
    drop(h.product.id);
    countsChanged();
    for (const key of [['retail', 'products'], ['retail', 'stocked-branches']]) void queryClient.invalidateQueries({ queryKey: key });
    add({ ...h.product, qty: qtyString(h.counted) }, h.readAt);
  };
  const countFailed = (h: HeldCount, e: unknown) => {
    if (e instanceof StaleCount) return;
    const name = h.product.description ?? 'the item';
    // A refusal never passes on a second press: the server's words, the draft discarded and the item left for Count stock.
    if (refused(e)) {
      const draftId = drafts.current.get(h.product.id ?? '');
      drafts.current.delete(h.product.id ?? '');
      if (draftId !== undefined) discardCount(draftId, countsChanged);
      drop(h.product.id);
      const words = typeof e.problem?.detail === 'string' ? e.problem.detail : e.message;
      show(`${words} ${name} is not on the sale: use ${WORDS.countStock}, then sell it.`, 'error');
    } else show(`The count of ${name} is not saved. Try again.`, 'error');
  };
  const notNow = (h: HeldCount) => {
    const draftId = drafts.current.get(h.product.id ?? '');
    if (draftId !== undefined) {
      if (!online) {
        setStuck(true);
        return;
      }
      drafts.current.delete(h.product.id ?? '');
      discardCount(draftId, countsChanged);
    }
    drop(h.product.id);
    show(`${h.product.description ?? 'The item'} is saved. It is not on the sale: count it on ${WORDS.countStock}, then sell it.`, 'info');
  };
  const addNew = async ({ product, qty, sell, kept }: AddedItem, clear?: () => void) => {
    // Kept on this phone (issue #1055): the server has nothing of it to count or to read, so it goes on this sale as it is.
    if (kept) {
      clear?.();
      return add(product, offline?.catalogue?.pricesAsOf);
    }
    const made = sell !== undefined;
    const name = product.description ?? 'The item';
    const counted = made && mayCount ? parseQty(qty) : null;
    let counts = false;
    let asks = false;
    let lost = false;
    // Issue #656: an answer that comes after Clear this sale or after the screen closed is ignored, as on a held count: a draft
    // not committed yet is discarded, a count that landed stands, and the item goes on no sale.
    const startedIn = round.current;
    const stale = () => gone.current || round.current !== startedIn;
    if (counted !== null && counted > 0) {
      try {
        // Issue #636: an item made here holds nothing, so its count is never a big drop. Should the records hold more, the tick is
        // asked first from the balance read here (issue #656), and the draft is made only when Commit the count is pressed.
        const here = (await retail.listProducts({ query: product.code ?? product.description ?? '', branchId })).find((p) => p.id === product.id);
        if (stale()) throw new StaleCount();
        const expected = here?.qty ?? '0';
        if (bigDrop({ expected_qty: expected, counted_qty: qtyString(counted) })) {
          setHeld((l) => [...l.filter((x) => x.product.id !== product.id), { product, counted, expected, readAt: new Date().toISOString() }]);
          asks = true;
        } else {
          const count = await retail.createStocktake({ branch_id: branchId, lines: [{ product_id: product.id ?? '', counted_qty: qtyString(counted) }], note: SELL_COUNT_NOTE });
          const draftId = count.id ?? '';
          keepCount(draftId, true);
          // Stock that arrived between the read and the count (or a balance the search did not return): never sent to be
          // refused, and the draft is discarded (issue #656), so the item is counted again on Count stock with its tick.
          if (stale() || (count.lines ?? []).some(bigDrop)) {
            discardCount(draftId);
            throw stale() ? new StaleCount() : new Error('big drop');
          }
          sending.add(draftId);
          let unsure = false;
          try {
            // No press to try again here: a commit whose answer was lost is sent once more on the same draft.
            await commitMade(draftId).catch((e: unknown) => {
              if (refused(e)) throw e;
              unsure = clashOf(e) !== 'busy';
              return commitMade(draftId);
            });
          } catch (e) {
            // Only a refusal is discarded. A commit whose answer is still lost may have landed: its draft stays kept, and is
            // discarded when Sell next opens online unless it was committed. A server busy both times saved nothing (issue #1735).
            if (refused(e) || (clashOf(e) === 'busy' && !unsure)) discardCount(draftId);
            else lost = true;
            throw e;
          } finally {
            sending.delete(draftId);
          }
          keepCount(draftId, false);
          if (stale()) throw new StaleCount();
          counts = true;
        }
      } catch (e) {
        // A sale cleared or a screen left meanwhile hears nothing of it (issue #664); the kept draft is dealt with as above.
        if (lost) {
          if (!stale()) show(`The count of ${name} may not be saved. Check it on ${WORDS.countStock} before you sell it.`, 'error');
        } else if (!(e instanceof StaleCount)) show(`${name} is saved, but its count is not. Count it on ${WORDS.countStock}, then sell it.`, 'error');
      }
    }
    // The card of a shop with no items, the search and the branches that hold stock all read again with the new item.
    for (const key of [['retail', 'catalogue'], ['retail', 'products'], ['retail', 'stocked-branches']]) void queryClient.invalidateQueries({ queryKey: key });
    clear?.();
    if (!made) {
      // An item already in the list keeps its own stock (review of #616): with none here it stays off the sale, as a new one does,
      // so the sale is never refused for stock at Record sale. The search reads this branch's balance, 0 included.
      let here: Product | undefined;
      try {
        here = (await retail.listProducts({ query: product.code ?? product.description ?? '', branchId })).find((p) => p.id === product.id);
      } catch {
        show(`${name} is in your items, but its stock here could not be read. Search for it again.`, 'error');
        return;
      }
      if (stale()) return;
      if (!here || !(Number(here.qty ?? '0') > 0)) {
        show(`${name} is already in your items, but it has no stock here yet, so it is not on the sale. Use ${WORDS.buyStock} or ${WORDS.countStock} first.`, 'info');
        return;
      }
      add(here, new Date().toISOString());
      if (qty.trim() !== '') show(`${name} is already in your items, so its stock is not changed here. If it is wrong, use ${WORDS.countStock}.`, 'info');
      return;
    }
    if (stale()) return;
    if (counts) add({ ...product, qty: qtyString(counted ?? 0) }, new Date().toISOString());
    else if (asks) return;
    else if (counted === null) show(`${name} is saved. It has no stock here yet: use ${WORDS.buyStock} or ${WORDS.countStock}, then sell it.`, 'info');
  };
  // A scan (issue #345) adds the item at 1, or one more to its line in the pack the barcode is on; a pack it cannot
  // use is refused, never sold as one piece: ScanBar shows the refusal as a warning and no toast is raised.
  // `readAt`: a fresh read from the server, or absent when the scan found the item in a copy whose time is not known (#769).
  const scanAdd = (p: Product, unitId?: string, readAt?: number) => {
    const unit = unitsOn && sellingPacks(p).some((k) => k.unit_id === unitId) ? unitId : undefined;
    if (unitId && !unit) return PACK_UNUSABLE;
    const now = lines.current;
    const read = readAt ? new Date(readAt).toISOString() : undefined;
    const next = scanInto(now, p, unit, (l) => ({ ...l, qty: plusOne(l.qty) }), () => (unit ? withUnit(newLine(p, read), unit) : newLine(p, read)));
    const { index, created } = touchedLine(now, next);
    lines.current = next;
    setDraft((d) => ({ ...d, lines: next }));
    if (index >= 0) mark(index, created);
    // Issue #498: the toast says the line's quantity now, and a screen reader hears the same through the toast's live region.
    show(addedMessage(p.description, next[index]?.qty), 'success');
  };

  // No total is shown while a price in it is not known; the sale is held meanwhile (draftProblem).
  const unpriced = shown.lines.some((_, i) => priceState(i) !== undefined || (!sentLines && hasNoPrice(resolved?.[i])));
  const total = unpriced ? 0 : draftTotal(shown.lines);
  // Issue #1022: without the permission, a line below the floor blocks the sale and the button's press goes to it
  // (the price field is marked aria-invalid above); with the permission, it does not block, but needs one more
  // confirm first (below), reset whenever which lines fail changes. A holder is also blocked while the debounced
  // check is still settling (every ok is null then): the server would accept a below-floor price from a holder
  // silently, so letting Record sale through inside that window would skip the required confirm unnoticed. A
  // non-holder needs no such wait: the server already refuses a below-floor price from them either way.
  // ADR-148: whether a changed price needs its reason, from the Owner's setting on /me.
  const reasonsAsked = useChangeReasons();
  const floorProblem = mayBelowCost && floorChecks.checking
    ? 'Checking the selling price...'
    : !mayBelowCost && floorBadCount > 0
      ? `Fix the price on ${floorBadCount} line${floorBadCount === 1 ? '' : 's'}.`
      : null;
  // Kept on the phone, it is judged by the offline rules (a short stock is the server's clash, not a refusal here).
  // The server cannot check the floor of an item it does not have yet, so no floor check holds such a sale either.
  // The amount received is said under its own field once it is left or Record sale is pressed (issue #1153), never in the
  // form's note, so it does not flash on each key; it still holds the sale.
  const formProblem = (usesUnsent && draft.method === 'credit' ? UNSENT_CREDIT : null) ?? (usesUnsent ? null : floorProblem)
    ?? (keptHere ? offlineProblem(listHere ? shown : draft, holdsAt(me, PRICE_OVERRIDE, branchId), reasonsAsked, listHere ? resolved : undefined) : draftProblem(shown, profit, pricing, accounts, reasonsAsked));
  const changeProblem = receivedProblem(draft.method, total, received);
  const cashGiven = readReceived(received);
  const problem = formProblem ?? changeProblem;
  // Record sale was pressed (or the form sent with Enter), so a wrong amount received shows under its field.
  const [tried, setTried] = useState(false);
  const [confirmBelowFloor, setConfirmBelowFloor] = useState(false);
  const floorOkKey = JSON.stringify(floorChecks.ok);
  useEffect(() => setConfirmBelowFloor(false), [floorOkKey]);
  // A sale whose request got no answer may or may not be recorded: the form is locked, and kept to send later or sent again,
  // it is the same request under the same client sale id, recorded once either way (ADR-067 decision 5).
  const locked = offline !== null && draft.sent !== undefined;
  // Issue #1746: the customer's fields are others offline than online, so a name typed in the one goes on in the other when the
  // network goes or comes back. A name already chosen or typed there stays, and a sale already sent is never changed.
  const typedCustomer = useRef('');
  const wasOffline = useRef(offlineMode);
  useEffect(() => {
    if (wasOffline.current === offlineMode) return;
    wasOffline.current = offlineMode;
    const typed = typedCustomer.current.trim();
    typedCustomer.current = '';
    if (locked) return;
    // The offline field takes the name of an open add only where nobody stands yet; otherwise that add's answer is not of this buyer (issue #1756).
    const now = draftNow.current;
    if (offlineMode && typed !== '' && now && (now.customerId !== '' || now.newBuyerName !== '')) newCustomers.touched();
    setDraft((d) => {
      if (offlineMode) return typed === '' || d.customerId !== '' || d.newBuyerName !== '' ? d : { ...d, newBuyerName: typed, newBuyerContact: '' };
      return d.method === 'credit' || d.customerId !== '' || d.newBuyerName.trim() === '' || (d.cashName ?? '').trim() !== '' ? d : { ...d, cashName: d.newBuyerName, newBuyerName: '' };
    });
  }, [offlineMode, locked, setDraft, newCustomers]);
  // Issue #1756: the answer to Add customer may come once the offline fields stand there, with the name as it was sent.
  const madeLate = (c: Customer) => {
    if (!wasOffline.current || draftNow.current === null) return false;
    setDraft((d) => ({ ...d, customerId: c.id ?? '', newBuyerName: '' }));
    return true;
  };
  // Issue #353: each line against the item's own sales, said before saving, never blocking. Offline, or for a request already
  // sent, nothing is read or asked. Only a price the seller typed is compared with the last one; the item's or a list's price is
  // the owner's own.
  const norms = useEntryNorms(offlineMode ? [] : draft.lines.map((l) => l.product.id));
  const warnings = offlineMode || draft.sent ? [] : shown.lines.flatMap((l, i): EntryWarning[] => {
    const pack = unitsOn ? chosenPack(l.product, l.unitId) : undefined;
    const f = lineFigures(l);
    return entryWarnings(norms(l.product.id), {
      screen: 'sell', product: l.product, lineKey: `${l.product.id}-${i}`, qtyMilli: f?.qtyMilli ?? null, qtyFieldId: `qty-${i}`,
      unitChoosable: unitsOn && sellingPacks(l.product).length > 0, unitFieldId: `unit-${i}`,
      ...(pack ? { unitId: pack.unit_id, unitName: pack.unit, factor: pack.factor } : {}),
      ...(l.typed ? { priceMinor: f?.priceMinor ?? null, priceFieldId: `price-${i}` } : {}),
    });
  });
  /** Sends the sale as the screen shows it now (or the request already sent, which is all that can go again). */
  // ADR-148: confirmOver answers a 422 credit_limit_confirm with the one tap of "Sell anyway", nothing typed.
  const sendWith = (confirmOver: boolean) => {
    // ADR-122: where the phone is goes with the sale when it says, and stays with a request sent again.
    const body = draft.sent?.body ?? { ...buildSaleRequest(shown, pricing, accounts), ...(confirmOver ? { credit_over_confirmed: true } : {}), ...(offline ? { client_sale_id: key } : {}), ...where.now() };
    const at = draft.sent?.at ?? new Date(businessNow()).toISOString();
    // The sale is on its way as it stands: an answer to Add customer may no longer change who buys (issue #1756).
    newCustomers.touched();
    // The oldest read of the items and, with price lists, of the resolved prices: what the form priced the sale from (#769).
    // A line whose read time is not known (a draft from before #769, a scan found in a copy) leaves it unknown: no
    // prices_as_of is sent then, and the server holds each price to today's (ADR-067 decision 4), never a later read time.
    const reads = draft.lines.map((l) => l.readAt);
    if (resolved) reads.push(resolution.dataUpdatedAt ? new Date(resolution.dataUpdatedAt).toISOString() : undefined);
    // Never after the sale itself: the reads have the time of the phone, which may be ahead (issue #1842).
    const read = oldestRead(reads);
    const pricesAt = draft.sent ? draft.sent.pricesAt : read && read > at ? at : read;
    if (offline) setDraft((d) => ({ ...d, sent: d.sent ?? { body, at, ...(pricesAt ? { pricesAt } : {}), lines: shown.lines } }));
    save.mutate({ body, at, pricesAt });
  };
  const send = () => sendWith(false);
  const entry = useEntryChecks('sell', branchId, warnings, send, draft.lines);
  const lost = locked && !save.isPending && !(save.error instanceof RetailError);
  // success-screen: the queued notice, the provisional receipt headed Sale saved on this phone through onQueued
  const keep = useMutation({
    meta: { success: 'Sale saved on this phone', what: 'The sale kept on this phone', key },
    mutationFn: async () => {
      if (!offline) throw new Error('Offline sales are not available');
      const item = offlineSale({
        draft: shown,
        clientSaleId: key,
        sent: draft.sent,
        ...(listHere ? { listId: listHere.id, listed: resolved } : {}),
        // A new key: the first one may already be stored with the online request, which this one is not.
        key: draft.sent ? newIdempotencyKey() : key,
        scope: offline.scope,
        branchName,
        // A request sent online was priced from the items as read then (#769), absent when not known; offline, from the copy.
        pricesAsOf: draft.sent ? draft.sent.pricesAt : offline.catalogue?.pricesAsOf,
        // A name typed for the receipt while online goes with a sale the network then made wait (issue #760).
        buyerName: typedBuyer.buyer_name,
        buyerContact: typedBuyer.buyer_contact,
        // ADR-122: where the phone is, kept with the sale in the outbox until it is sent.
        location: where.now().location,
        now: new Date(businessNow()),
      });
      return keepSale(offline.engine, item);
    },
    onError: (e) => {
      if (notSent(e)) setDraft((d) => ({ ...d, sent: undefined }));
    },
    onSuccess: ({ kept, note }) => {
      finish();
      if (receipt) sayPhoto(RECEIPT_KEPT);
      setReceipt(null);
      if (offline?.connectivity.online()) void offline.engine.sync();
      onQueued?.(kept, keptNote(note));
    },
  });
  const inOutbox = useHeldInOutbox(key);
  const heldHere = save.isPending || keep.isPending ? undefined : inOutbox;
  const { notes, forget } = useSentEarlier(key);
  // Issue #1734: an earlier sale to look for, or this one in the outbox. That is all Sell shows until the cashier starts a new one.
  const first = notes.length > 0 || heldHere !== undefined;
  useKeptShown(first, onFirst);
  const clear = () => {
    // Issue #656: a tick still asked goes with the sale, and a draft made for it is discarded; offline the sale waits.
    if (holdsDraft()) {
      setConfirmClear(false);
      return;
    }
    round.current += 1;
    for (const id of drafts.current.values()) discardCount(id);
    drafts.current.clear();
    setHeld([]);
    setStuck(false);
    discard();
    setAddingBuyer(false);
    setReceived('');
    setTried(false);
    setReceipt(null);
    setPhotoRefused(false);
    setConfirmClear(false);
    save.reset();
  };
  // A credit sale refused for the buyer's limit: say by how much, and offer the override to whoever holds it.
  const overBy = accountsOn && draft.method === 'credit' ? exceededBy(save.error) : null;
  const canOverride = holdsAt(me, CREDIT_OVERRIDE, branchId);

  if (first) return <SaleFirst notes={notes} held={heldHere} forget={forget} onClear={clear} />;

  return (
    <form
      className="sale-form"
      onClickCapture={(e) => { if (e.target instanceof Element && e.target.closest('[data-tour="sale-save"]')) setTried(true); }}
      onSubmitCapture={(e) => { if (e.target === e.currentTarget) setTried(true); }}
      onSubmit={(e) => {
        e.preventDefault();
        if (save.isPending || keep.isPending || (problem && !draft.sent)) return;
        // Issue #1022: a holder of retail.price.below_cost is not blocked, but still taps once more to go ahead,
        // for a line the check failed to clear or could not resolve at all (floorUnresolvedCount), never silently.
        // A sale kept on the phone for a new item not sent yet (issue #1055) is judged as an offline sale is: the server cannot
        // check the floor of an item it does not have yet, and records any clash when the sale arrives after it.
        if (floorUnresolvedCount > 0 && mayBelowCost && !confirmBelowFloor && !usesUnsent) {
          setConfirmBelowFloor(true);
          return;
        }
        // A credit sale whose answer was lost is never kept on the phone: it is only tried again (ADR-067 decision 1).
        if (keptHere && mayKeepOnPhone(draft.sent)) {
          keep.mutate();
          return;
        }
        entry.check();
      }}
    >
      {offlineMode && <OfflineNote branchId={branchId} />}
      {/* Issue #1153 (ADR-181): the search comes first; the location question waits for a saved sale. */}
      <fieldset disabled={locked} className="sale-lock" style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
      <div data-tour="sale-search">
        <SalePrices.Provider value={searchPrices}>
        {pickView === 'pictures' ? (
          <PictureGrid branchId={branchId} onAdd={(p, readAt) => add(p, offlineMode ? offline?.catalogue?.pricesAsOf : readAt)} />
        ) : offlineMode ? (
          <OfflineProductPicker branchId={branchId} onAdd={(p) => add(p, offline?.catalogue?.pricesAsOf)} offerWhenEmpty={offerInSearch} />
        ) : (
          <ProductPicker
            id="sale-search"
            scanBar="sale-scan"
            newItems
            branchId={branchId}
            showPrice
            warnStock
            onAdd={(p, readAt) => add(p, readAt ? new Date(readAt).toISOString() : undefined)}
            onNotFound={setMissing}
            offerWhenEmpty={offerInSearch}
          />
        )}
        {/* Issue #1746: one form for online and offline, outside the pickers that take each other's place, so what was typed stays
            when the network goes or comes back. Offline a new item is kept on the phone and goes on this sale at once (ADR-151). */}
        {(newItemHeld || startNew !== null || missing !== null || (offlineMode && pickView !== 'pictures')) && (
          <ScreenToast.Provider value={show}>
            <NewItemHere id="sale-new" description={missing?.term} ask={ASK_OWNER_ITEM} askCost={profit} keepsOffline
              qtyLabel={mayCount ? 'How many you have here' : undefined} qtyError="Type how many you have here, more than 0." qtyNotKept={{ open: COUNT_NOT_KEPT_YET, saved: COUNT_NOT_KEPT }}
              start={startNew} focusAfter="sale-search-open" onHold={(hold, open) => { setNewItemHeld(hold); if (!open) setStartNew(null); }} onAdded={(added) => addNew(added, missing?.clear)}
              at={{ value: branchId, places: (me.branches ?? []).filter((b) => b.id === branchId) }} />
            {missing !== null && <ScreenLink screen="quickAdd" to="/staff/retail/quick-add" search={{ name: missing.term }}>Quick add "{missing.term}" with its prices and stock</ScreenLink>}
          </ScreenToast.Provider>
        )}
        </SalePrices.Provider>
      </div>
      <ScanBar id="sale-scan" inSearch={pickView !== 'pictures'} branchId={branchId} onFound={scanAdd} autoFocus toasts />
      {held.map((h) => (
        <HeldCountTick key={h.product.id} held={h} commit={commitCount} onCommitted={countCommitted} onFailed={countFailed} onCancel={notNow} />
      ))}
      {stuck && !online && held.length > 0 && (
        <p role="alert" className="alert alert-warning" data-testid="sale-count-offline">
          <Reach>A count on this sale is not saved. Connect to the internet, then save the count or press Not now, before you clear the sale or switch branch.</Reach>
        </p>
      )}

      {listsHere.length > 0 && !locked && <PriceListChoice value={draft.priceListId} onChange={(priceListId) => update({ priceListId })} customer={undefined} answer={undefined} saved={listsHere} />}
      {canChooseList && <PriceListChoice value={draft.priceListId} onChange={(priceListId) => update({ priceListId })} customer={buyerRow} answer={askedFor ? ownList.data : checking ? undefined : resolution.data} refused={refusedList} staff={!anyList} otherwise={anyList ? null : pricedFrom} />}

      <LinesTitle count={shown.lines.length} on="on the sale" pops={pops} />
      {draft.lines.length === 0 && <EmptyState title="No items yet.">Search or scan to add.</EmptyState>}
      {!canChooseList && pricedFrom}
      {listsOn && usesUnsent && (
        <p className="hint" role="status" data-testid="kept-prices">Something on this sale was added on this phone and is not sent yet. The sale is kept on this phone at the prices shown here{listHere ? '' : ', not at a price list'}.</p>
      )}
      {offlineMode && !locked && !sentLines && capabilityOn(me, 'retail', PRICE_LISTS) && !listHere && (draft.priceListId || buyerHasList) && (
        <p className="hint" role="status" data-testid="offline-normal-prices"><Reach>With no internet this sale uses the normal prices, not a price list.</Reach></p>
      )}
      {pricesOn && !locked && !checking && !refusedList && (resolution.error || unitPrices.failed) && (
        <PricesNotRead error={resolution.error} onAgain={() => { if (resolution.error) void resolution.refetch(); if (unitPrices.failed) unitPrices.again(); }} />
      )}
      {shown.lines.length > 0 && <div className="line-cards">
      {shown.lines.map((l, i) => (
        <SaleLineCard
          key={`${l.product.id}-${i}`}
          line={l}
          index={i}
          unitsOn={unitsOn}
          warnStock
          unitPrice={(unitId) => unitPrices.of(i, unitId)}
          priceAsked={warnings.some((w) => w.fieldId === `price-${i}`)}
          fresh={fresh !== null && fresh.index === i ? fresh.n : undefined}
          slide={fresh !== null && fresh.index === i && fresh.created}
          onFlashed={() => setFresh(null)}
          price={pricesOn || listHere ? { resolved: sentLines && hasNoPrice(resolved?.[i]) ? undefined : resolved?.[i], listName, canOverride: holdsAt(me, PRICE_OVERRIDE, branchId), state: priceState(i) } : undefined}
          offlinePrice={keptHere && !listHere ? { canType: holdsAt(me, PRICE_OVERRIDE, branchId) } : undefined}
          onQty={(v) => setLine(i, { qty: v })}
          onPrice={(v) => setLine(i, { price: v, typed: true })}
          onReason={(v) => setLine(i, { reason: v })}
          onReset={() => (keptHere && !listHere ? setLine(i, { price: String(defaultPrice(l.product, l.unitId)), typed: false, reason: '' }) : setLine(i, { typed: false, reason: '' }))}
          onUnit={(unitId) => setUnit(i, unitId)}
          onRemove={() => setDraft((d) => ({ ...d, lines: d.lines.filter((_, n) => n !== i) }))}
          notes={entry.notes(`${l.product.id}-${i}`)}
          floorBelow={floorChecks.ok[i] === false}
          floorWords={floorChecks.words[i]}
        />
      ))}
      </div>}
      {/* Issue #1048: add the next item right here, without scrolling back up to the search. */}
      <AddItemBelow picker="sale-search" lines={shown.lines.map((l) => l.product.id ?? '')} focus={(i) => `qty-${i}`} />

      <HowPaid tour="sale-payment" value={draft.method} onChange={(method) => update({ method })} ways={METHODS.map((m) => ({ ...m, disabled: offlineMode && m.value === 'credit' }))} />
      {offlineMode && <p className="hint">A credit sale needs the internet.</p>}

      {draft.method === 'credit' && (
        <fieldset>
          <legend>Customer from the list</legend>
          {!addingBuyer && showsEmptyChoice(customers) && (
            <EmptyChoice id="buyer" label="Customer" load={customers} text="No customers yet." add={{ label: 'Add a new customer', onClick: () => { setAddingBuyer(true); update({ customerId: '' }); } }} />
          )}
          {!addingBuyer && !showsEmptyChoice(customers) && (
            <>
              <label htmlFor="buyer">Customer</label>
              <select id="buyer" value={draft.customerId} onChange={(e) => update({ customerId: e.target.value })}>
                <option value="">Choose a customer</option>
                {buyerNotListed && <option value={draft.customerId}>{buyerName}</option>}
                {(customers.data ?? []).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              {accountsOn && buyerRow && (
                <p className="hint" data-testid="buyer-account-note"><Amounts>{limitWords({ credit_limit_minor: buyerRow.credit_limit_minor }, money)}</Amounts> {termsWords(buyerRow.terms_days)}</p>
              )}
              <button type="button" onClick={() => { setAddingBuyer(true); update({ customerId: '' }); }}>
                Add a new customer
              </button>
            </>
          )}
          {addingBuyer && (
            <>
              <label htmlFor="buyer-name">Customer name</label>
              <input id="buyer-name" value={draft.newBuyerName} onChange={(e) => update({ newBuyerName: e.target.value })} />
              <label htmlFor="buyer-contact">Phone (optional)</label>
              <input id="buyer-contact" inputMode="tel" value={draft.newBuyerContact} onChange={(e) => update({ newBuyerContact: e.target.value })} />
              {accountsOn && inDoubt && (
                <CustomerFound key={inDoubt.press.ref} customer={inDoubt.customer} typed={inDoubt.press.phone} onUse={() => chooseBuyer(inDoubt.customer, inDoubt.press)}
                  onAnother={() => {
                    newCustomers.settled(inDoubt.press.ref);
                    setFound(null);
                    addTyped(inDoubt.press.name, inDoubt.press.phone);
                  }} />
              )}
              {accountsOn && !inDoubt && (
                <>
                  <BusyButton type="button" className="rt-primary" busy={addBuyer.isPending} notReady={draft.newBuyerName.trim() === ''} onClick={() => addTyped(draft.newBuyerName.trim(), draft.newBuyerContact.trim())}>
                    Add this customer
                  </BusyButton>
                  <Problem error={addBuyer.error} />
                </>
              )}
              <button type="button" onClick={() => { setAddingBuyer(false); update({ newBuyerName: '', newBuyerContact: '' }); }}>
                Pick an existing customer
              </button>
            </>
          )}
          <DateField id="due" label={<>Customer will pay by{accountsOn && buyerRow?.terms_days !== undefined ? ' (leave empty to use their terms)' : ''}</>} value={draft.dueDate} onChange={(dueDate) => update({ dueDate })} />
        </fieldset>
      )}

      </fieldset>

      {/* Issue #1502: what a sale may need is one row each, open in one tap, showing what is set; nothing typed in one is lost folded. */}
      <FoldedRows label="More about this sale">
        {takesCash(draft.method) && (
          <FoldedRow label="Work out the change" tour="sale-change" forced={changeProblem !== null}
            value={changeProblem !== null ? 'Check the amount' : cashGiven.kind === 'ok' && total > 0 ? `Change ${money(changeDue(total, cashGiven.amount))}` : undefined}>
            <ChangePanel method={draft.method} total={total} text={received} onText={setReceived} showError={tried} />
          </FoldedRow>
        )}
        {listsOn && draft.method !== 'credit' && (
          // One key for the customer online and offline (issue #1746): an open row stays open when one takes the other's place.
          <FoldedRow key="customer" label="Customer" tour="sale-customer" disabled={locked} forced={customers.isError} value={draft.customerId ? buyerName : 'None'}>
            <CustomerPicker id="price-customer" label="Customer (optional): sets the price list" placeholder="No customer"
              customers={{ data: buyers, isError: customers.isError, refetch: customers.refetch }} value={draft.customerId}
              onChange={(customerId) => update({ customerId })} newCustomers={newCustomers} onLate={madeLate}
              onTyped={(name) => { typedCustomer.current = name; }} />
          </FoldedRow>
        )}
        {/* Issue #760: a name for the receipt of a sale paid now. */}
        {!offlineMode && draft.method !== 'credit' && !(listsOn && draft.customerId) && (
          <FoldedRow key={listsOn ? 'receipt-name' : 'customer'} label="Name on the receipt" disabled={locked} value={(draft.cashName ?? '').trim() || (draft.cashPhone ?? '').trim() || 'None'}>
            {(close) => <CashCustomerName name={draft.cashName ?? ''} phone={draft.cashPhone ?? ''} onChange={update} onDone={close} />}
          </FoldedRow>
        )}
        {offlineMode && (
          <FoldedRow key="customer" label="Customer" disabled={locked} value={draft.customerId ? buyerName : draft.newBuyerName.trim() || (draft.cashName ?? '').trim() || 'None'}>
            {(offlineCustomers.length > 0 || draft.customerId !== '') && (
            <>
            <label htmlFor="offline-customer">Customer saved on this phone</label>
            {/* empty: drawn only when this phone holds customers; otherwise the buyer's name is typed below. */}
            <select id="offline-customer" value={draft.customerId} onChange={(e) => update({ customerId: e.target.value })}>
              <option value="">No customer</option>
              {draft.customerId !== '' && !offlineCustomers.some((c) => c.id === draft.customerId) && <option value={draft.customerId}>{buyerName}</option>}
              {offlineCustomers.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
            </>
            )}
            {!draft.customerId && (
              <>
                <label htmlFor="offline-buyer-name">Or the customer's name</label>
                <input id="offline-buyer-name" value={draft.newBuyerName || (draft.cashName ?? '')} maxLength={120}
                  // A phone typed on a credit sale is not shown here, so it is never taken for this buyer's (issue #1756).
                  // A name typed for the receipt while online is the one sent, so it is the one shown and changed here.
                  onChange={(e) => update(draft.newBuyerName === '' && draft.cashName ? { cashName: e.target.value } : { newBuyerName: e.target.value, newBuyerContact: '' })} />
                {canUse(me, 'buyers') && draft.newBuyerName.trim() !== '' && (
                  <button type="button" className="btn-ghost" data-testid="keep-buyer" onClick={() => void keepBuyer()}>
                    Keep {draft.newBuyerName.trim()} as a new customer
                  </button>
                )}
              </>
            )}
            {keptBuyer && <p role="status" className="hint" data-testid="kept-buyer">{keptBuyer}</p>}
          </FoldedRow>
        )}
        <FoldedRow label="Receipt photo" forced={photoRefused} value={receiptRowValue(receipt, offlineMode)}>
          <ReceiptPhotoChoice id="sale-receipt" file={receipt} onChange={setReceipt} onRefused={setPhotoRefused} />
        </FoldedRow>
        {draft.lines.length > 0 && !save.isPending && !confirmClear && (
          <ListRow title="Clear this sale" tone="danger" chevron={false} onClick={() => (draft.sent || !mayForget(save.error, key) ? setConfirmClear(true) : clear())} />
        )}
      </FoldedRows>
      {confirmClear && (
        <div role="alert" className="alert alert-warning" data-testid="confirm-clear">
          <p>This sale may already be saved on the server. If you clear it and sell again, the customer may be charged twice. Clear it?</p>
          <div className="cluster">
            <button type="button" className="btn-danger" onClick={clear}>
              Clear it
            </button>
            <button type="button" onClick={() => setConfirmClear(false)}>
              Keep it
            </button>
          </div>
        </div>
      )}
      {formProblem && draft.lines.length > 0 && <Note>{formProblem}</Note>}
      {overBy !== null && (
        <CreditLimitRefusal
          overBy={overBy}
          customer={buyerRow?.name}
          confirm={isConfirmRefusal(save.error)}
          reasonNeeded={!isLimitRefusal(save.error)}
          canOverride={canOverride}
          reason={draft.creditReason ?? ''}
          onReason={(creditReason) => update({ creditReason })}
          reasonsAsked={reasonsAsked}
          busy={save.isPending}
          onSellAnyway={() => sendWith(true)}
        />
      )}
      {overBy === null && <Problem error={save.error} />}
      {lost && (
        <div role="alert" className="alert alert-warning" data-testid="lost-answer">
          {mayKeepOnPhone(draft.sent) ? (
            <>
              <p>The server did not answer. The sale may or may not be saved. Keep it on this phone and it is sent once.</p>
              <Hint full>The items and the payment cannot be changed now, so the same sale is sent. To sell something else, clear this sale.</Hint>
              {/* Never kept on the phone with no session left (#769): sign in, then Try again sends the same sale. */}
              {getAccessToken() !== null && (
                <BusyButton type="button" busy={keep.isPending} onClick={() => keep.mutate()}>
                  Keep it on this phone
                </BusyButton>
              )}
            </>
          ) : (
            <>
              <p><Reach>The server did not answer. The sale may or may not be saved. A credit sale needs the internet: tap Try again when you are online, and it is saved once.</Reach></p>
              <Hint full>The items and the payment cannot be changed now, so the same sale is sent. To sell something else, clear this sale.</Hint>
            </>
          )}
        </div>
      )}
      {keep.error && <p role="alert" className="alert alert-danger"><Amounts>{`${keep.error.message.startsWith('Not saved') ? '' : 'This phone could not keep the sale: '}${keep.error.message}`}</Amounts></p>}
      {/* The total is on the button of the bar; it is said here as it changes, and shown while the bar gives way to a question. */}
      <p className={confirmBelowFloor ? 'rt-total' : 'visually-hidden'} aria-live="polite" data-testid="sale-total">
        {unpriced ? (resolution.isFetching || checking ? 'Checking the prices' : 'The total is not known yet') : <><span>Total</span> <Amounts>{money(total)}</Amounts></>}
      </p>
      {confirmBelowFloor && (
        <div role="alert" className="alert alert-warning" data-testid="confirm-below-floor">
          <p>{floorBadCount > 0 ? (floorChecks.words.find((w) => w !== null) ?? PRICE_FLOOR_MESSAGE) : PRICE_FLOOR_UNKNOWN_MESSAGE}</p>
          <Answers>
            <BusyButton type="submit" className="btn-danger" busy={save.isPending || keep.isPending}>{floorChecks.confirm}</BusyButton>
            <button type="button" onClick={() => setConfirmBelowFloor(false)}>Cancel</button>
          </Answers>
        </div>
      )}
      {!confirmBelowFloor && (
      <SaleBar>
        <BusyButton type="submit" className="rt-primary" busy={save.isPending || keep.isPending} notReady={problem !== null && !locked} data-tour="sale-save">
          <ActionWords amount={buttonAmount(total)}>{offlineMode && mayKeepOnPhone(draft.sent) ? 'Save on this phone' : lost ? 'Try again' : 'Record sale'}</ActionWords>
        </BusyButton>
      </SaleBar>
      )}
      {toast}
    </form>
  );
}

/** Issue #656: a new item counted on Sell, waiting for its tick. */
/** `readAt` (#769): when the item was read with its balance, just before the count was held. */
type HeldCount = { product: Product; counted: number; expected: string; readAt: string };

/** Issue #656: the answer of a count pressed before the sale was cleared or the screen closed, which is ignored. */
class StaleCount extends Error {}

// Issue #656: the drafts Sell made in this tab and has not seen committed or discarded, so a discard lost offline or to a reload
// is sent again. Kept per tab: another tab's Sell may still be committing its own.
const KEPT_COUNTS = 'sale-held-counts';

// Issue #664: the drafts of new items whose commit is on its way. Shared by every Sell form, as the kept drafts are, so a form
// opened again (the screen left and come back to, or a branch switch) leaves another form's commit alone.
const sending = new Set<string>();

function keptCounts(): string[] {
  try {
    const kept: unknown = JSON.parse(sessionStorage.getItem(KEPT_COUNTS) ?? '[]');
    return Array.isArray(kept) ? kept.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function keepCount(id: string, kept: boolean) {
  try {
    const rest = keptCounts().filter((x) => x !== id);
    sessionStorage.setItem(KEPT_COUNTS, JSON.stringify(kept ? [...rest, id] : rest));
  } catch {
    // Without storage the discard is tried once.
  }
}

/** A clear refusal from the server, which a second try would only meet again (a timeout, too many requests or a busy server, issue #1735, is not one). */
const refused = (e: unknown): e is RetailError => e instanceof RetailError && e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429 && clashOf(e) !== 'busy';

/** Issue #656: commits a count Sell made; one the server already took (409 stocktake_committed, its first answer lost) stands. */
async function commitMade(id: string, acknowledged?: string[]) {
  // Issue #730: marked as saving, so it is never offered to be thrown away meanwhile.
  await savingCount(id, acknowledged ? retail.commitStocktake(id, acknowledged) : retail.commitStocktake(id)).catch((e: unknown) => {
    if (!(e instanceof RetailError && e.code === 'stocktake_committed')) throw e;
  });
}

/** 409: a count that is no longer a draft, so there is nothing left to discard. */
const NO_DRAFT = ['stocktake_committed', 'stocktake_waiting'];

/**
 * Issue #656: ends a draft Sell made; one already committed, or not found, is forgotten too. A busy server ended nothing, so it stays kept (issue #1735). `onDone` is told once
 * the server answers, so the list of counts not saved is read again (review of #729).
 */
function discardCount(id: string, onDone?: () => void) {
  keepCount(id, true);
  retail.discardStocktake(id).then(
    () => keepCount(id, false),
    (e: unknown) => {
      if (e instanceof RetailError && (e.status === 404 || NO_DRAFT.includes(e.code ?? ''))) keepCount(id, false);
    },
  ).finally(onDone);
}

/**
 * Issue #656: the count Sell would make of a new item is a big drop, so the records already hold more of it here. The line asks
 * its tick first, as on Count stock; Save the count then makes the count and sends it acknowledged. Not now leaves nothing open.
 */
function HeldCountTick({ held, commit, onCommitted, onFailed, onCancel }: {
  held: HeldCount;
  commit: (h: HeldCount) => Promise<void>;
  onCommitted: (h: HeldCount) => void;
  onFailed: (h: HeldCount, e: unknown) => void;
  onCancel: (h: HeldCount) => void;
}) {
  const [ok, setOk] = useState(false);
  // Its own press: another item's count on its way never makes this one look busy or idle.
  const sending = useMutation({ meta: { what: `The count of ${held.product.description ?? 'the item'}` }, mutationFn: () => commit(held), onSuccess: () => onCommitted(held), onError: (e) => onFailed(held, e) });
  const busy = sending.isPending;
  const wordsId = useId();
  const name = held.product.description ?? 'this item';
  const line = { expected_qty: held.expected, counted_qty: qtyString(held.counted) };
  return (
    <div className="alert alert-warning entry-warning" data-testid={`sale-count-drop-${held.product.id ?? ''}`}>
      <span className="entry-warning-icon" aria-hidden="true">{icons.warning}</span>
      <div>
        <p id={wordsId}>
          The records show {showQty(line.expected_qty)} of {name} here, and you counted {showQty(line.counted_qty)}. {dropWords(line, undefined)}
        </p>
        <label className="count-drop-tick">
          <input type="checkbox" checked={ok} aria-describedby={wordsId} data-needed={ok ? undefined : ''} onChange={(e) => setOk(e.target.checked)} />
          {`Yes, ${name} is right`}
        </label>
        <BusyButton type="button" className="rt-primary" busy={busy} notReady={!ok} onClick={() => sending.mutate()}>Save the count</BusyButton>
        {/* Not now discards a draft whose commit was lost; while the count is on its way it waits. */}
        {!busy && <button type="button" onClick={() => onCancel(held)}>Not now</button>}
      </div>
    </div>
  );
}

/**
 * Says plainly that the chosen branch is a store, which never sells (ADR-033), with a button for each
 * branch the user can sell at; or that there is none, and where to go instead.
 */
export function StoreBranch({ branchName, roles }: { branchName: string; roles?: BranchRole[] }) {
  const { me, chooseBranch } = useStaff();
  const shops = sellingBranches(branchesWhere(me, 'retail.sale.create'), roles);
  return (
    <div role="status" className="alert alert-warning" data-testid="store-branch">
      <div className="stack">
        <p>
          <strong>{branchName}</strong> is a store, and a store does not sell.
          {shops.length > 0 ? ' Choose a shop to record this sale.' : ' None of your branches sells; use Stock or Move stock instead.'}
        </p>
        {chooseBranch &&
          shops.map((b) => (
            <button key={b.id} type="button" onClick={() => chooseBranch(b.id ?? '')}>
              Sell at {branchLabel(b)}
            </button>
          ))}
      </div>
    </div>
  );
}

/** New sale under the receipt actions: a secondary button once Share receipt is drawn, the main action until then (issue #534). */
function NewSale({ sale, onNew }: { sale: Sale; onNew: () => void }) {
  return (
    <button type="button" className={useShareReady(sale, true) ? 'btn rt-next' : 'rt-primary'} onClick={onNew}>
      New sale
    </button>
  );
}

/**
 * Sell it from Quick add (issue #632) named another branch than the one in use: the sale says where the item was added, offers
 * Switch to that branch where this person may sell there, and Sell here without it, which forgets the item, so the sale never
 * waits in silence (a reload or a shared link included).
 */
export function StartElsewhere({ branchId, onDrop }: { branchId: string; onDrop: () => void }) {
  const { me, chooseBranch } = useStaff();
  const there = (me.branches ?? []).find((b) => b.id === branchId);
  const name = there ? branchLabel(there) : 'another branch';
  const may = there !== undefined && there.sells_goods !== false && holdsAt(me, 'retail.sale.create', branchId);
  return (
    <div role="status" className="alert alert-info" data-testid="sale-start-elsewhere">
      <div className="stack">
        <p>{may ? `The item you just added is at ${name}. Switch to ${name} to sell it.` : `The item you just added is at ${name}, where you do not sell.`}</p>
        <p className="cluster">
          {may && chooseBranch && <button type="button" onClick={() => chooseBranch(branchId)}>Switch to {name}</button>}
          <button type="button" className="btn-ghost" onClick={onDrop}>Sell here without it</button>
        </p>
      </div>
    </div>
  );
}

export function RecordSale({ startItem, startBranch, onStarted }: { startItem?: string; startBranch?: string; onStarted?: () => void } = {}) {
  const { me } = useStaff();
  const roles = useBranchRoles(me);
  const { branchId, branchName } = useStockingBranch();
  // A store by role (ADR-033) or by the branch's own flag (ADR-048): either never sells.
  const store =
    branchId !== null &&
    ((roles !== undefined && roles.some((r) => r.branch_id === branchId && !r.can_sell)) || (me.branches ?? []).some((b) => b.id === branchId && b.sells_goods === false));
  // With branch roles on, the sale form waits for the roles, so it is not drawn at a store while they load. A form already drawn at
  // this branch (opened with no internet, issue #1746) stays while they are read, with all that was typed; if they then say the
  // branch is a store, its words take the form's place, and the server refuses a sale there meanwhile.
  const online = useOnline();
  const [drawnAt, setDrawnAt] = useState<string | null>(null);
  const waiting = online && drawnAt !== branchId && capabilityOn(me, 'retail', BRANCH_ROLES) && (me.permissions ?? []).includes('retail.stock.read') && roles === undefined;
  const [sale, setSale] = useState<Sale | null>(null);
  const [queued, setQueued] = useState<{ item: OutboxItem; note: string | null } | null>(null);
  useFromTheTop(sale ?? queued);
  const [received, setReceived] = useState<number>();
  const [round, setRound] = useState(0);
  // Sell here without it: the item named in the address is forgotten.
  const [dropped, setDropped] = useState(false);
  const elsewhere = !dropped && round === 0 && !!startItem && !!startBranch && startBranch !== branchId;
  const noItems = useNoItemsYet();
  const [pickView, setPickView] = usePickView();
  const [first, setFirst] = useState(false);
  const selling = branchId !== null && !waiting && !store && !queued && !sale;
  useEffect(() => { if (selling) setDrawnAt(branchId); }, [selling, branchId]);
  // The receipt of the sale just made, with its number, stays until the cashier starts the next sale or leaves (#576, ADR-088).
  useUnsavedWork(sale !== null || queued !== null);
  return (
    <Gate screen="sale" title="Sell"
      // Issue #1196 (ADR-184): Search or Pictures, kept per phone and in the address; beside the title since issue #1502.
      head={selling && !first ? <PickViewSwitch view={pickView} onChange={setPickView} /> : undefined}>
      {branchId === null ? (
        <BranchRequired permissions={needsOf('sale')} stocking />
      ) : waiting ? (
        <p role="status">Loading</p>
      ) : store ? (
        <StoreBranch branchName={branchName} roles={roles} />
      ) : queued ? (
        <>
          <ProvisionalReceipt item={queued.item} note={queued.note} onNew={() => { setQueued(null); setRound((n) => n + 1); }} />
          <LocationAskAfterSale />
        </>
      ) : sale ? (
        <>
          {/* Share receipt is the main action here (issue #534): New sale comes right after the receipt actions, and is the
              main action until Share receipt is drawn, or when this sale offers no receipt to share. */}
          <Receipt sale={sale} received={received} />
          <ShareReceipt sale={sale} madeHere />
          <NewSale sale={sale} onNew={() => { setSale(null); setReceived(undefined); setRound((n) => n + 1); }} />
          {/* Issue #1153 (ADR-181): asked once, after a sale, as a small line under it; never above the item search. */}
          <LocationAskAfterSale />
          {sale.id && <SaleDocuments saleId={sale.id} status={sale.status} branchId={sale.branch_id} />}
        </>
      ) : (
        <>
          {/* A shop with no items yet starts from the card (issue #615); "This branch holds no stock" would only confuse it. */}
          <FirstItemsCard />
          {!noItems && <NoStockHere branchId={branchId} />}
          {elsewhere && startBranch && <StartElsewhere branchId={startBranch} onDrop={() => { setDropped(true); onStarted?.(); }} />}
          <SaleForm key={`${branchId}-${round}`} branchId={branchId} branchName={branchName} pickView={pickView} onFirst={setFirst} onSaved={(s, r) => { setSale(s); setReceived(r); }} onQueued={(item, note) => setQueued({ item, note })}
            // Sell it names the branch its stock was added at: the item waits until that branch is the one in use, so it is never looked
            // up (and the address cleared) at the branch the sale opened with before the switch landed.
            startItem={!dropped && round === 0 && (!startBranch || startBranch === branchId) ? startItem : undefined} onStarted={onStarted} />
        </>
      )}
    </Gate>
  );
}

/** The route's screen: the sale starts with the item of `?item=` (Quick add's Sell it), and the address forgets it once added. */
function RecordSaleRoute() {
  const { item, branch } = useSearch({ strict: false }) as { item?: string; branch?: string };
  const navigate = useNavigate();
  return <RecordSale startItem={item} startBranch={branch} onStarted={() => void navigate({ to: '/staff/retail/sale', search: {} as never, replace: true })} />;
}

export const Route = createLazyRoute('/staff/retail/sale')({ component: RecordSaleRoute });
