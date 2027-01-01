import { HowPaid, MONEY_WAYS, type PaidWay } from '../../../app/ui/HowPaid';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, createLazyRoute, useRouterState } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { RETAIL_CURRENCY, RetailError, businessToday, retail, type Product, type Supplier, type Purchase, type PurchasePayment, type PurchaseRequest } from '../../../api/retail';
import { branchLabel } from '../../../auth/branch';
import { parseMinor } from '../../../components/money';
import { useOnTime } from '../../../app/ui/useOnTime';
import { useStaff } from '../context';
import { keepSent, keyIsRecorded, sentAs } from '../../../api/sent-keys';
import { ClearForm, SaveButton, SentEarlier, dayNote } from './clear-form';
import { useDayDraft, useWhenRestored } from './idempotency';
import { lineTotalMinor, milliOf, parseQty, qtyString, showDate, showQty } from './maths';
import { chosenUnitHint, listIsStale, redraftOf } from './restock-correct-state';
import { Gate, Money, Note, Problem, ProductPicker, money, useProfitAccess, buttonAmount } from './ui';
import { ScanBar } from './scan';
import { PACK_UNUSABLE, plusOne, scanInto, touchedLine } from './barcode-state';
import { ScreenToast, useSayDone, useSayLate, useItemAdded } from './toast';
import { BACKDATE, PROFIT, PURCHASE_CREATE, TRANSFER, UNITS, canUse, capabilityOn, forForm, holdsAt } from './permissions';
import { entryDate } from './cash-state';
import { DateField } from './cash-ui';
import { NextSteps } from './next-steps';
import { usualBuyingPack } from './ladder-state';
import { OWN_PRICE_KEEPS_SIZE, baseCostMinor, baseQtyMilli, buyingPacks, chosenPack, deliveredFactor, mayKeepSize, packPriceMinor, qtyWords, quantityIn, sameFactor, unitWord, unitWords } from './units-state';
import { ActionBar, ActionWords } from '../../../app/ui/ActionBar';
import { AddItemBelow } from '../../../app/ui/ItemCombobox';
import { BusyButton } from '../../../app/ui/BusyButton';
import { Field, FieldsNeededNote } from '../../../app/ui/Field';
import { Hint } from '../../../app/ui/Hint';
import { MoneyAmountInput } from '../../../app/ui/MoneyInput';
import { useIsPhone } from '../../../components/side-menu';
import { WORDS, howManyInEach, useFromNowOn } from '../../../app/glossary';
import { NewItemHere, type AddedItem } from './new-item-here';
import { RowChevron } from '../../../app/ui/ListRow';
import { FoldedRow, FoldedRows } from '../../../app/ui/FoldedRow';
import { Segmented } from '../../../app/ui/Segmented';
import { EmptyState } from '../../../components/states';
import { LineHead, LinesTitle } from './entry-lines';
import { Stepper } from '../../../app/ui/Stepper';
import { entryWarnings, type EntryWarning } from './entry-checks-state';
import { useEntryChecks, useEntryNorms } from './entry-checks';
import { AddByName } from '../../../app/ui/EmptyChoice';
import { DataPickerWithAdd, nowOnPhone, lateWords, nowIn } from '../../../app/ui/PickerWithAdd';
import { useOwnDay } from '../../../offline/being-changed';
import { EditNeedsInternet, KeptOnPhone, OfflineFormNote, OnlineOnly, isKept, useEntrySave, useRecordAdd } from '../../../offline/keep-entry';
import { keptWords } from '../../../offline/entries';
import { asOfWords, useSavedStock, type SavedStock } from '../../../offline/saved-stock';
import { useKeptRecords } from '../../../offline/offline-context';
import { RECEIPT_KEPT, RECEIPT_KEPT_NOTE, RECEIPT_LATER, ReceiptPhotoChoice, bounded, receiptRowValue, sendReceiptPhotoAfter, useFormPhoto } from './receipt-photo';
import { useChangeReasons } from './change-reasons';
import { PricesToCheckNote } from './prices-to-check';
import { SendToStaff } from './send-to-staff';
import { Amounts } from '../../../components/Amounts';
import { useBusinessToday } from '../../../app/ui/useBusinessToday';
import { useNavigateHere } from '../../../app/ui/still-here';
import { WholesaleRow, WholesaleSavedNote, useWholesale } from './wholesale-fields';
import { forOtherList, pricesToSend, typedFor, unitsOfItem, wholesaleHold, wholesaleUnitsOf, type TypedPrices } from './wholesale-state';
import { useFromTheTop } from '../../../app/ui/kept-place';

// Restock (FR-RET-06): lines with cost, sell price and a quantity per branch, then the supplier last (issue #1045). Saving sets
// the product's cost and sell price in the same transaction and leaves a price history row.

export interface RestockLine {
  product: Product;
  cost: string;
  sell: string;
  qtyByBranch: Record<string, string>;
  /** A pack unit of the product (ADR-033, units capability): cost and quantities are then in that unit. Absent means the base unit. */
  unitId?: string;
  /** D23 (#554): how many base units each pack held in this delivery, typed; starts at the pack's usual size. */
  packSize?: string;
  /** D23 (#554): make packSize the pack's usual size from now on. */
  fromNowOn?: boolean;
  /** Issue #1613 (ADR-243): the wholesale prices typed for the item, by unit; only what was changed. */
  wholesale?: TypedPrices;
}

/** Issue #1613: an item bought in boxes and loose is on two lines and has its wholesale prices on the first. */
const firstOfItem = (lines: RestockLine[], i: number): boolean => lines.findIndex((l) => l.product.id === lines[i]?.product.id) === i;

/**
 * The line in another unit: the cost goes to that unit's equivalent of the current cost (a pack costs factor times a piece),
 * and the size each pack held starts at the pack's usual size, which the person changes when this delivery's differs (D23).
 */
export function withUnit(line: RestockLine, unitId: string): RestockLine {
  const pack = chosenPack(line.product, unitId || undefined);
  const base = line.product.cost_minor;
  const { packSize: _size, fromNowOn: _now, ...rest } = line;
  return {
    ...rest,
    unitId: pack ? unitId : undefined,
    ...(pack ? { packSize: showQty(pack.factor ?? '') } : {}),
    cost: base === undefined ? '' : String(pack ? packPriceMinor(base, pack.factor) : base),
  };
}

/** The base units in one pack of the line for this delivery: the typed size, else the usual; null when the typed size is wrong. */
export function lineFactor(l: RestockLine): string | null | undefined {
  const pack = chosenPack(l.product, l.unitId);
  if (!pack) return undefined;
  return l.packSize === undefined ? (pack.factor ?? null) : deliveredFactor(l.packSize);
}

/** The quantity entered for a branch, as thousandths; blank or zero counts as none, bad text as null. */
function branchQty(text: string | undefined): number | null {
  if (text === undefined || text.trim() === '' || /^0(\.0{1,3})?$/.test(text.trim())) return 0;
  return parseQty(text);
}

export function restockLineProblem(l: RestockLine): string | null {
  if (parseMinor(l.cost, RETAIL_CURRENCY) === null) return 'Enter the cost.';
  if (parseMinor(l.sell, RETAIL_CURRENCY) === null) return 'Enter the sell price.';
  const qtys = Object.values(l.qtyByBranch).map(branchQty);
  if (qtys.some((q) => q === null)) return 'Check the quantities.';
  if (!qtys.some((q) => q !== null && q > 0)) return 'Enter a quantity for at least one branch.';
  const pack = chosenPack(l.product, l.unitId);
  const factor = lineFactor(l);
  if (pack && factor === null) return `Enter how many ${unitWords(l.product.unit ?? 'item')} were in each ${unitWord(pack.unit)}: 1 or more.`;
  if (pack && qtys.some((q) => q !== null && baseQtyMilli(q, factor ?? undefined) === null)) {
    return `A quantity does not convert exactly to ${l.product.unit ? unitWords(l.product.unit) : 'items'}. Change it.`;
  }
  return null;
}

/** Issue #1613: said on the line while its wholesale prices cannot be saved; the row says why. */
const CHECK_WHOLESALE = 'Check the wholesale prices.';

/** Issue #1508: what one of the unit last cost ("Last paid UGX 3,000"), under it in Bought by; nothing for whoever may not see profit (`forForm`, ADR-247). */
function lastPaid(p: Product, factor?: string): string | undefined {
  if (p.cost_minor === undefined) return undefined;
  return `Last paid ${money(factor === undefined ? p.cost_minor : packPriceMinor(p.cost_minor, factor))}`;
}

