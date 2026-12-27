import { HowPaid, type PaidWay } from '../../../app/ui/HowPaid';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createLazyRoute, useNavigate, useSearch } from '@tanstack/react-router';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { LIST_PRICE_KEYS, RETAIL_CURRENCY, RetailError, retail, type Category, type Product, type QuickAdd, type QuickAddRequest, type Unit } from '../../../api/retail';
import { branchLabel } from '../../../auth/branch';
import { plural } from '../../../app/glossary';
import { BusyButton } from '../../../app/ui/BusyButton';
import { EmptyChoice } from '../../../app/ui/EmptyChoice';
import { Field, FieldsNeededNote, focusFirstMissing } from '../../../app/ui/Field';
import { MoneyAmountInput } from '../../../app/ui/MoneyInput';
import { Hint } from '../../../app/ui/Hint';
import { Segmented } from '../../../app/ui/Segmented';
import { parseMinor } from '../../../components/money';
import { useOffline, useOnline } from '../../../offline/offline-context';
import { NamingHints } from './naming-hints';
import { isKept, keptWords } from '../../../offline/entries';
import { KeptOnPhone, refusedForCertain, useEntrySave } from '../../../offline/keep-entry';
import type { OutboxItem } from '../../../offline/outbox';
import { useStaff } from '../context';
import { CategoryPicker } from './category-picker';
import { ExistsPanel, existingOf, type ExistingItem } from './catalogue-names';
import { newIdempotencyKey } from './idempotency';
import { PhotoChoice, sendNewPhoto } from './item-photo';
import { parseCount, qtyString, showQty } from './maths';
import { PacksTurnOn } from './catalogue-packs';
import { NewItemPackages, forSmallest, newPackageRow, oneOf, packErrorOf, packageAsUnit, packsToSend, rowPieces, rowProblem, type PackageRow } from './new-item-packs';
import { perPieceMinor } from './ladder-state';
import { ADD_NEEDS_COST, UNITS, branchesWhere, canUse, capabilityOn, holds, holdsAt } from './permissions';
import { packPriceMinor, spellingsOf } from './units-state';
import { UnitPicker } from './unit-picker';
import { QuickAddedNext } from './next-steps';
import { useNoItemsYet } from './first-items';
import { SupplierField, useSuppliers } from './purchasing-ui';
import { WholesaleRow, WholesaleSavedNote, useWholesale } from './wholesale-fields';
import { forOtherList, pricesToSend, typedFor, wholesaleHold, type TypedPrices, type WholesaleUnit } from './wholesale-state';
import { FoldedRows } from '../../../app/ui/FoldedRow';
import { ScreenLink } from './screen-link';
import { ActionBar, ActionWords } from '../../../app/ui/ActionBar';
import { Gate, Problem, buttonAmount, money, useIsPhone, useProfitAccess, useStockingBranch } from './ui';
import { Amounts } from '../../../components/Amounts';

// Quick add (issue #632): a shop owner needed nine steps on four screens to add one item and its stock. One form and one tap. Since
// issue #1161 (ADR-174, the owner's layout of 16 Dec 2026), top to bottom: the name, the Category (General unless chosen, issue #1153, ADR-181), the unit (Piece), the
// cost per piece and the selling price per piece (both needed: every item comes in bought, so only someone who sees buying prices
// adds items), how many pieces at each shop this person may stock (one box per shop), how it is paid (Cash, Mobile money, On credit with
// its supplier, or Stock I had before using the app), then optional boxes or cartons and a photo. One request
// (POST /retail/quick-add, ADR-101) makes the item and adds each shop's pieces; bought, it is one purchase whose share at each
// shop leaves that shop's own till, or is owed to the supplier. A name already in the list offers to use that item and just add
// the pieces. Offline, an item with stock it had, at one shop, with no packages or photo, is kept on the phone (ADR-153).

export const QUICK_ADD = 'Quick add';
/** Issue #1055: Quick add needs the internet, said before anything is typed, with where a new item can be added offline. */
export const QUICK_ADD_OFFLINE_BEFORE = 'You are offline. Quick add needs the internet. To add an item now, use Not in the list? Add it here on Sell or Buy stock: it is kept on this phone.';
export const quickAddOffline = (button = 'Add') => `You are offline. Quick add needs the internet. Connect, then tap ${button} again.`;
/** Issue #1055, last slice (ADR-153); issue #1161: what is kept on the phone offline, said before anything is typed. */
export const QUICK_ADD_KEPT = 'You are offline. Stock you had before using the app, at one shop, is kept on this phone; the item can be sold at once. It is sent when the phone is back online. Paying for stock, several shops, packages and a photo need the internet.';
/** Review of #1058: a photo chosen before the network dropped is never kept on the phone, and that is said. */
export const PHOTO_NOT_KEPT = 'The photo was not kept on this phone. Add it on Items once the item is sent.';
/** Said at Add when an offline Quick add has what only the internet can do. */
export const QUICK_ADD_EXTRAS_OFFLINE = 'Paying for stock, several shops, packages and a photo need the internet. Choose Stock I had before using the app at one shop, with no packages or photo, to keep the item on this phone now, or add it when the phone is back online.';
/** Issue #1153 (ADR-181): the category left alone is General, said under the field. */
export const GENERAL = 'General';
export const GENERAL_HINT = 'Leave it on General if you are not sure. You can change it later.';
export const GENERAL_OFF = 'The General category is switched off. Choose a category.';
export const NO_PLACE = 'You have no branch where you can add stock.';
export const NO_COUNT_HERE = 'The item is added with no stock. Ask your manager to add its stock.';
export { ADD_NEEDS_COST };

const COUNT = 'retail.stocktake.commit';
const BUY = 'retail.purchase.create';
const PRICE = 'retail.price.edit';
/** Issue #1161: how the stock came in; every add with pieces is a purchase unless the shop already had it. */
export type PaidWith = 'cash' | 'mobile_money' | 'credit' | 'had';
export const HAD_BEFORE = 'Stock I had before using the app';
export const PAID_WITH: PaidWay<PaidWith>[] = [
  { value: 'cash', label: 'Cash' },
  { value: 'mobile_money', label: 'Mobile money' },
  { value: 'credit', label: 'On credit' },
  { value: 'had', label: HAD_BEFORE, wide: true },
];
const ACCOUNT: Record<'cash' | 'mobile_money', string> = { cash: 'Cash', mobile_money: 'Mobile money' };
/** The piece unit a shop may already have, lower case, in the order the server prefers them (the one list, issue #698). */
const PIECE_NAMES = spellingsOf('piece');