export function restockTotal(lines: RestockLine[]): number {
  return lines.reduce((sum, l) => {
    const cost = parseMinor(l.cost, RETAIL_CURRENCY) ?? 0;
    return sum + Object.values(l.qtyByBranch).reduce((s, q) => s + lineTotalMinor(cost, branchQty(q) ?? 0), 0);
  }, 0);
}

/** The quantity typed for a branch on the line in thousandths of the item's own unit; null when it cannot be read or converted. */
function lineBaseQty(l: RestockLine, branchId: string): number | null {
  const entered = branchQty(l.qtyByBranch[branchId]);
  const factor = lineFactor(l);
  return entered === null || factor === null ? null : factor === undefined ? entered : baseQtyMilli(entered, factor);
}

/**
 * Issue #967: what one branch holds of an item now and after this purchase, in thousandths of the item's own unit, as AppSheet
 * showed under each quantity. The after counts every line of the item on the form (an item bought in boxes and loose is on two
 * lines), so each of its lines says the same figure (second review of #968). The server lists every branch the person may read
 * whose balance is not zero, so a branch it leaves out holds none. Null while the item's stock is not read; `after` is null while
 * a quantity typed for the item there cannot be read (or does not convert from the pack), so only the stock now is said.
 * `replaced` is what the delivery being edited put into the branch (base thousandths): it is in the stock now already and goes
 * back out when the edit is saved (review of #968).
 */
export function branchStockAfter(lines: RestockLine[], productId: string | undefined, stock: Product | undefined, branchId: string, replaced = 0): { now: number; after: number | null } | null {
  if (!stock?.stock_by_branch) return null;
  const held = stock.stock_by_branch.find((b) => b.branch_id === branchId);
  const now = held?.qty ? milliOf(held.qty) : 0;
  const typed = lines.filter((l) => l.product.id === productId).map((l) => lineBaseQty(l, branchId));
  return { now, after: typed.some((q) => q === null) ? null : now - replaced + typed.reduce<number>((sum, q) => sum + (q ?? 0), 0) };
}

/** The newer of the quantity saved on this phone and this form's own last read, which leaves out a branch that holds none. */
function newerStock(saved: SavedStock | null, read: Product | undefined, branchId: string, readAt = 0): SavedStock | null {
  if (!read?.stock_by_branch || readAt <= (saved?.at ?? 0)) return saved;
  return { qty: read.stock_by_branch.find((b) => b.branch_id === branchId)?.qty ?? '0', at: readAt };
}

/** Issue #967: what was paid for the goods into one branch (quantity times the buying price on the line); null when either is not right. */
export function branchAmount(l: RestockLine, branchId: string): number | null {
  const cost = parseMinor(l.cost, RETAIL_CURRENCY);
  const qty = branchQty(l.qtyByBranch[branchId]);
  return cost === null || qty === null || qty === 0 ? null : lineTotalMinor(cost, qty);
}

/** Issue #967: the expected profit (or loss) as a share of the cost, always to one decimal ("62.5%", "25.0%"); null with no cost. */
export function profitPercent(paid: number, worth: number): string | null {
  if (paid <= 0) return null;
  // In whole tenths of a percent, half up, on the size, so a loss and a profit of one size round alike; whole numbers, no float.
  const tenths = Math.floor((2_000 * Math.abs(worth - paid) + paid) / (2 * paid));
  return `${Math.floor(tenths / 10).toLocaleString('en-US')}.${tenths % 10}%`;
}

/** Issue #967: what a recorded (posted) delivery put into a branch of an item, in base thousandths; none for any other. */
export function deliveredInto(purchase: Purchase | undefined, productId: string | undefined, branchId: string): number {
  if (purchase?.status !== 'posted') return 0;
  return (purchase.lines ?? [])
    .filter((l) => l.product_id === productId)
    .flatMap((l) => l.qty_by_branch ?? [])
    .filter((b) => b.branch_id === branchId)
    .reduce((sum, b) => sum + milliOf(b.qty ?? '0'), 0);
}

// JUSTIFICATION-A3: issue #821 adds the delivery's worth and the block that shows it on Buy stock and Past purchases.
/**
 * Issue #821 (ADR-126): what the goods on the form should sell for, as the server reckons a saved delivery: each line's quantity
 * in the item's own unit times the selling price on the line, else the item's current price. A line not yet right counts what
 * can be read of it. Null when an item has no selling price yet (review of #850): the worth is then not known.
 */
export function restockWorth(lines: RestockLine[]): number | null {
  if (lines.some((l) => (parseMinor(l.sell, RETAIL_CURRENCY) ?? l.product.sell_minor ?? 0) <= 0)) return null;
  return lines.reduce((sum, l) => {
    const sell = parseMinor(l.sell, RETAIL_CURRENCY) ?? l.product.sell_minor ?? 0;
    const factor = lineFactor(l);
    const milli = Object.values(l.qtyByBranch).reduce((s, q) => {
      const entered = branchQty(q) ?? 0;
      return s + (factor === undefined ? entered : (baseQtyMilli(entered, factor ?? undefined) ?? 0));
    }, 0);
    return sum + lineTotalMinor(sell, milli);
  }, 0);
}

/**
 * Issue #821: the delivery's cost, what it should sell for and the expected profit (a loss said as one), one line each. With an
 * item that has no selling price yet (a null worth), the cost and that sentence instead of the other two. With no line yet (an
 * undefined worth), the cost alone, as the server leaves both fields out of a delivery with no line (issue #852).
 */
export function DeliveryWorth({ paid, worth, label, percent = false }: { paid: number; worth: number | null | undefined; label: string; percent?: boolean }) {
  const known = worth !== null && worth !== undefined;
  const profit = known ? worth - paid : 0;
  // Issue #967: Buy stock also says the profit as a share of the cost, as the owner's AppSheet form did.
  const share = percent && known ? profitPercent(paid, worth) : null;
  return (
    <>
      <dl className="rt-figures" aria-label={label} data-testid="delivery-worth">
        <div><dt>Total cost</dt><dd><Money minor={paid} /></dd></div>
        {known && <div><dt>Should sell for</dt><dd><Money minor={worth} /></dd></div>}
        {known && <div><dt>{profit < 0 ? 'Expected loss' : 'Expected profit'}</dt><dd><strong><Money minor={Math.abs(profit)} /></strong></dd></div>}
        {share !== null && <div><dt>{profit < 0 ? 'Expected loss on cost' : 'Expected profit on cost'}</dt><dd><span className="num">{share}</span></dd></div>}
      </dl>
      {worth === null && <p className="hint" data-testid="unpriced-note">Some items have no selling price yet.</p>}
    </>
  );
}

export function buildPurchase(input: { supplierId: string; purchasedOn?: string; dateReason?: string; method: PurchasePayment; lines: RestockLine[]; /** Issue #1613: the list the wholesale prices go in; absent, none is sent. */ wholesale?: { send: Pick<PurchaseRequest, 'wholesale_list_id' | 'wholesale_list_ref'>; unitsOn: boolean } }): PurchaseRequest {
  const { wholesale } = input;
  const listPrices = input.lines.map((l, i) => (wholesale && firstOfItem(input.lines, i) ? pricesToSend(l.wholesale, wholesaleUnitsOf(l.product, wholesale.unitsOn)) : []));
  return {
    ...(wholesale && listPrices.some((p) => p.length > 0) ? wholesale.send : {}),
    ...(input.supplierId ? { supplier_id: input.supplierId } : {}),
    // ADR-120: no date for today, so the server dates the purchase itself; an owner's earlier day goes with its reason.
    ...(input.purchasedOn ? { purchased_on: input.purchasedOn } : {}),
    ...(input.dateReason ? { date_reason: input.dateReason } : {}),
    payment_method: input.method,
    lines: input.lines.map((l, i) => ({
      product_id: l.product.id ?? '',
      ...(chosenPack(l.product, l.unitId) ? { unit_id: l.unitId, ...packSizeOf(l) } : {}),
      cost_minor: parseMinor(l.cost, RETAIL_CURRENCY) ?? 0,
      // ADR-055: no price is sent when none is known (someone who may not see prices); the item keeps its price.
      ...((parseMinor(l.sell, RETAIL_CURRENCY) ?? l.product.sell_minor) !== undefined ? { sell_minor: parseMinor(l.sell, RETAIL_CURRENCY) ?? l.product.sell_minor } : {}),
      qty_by_branch: Object.entries(l.qtyByBranch)
        .map(([branchId, q]) => ({ branchId, milli: branchQty(q) ?? 0 }))
        .filter((q) => q.milli > 0)
        .map((q) => ({ branch_id: q.branchId, qty: qtyString(q.milli) })),
      ...(listPrices[i]?.length ? { wholesale_prices: listPrices[i] } : {}),
    })),
  };
}

/** D23 (#554): the size each pack held in this delivery, and "use from now on" only when it differs from the usual size. */
function packSizeOf(l: RestockLine): { pack_size?: string; use_from_now_on?: boolean } {
  const factor = lineFactor(l);
  if (!factor) return {};
  const usual = chosenPack(l.product, l.unitId)?.factor;
  return { pack_size: factor, ...(l.fromNowOn && !sameFactor(factor, usual) ? { use_from_now_on: true } : {}) };
}

/** How is it paid? (issue #557, D15): the money left the till, a mobile money account or the bank, or the supplier is owed it. */
export const METHODS: PaidWay<PurchasePayment>[] = [...MONEY_WAYS, { value: 'credit', label: `${WORDS.onCredit} (owed to the supplier)`, short: WORDS.onCredit }];

/** What a saved purchase does to the prices: at the top of the form on a laptop, over Save on a phone. */
const pricesChange = (where: 'above' | 'below') => `Saving a purchase changes the buying and selling price of every item ${where} to the values you enter. The change is recorded in the price history.`;

/** What the Supplier field says when Save is pressed with none chosen (issue #1045). */
export const CHOOSE_SUPPLIER = 'Choose the supplier.';

/**
 * Issue #1045 (ADR-084 amended): every purchase names its supplier, chosen last, after the items, so the form is begun with none
 * and only a press of Save asks for one. Null once one is chosen.
 */
export function supplierMissing(supplierId: string): string | null {
  return supplierId === '' ? CHOOSE_SUPPLIER : null;
}

/** What the restock form keeps with its key in this tab until saved or cleared (#77). */
export interface RestockDraft {
  supplierId: string;
  purchasedOn: string;
  /** Why the owner chose an earlier day (ADR-120). */
  dateReason?: string;
  method: PurchasePayment;
  lines: RestockLine[];
  /** Issue #1613: the price list chosen for the wholesale prices, when the shop has several. */
  wholesaleList?: string;
}

/**
 * A draft kept before issue #688 may carry a typed `newSupplier`, which the form no longer shows: it is dropped when the draft is
 * restored, so nothing is made that the form does not show. A draft without one is given back as it was.
 */
export function withoutTypedSupplier(draft: RestockDraft): RestockDraft {
  if (!('newSupplier' in draft)) return draft;
  const { newSupplier: _dropped, ...rest } = draft as RestockDraft & { newSupplier?: string };
  return rest;
}

/** What the confirmation needs besides the server's answer: who supplied it and the prices before. */
export interface RestockContext {
  supplierName: string;
  before: Record<string, { sell?: number; cost?: number }>;
}

/** Suppliers a restock may choose: switched-off ones are left out, except one already chosen on the draft, shown with a note. */
export function supplierOptions(all: Supplier[], chosenId: string): Supplier[] {
  return all.filter((s) => s.active !== false || s.id === chosenId);
}