/** The shop's piece unit, which the form starts with; undefined when the shop has none yet (the server makes Piece). */
/**
 * Issue #1153 (ADR-181): the category an item goes under when none is chosen, as the server names it (General, any case). A
 * new shop has none, so the field offers General and the server makes it with the first item.
 */
export function generalCategory(categories: Category[]): Category | undefined {
  return categories.find((c) => (c.name ?? '').trim().toLowerCase() === 'general');
}

export function pieceUnit(units: Unit[]): Unit | undefined {
  const active = units.filter((u) => u.active !== false);
  return PIECE_NAMES.map((n) => active.find((u) => (u.name ?? '').trim().toLowerCase() === n)).find((u) => u !== undefined);
}

/**
 * The line said once Add has worked, naming the shop the stock went to (issue #728): "Added 600 pieces at Test Store. Test bulb is
 * saved.", or for an item already in the list what was added there and what it has now. Issue #1161: split across shops, each
 * shop with its pieces ("Added 10 pieces at Test Shop and 5 at Test Store.").
 */
export function addedLine(done: QuickAdd, where: string | ((branchId: string) => string)): string {
  const name = done.description ?? 'The item';
  const nameOf = (id: string) => (typeof where === 'string' ? where : where(id));
  if (done.qty === undefined) return `${name} added.`;
  const of = (qty: string | undefined) => `${qty ?? ''} ${done.unit && Number(qty) !== 1 ? plural(done.unit) : (done.unit ?? '')}`.trim();
  const shops = done.shops ?? [];
  if (shops.length > 0) {
    const parts = shops.map((s, i) => `${i === 0 ? of(s.qty) : s.qty} at ${nameOf(s.branch_id ?? '')}`);
    const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
    return done.item_made ? `Added ${list}. ${name} is saved.` : `Added ${list} of ${name}.`;
  }
  const at = nameOf(done.branch_id ?? '');
  return done.item_made ? `Added ${of(done.qty)} at ${at}. ${name} is saved.` : `Added ${of(done.qty)} of ${name} at ${at}. ${of(done.total_qty)} there now.`;
}

// The last category chosen on Quick add, per business (the host, or the dev server's tenant), person and shop (issue #688), kept
// the way range-state.ts keeps the Home range; blocked storage only means the category is asked for again.
// JUSTIFICATION-A3: the issue asks to remember the last category per person and shop; no existing store carries it.
const groupKey = (userId: string, branchId: string) =>
  `bms.quickAddGroup.${import.meta.env.DEV && import.meta.env.VITE_DEV_TENANT ? import.meta.env.VITE_DEV_TENANT : window.location.hostname}.${userId}.${branchId}`;

export function readLastGroup(userId: string, branchId: string): string | null {
  try { return window.localStorage.getItem(groupKey(userId, branchId)); } catch { return null; }
}

export function writeLastGroup(userId: string, branchId: string, categoryId: string): void {
  try { window.localStorage.setItem(groupKey(userId, branchId), categoryId); } catch { /* asked for again next time */ }
}

/** The fetch never reached the server: no status and no problem body. */
function unreachable(error: unknown): boolean {
  return error instanceof TypeError || (error instanceof RetailError && error.status === 0);
}

/** The answer was lost; `button` is the one that sends again, since Add is off while the name panel shows (issue #641). */
export const notSureLine = (button = 'Add') => `We could not tell whether this was saved. Tap ${button} again: it sends exactly the same, and it is never added twice.`;

/** Issue #1161: the package the goods were bought in, its price and the thousandths of a piece one holds. */
export type BoughtIn = { unitId: string; priceMinor: number; milli: number };

/**
 * Issue #1161: what one shop's pieces cost, in minor units. Bought by the carton, the whole cartons are at the carton price and
 * only the pieces left over at the piece cost, as the server books it (the rule of #716: never 100,008 for 100,000).
 */
export function shareMinor(milli: number, costMinor: number, level: BoughtIn | null = null): number {
  const whole = level && level.milli > 0 ? Math.floor(milli / level.milli) : 0;
  return whole * (level?.priceMinor ?? 0) + Math.round(((milli - whole * (level?.milli ?? 0)) * costMinor) / 1000);
}

/** Issue #1161: each shop's pieces as typed, empty read as 0; null for a shop whose box is not a number. */
export function sharesOf(places: { id?: string }[], typed: Record<string, string>): { branchId: string; milli: number | null }[] {
  return places.map((b) => {
    const text = (typed[b.id ?? ''] ?? '').trim();
    return { branchId: b.id ?? '', milli: text === '' ? 0 : parseCount(text) };
  });
}

export function QuickAddForm({ initialName = '', onSell, firstItem = false, emptyShop = false }: {
  /** What the name starts with: on Sell's not-found, what was typed in the search. */
  initialName?: string;
  /** Opens Sell with the item on the sale, at the branch its stock was added at. */
  onSell?: (productId: string, branchId: string) => void;
  /** The shop had no item when the form opened (issue #1153): once added, Sell it is the one primary step. */
  firstItem?: boolean;
  /** The shop has no item now (issue #1153, ADR-180): how it is paid starts on Stock I had before using the app. */
  emptyShop?: boolean;
}) {
  const profit = useProfitAccess();
  // Issue #1161 (ADR-174): no buying price, no new item; the server refuses it too (add_item_needs_buying_prices).
  if (!profit) return <p role="status" className="alert alert-info" data-testid="qa-needs-cost">{ADD_NEEDS_COST}</p>;
  return <QuickAddFields initialName={initialName} onSell={onSell} firstItem={firstItem} emptyShop={emptyShop} />;
}