export function RestockForm({ onSaved, draftName, fixSearch, fromEdit = false, initial, again = false, replaces, edited }: {
  onSaved?: (p: Purchase, context: RestockContext) => void;
  draftName?: string;
  /** Opened from Edit (issue #830): online only, like an edit, even when the delivery was voided already. */
  fromEdit?: boolean;
  /** Where Fix finds this form again for an entry kept on the phone (issue #812): Buy again opens on its purchase. */
  fixSearch?: Record<string, string>;
  initial?: RestockDraft;
  again?: boolean;
  /** Edit a delivery (issue #830): saving voids this purchase (the correct-this-purchase path) and saves the form as a new one that names it. */
  replaces?: Purchase;
  /** With `fromEdit`: the delivery Edit opened and found voided, maybe by an edit of this very form whose answer was lost (issue #1604). */
  edited?: Purchase;
}) {
  const sayDone = useSayDone();
  const sayLate = useSayLate();
  // Issue #1739: said on the panel of the delivery kept on the phone too, which stays when the toast has gone.
  const [photoLeft, setPhotoLeft] = useState(false);
  const { me, branch } = useStaff();
  const phone = useIsPhone();
  const canProfit = useProfitAccess();
  // A new selling price applies in every shop, so only someone who may change prices sets it here (ADR-055); Purchasing given
  // to a seller keeps the item's price, which the form sends back unchanged.
  const canPrice = (me.permissions ?? []).includes('retail.price.edit');
  // Changing how many usually come in a pack changes the item, so only someone who manages items is offered it (D23).
  const canManageItems = (me.permissions ?? []).includes('retail.catalogue.manage');
  const canChangePrices = (me.permissions ?? []).includes('retail.price.edit');
  const queryClient = useQueryClient();
  const branches = (me.branches ?? []).filter((b) => b.id && b.stocks_goods !== false);
  // A restock entered again after a void (issue #351) has a draft of its own, so a restock in progress is never overwritten.
  const { key, draft, setDraft, finish, discard, sending, name: formName, day: purchasedOn, chooseDay, dayNow, forFix, askDay } = useDayDraft<'purchasedOn', RestockDraft>(draftName ?? `restock:${me.user_id ?? ''}`, 'purchasedOn', initial ? withoutTypedSupplier(initial) : {
    supplierId: '', purchasedOn: '', method: 'cash', lines: [],
  }, withoutTypedSupplier);
  const { supplierId, method, lines } = draft;
  const field = <K extends keyof RestockDraft>(k: K) => (v: RestockDraft[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const setSupplierId = field('supplierId');
  // Issue #1407: read once, when the form opens, so the day never moves while it is edited.
  const [oldDay] = useState(() => purchasedOn < businessToday());
  const setMethod = field('method');
  const setLines = (f: (ls: RestockLine[]) => RestockLine[]) => setDraft((d) => ({ ...d, lines: f(d.lines) }));
  const suppliers = useQuery({ queryKey: ['retail', 'suppliers'], queryFn: () => retail.listSuppliers() });
  // Issue #1055 (ADR-153): a supplier added on this phone offline is listed at once under its temporary id, which the
  // purchase route resolves; an edit of a saved delivery is online only, so it never offers one.
  const keepsSupplier = replaces === undefined && !fromEdit;
  const keptSuppliers = useKeptRecords('supplier', suppliers.data, keepsSupplier);
  const allSuppliers: Supplier[] = [...(suppliers.data ?? []), ...keptSuppliers.map((r) => ({ id: r.id, name: r.name, active: true }))];
  const addSupplier = useRecordAdd('supplier');
  // ADR-120: only the owner, at every branch the goods go into, sees the date and may choose an earlier one.
  const into = [...new Set(lines.flatMap((l) => Object.keys(l.qtyByBranch)))];
  // Issue #812: offline, or when the network drops, a new delivery is kept on the phone; an edit stays online only. Offline the
  // phone dates it and no date box shows, so a draft's earlier day never holds the save (second review of #839).
  const entries = useEntrySave();
  useFromTheTop(entries.kept);
  const reasonsRequired = useChangeReasons();
  const today = useBusinessToday();
  const dated = entryDate(into.every((b) => holdsAt(me, BACKDATE, b)) && holdsAt(me, BACKDATE, undefined), entries.offlineMode ? today : purchasedOn, draft.dateReason, today, false, reasonsRequired, useOwnDay(key));
  // Edit (issue #830): one call voids the old delivery and saves this one naming it, in one transaction on the server, so any refusal (its
  // stock moved, an item switched off) leaves the old delivery as it was. The draft's key covers a retry.
  // Issue #1613 (ADR-243): the wholesale prices of each item as they are now, sent with the delivery only where they were changed.
  const unitsOn = capabilityOn(me, 'retail', UNITS);
  const wholesale = useWholesale(draft.wholesaleList, lines.filter((_, i) => firstOfItem(lines, i)).map((l) => l.product));
  const built = buildPurchase({ supplierId, purchasedOn: dated.sent?.date, dateReason: dated.sent?.reason, method, lines, ...(wholesale.on ? { wholesale: { send: wholesale.send, unitsOn } } : {}) });
  // Sent again while it may be recorded, it goes as it first went, its day and reason with it (issues #1576 and #1604). An edit also goes to
  // the route it first went to, or the server would call it another entry: so its form is kept with the delivery it edits.
  const asEdit = (of: Purchase | undefined) => ({ ...draft, edits: of?.id });
  const editAgain = edited ? sentAs<PurchaseRequest>(key, asEdit(edited)) : null;
  const resent = editAgain ?? sentAs<PurchaseRequest>(key, replaces ? asEdit(replaces) : draft);
  const body = resent ?? built;
  // Issue #819: the optional receipt photo goes after the delivery is saved and said, never holding the form, and never with one
  // kept on the phone; it is cleared on every save, so it never goes with the next delivery.
  const { photo: receipt, setPhoto: setReceipt, sending: photoGoes, sent: photoWent } = useFormPhoto(formName);
  const [photoRefused, setPhotoRefused] = useState(false);
  // Issue #1045: Save was pressed, so a missing supplier says so under its field; never before, as the items come first.
  const [tried, setTried] = useState(false);
  // Issue #1203: a line's problem ("Enter a quantity for at least one branch.") shows once the person has typed in that line
  // and left it, or pressed Save; never the moment it is added while its boxes are still to be typed, and never for a line only
  // passed by (tapping Add an item under a line just added is not a mistake, and a flag appearing then would move the button
  // under the thumb, add-item-below.layout.test.ts). Keyed by the line's own id.
  const [leftLines, setLeftLines] = useState<ReadonlySet<string>>(() => new Set());
  const leaveLine = (key: string) => setLeftLines((was) => (was.has(key) ? was : new Set(was).add(key)));
  // Each line's own id, in the lines' order (review of #1208): a line added takes a new one, Remove takes its id and its "left"
  // state with it, so a line added again, or a line moved up by a Remove, never inherits another line's state.
  const lineIds = useRef<string[]>([]);
  // The lines typed in, by id: only such a line counts as left when the focus goes out of it.
  const typedLines = useRef(new Set<string>());
  const nextLineId = useRef(0);
  const what = replaces ? `The change to delivery ${replaces.purchase_no ?? ''}`.trim() : `The purchase from ${allSuppliers.find((x) => x.id === supplierId)?.name ?? 'the supplier'}`;
  // success-screen: the purchase saved screen that replaces the form; an edited delivery goes back to Past purchases (issue #830)
  const save = useOnTime(useMutation({
    onMutate: () => {
      sending();
      photoGoes();
      keepSent(key, replaces ? asEdit(replaces) : editAgain ? asEdit(edited) : draft, body);
    },
    meta: { success: ({ saved }: { saved: Purchase }) => (replaces ? 'Delivery updated' : saved?.purchase_no ? `Purchase ${saved.purchase_no} saved` : 'Purchase saved'), what, key },
    mutationFn: async () => {
      const supplierName = allSuppliers.find((x) => x.id === supplierId)?.name ?? '';
      const before = Object.fromEntries(lines.map((l) => [l.product.id ?? '', { sell: l.product.sell_minor, cost: l.product.cost_minor }]));
      const old = replaces ?? (editAgain ? edited : undefined);
      if (old?.id) {
        try {
          return { saved: await retail.replacePurchase(old.id, body, key), context: { supplierName, before }, old };
        } catch (e) {
          // The server looks at the key first, so a voided delivery says the edit was never saved: someone else voided it, and it is entered
          // again. A key already used says that was done before and only its answer was lost: the same entry finds it, and saves nothing twice.
          if (replaces || !(e instanceof RetailError) || !['purchase_voided', 'idempotency_key_reused'].includes(e.code ?? '')) throw e;
          // Until it is found, Clear still asks first, also when the next request is refused before the server looks at the key.
          if (e.code === 'idempotency_key_reused') {
            keyIsRecorded(key);
            keepSent(key, asEdit(edited), body);
          }
        }
      }
      // Opened from Edit (a delivery voided already, entered again): online only like an edit, so a dropped connection is an
      // error on the form, never an entry kept on the phone (fifth review of #839). The draft's key covers a retry.
      if (fromEdit) return { saved: await retail.createPurchase(body, key), context: { supplierName, before } };
      const saved = await entries.save(
        {
          kind: 'purchase', body, key, branchId: here ?? branches[0]?.id ?? '',
          detail: [supplierName, `${lines.length} ${lines.length === 1 ? 'item' : 'items'}`].filter(Boolean).join(', '),
          fix: { to: '/staff/retail/restock', ...(fixSearch ? { search: fixSearch } : {}), draftName: draftName ?? `restock:${me.user_id ?? ''}`, ...forFix(draft) },
        },
        () => retail.createPurchase(body, key),
      );
      return isKept(saved) ? saved : { saved, context: { supplierName, before } };
    },
    onSuccess: (result) => {
      const replaced = entries.replaced();
      const went = photoWent();
      setTried(false);
      setLeftLines(new Set());
      if (!isKept(result)) {
        // Edit (issue #830): with no new photo chosen, the edited delivery keeps the photo of the one it replaces, as an expense does.
        const old = 'old' in result ? result.old : undefined;
        if (went || !old?.id || !old.has_receipt_photo) sendReceiptPhotoAfter('delivery', result.saved.id, went, sayDone);
        else void bounded((signal) => retail.receiptPhoto('delivery', old.id ?? '', signal)).then((b) => sendReceiptPhotoAfter('delivery', result.saved.id, new File([b], 'receipt', { type: b.type }), sayDone), () => sayDone(RECEIPT_LATER));
      }
      entry.saved();
      if (isKept(result)) {
        // As an expense says it (ADR-124): no photo is kept on the phone, so it is added from the record.
        setPhotoLeft(went !== null);
        if (went) sayDone(RECEIPT_KEPT);
        if (!replaced) discard();
        return;
      }
      const { saved, context } = result;
      if (!replaced) finish();
      void queryClient.invalidateQueries({ queryKey: ['retail'] });
      if (!replaced) onSaved?.(saved, context);
    },
    onError: (e) => { if (replaces && listIsStale(e)) void queryClient.invalidateQueries({ queryKey: ['retail'] }); },
  }), { blocked: () => blocked, dayNow, what });


  // A scan (issue #345): the item at 1 for this branch, or one more on its line in the pack the barcode is on.
  const here = branch && branches.some((b) => b.id === branch) ? branch : undefined;
  /** A new line of the item at its current prices, with the quantity at this branch. */
  const lineOf = (item: Product, qty: string): RestockLine => { const p = forForm(item, me); return { product: p, cost: p.cost_minor !== undefined ? String(p.cost_minor) : '', sell: p.sell_minor !== undefined ? String(p.sell_minor) : '', qtyByBranch: here ? { [here]: qty } : {} }; };
  // Every add says so (issue #498): a short toast with the quantity at this branch, and the line flashes once.
  const { added, already, flashOf, show, toast } = useItemAdded();
  // The lines as of the last add, as on the sale: a scan answered after a render, or two before one, sees the latest.
  const current = useRef(lines);
  current.current = lines;
  /** Puts the new lines on the draft and says which line changed and what it now holds here. */
  const land = (p: Product, next: RestockLine[]) => {
    const { index } = touchedLine(current.current, next);
    current.current = next;
    setLines(() => next);
    if (index >= 0) added(String(index), p.description, here ? next[index]?.qtyByBranch[here] : undefined);
  };
  const add = (p: Product) => {
    if (current.current.some((l) => l.product.id === p.id) && !(unitsOn && buyingPacks(p).length > 0)) {
      already(`${p.description} is already on the purchase. Change its quantity below.`);
      return;
    }
    // Issue #699 (ADR-107): the line opens on the level the shop usually buys the item in, with its price per that level.
    const usual = unitsOn ? usualBuyingPack(p) : undefined;
    land(p, [...current.current, usual?.unit_id ? withUnit(lineOf(p, ''), usual.unit_id) : lineOf(p, '')]);
  };
  const scanAdd = (p: Product, unitId?: string) => {
    const unit = unitsOn && buyingPacks(p).some((k) => k.unit_id === unitId) ? unitId : undefined;
    if (unitId && !unit) return PACK_UNUSABLE;
    // Without a stocking branch chosen at the top, the scanned quantity would go nowhere.
    if (!here) return 'Choose the branch at the top first, so the scanned item is counted there.';
    const fresh = lineOf(p, '1');
    land(p, scanInto(current.current, p, unit, (l) => ({ ...l, qtyByBranch: { ...l.qtyByBranch, [here]: plusOne(l.qtyByBranch[here]) } }), () => (unit ? withUnit(fresh, unit) : fresh)));
    return undefined;
  };
  // Issue #505: an item added here goes on the purchase with what was typed for it and its quantity at this branch. An item already
  // on the purchase (one chosen from the name warning) keeps its line and prices, and the quantity is added to it, as a scan adds.
  const addNew = ({ product, qty, cost, sell }: AddedItem) => {
    const milli = qty ? parseQty(qty) : null;
    const fresh = { ...lineOf(product, qty), ...(cost ? { cost } : {}), ...(sell !== undefined ? { sell } : {}) };
    land(product, scanInto(current.current, product, undefined, (l) => (here && milli ? { ...l, qtyByBranch: { ...l.qtyByBranch, [here]: plusOne(l.qtyByBranch[here], milli) } } : l), () => fresh));
  };
  // Issue #1508: the search says what this branch holds, as on Sell, for whoever reads stock there; the server refuses it to anyone else.
  const stockAt = here && holdsAt(me, 'retail.stock.read', here) ? here : undefined;
  const hereBranch = branches.find((b) => b.id === here);
  // Issue #967: each item's stock per branch the person may read, from the one-product read, so each quantity says what the
  // branch holds now and after this purchase. Offline, or when that read fails, the quantity last saved on this phone stands in, always with
  // its time; a shop never read on this phone has no hint.
  const stockOf = useQueries({
    // Its own key (review of #968), still under ['retail'] so a save reads it again; a minute fresh, so a long delivery is not
    // read again line by line on every return to the window.
    queries: lines.map((l) => ({ queryKey: ['retail', 'product-stock', l.product.id ?? ''], queryFn: () => retail.getProduct(l.product.id ?? ''), enabled: Boolean(l.product.id), retry: false, staleTime: 60_000 })),
  });
  const savedStock = useSavedStock();
  // The ids follow the lines: new ones for lines added at the end, none kept past the last line (a cleared form).
  while (lineIds.current.length < lines.length) lineIds.current.push(`line-${++nextLineId.current}`);
  lineIds.current.length = lines.length;
  const removeLine = (i: number) => {
    const [gone] = lineIds.current.splice(i, 1);
    if (gone) {
      typedLines.current.delete(gone);
      setLeftLines((was) => { const next = new Set(was); next.delete(gone); return next; });
    }
    setLines((ls) => ls.filter((_, n) => n !== i));
  };
  const patch = (i: number, change: Partial<RestockLine>) => setLines((ls) => ls.map((l, n) => (n === i ? { ...l, ...change } : l)));
  const patchWhole = (i: number, line: RestockLine) => setLines((ls) => ls.map((l, n) => (n === i ? line : l)));

  // Issue #821: who reads profit at every branch on the form sees what it is worth; issue #967, the amount per branch the same.
  const worthShown = canProfit && into.every((b) => holdsAt(me, PROFIT, b));
  // Issue #1613: nothing typed is dropped or put in another list. A delivery sent again goes as it first went, so it does not wait.
  const wholesaleHeld = (l: RestockLine, i: number) => wholesale.on && !resent && firstOfItem(lines, i) && wholesaleHold(l.wholesale, wholesaleUnitsOf(l.product, unitsOn), wholesale.state, wholesale.nowOf(l.product.id)) !== null;
  const problems = lines.map((l, i) => restockLineProblem(l) ?? (wholesaleHeld(l, i) ? CHECK_WHOLESALE : null));
  const supplierProblem = supplierMissing(supplierId);
  const blocked = lines.length === 0 || problems.some((p) => p !== null) || supplierProblem !== null || (dated.reasonMissing && !resent);
  // Issue #353: each line against the item's own purchases, said before saving, never blocking.
  const norms = useEntryNorms(lines.map((l) => l.product.id));
  const warnings = lines.flatMap((l, i): EntryWarning[] => {
    const pack = unitsOn ? chosenPack(l.product, l.unitId) : undefined;
    const total = Object.values(l.qtyByBranch).reduce((sum, q) => sum + (branchQty(q) ?? 0), 0);
    const first = branches.find((b) => (branchQty(l.qtyByBranch[b.id ?? '']) ?? 0) > 0);
    return entryWarnings(norms(l.product.id), {
      screen: 'buy', product: l.product, lineKey: `${l.product.id}-${i}`, qtyMilli: total > 0 ? total : null, qtyFieldId: `q-${i}-${first?.id ?? ''}`,
      unitChoosable: unitsOn && buyingPacks(l.product).length > 0, unitFieldId: `unit-${i}`,
      ...(pack ? { unitId: pack.unit_id, unitName: pack.unit, factor: lineFactor(l) ?? undefined } : {}),
    });
  });
  const entry = useEntryChecks('buy', here, warnings, () => save.mutate(), lines);
  // An edit is never kept on the phone (PR #832), also one of a delivery voided already that Edit enters again (lead's
  // decision on the fourth review of #839): offline it never becomes a new purchase in the outbox.
  const editOffline = (replaces !== undefined || fromEdit) && entries.offlineMode;

  // Issue #1045 (review of #1046): a delivery kept on the phone, or the next one after it, starts with no message about the supplier.
  if (entries.kept) return <KeptOnPhone item={entries.kept} onNew={() => { setTried(false); setLeftLines(new Set()); entries.another(); }} newLabel="Record another delivery" note={photoLeft ? RECEIPT_KEPT_NOTE : null} />;
  // Issue #812: a delivery kept on the phone is dated when it was made, so no date is asked offline.
  const boughtOn = !entries.offlineMode && <DateField id="bought-on" label="Bought on" entry={dated} value={dated.day} reason={draft.dateReason} ask={askDay} onChange={chooseDay} onReason={(dateReason) => setDraft((d) => ({ ...d, dateReason }))} />;
  // Issue #1407: on a phone the first box is the first item, and the day, today already, stands with how it was paid. A purchase
  // edited or entered again keeps its own day at the top, over the warning about it, and so does a draft of an earlier day.
  const dateLater = phone && !again && !oldDay;
  const thisEntry = { save, formKey: key, onClear: () => { discard(); setReceipt(null); setPhotoRefused(false); setTried(false); setLeftLines(new Set()); save.reset(); } };
  return (
    <form
      className="sale-form"
      onSubmit={(e) => { e.preventDefault(); if (!blocked && !save.isPending && !editOffline) entry.check(); }}
      // Issue #1045: a press of Save, or Enter in a field of this form (never of the add sheet over it), shows what is missing.
      onClickCapture={(e) => { if (e.target instanceof Element && e.target.closest('[data-restock-save]')) setTried(true); }}
      onSubmitCapture={(e) => { if (e.target === e.currentTarget) setTried(true); }}
    >
      <SentEarlier {...thisEntry} />
      {editOffline ? <EditNeedsInternet /> : entries.offlineMode && <OfflineFormNote what="delivery" />}
      {!phone && <Note>{pricesChange('below')}</Note>}
      <FieldsNeededNote />

      {!dateLater && boughtOn}
      {again && dated.earlier && (
        <p role="note" className="alert alert-warning" data-testid="date-warning">
          This purchase is dated {showDate(dated.day)}. The cash book of that day may be banked already, and saving will change its figures. Use today's date unless the goods really arrived then.
        </p>
      )}

      <div data-tour="restock-search">
      <ProductPicker id="restock-search" scanBar="restock-scan" branchId={stockAt} live showPrice showStock={stockAt !== undefined} warnStock={stockAt !== undefined} onAdd={add} newItems={replaces === undefined && !fromEdit} />
      </div>
      <ScreenToast.Provider value={show}>
        <NewItemHere id="restock-new" askCost keepsOffline={replaces === undefined && !fromEdit} qtyLabel={hereBranch ? `Quantity bought (${branchLabel(hereBranch)})` : undefined} onAdded={addNew} />
      </ScreenToast.Provider>
      <ScanBar id="restock-scan" inSearch live onFound={scanAdd} autoFocus toasts />

      <LinesTitle count={lines.length} on="on the purchase" />
      {lines.length === 0 && <EmptyState title="No items yet.">Search or scan to add.</EmptyState>}
      {lines.length > 0 && <div className="line-cards">
      {lines.map((l, i) => {
        const newSell = parseMinor(l.sell, RETAIL_CURRENCY);
        const enteredCost = parseMinor(l.cost, RETAIL_CURRENCY);
        const packs = unitsOn ? buyingPacks(l.product) : [];
        const pack = unitsOn ? chosenPack(l.product, l.unitId) : undefined;
        // The product's cost is per base unit: a pack cost is divided by this delivery's size, rounded half up, as the server does.
        const factor = lineFactor(l);
        const newCost = enteredCost !== null && pack ? (factor ? baseCostMinor(enteredCost, factor) : null) : enteredCost;
        // What one sells for at retail once this is saved.
        const retailNow = parseMinor(l.sell, RETAIL_CURRENCY) ?? l.product.sell_minor ?? null;
        const sizeDiffers = pack !== undefined && factor !== null && factor !== undefined && !sameFactor(factor, pack.factor);
        const lineKey = lineIds.current[i] ?? `${l.product.id}-${i}`;
        const flagged = problems[i] !== null && (tried || leftLines.has(lineKey));
        // The cost and the price are required Fields of their own, found empty by focusFirstMissing; any other problem is the
        // quantities'.
        const qtyHeld = problems[i] !== null && problems[i] !== 'Enter the cost.' && problems[i] !== 'Enter the sell price.' && problems[i] !== CHECK_WHOLESALE;
        return (
          <div
            key={lineKey}
            className="rt-card line-card"
            onChange={() => typedLines.current.add(lineKey)}
            onBlur={(e) => { if (typedLines.current.has(lineKey) && !(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) leaveLine(lineKey); }}
          >
            {flashOf(String(i))}
            <LineHead product={l.product} onRemove={() => removeLine(i)} />
            {packs.length > 0 && (
              // Issue #1508: the unit is chosen as on Sell, each with the last buying price of one where the person reads it.
              <div id={`unit-${i}`} tabIndex={-1}>
                <Segmented
                  label={`Bought by, ${l.product.description ?? ''}`}
                  tour="restock-unit"
                  equal
                  value={pack?.unit_id ?? ''}
                  onChange={(unitId) => { typedLines.current.add(lineKey); patchWhole(i, withUnit(l, unitId)); }}
                  options={[
                    { value: '', label: `By the ${unitWord(l.product.unit)}`, note: lastPaid(l.product) },
                    ...packs.map((k) => ({ value: k.unit_id ?? '', label: `By the ${unitWord(k.unit)} (${quantityIn(k.factor ?? '', l.product.unit ?? '')})`, note: lastPaid(l.product, k.factor) })),
                  ]}
                />
              </div>
            )}
            {unitsOn && chosenUnitHint(l.product, l.unitId) && <p className="hint" data-testid="unit-hint">{chosenUnitHint(l.product, l.unitId)}</p>}
            {pack && (
              <div data-testid={`pack-size-${i}`}>
                <Field id={`size-${i}`} required inputMode="decimal" label={howManyInEach(unitWord(l.product.unit) || 'item', unitWord(pack.unit) || 'pack')}
                  hint={`Usually ${showQty(pack.factor ?? '')}. Change it when this delivery's ${unitWord(pack.unit)} held a different number.`}
                  error={factor === null ? 'Enter 1 or more, with at most three decimals.' : null}
                  value={l.packSize ?? showQty(pack.factor ?? '')} onChange={(e) => patch(i, { packSize: e.target.value })} />
                {sizeDiffers && canManageItems && !mayKeepSize(pack, canManageItems, canChangePrices) && <p className="hint">{OWN_PRICE_KEEPS_SIZE}</p>}
                {sizeDiffers && mayKeepSize(pack, canManageItems, canChangePrices) && (
                  <label>
                    <input type="checkbox" checked={l.fromNowOn === true} onChange={(e) => patch(i, { fromNowOn: e.target.checked })} />
                    <span>{useFromNowOn(showQty(factor ?? ''))}</span>
                  </label>
                )}
                {sizeDiffers && (
                  <p className="hint" data-testid={`pack-size-note-${i}`}>
                    {l.fromNowOn && mayKeepSize(pack, canManageItems, canChangePrices)
                      ? `Every ${unitWord(pack.unit)} bought or sold after this one counts as ${showQty(factor ?? '')}.`
                      : `Only this delivery counts as ${showQty(factor ?? '')} in each ${unitWord(pack.unit)}. A ${unitWord(pack.unit)} sold is still ${showQty(pack.factor ?? '')}.`}
                  </p>
                )}
              </div>
            )}
            <div className="rt-row">
              <Field id={`cost-${i}`} required label={`${WORDS.buyingPrice} each${pack ? ` (per ${unitWord(pack.unit)})` : ''}`}
                control={(props) => <MoneyAmountInput {...props} value={l.cost} onChange={(v) => patch(i, { cost: v })} />} />
              <Field id={`sell-${i}`} required={canPrice} label={`${WORDS.sellingPrice} each${pack ? ` (per ${unitWord(l.product.unit)})` : ''}`}
                hint={canPrice ? undefined : 'Only the owner changes selling prices.'}
                control={(props) => <MoneyAmountInput {...props} value={l.sell} onChange={(v) => patch(i, { sell: v })} disabled={!canPrice} />} />
            </div>
            {wholesale.on && firstOfItem(lines, i) && (
              <ul className="row-list fold-rows line-fold">
                <WholesaleRow
                  id={`line-${i}`}
                  name={l.product.description}
                  wholesale={wholesale}
                  item={{ productId: l.product.id, costMinor: newCost }}
                  units={unitsOfItem(l.product, {
                    unitsOn, costMinor: canProfit ? newCost ?? l.product.cost_minor : undefined, retailMinor: retailNow,
                    // The size it has once this is saved.
                    size: (unitId) => (l.fromNowOn && l.unitId === unitId ? lineFactor(l) ?? undefined : undefined),
                  })}
                  typed={l.wholesale}
                  now={wholesale.nowOf(l.product.id)}
                  onTyped={(next) => patch(i, { wholesale: next })}
                  onList={(list) => setDraft((d) => ({ ...d, wholesaleList: list.id, lines: d.lines.map((x) => (x.wholesale ? { ...x, wholesale: forOtherList(x.wholesale, typedFor({ kind: 'one', list, on: [] })) } : x)) }))}
                  showErrors={flagged}
                />
              </ul>
            )}
            <fieldset className="line-shops">
              <legend className="field-label">Quantity bought per branch ({unitWords(pack?.unit ?? l.product.unit)})</legend>
              {branches.map((b, nth) => {
                const id = b.id ?? '';
                // Issue #967: the stock there now and after this purchase, only where the person reads stock; the amount for the
                // branch only for who reads profit there (the gate of #821).
                const read = stockOf[i];
                const live = read?.data !== undefined && !entries.offlineMode && !read.isError ? read.data : undefined;
                // This form's own read counts as saved too once it is no longer live, when it is the newer one.
                const kept = live || !(entries.offlineMode || read?.isError) ? null : newerStock(savedStock(l.product.id, id), read?.data, id, read?.dataUpdatedAt);
                const stock = holdsAt(me, 'retail.stock.read', id)
                  ? branchStockAfter(lines, l.product.id, live ?? (kept ? { stock_by_branch: [{ branch_id: id, qty: kept.qty }] } : undefined), id, deliveredInto(replaces, l.product.id, id)) : null;
                // A saved quantity may be from before the delivery being edited, so what the edit makes of it is not known.
                if (stock && kept && deliveredInto(replaces, l.product.id, id) !== 0) stock.after = null;
                const amount = worthShown ? branchAmount(l, id) : null;
                const last = stock ? (stock.after ?? stock.now) : 0;
                const hintId = `q-${i}-${id}-hint`;
                const reads = holdsAt(me, 'retail.stock.read', id);
                return (
                  <div key={id}>
                    {/* A line held only by its quantities: its first box leads a press of Save to the line, and is marked wrong once the
                        line's flag shows (review of #1208). */}
                    <Stepper id={`q-${i}-${id}`} label={branchLabel(b)} name={`${l.product.description ?? ''}, ${branchLabel(b)}`} inputMode="decimal"
                      needed={nth === 0 && qtyHeld} invalid={nth === 0 && qtyHeld && flagged}
                      value={l.qtyByBranch[id] ?? ''} describedBy={nth === 0 && qtyHeld && flagged ? `line-problem-${i}` : stock || amount !== null ? hintId : undefined}
                      onChange={(v) => patch(i, { qtyByBranch: { ...l.qtyByBranch, [id]: v } })} />
                    {/* Issue #1048: where the person reads stock, the hint is a block two lines high from the first draw, held
                        empty while the stock is read or when no stock comes (no row, a failed read), so the card and Add an item
                        under it never change height, whether the stock arrives on one line, wraps to two at 360px, or never comes. */}
                    {!stock && amount === null && reads && <p className="hint stock-hint" aria-hidden="true" data-testid={`branch-stock-${i}-${id}-held`}>{'\u00a0'}</p>}
                    {(stock || amount !== null) && (
                      <p className={reads ? 'hint stock-hint' : 'hint'} id={hintId} data-testid={`branch-stock-${i}-${id}`} aria-live="polite">
                        {stock && <>{kept ? 'In stock' : 'In stock now'} <span className="num">{showQty(qtyString(stock.now))}</span>{kept && ` ${Math.abs(stock.now) === 1000 ? unitWord(l.product.unit) : unitWords(l.product.unit)}, as of ${asOfWords(kept.at)}`}{stock.after !== null && <> · after this <span className="num">{showQty(qtyString(stock.after))}</span></>}{!kept && ` ${Math.abs(last) === 1000 ? unitWord(l.product.unit) : unitWords(l.product.unit)}`}</>}
                        {stock && amount !== null && ' · '}
                        {amount !== null && <>Amount <Money minor={amount} /></>}
                      </p>
                    )}
                  </div>
                );
              })}
            </fieldset>
            {entry.notes(`${l.product.id}-${i}`)}
            <p>
              <Amounts>{newSell !== null && newSell !== l.product.sell_minor ? `Sell price will change from ${money(l.product.sell_minor ?? 0)} to ${money(newSell)}.` : 'Sell price stays the same.'}</Amounts>
              <Amounts>{canProfit && newCost !== null && l.product.cost_minor !== undefined && newCost !== l.product.cost_minor ? ` Last paid will change from ${money(l.product.cost_minor)} to ${money(newCost)}.` : ''}</Amounts>
            </p>
            {flagged && <p className="rt-flag" id={`line-problem-${i}`} data-testid={`line-problem-${i}`}>{problems[i]}</p>}
          </div>
        );
      })}
      </div>}
      {/* Issue #1048: the next item is added right here; the cursor lands in the new line's quantity for the branch in use, or,
          with none chosen at the top or that box not drawn, the first quantity box the line has. */}
      <AddItemBelow picker="restock-search" lines={lines.map((l) => l.product.id ?? '')} focus={(i) => {
        const want = `q-${i}-${here ?? ''}`;
        // The first input whose id starts q-<line>- is, on purpose, the first branch's quantity box the line draws (q-1- never
        // matches q-10-); a new input with that prefix drawn before it would have to change this.
        return (here && document.getElementById(want)) ? want : document.querySelector(`input[id^="q-${i}-"]`)?.id ?? want;
      }} />

      {dateLater && boughtOn}
      <div data-tour="restock-paid">
        <HowPaid id="purchase-method" required ways={METHODS} value={method} onChange={setMethod} />
        {method === 'credit' && <p className="hint">The supplier is owed this. Pay them later from Money, {WORDS.whatIOweSuppliers}.</p>}
      </div>

      {/* Issue #821: who reads profit at every branch on the form sees what the delivery should sell for; anyone else hears the
          total cost, which the button shows (issue #1508). */}
      {worthShown ? (
        <div className={lines.length > 0 ? undefined : 'visually-hidden'}>
          <div className="rt-total rt-total-figures" aria-live="polite" data-testid="restock-total"><DeliveryWorth paid={restockTotal(lines)} worth={lines.length ? restockWorth(lines) : undefined} label="This delivery" percent /></div>
        </div>
      ) : (
        <p className="visually-hidden" aria-live="polite" data-testid="restock-total">Total cost <Money minor={restockTotal(lines)} /></p>
      )}
      {/* Issue #1508: what a purchase may need is one row each, as on Sell; the Supplier stays last, right before Save (issue #1045). */}
      <FoldedRows label="More about this purchase">
        <FoldedRow label="Receipt photo" forced={photoRefused} value={receiptRowValue(receipt, entries.offlineMode)}>
          <ReceiptPhotoChoice id="restock-receipt" file={receipt} onChange={setReceipt} onRefused={setPhotoRefused} />
        </FoldedRow>
        {lines.length > 0 && (
          <ClearForm row {...thisEntry} note={dayNote(body, purchasedOn, today, entries.offlineMode, 'purchased_on')}>Clear this purchase</ClearForm>
        )}
      </FoldedRows>
      <div data-tour="restock-supplier">
      {/* Issue #1045: the supplier comes last, after the items, just before Save; it is asked for only once Save is pressed.
          Issue #1049 (ADR-138): it is the shared data picker, every supplier A to Z, typed filters, "+ Add a supplier" last. */}
      <DataPickerWithAdd
        id="supplier"
        label="Supplier"
        thing="supplier"
        things="suppliers"
        placeholder="Choose the supplier"
        empty="No suppliers yet."
        ask="Ask the owner to add a supplier first."
        // Issue #1095: a chosen id the list no longer holds (an offline supplier's temporary id once the outbox sent it) is named
        // in plain words, never shown raw; the draft keeps the id, so what is saved is unchanged.
        missing="Supplier no longer listed"
        options={supplierOptions(allSuppliers, supplierId).map((x) => ({ value: x.id ?? '', label: x.active === false ? `${x.name ?? ''} (switched off)` : x.name ?? '' }))}
        value={supplierId}
        onChange={setSupplierId}
        // Issue #1055 (ADR-153): offline a new supplier is kept on the phone with the delivery; an edit stays online only.
        canAdd={canUse(me, 'suppliers') && (keepsSupplier || !entries.offlineMode)}
        // Never on leaving the field, only once Save is pressed: the supplier is settled last.
        error={tried ? supplierProblem : null}
        loading={suppliers.data === undefined}
        // Offline a refetch fails while the phone still holds the list it kept (read-cache.ts): the kept list is offered, so a
        // delivery kept on the phone can still name its supplier; a list never read says why, beside any added here (issue #1584).
        load={suppliers}
        // Issue #1348: the name typed in the add sheet is kept with this form's draft, for this person in this tab.
        keep={`supplier:${draftName ?? `restock:${me.user_id ?? ''}`}`}
        form={(done, cancel) => (
          <AddByName
            id="supplier-add"
            keep={`supplier:${draftName ?? `restock:${me.user_id ?? ''}`}`}
            onCancel={cancel}
            add={{
              label: 'Add a supplier',
              name: 'Name of the new supplier',
              send: 'Add supplier',
              maxLength: 120,
              create: async (name): Promise<Supplier & { keptWords?: string }> => {
                if (!keepsSupplier) return retail.createSupplier({ name });
                const a = await addSupplier({ body: { name }, shown: { name, active: true } }, (ref) => retail.createSupplier({ name, client_ref: ref }));
                return a.kept ? { ...a.row, keptWords: keptWords(a.kept) } : a.row;
              },
              onAdded: (x: Supplier & { keptWords?: string }) => {
                // Kept on the phone (issue #1055): listed from the outbox until it is sent, never put in the server's list.
                if (x.keptWords) {
                  const is = done({ value: x.id ?? '', label: x.name ?? '' });
                  if (is === 'chosen') show(x.keptWords, 'info');
                  else sayLate(lateWords(is, nowOnPhone(x.name)));
                  return;
                }
                queryClient.setQueryData<Supplier[]>(['retail', 'suppliers'], (was) => was && [...was.filter((y) => y.id !== x.id), x]);
                void queryClient.invalidateQueries({ queryKey: ['retail', 'suppliers'] });
                const is = done({ value: x.id ?? '', label: x.name ?? '' });
                if (is === 'chosen') show(`Added the supplier ${x.name ?? ''}.`, 'success');
                else sayLate(lateWords(is, nowIn(x.name, 'suppliers')));
              },
            }}
          />
        )}
      />
      </div>
      {/* What saving does to the prices, never cut: on a phone right over Save (issue #1407). */}
      {phone && <Hint full>{pricesChange('above')}</Hint>}
      <Problem error={save.error} />
      {/* Issue #1045 (review of #1046): Save carries the live total cost, as Record sale does (docs/ui-rules.md rule 6), so it is in
          view when the supplier, the last field, is chosen; a delivery that cost nothing (free samples) shows no amount. The bar has
          the sale's look. data-restock-save is what the form's press capture looks for, never the tour anchor beside it. */}
      <ActionBar>
        <SaveButton {...thisEntry} button={
          <BusyButton type="submit" className="rt-primary" data-tour="restock-save" data-restock-save="" busy={save.isPending} notReady={blocked}>
            <ActionWords amount={buttonAmount(restockTotal(lines))}>{replaces ? 'Save changes' : 'Save the purchase'}</ActionWords>
          </BusyButton>
        } />
      </ActionBar>

      {toast}
    </form>
  );
}

/**
 * "Sell price changed from UGX 1,200 to UGX 1,400." for each line whose price moved (#112 item 11); a carton line's last paid
 * reads "from UGX 3,000 a piece to UGX 3,500 a piece (UGX 70,000 a carton of 20)" (#1110).
 */
export function priceChanges(p: Purchase, before: RestockContext['before'], showCost: boolean): string[] {
  return (p.lines ?? []).flatMap((l) => {
    const was = before[l.product_id ?? ''] ?? {};
    const out: string[] = [];
    if (l.sell_minor !== undefined && was.sell !== undefined && l.sell_minor !== was.sell) {
      out.push(`${l.description}: sell price changed from ${money(was.sell)} to ${money(l.sell_minor)}.`);
    }
    // Issue #1110: the item's last paid is per piece, so a line bought by the carton is compared by its cost per piece (the
    // carton cost over this delivery's size, rounded half up as the server does) and both sides name the piece.
    const packed = l.unit_id !== undefined && l.unit_cost_minor !== undefined && l.unit_factor !== undefined;
    const now = packed ? baseCostMinor(l.unit_cost_minor ?? 0, l.unit_factor) : l.cost_minor;
    if (showCost && now !== undefined && was.cost !== undefined && now !== was.cost) {
      const each = packed ? ` a ${unitWord(l.base_unit) || 'piece'}` : '';
      const pack = packed ? ` (${money(l.unit_cost_minor ?? 0)} a ${unitWord(l.unit) || 'pack'} of ${showQty(l.unit_factor ?? '')})` : '';
      out.push(`${l.description}: last paid changed from ${money(was.cost)}${each} to ${money(now)}${each}${pack}.`);
    }
    return out;
  });
}

export function RestockSaved({ purchase, context, onNew }: { purchase: Purchase; context: RestockContext; onNew?: () => void }) {
  const changes = priceChanges(purchase, context.before, useProfitAccess());
  const count = (purchase.lines ?? []).length;
  const { me, chooseBranch } = useStaff();
  // The first store (keeps goods, sells none) this purchase put stock into.
  const into = new Set((purchase.lines ?? []).flatMap((l) => (l.qty_by_branch ?? []).map((q) => q.branch_id)));
  const store = (me.branches ?? []).find((b) => b.id && into.has(b.id) && b.stocks_goods !== false && b.sells_goods === false);
  return (
    <section aria-label="Purchase saved">
      <h2>Purchase saved{purchase.purchase_no ? ` (${purchase.purchase_no})` : ''}</h2>
      <p>
        From {context.supplierName || 'no supplier'}, bought on {showDate(purchase.purchased_on)}: {count} {count === 1 ? 'item' : 'items'}, total cost{' '}
        <Amounts>{money(purchase.total_minor ?? 0)}</Amounts>.
      </p>
      {/* Issue #1145 (ADR-171): one tinted note with how many items now sell below cost or the minimum profit; the list is a tap away. */}
      {purchase.id && <PricesToCheckNote deliveryId={purchase.id} />}
      {(purchase.lines ?? []).filter((l) => l.size_kept && l.size_kept_note).map((l) => (
        <Note key={`kept-${l.id}`}>{`${l.description}: ${l.size_kept_note}`}</Note>
      ))}
      {(purchase.lines ?? []).some((l) => l.unit) && (
        <ul>
          {(purchase.lines ?? []).filter((l) => l.unit).map((l) => (
            <li key={l.id}>{l.description}: {qtyWords(l.unit_qty_total ?? '0', l.unit)} at <Amounts>{money(l.unit_cost_minor ?? 0)}</Amounts> each</li>
          ))}
        </ul>
      )}
      {changes.length > 0 ? (
        <ul>{changes.map((c) => <li key={c}>{c}</li>)}</ul>
      ) : !purchase.wholesale?.prices?.some((p) => !p.newer_kept) && (
        // Issue #1625: the wholesale price that changed is said below, and is enough.
        <p>No price changed.</p>
      )}
      <WholesaleSavedNote saved={purchase.wholesale} />
      {/* Issue #1881: the staff are told what came in and which prices changed while it is fresh: the whole purchase, every shop in it. */}
      {purchase.id && holdsAt(me, PURCHASE_CREATE, undefined) && <OnlineOnly what="Sending a purchase to staff"><SendToStaff purchase={purchase} everyShop /></OnlineOnly>}
      {/* Issue #700: the next jobs. Goods bought into a store are moved to a shop from that store, so the store is chosen first. */}
      {/* Buy more stock stays the primary: a clear form here, or Buy stock where the purchase is only shown. */}
      <NextSteps at="buyDone" lead steps={[
        onNew ? { label: 'Buy more stock', onClick: onNew } : { label: 'Buy more stock', screen: 'restock', to: '/staff/retail/restock' },
        { label: 'Move to the shop', screen: 'transfer', to: '/staff/retail/transfer', onClick: () => chooseBranch?.(store?.id ?? ''), show: store !== undefined && chooseBranch !== undefined && holdsAt(me, TRANSFER, store.id) },
        { label: 'My stock', screen: 'stock', to: '/staff/retail/stock' },
      ]} />
    </section>
  );
}

/**
 * A voided restock entered again (issue #351): the form opens with its lines, supplier, date and payment, in a draft of its own, and
 * a line says which restock it replaces. Nothing is saved until the person saves it.
 */
export function Again({ purchaseId, onSaved, edit = false, onEdited }: {
  purchaseId: string;
  onSaved: (p: Purchase, context: RestockContext) => void;
  edit?: boolean;
  /** An edit saved (issue #830); a delivery found voided already is entered again instead and ends in onSaved. */
  onEdited?: (p: Purchase, context: RestockContext) => void;
}) {
  const { me } = useStaff();
  const loaded = useQuery({
    queryKey: ['retail', edit ? 'restock-edit' : 'restock-again', purchaseId],
    queryFn: async () => {
      const purchase = await retail.getPurchase(purchaseId);
      const products = await Promise.all((purchase.lines ?? []).map((l) => retail.getProduct(l.product_id ?? '')));
      // Edit keeps the delivery's own date, as the old app did; the date warning says when that day may be banked.
      const draft = redraftOf(purchase, products);
      return { purchase, draft: edit && purchase.purchased_on ? { ...draft, purchasedOn: purchase.purchased_on } : draft };
    },
    gcTime: 0,
  });
  if (loaded.isPending) return <p className="loading">Loading</p>;
  if (!loaded.data) return <Problem error={loaded.error} />;
  const { purchase } = loaded.data;
  // One name for the whole visit (review of #1567): a delivery opened to edit and then found voided, by a colleague or by the edit itself when
  // its answer was lost, keeps what was typed and its key, which the server never records twice.
  const draftName = `restock-${edit ? 'edit' : 'again'}:${me.user_id ?? ''}:${purchaseId}`;
  // Issue #830: Edit a delivery that is still recorded; one voided already is entered again as before.
  if (edit && purchase.status !== 'voided') {
    return (
      <>
        <Note>
          You are editing delivery {purchase.purchase_no}. Change what was wrong, then save. The old entry is kept in Past purchases, marked Voided, and the new one says it replaces it.
        </Note>
        <RestockForm draftName={draftName} initial={loaded.data.draft} onSaved={onEdited ?? onSaved} again replaces={purchase} />
      </>
    );
  }
  return (
    <>
      <Note>
        You are entering purchase {purchase.purchase_no} again{purchase.status === 'voided' ? ', which you voided' : ''}. Check each quantity, unit and price, then save.
      </Note>
      <RestockForm draftName={draftName} fixSearch={edit ? { edit: purchaseId } : { again: purchaseId }} fromEdit={edit} edited={edit ? purchase : undefined} initial={loaded.data.draft} onSaved={onSaved} again />
    </>
  );
}

export function RestockPage() {
  const [done, setDone] = useState<{ purchase: Purchase; context: RestockContext } | null>(null);
  useFromTheTop(done);
  // Also the drafts of Buy again and of a correction, each under a name of its own.
  useWhenRestored((name) => /^restock(-again|-edit)?:/.test(name), () => setDone(null));
  const [round, setRound] = useState(0);
  const { again, edit } = useRouterState({ select: (state) => state.location.search }) as { again?: string; edit?: string };
  const navigate = useNavigateHere();
  const phone = useIsPhone();
  const past = <Link className="link-row" data-tour="restock-past" to="/staff/retail/restocks">Past purchases, to correct a mistake<RowChevron /></Link>;
  return (
    <Gate screen="restock" title={WORDS.buyStock}>
      {!phone && past}
      {done ? (
        <RestockSaved purchase={done.purchase} context={done.context} onNew={() => { setDone(null); setRound((n) => n + 1); }} />
      ) : typeof edit === 'string' && edit !== '' ? (
        // Issue #830: as in the old app, saving an edit goes back to the list, where the new delivery names the one it replaces.
        <Again key={`edit:${edit}`} purchaseId={edit} edit onEdited={() => void navigate({ to: '/staff/retail/restocks' })} onSaved={(purchase, context) => setDone({ purchase, context })} />
      ) : typeof again === 'string' && again !== '' ? (
        <Again key={`again:${again}`} purchaseId={again} onSaved={(purchase, context) => setDone({ purchase, context })} />
      ) : (
        <RestockForm key={round} onSaved={(purchase, context) => setDone({ purchase, context })} />
      )}
      {/* On a phone the pages beside a form come after it (issue #1407, as rule 52 has it for a list). */}
      {phone && <p>{past}</p>}
    </Gate>
  );
}

export const Route = createLazyRoute('/staff/retail/restock')({ component: RestockPage });