function QuickAddFields({ initialName, onSell, firstItem, emptyShop }: { initialName: string; onSell?: (productId: string, branchId: string) => void; firstItem: boolean; emptyShop: boolean }) {
  const { me } = useStaff();
  const online = useOnline();
  const navigate = useNavigate();
  // Issue #1055, last slice (ADR-153): with offline support, Quick add is kept on the phone offline under its key, and its new
  // item under a temporary id (the key's own value), so it is sold and bought at once and made once however often it is sent.
  const keeps = useOffline() !== null;
  const entries = useEntrySave();
  const [extrasOffline, setExtrasOffline] = useState(false);
  const queryClient = useQueryClient();
  const here = useStockingBranch();
  const categories = useQuery({ queryKey: ['retail', 'catalogue', 'categories'], queryFn: () => retail.listCategories() });
  const units = useQuery({ queryKey: ['retail', 'catalogue', 'units'], queryFn: () => retail.listUnits() });
  // Where the stock goes: every branch that keeps goods where this person may add stock, stores too; the branch in use first.
  const reachable = branchesWhere(me, COUNT).filter((b) => b.id && b.stocks_goods !== false);
  const places = [...reachable.filter((b) => b.id === here.branchId), ...reachable.filter((b) => b.id !== here.branchId)];
  const mayCount = places.length > 0;
  const [name, setName] = useState(initialName.trim());
  const [sell, setSell] = useState('');
  const [cost, setCost] = useState('');
  // Issue #1613 (ADR-243): the wholesale prices typed, and the list they go in when the shop has several.
  const [wholesaleList, setWholesaleList] = useState<string>();
  const [wholesaleTyped, setWholesaleTyped] = useState<TypedPrices>({});
  const wholesale = useWholesale(wholesaleList);
  // Issue #1161: the one buying price is typed per piece or per package (a row's key); the app divides, never the owner.
  const [buyPer, setBuyPer] = useState(0);
  // Issue #1161: the pieces typed for each shop, by branch id.
  const [typed, setTyped] = useState<Record<string, string>>({});
  // Issue #1161: boxes, cartons or rolls, asked right after the unit (issue #1508); their cost is pieces times the cost per piece.
  const [inPackages, setInPackages] = useState<'no' | 'yes'>('no');
  const [packRows, setPackRows] = useState<PackageRow[]>([newPackageRow(1)]);
  const shop = places[0]?.id ?? here.branchId ?? '';
  // The category last chosen here, from the first render on; checked against the list once it is read (below).
  const [categoryId, setCategoryId] = useState(() => readLastGroup(me.user_id ?? '', shop) ?? '');
  const [unitId, setUnitId] = useState('');
  const [photo, setPhoto] = useState<File | null>(null);
  const mayBuyAny = places.some((b) => holdsAt(me, BUY, b.id ?? ''));
  // Issue #1153 (ADR-180, narrowing ADR-174 decision 5 for an empty shop only): while the shop has no item, what it holds is
  // opening stock and never leaves the till, so how it is paid starts on Stock I had before using the app; once it has an item, Cash
  // again. A choice the person made is never changed under them.
  const paidDefault: PaidWith = emptyShop || !mayBuyAny ? 'had' : 'cash';
  const [paidWith, setPaidWith] = useState<PaidWith>(paidDefault);
  const paidChosen = useRef(false);
  useEffect(() => {
    if (!paidChosen.current) setPaidWith(paidDefault);
  }, [paidDefault]);
  const choosePaid = (next: PaidWith) => {
    paidChosen.current = true;
    setPaidWith(next);
  };
  const [supplierId, setSupplierId] = useState('');
  const suppliers = useSuppliers(supplierId);
  const [showErrors, setShowErrors] = useState(false);
  const [offline, setOffline] = useState(false);
  const [exists, setExists] = useState<ExistingItem | null>(null);
  const [done, setDone] = useState<{ added: QuickAdd; note: string | null } | null>(null);
  // One key per attempt, and the request sent with it. While the answer is not certain (lost, a 5xx, a timeout) both are kept and
  // Add sends exactly that request again, whatever was typed since, so a retry can never add the stock twice; a new key and a new
  // request only once the server has answered for certain (success, or a 4xx refusal).
  const key = useRef(newIdempotencyKey());
  const unsure = useRef<QuickAddRequest | null>(null);
  const [notSure, setNotSure] = useState(false);
  // True while a request may have gone through: every field is locked, so what is shown is what is being sent again.
  const [held, setHeld] = useState(false);
  // True after the server refused for certain (nothing was saved): Start again is offered then, and only then.
  const [refused, setRefused] = useState(false);
  // What the duplicate panel says when no shop has pieces yet.
  const [panelNote, setPanelNote] = useState<string | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const piece = pieceUnit(units.data ?? []);
  // A Piece or a General the owner switched off is never switched back on by the server: the person chooses one instead.
  const pieceOff = piece === undefined && (units.data ?? []).some((u) => u.active === false && (u.name ?? '').trim().toLowerCase() === 'piece');
  // Issue #1153 (ADR-181, amending ADR-174 decision 3): the category is never a detour. Left alone, the item goes under General,
  // as Square, Loyverse and Zoho file an item with no category; the server makes General with the shop's first item (#632). Only
  // a General the owner switched off makes the person choose, as the server would refuse it.
  const general = generalCategory(categories.data ?? []);
  const generalOff = general?.active === false;
  const generalOn = general && !generalOff ? general : undefined;
  const [groupChosen, setGroupChosen] = useState(false);
  useEffect(() => {
    if (groupChosen || categories.data === undefined) return;
    const last = readLastGroup(me.user_id ?? '', shop);
    setCategoryId(categories.data.find((c) => c.id === last && c.active !== false)?.id ?? generalOn?.id ?? '');
  }, [categories.data, generalOn?.id, groupChosen, me.user_id, shop]);
  const chooseCategory = (next: string) => {
    setCategoryId(next);
    setGroupChosen(true);
  };
  // What was said when the person kept an item already in the list instead of a duplicate (someone who may not add stock).
  const [kept, setKept] = useState<string | null>(null);
  // Issue #1055: the Quick add kept on the phone, shown in the form's place until Add another.
  const [keptOnPhone, setKeptOnPhone] = useState<OutboxItem | null>(null);
  const [keptNote, setKeptNote] = useState<string | null>(null);
  // The piece unit is chosen once the units are read, unless the person has chosen another.
  useEffect(() => {
    if (unitId === '' && piece?.id) setUnitId(piece.id);
  }, [piece?.id, unitId]);
  // Review of #1163: what a cleared buying price was typed for, and whether that package is gone or the person changed what the
  // price is per; said under the price until a new one is typed.
  const [costCleared, setCostCleared] = useState<{ was: string; gone: boolean } | null>(null);
  // No focus on Name at opening (issue #642): a tour that starts over the page takes the focus, which is a blur of Name, and its
  // error would show before the person did anything. Add another, Start again and Change the name focus it: the person asked.
  // Review of #1163: in the commit that closes the panel or clears the form, never on a later timer another change can beat.
  const [nameAsked, setNameAsked] = useState(0);
  useEffect(() => {
    if (nameAsked > 0) document.getElementById('qa-name')?.focus();
  }, [nameAsked]);
  const focusName = () => setNameAsked((n) => n + 1);

  const chosenUnit = (units.data ?? []).find((u) => u.id === unitId);
  const unitName = chosenUnit?.name ?? 'Piece';
  const unitProblem = packageAsUnit(chosenUnit);
  const switchedOn = (units.data ?? []).filter((u) => u.active !== false);
  const packsOn = capabilityOn(me, 'retail', UNITS);
  const mayPrice = holds(me, PRICE);
  const packages = packsOn && inPackages === 'yes' ? packRows : [];
  // Per package: the package's row, how many thousandths of a piece one holds, and the piece cost worked out exactly (#716).
  const buyRows = packages.filter((r) => r.unitId !== '' && r.purpose !== 'sell' && rowPieces(packages, r) !== null);
  const perRow = buyRows.find((r) => r.key === buyPer);
  // Review of #1163: the price was typed for a package that is gone (removed, its size cleared, No to packages). It is never read
  // as a price per piece, not even for one render: it counts as not typed, is cleared below, and the person is told.
  const perGone = buyPer !== 0 && perRow === undefined;
  const typedCost = cost.trim() === '' || perGone ? null : parseMinor(cost, RETAIL_CURRENCY);
  const perMilli = perRow ? Number((rowPieces(packages, perRow) ?? 0n) * 1000n) : 0;
  const costMinor = typedCost === null ? null : perRow ? perPieceMinor(typedCost, BigInt(perMilli)) : typedCost;
  const boughtIn: BoughtIn | null = perRow && typedCost !== null ? { unitId: perRow.unitId, priceMinor: typedCost, milli: perMilli } : null;
  const perName = (r: PackageRow | undefined) => (r ? oneOf(switchedOn.find((u) => u.id === r.unitId), 'package') : unitName.toLowerCase());
  // Review of #1163 (finding 1): what the typed price is for. Any change of it (Buying price per, the unit of that package's
  // row, or the package gone) clears the price and says so, so 100,000 a carton is never read as 100,000 a piece, nor the
  // reverse. The last basis is kept in the effect, never written during render (finding 10).
  const basis = perGone ? 'gone' : perRow ? `${perRow.key}:${perRow.unitId}` : 'piece';
  const basisName = perName(perRow);
  const basisWas = useRef({ basis, name: basisName });
  useEffect(() => {
    const was = basisWas.current;
    basisWas.current = { basis, name: basisName };
    if (was.basis === basis) return;
    if (perGone) setBuyPer(0);
    if (cost.trim() === '') return;
    setCost('');
    setCostCleared({ was: was.name, gone: perGone });
  }, [basis, basisName, cost, perGone]);
  const sellMinor = parseMinor(sell, RETAIL_CURRENCY);
  // Issue #1161: the pieces of each shop; the shops given pieces; any box that is not a number holds Add.
  const shares = sharesOf(places, typed);
  const badShare = shares.some((s) => s.milli === null);
  const given = shares.filter((s) => (s.milli ?? 0) > 0);
  const paying = paidWith !== 'had';
  // Bought: only where this person may buy stock, at every shop given pieces, said before Add.
  const cannotBuyAt = paying ? given.filter((s) => !holdsAt(me, BUY, s.branchId)) : [];
  const shopName = (id: string) => branchLabel(places.find((b) => b.id === id) ?? (me.branches ?? []).find((b) => b.id === id)) || 'this shop';
  const totalMinor = costMinor !== null ? given.reduce((t, s) => t + shareMinor(s.milli ?? 0, costMinor, boughtIn), 0) : null;
  // Issue #1613: one price for the single unit and one for each package the item is sold in, whose cost is what was typed or its pieces' cost.
  const wholesaleUnits: WholesaleUnit[] = [
    { id: '', word: oneOf(chosenUnit, 'piece'), costMinor, retailMinor: sellMinor },
    ...packages.filter((r) => r.unitId !== '' && r.unitId !== unitId && r.purpose !== 'buy').map((r) => {
      const holds = rowPieces(packages, r);
      return { id: r.unitId, word: oneOf(switchedOn.find((u) => u.id === r.unitId), 'package'), costMinor: r.key === perRow?.key ? typedCost : costMinor === null || holds === null ? null : shareMinor(Number(holds) * 1000, costMinor),
        retailMinor: r.priceMinor ?? (sellMinor === null || holds === null ? null : packPriceMinor(sellMinor, String(holds))), holds: holds === null ? null : String(holds), ownWords: plural(unitName).toLowerCase() };
    }),
  ];
  const wholesaleIds = wholesaleUnits.map((u) => u.id);
  const wholesalePrices = wholesale.on ? pricesToSend(wholesaleTyped, wholesaleIds) : [];
  // Nothing typed is dropped or put in another list: the save waits until the list they were typed for is there.
  const wholesaleHeld = wholesale.on && wholesaleHold(wholesaleTyped, wholesaleIds, wholesale.state) !== null;
  const countDone = !mayCount || (!badShare && (!paying || given.length > 0));
  const complete = name.trim() !== '' && sellMinor !== null && costMinor !== null && costMinor > 0 && countDone
    && (!pieceOff || unitId !== '') && (categoryId !== '' || !generalOff) && unitProblem === null && packages.every((r) => rowProblem(r, packages) === null)
    && !wholesaleHeld && cannotBuyAt.length === 0 && (paidWith !== 'credit' || supplierId !== '');
  const canAddAnyway = (me.permissions ?? []).includes('core.settings.manage');
  const openLabel = mayCount ? 'Use the existing one and just add stock' : 'Keep the existing one';
  // The button that sends the held request again: Add is off while the name panel shows, so then the panel button that sent it.
  const resend = exists === null ? 'Add' : unsure.current?.duplicate_reason ? 'Add anyway' : openLabel;
  const split = mayCount && given.length > 1;

  // success-screen: the form turns into its added screen (qa-done) with Sell it and Add another
  const add = useMutation({
    meta: { success: ({ added, keptOn }: { added: { item_made?: boolean; description?: string }; keptOn?: OutboxItem }) => (keptOn ? keptWords(keptOn) : `${added?.item_made ? 'Item' : 'Stock of'} ${added?.description || name.trim() || 'the item'} added`), what: 'The item and its stock', key: () => key.current },
    mutationFn: async (extra: { productId?: string; duplicateReason?: string }) => {
      // One shop with pieces (or one shop at all) is the single-shop request of before; two or more are a split.
      const only = given.length === 1 ? given[0] : given.length === 0 && places.length === 1 && !paying ? shares[0] : undefined;
      const stock: Partial<QuickAddRequest> = !mayCount ? {}
        : split ? { shops: given.map((s) => ({ branch_id: s.branchId, qty: qtyString(s.milli ?? 0) })) }
          : only ? { qty: qtyString(only.milli ?? 0), branch_id: only.branchId } : {};
      const body: QuickAddRequest = unsure.current ?? {
          ...(extra.productId
            ? { product_id: extra.productId }
            : {
                description: name.trim(),
                sell_minor: sellMinor ?? 0,
                ...(categoryId ? { category_id: categoryId } : {}),
                ...(unitId ? { unit_id: unitId } : {}),
                ...(extra.duplicateReason ? { duplicate_reason: extra.duplicateReason } : {}),
                ...(packages.length > 0 ? { packs: packsToSend(packages, mayPrice, perRow ? perRow.key : null) } : {}),
                ...(wholesalePrices.length > 0 ? { wholesale_prices: wholesalePrices, ...wholesale.send } : {}),
              }),
          ...(costMinor ? { cost_minor: costMinor } : {}),
          ...stock,
          ...(paying && mayCount && given.length > 0 ? { paid_from: paidWith } : {}),
          ...(paidWith === 'credit' && mayCount && given.length > 0 ? { supplier_id: supplierId } : {}),
          // Bought by the package: the whole packages at its price, as Buy stock records a pack (issue #695, #716).
          ...(paying && mayCount && given.length > 0 && boughtIn && !extra.productId ? { paid_level_unit_id: boughtIn.unitId, paid_level_cost_minor: boughtIn.priceMinor } : {}),
        };
      unsure.current = body;
      // Kept on the phone only with nothing that needs the internet (review of #1058): packages, money and several shops
      // always go online, so a dropped answer never leaves money to leave a till on another day.
      if (keeps && !body.product_id && !body.packs && !body.paid_from && !body.shops) {
        const sent: QuickAddRequest = { ...body, client_ref: body.client_ref ?? key.current };
        unsure.current = sent;
        const shown: Product = {
          id: sent.client_ref, code: 'New item', description: name.trim(), category_id: categoryId || generalOn?.id, unit_id: unitId || piece?.id,
          unit: (units.data ?? []).find((u) => u.id === (unitId || piece?.id))?.name, sell_minor: sellMinor ?? 0,
          cost_minor: costMinor ?? 0, active: true, qty: '0', version: 1,
        };
        const answer = await entries.save({ kind: 'quick-add', body: sent as Record<string, unknown>, key: key.current, branchId: body.branch_id ?? shop, detail: name.trim(), newItem: shown }, () => retail.quickAdd(sent, key.current));
        if (isKept(answer)) return { added: { item_made: true, description: name.trim() } as QuickAdd, note: photo ? PHOTO_NOT_KEPT : null, keptOn: answer.kept };
        const note = answer.item_made ? await sendNewPhoto(answer.product_id ?? '', photo) : null;
        return { added: answer, note };
      }
      const added = await retail.quickAdd(body, key.current);
      // The photo after the item (#617): a failed upload leaves the item and says so under the line.
      const note = added.item_made ? await sendNewPhoto(added.product_id ?? '', photo) : null;
      return { added, note };
    },
    onSuccess: ({ added, note, keptOn }: { added: QuickAdd; note: string | null; keptOn?: OutboxItem }) => {
      if (keptOn) {
        setKeptNote(note);
        key.current = newIdempotencyKey();
        unsure.current = null;
        setHeld(false);
        setKeptOnPhone(keptOn);
        return;
      }
      // Issue #688: the category is remembered once an item is added with it, at the shop the stock went to.
      if (added.item_made && categoryId) writeLastGroup(me.user_id ?? '', added.branch_id ?? shop, categoryId);
      key.current = newIdempotencyKey();
      unsure.current = null;
      setNotSure(false);
      setHeld(false);
      setRefused(false);
      setExists(null);
      setDone({ added, note });
      // The first-run card, the item search, the stock lists and Home all read again with the new item.
      for (const k of [['retail', 'catalogue'], ['retail', 'products'], ['retail', 'stock'], ['retail', 'stocked-branches'], ['retail', 'home'], ...(added.wholesale ? LIST_PRICE_KEYS : [])]) {
        void queryClient.invalidateQueries({ queryKey: k });
      }
    },
    onError: (error) => {
      if (!refusedForCertain(error)) {
        // The request may have gone through: the key and the request are kept for the next tap.
        if (unreachable(error)) setOffline(true);
        else setNotSure(true);
        setHeld(true);
        return;
      }
      // The server refused for certain, so the next attempt is a new request.
      key.current = newIdempotencyKey();
      unsure.current = null;
      setNotSure(false);
      setHeld(false);
      const found = existingOf(error);
      setRefused(!found);
      if (found) setExists({ ...found, mayAddAnyway: found.mayAddAnyway && canAddAnyway });
    },
  });
  // Issue #695: a refused package is shown on its row, as on Add an item.
  const packError = packErrorOf(add.error);

  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    if (add.isPending || exists !== null) return;
    setKept(null);
    setRefused(false);
    if (!complete && unsure.current === null) {
      setShowErrors(true);
      if (form.current) focusFirstMissing(form.current);
      return;
    }
    // Read at the press: the browser's flag does not render the form again when the connection drops.
    const noNetwork = !online || (typeof navigator !== 'undefined' && navigator.onLine === false);
    setExtrasOffline(false);
    // Issue #1055: kept on the phone offline, but never packages, money or several shops, said here before anything is sent.
    if (noNetwork && keeps && unsure.current === null && (packages.length > 0 || (paying && given.length > 0) || split || photo !== null)) return setExtrasOffline(true);
    if (noNetwork && !keeps) return setOffline(true);
    setOffline(false);
    add.mutate({});
  };
  const clearPackages = () => {
    setInPackages('no');
    setPackRows([newPackageRow(1)]);
  };
  const clearTyped = () => {
    setName('');
    setSell('');
    setCost('');
    setBuyPer(0);
    setCostCleared(null);
    setWholesaleTyped({});
    setTyped({});
    clearPackages();
    setPhoto(null);
    setShowErrors(false);
    add.reset();
    focusName();
  };
  /** Start again: everything typed is cleared, after the server said for certain that nothing was saved. */
  const startAgain = () => {
    setGroupChosen(false);
    setUnitId(piece?.id ?? '');
    setRefused(false);
    clearTyped();
  };
  /** Add another: a clear form, keeping the category and how it was paid, so a run of items from one delivery is quick. */
  const another = () => {
    setDone(null);
    clearTyped();
  };

  if (keptOnPhone) {
    return (
      <>
        {keptNote && <p role="status" className="alert alert-warning" data-testid="qa-photo-not-kept">{keptNote}</p>}
        <KeptOnPhone item={keptOnPhone} newLabel="Add another" onNew={() => { setKeptOnPhone(null); setKeptNote(null); another(); }} />
      </>
    );
  }
  if (done) {
    // The branch the server added the stock at, from its answer: never the boxes, which a retry may have left elsewhere.
    const at = done.added.branch_id ?? '';
    const atName = branchLabel((me.branches ?? []).find((b) => b.id === at));
    const sellsThere = (me.branches ?? []).some((b) => b.id === at && b.sells_goods !== false);
    // Sell it only where this person may sell: the sale waits for that branch to be the one in use. Split, there is no one shop.
    const stocked = at !== '' && done.added.qty !== undefined && Number(done.added.qty) > 0;
    const canSell = onSell && canUse(me, 'sale') && holdsAt(me, 'retail.sale.create', at) && sellsThere && stocked;
    // Someone who sells, but not at this branch (or at a store), is told why there is no Sell it, rather than left waiting.
    const notHere = onSell && canUse(me, 'sale') && stocked && !canSell;
    const paidFrom = done.added.paid_from;
    const shopsPaid = (done.added.shops ?? []).filter((s) => s.paid_minor !== undefined);
    return (
      <section className="rt-card stack" aria-labelledby="qa-done">
        <p id="qa-done" role="status" className="alert alert-success" data-testid="qa-done">{addedLine(done.added, (id) => branchLabel((me.branches ?? []).find((b) => b.id === id)))}</p>
        {paidFrom && done.added.paid_minor !== undefined && (
          <p className="hint" data-testid="qa-paid">
            <span className="num"><Amounts>{money(done.added.paid_minor)}</Amounts></span>
            {paidFrom === 'credit' ? ' owed to the supplier' : ` taken from ${ACCOUNT[paidFrom as 'cash' | 'mobile_money'] ?? 'Cash'}`}
            {shopsPaid.length > 0
              ? <>{': '}{shopsPaid.map((s, i) => <span key={s.branch_id}>{i > 0 ? ', ' : ''}<span className="num"><Amounts>{money(s.paid_minor ?? 0)}</Amounts></span> at {shopName(s.branch_id ?? '')}</span>)}</>
              : paidFrom === 'credit' ? null : ` at ${atName}`}
            {`, recorded as Buy stock ${done.added.purchase_no ?? ''}.`}
          </p>
        )}
        <WholesaleSavedNote saved={done.added.wholesale} />
        {done.note && <p className="hint" data-testid="qa-photo-note">{done.note}</p>}
        {notHere && <p className="hint" data-testid="qa-not-here">{sellsThere ? `You do not sell at ${atName}, so Sell it is not offered here.` : `${atName} is a store, so the item is sold from a shop.`}</p>}
        <QuickAddedNext added={done.added} onAnother={another} onSell={canSell ? () => onSell(done.added.product_id ?? '', at) : undefined} sellFirst={firstItem} />
      </section>
    );
  }

  return (
    <form ref={form} className="stack form-flow" onSubmit={submit} noValidate aria-label={QUICK_ADD}>
      {/* Issue #1055: said before anything is typed; Sell and Buy stock keep a new item on the phone offline. */}
      {!online && <p role="status" className="alert alert-warning" data-testid="qa-offline-before">{keeps ? QUICK_ADD_KEPT : QUICK_ADD_OFFLINE_BEFORE}</p>}
      {extrasOffline && <p role="alert" className="alert alert-warning" data-testid="qa-extras-offline">{QUICK_ADD_EXTRAS_OFFLINE}</p>}
      <FieldsNeededNote />
      {/* While a send is not confirmed every field is locked: Add sends again exactly what is shown (review round 4). */}
      <fieldset disabled={held} className="form-lock stack" data-testid="qa-fields">
      <div className="stack" data-tour="quick-add-fields">
      <Field
        id="qa-name"
        label="Name"
        required
        error={name.trim() === '' ? 'Type what the item is.' : null}
        showError={showErrors}
        value={name}
        maxLength={300}
        onChange={(e) => { setName(e.target.value); setExists(null); }}
        autoComplete="off"
      />
      {/* Issue #1207 (ADR-186): a tidier name, its unit and category, and an item that already exists, each for a tap. */}
      <NamingHints
        id="qa-name"
        kind="item"
        name={name}
        canAsk={(me.permissions ?? []).includes('retail.catalogue.manage')}
        onUseName={(next) => { setName(next); setExists(null); }}
        onUseExisting={(productId) => void navigate({ to: '/staff/retail/items/$productId', params: { productId } })}
        onUseUnit={(next) => { setUnitId(next); setExists(null); setPackRows(forSmallest(packRows, units.data ?? [], next)); }}
        onUseCategory={chooseCategory}
      />
      <CategoryPicker
        id="qa-category"
        keeps={keeps}
        label="Category"
        thing="category"
        placeholder="Choose a category"
        categories={(categories.data ?? []).filter((c) => c.active !== false)}
        value={categoryId}
        onChange={chooseCategory}
        // No General yet: the empty choice is General, which the server makes with the item (ADR-181).
        noneLabel={general ? undefined : GENERAL}
        required={generalOff}
        hint={generalOff ? undefined : GENERAL_HINT}
        error={generalOff && categoryId === '' ? GENERAL_OFF : null}
        showError={showErrors}
      />
      <UnitPicker
        id="qa-unit"
        keeps={keeps}
        units={switchedOn.filter((u) => u.is_package !== true)}
        loading={units.data === undefined}
        load={units}
        value={unitId}
        onChange={(next) => { setUnitId(next); setExists(null); setPackRows(forSmallest(packRows, units.data ?? [], next)); }}
        required={pieceOff}
        error={unitProblem ?? (pieceOff && unitId === '' ? 'The Piece unit is switched off. Choose a unit.' : null)}
        showError={showErrors || unitProblem !== null}
      />
      {units.data !== undefined && piece === undefined && !pieceOff && unitId === '' && (
        <p className="hint" data-testid="qa-piece-made">Left empty, the single unit is Piece, made for you.</p>
      )}
      {/* Issue #1508 (ADR-233): how it is packed comes before the prices, so the buying price is asked in the unit bought in. The stock is
          counted in single units, as before. */}
      {packsOn ? (
        <NewItemPackages
          smallest={chosenUnit}
          units={switchedOn}
          load={units}
          answer={inPackages}
          onAnswer={setInPackages}
          rows={packRows}
          onRows={setPackRows}
          mayPrice={mayPrice}
          showErrors={showErrors}
          refused={packError}
          question={BOXES_QUESTION}
          plain
          costHint={(row, held) => {
            if (costMinor === null || held === null) return undefined;
            // The package bought in costs what was typed; another costs its pieces times the piece cost.
            const of = row.key === perRow?.key && typedCost !== null ? typedCost : shareMinor(Number(held) * 1000, costMinor);
            const how = row.key === perRow?.key ? '' : ` (${String(held)} x ${money(costMinor)})`;
            const below = row.priceMinor !== null && row.priceMinor < of ? ' The selling price is below what it costs you.' : '';
            return `Costs you ${money(of)}${how}.${below}`;
          }}
        />
      ) : (
        <PacksTurnOn />
      )}
      <div className="qa-prices">
        {buyRows.length > 0 && (
          // Issue #1161: the price as bought, per piece or per box or carton; the app works out the piece cost.
          // Issue #1508: chosen before the price is typed, so the price is asked in that unit.
          <Segmented label="Buying price per" heading options={[{ value: '0', label: unitName }, ...buyRows.map((r) => ({ value: String(r.key), label: perName(r) }))]} value={String(perRow ? perRow.key : 0)} onChange={(v) => setBuyPer(Number(v))} />
        )}
        <Field
          id="qa-cost"
          label={`Buying price per ${perName(perRow)} (${RETAIL_CURRENCY})`}
          required
          error={typedCost === null || typedCost <= 0 ? `Type what you paid for one ${perName(perRow)}, in ${RETAIL_CURRENCY}.` : null}
          showError={showErrors}
          hint={perRow && costMinor !== null && typedCost !== null ? `That is ${money(costMinor)} for one ${unitName.toLowerCase()}.` : undefined}
          control={(props) => <MoneyAmountInput {...props} value={cost} onChange={(next) => { setCost(next); setCostCleared(null); }} autoComplete="off" />}
        />
        {costCleared && cost === '' && (
          <p role="alert" className="alert alert-warning" data-testid="qa-cost-cleared">
            {costCleared.gone
              ? `The buying price was for one ${costCleared.was}, which is no longer on the form, so it was cleared. Type what you paid for one ${perName(perRow)}.`
              : `The buying price was for one ${costCleared.was}, so it was cleared when that changed. Type what you paid for one ${perName(perRow)}.`}
          </p>
        )}
        <Field
          id="qa-sell"
          label={`Selling price per ${unitName.toLowerCase()} (${RETAIL_CURRENCY})`}
          required
          error={sellMinor === null ? `Type the price you sell one at, in ${RETAIL_CURRENCY}.` : null}
          showError={showErrors}
          hint={sellMinor !== null && costMinor !== null && costMinor > 0 && sellMinor <= costMinor ? `This is not above the cost, ${money(costMinor)}.` : undefined}
          control={(props) => <MoneyAmountInput {...props} value={sell} onChange={setSell} autoComplete="off" />}
        />
      </div>
      {wholesale.on && (
        <FoldedRows label="More prices">
          <WholesaleRow id="qa" wholesale={wholesale} item={{ categoryId: categoryId || generalOn?.id, costMinor }} units={wholesaleUnits} typed={wholesaleTyped} now={{}} onTyped={setWholesaleTyped} showErrors={showErrors}
            onList={(next) => { setWholesaleList(next.id); setWholesaleTyped(forOtherList(wholesaleTyped, typedFor({ kind: 'one', list: next, on: [] }))); }} />
        </FoldedRows>
      )}
      {mayCount ? (
        <>
          {places.length === 1 ? (
            <Field
              id={`qa-qty-${places[0]?.id ?? ''}`}
              label={`How many ${plural(unitName).toLowerCase()} at ${shopName(places[0]?.id ?? '')}`}
              required
              error={badShare ? 'Type a number, like 12 or 2.5.' : paying && given.length === 0 ? `Type how many you bought, more than 0.` : null}
              showError={showErrors}
              inputMode="decimal"
              value={typed[places[0]?.id ?? ''] ?? ''}
              onChange={(e) => setTyped({ [places[0]?.id ?? '']: e.target.value })}
              autoComplete="off"
            />
          ) : (
            // Issue #1161: one box per shop this person may stock, empty is 0, at least one above 0 when bought.
            <fieldset className="stack qa-shops" data-testid="qa-shops" aria-describedby={showErrors && paying && given.length === 0 ? 'qa-shops-error' : undefined}>
              <legend className="field-label">{`How many ${plural(unitName).toLowerCase()} at each shop`}</legend>
              {places.map((b) => {
                const id = b.id ?? '';
                const share = shares.find((s) => s.branchId === id);
                return (
                  <Field
                    key={id}
                    id={`qa-qty-${id}`}
                    className="qa-shop"
                    label={shopName(id)}
                    error={share?.milli === null ? 'Type a number, like 12 or 2.5.' : null}
                    showError={showErrors}
                    inputMode="decimal"
                    placeholder="0"
                    value={typed[id] ?? ''}
                    onChange={(e) => setTyped((t) => ({ ...t, [id]: e.target.value }))}
                    autoComplete="off"
                  />
                );
              })}
              {showErrors && paying && given.length === 0 && !badShare && (
                <p id="qa-shops-error" role="alert" className="field-error">Type how many you bought at one shop at least.</p>
              )}
            </fieldset>
          )}
          {mayBuyAny && (
            <div className="stack" data-testid="qa-paid-with">
              <HowPaid ways={PAID_WITH} value={paidWith} onChange={choosePaid} />
              {paidWith === 'credit' && (
                <SupplierField id="qa-supplier" value={supplierId} suppliers={suppliers} required onChange={setSupplierId} />
              )}
              {paidWith === 'credit' && showErrors && supplierId === '' && (
                <p role="alert" className="field-error" data-testid="qa-supplier-needed">Choose the supplier you owe.</p>
              )}
              {cannotBuyAt.length > 0 && (
                <p role="alert" className="alert alert-warning" data-testid="qa-paid-here">
                  {`You may not buy stock at ${cannotBuyAt.map((s) => shopName(s.branchId)).join(' or ')}. Leave its box empty, or choose ${HAD_BEFORE}.`}
                </p>
              )}
              {paying ? (
                <Hint full>
                  {totalMinor !== null && totalMinor > 0
                    ? <span data-testid="qa-paid-total">{given.map((s, i) => (
                        <span key={s.branchId}>{i > 0 ? '; ' : ''}<span className="num"><Amounts>{money(shareMinor(s.milli ?? 0, costMinor ?? 0, boughtIn))}</Amounts></span>{paidWith === 'credit' ? ' owed for ' : ` out of ${ACCOUNT[paidWith as 'cash' | 'mobile_money']} at `}{shopName(s.branchId)}</span>
                      ))}{given.length > 1 ? <>. Total <span className="num"><Amounts>{money(totalMinor)}</Amounts></span>.</> : '.'}</span>
                    : 'Type the cost and how many, to see what it comes to.'}
                </Hint>
              ) : (
                <Hint full>{`Only for stock you had before you started using the app. Goods you buy go in as ${PAID_WITH[0]?.label}, ${PAID_WITH[1]?.label} or ${PAID_WITH[2]?.label}.`}</Hint>
              )}
            </div>
          )}
        </>
      ) : (
        // No branch where this person may add stock (rule 25): the field says so and who to ask, and the item is added with no stock.
        <EmptyChoice id="qa-where" label="Where" text={NO_PLACE} ask={NO_COUNT_HERE} />
      )}
      </div>
      <div className="stack" data-tour="quick-add-more">
      <PhotoChoice id="qa-photo" file={photo} onChange={setPhoto} />
      </div>
      </fieldset>
      {exists && mayCount && given.length > 0 && (
        <p className="hint" data-testid="qa-adds-to">{`The ${given.length > 1 ? 'pieces' : showQty(qtyString(given[0]?.milli ?? 0))} you typed ${given.length > 1 ? 'are' : 'is'} added to the stock it already has there.`}</p>
      )}
      {exists && packages.length > 0 && (
        // Review of #716: the existing item keeps its own packages.
        <p className="hint" data-testid="qa-packs-not-added">The packages you typed are not added to {exists.name}.</p>
      )}
      {exists && wholesalePrices.length > 0 && (
        // Issue #1613: the item in the list keeps its own wholesale prices.
        <p className="hint" data-testid="qa-wholesale-not-added">The wholesale prices you typed are not saved with {exists.name}. Change them on Buy stock.</p>
      )}
      {exists && panelNote && <p role="alert" className="alert alert-warning" data-testid="qa-panel-note">{panelNote}</p>}
      {exists && (
        <ExistsPanel
          item={exists}
          canAddAnyway={exists.mayAddAnyway}
          busy={add.isPending}
          openLabel={openLabel}
          onOpen={(id) => {
            // The package typed is the new item's, not this one's: the price is asked per piece for an item already in the list.
            if (perRow && paying) {
              setPanelNote(`${exists.name} is bought here per ${unitName.toLowerCase()}. Under Buying price, choose per ${unitName.toLowerCase()} and type the price of one.`);
              return;
            }
            if (mayCount && given.length > 0 && !badShare && cannotBuyAt.length === 0 && (paidWith !== 'credit' || supplierId !== '')) {
              setPanelNote(null);
              return add.mutate({ productId: id });
            }
            if (mayCount) {
              // Nothing to add yet: say so in the panel, never a silent refusal.
              setPanelNote(`Type how many you are adding, more than 0, then tap ${openLabel} again.`);
              setTimeout(() => document.getElementById(`qa-qty-${places[0]?.id ?? ''}`)?.focus());
              return;
            }
            // Nothing to add for someone who may not add stock: the existing item stays as it is and the form is cleared, so Add
            // never sends the same name again.
            setKept(`${exists.name} is already in your items. Nothing new was added. To add stock to it, ask your manager.`);
            setExists(null);
            setName('');
            setSell('');
            setCost('');
            setPhoto(null);
            setShowErrors(false);
            focusName();
          }}
          onAddAnyway={(reason) => add.mutate({ duplicateReason: reason })}
          onChangeName={() => { setExists(null); setPanelNote(null); add.reset(); focusName(); }}
        />
      )}
      {kept && <p role="status" className="hint" data-testid="qa-kept">{kept}</p>}
      {offline ? (
        <p role="alert" className="alert alert-warning" data-testid="qa-offline">{quickAddOffline(resend)}</p>
      ) : notSure ? (
        <p role="alert" className="alert alert-warning" data-testid="qa-not-sure">{notSureLine(resend)}</p>
      ) : (
        // A refused package shows on its row; with the rows hidden (No), here.
        !exists && !(packError && packages.length > 0) && <Problem error={add.error} />
      )}
      {refused && <p><button type="button" className="btn-ghost" onClick={startAgain}>Start again</button></p>}
      <ActionBar>
        <BusyButton busy={add.isPending} type="submit" className="rt-primary" data-tour="quick-add-go" disabled={exists !== null}>
          <ActionWords amount={paying ? buttonAmount(totalMinor) : undefined}>Add</ActionWords>
        </BusyButton>
      </ActionBar>
    </form>
  );
}

/** Issue #1161: the optional packages of Quick add; issue #1508 (ADR-233): asked right after the unit, and rolls are named too. */
export const BOXES_QUESTION = 'Do you also buy or sell it in boxes, cartons or rolls?';

function QuickAddScreen() {
  const { chooseBranch } = useStaff();
  const phone = useIsPhone();
  const navigate = useNavigate();
  const { name } = useSearch({ strict: false }) as { name?: string };
  // Issue #1153: the shop's first item. Kept once seen, since adding it moves the catalogue on before the next step is drawn.
  const noItems = useNoItemsYet();
  const [firstItem, setFirstItem] = useState(false);
  useEffect(() => {
    if (noItems) setFirstItem(true);
  }, [noItems]);
  // Issue #870: the owner adding stock for a whole shop is sent to the list.
  const many = <ScreenLink screen="importer" to="/staff/retail/catalogue/import">Adding many? Add them as a list</ScreenLink>;
  return (
    <Gate screen="quickAdd" title={QUICK_ADD}>
      {!phone && many}
      <QuickAddForm
        firstItem={firstItem}
        emptyShop={noItems}
        initialName={name}
        onSell={(productId, branchId) => {
          chooseBranch?.(branchId);
          void navigate({ to: '/staff/retail/sale', search: { item: productId, branch: branchId } as never });
        }}
      />
      {/* Issue #1407: on a phone the first box comes first and the other ways to add stand after the form. Issue #1402: the button
          of Items opens this page there, so Add an item is one tap further, here. */}
      {phone && many}
      {phone && <ScreenLink screen="products" to="/staff/retail/catalogue/products" search={{ item: 'new' }}>Add an item with more details</ScreenLink>}
    </Gate>
  );
}

export const Route = createLazyRoute('/staff/retail/quick-add')({ component: QuickAddScreen });
