import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, createLazyRoute } from '@tanstack/react-router';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { BusyButton } from '../../../app/ui/BusyButton';
import { ChangedMeanwhile, inWords, isStale, useEditForm, type EditForm } from '../../../app/ui/edit-form';
import { ExportButton } from '../../../app/ui/ExportButton';
import { SearchBox, SearchResults } from '../../../app/ui/SearchBox';
import { useLiveSearch } from '../../../app/ui/useLiveSearch';
import { showWhen } from '../../../api/business-day';
import { RETAIL_CURRENCY, retail, type Category, type PriceChange, type Product, type SimilarProduct } from '../../../api/retail';
import { Field, FieldsNeededNote, focusFirstMissing } from '../../../app/ui/Field';
import { Loading } from '../../../components/states';
import { BeingChanged, LookFirst, withoutOwn } from '../../../offline/being-changed';
import { useKeptRecords, useOffline, useOnline, useOutbox } from '../../../offline/offline-context';
import { keptWords } from '../../../offline/entries';
import { PHOTO_NOT_KEPT } from './quick-add';
import { KeptOnPhone, NotSaved, OfflineFormNote, isKept, useEntrySave } from '../../../offline/keep-entry';
import { setsPriceLists } from '../../../offline/price-lists';
import { MoneyAmountInput } from '../../../app/ui/MoneyInput';
import { formatMinor, parseMinor } from '../../../components/money';
import { useCrumbLabel, useCrumbTail } from '../../../components/breadcrumbs';
import { useOptionalStaff, useStaff } from '../context';
import { tabWork } from '../../../app/tab-work';
import { draftInProgress, loadDraft, newIdempotencyKey, useWhenRestored } from './idempotency';
import { ChangeItem } from './change-item';
import { ExistsPanel, SimilarPanel, existingOf, type ExistingItem } from './catalogue-names';
import { NameHintsPanel, useNameHints } from './name-hints';
import { NamingHints } from './naming-hints';
import { ItemCodeLine } from './new-item-here';
import { PackEditor, PacksTurnOn } from './catalogue-packs';
import { BarcodeEditor } from './catalogue-barcodes';
import { MakeFamilyPanel, SIZES_JOIN, SIZES_NEW, VariantNote, linesOf, usePreview } from './catalogue-variants';
import { NO_SIZES, NewItemSizes, SizePrices, chosenOptions, inSizes, packPriceFor, sizesProblem, type SizesAnswer } from './new-item-sizes';
import { planVariants, variantKey, variantLabel } from '../../../api/retail-variants';
import { unitWord } from './units-state';
import { ItemPhoto, PhotoChoice, sendNewPhoto, shownPhoto } from './item-photo';
import { PhotoGallery } from './item-gallery';
import { ItemAddedNext, NextSteps } from './next-steps';
import { AddButton, ScreenLink, useAddress } from './screen-link';
import { Star } from './purchasing-ui';
import { ADD_NEEDS_COST, PRICES_AND_PACKS, UNITS, canUse, capabilityOn, holds, holdsAt, mayAddItems, mayAddPacks } from './permissions';
import { NewItemPackages, UsualLevel, answeredPieces, forSmallest, newPackageRow, packErrorOf, packageAsUnit, oneOf, packsToSend, piecePriceOf, rowPieces, rowProblem, withPackages, type PackageRow, type UsualAnswer } from './new-item-packs';
import { StockMinimumEditor } from './stock-minimum';
import { ReadingRest, useStockLevels } from './stock-rows';
import { itemsScope, useCopyAgain } from '../../../offline/item-figures';
import { READING_AGAIN } from './item-lines';
import { ItemElsewhere } from './stock-elsewhere';
import { UnitPicker } from './unit-picker';
import { GroupControls, GroupedCards, useCategoryGroups } from './category-groups';
import { CategoryPicker } from './category-picker';
import { CategoryChips, FindBar, ItemLines, NoItem, onlyMatch, useChosenChip, useFindTerm } from './phone-find';
import { chipsOf } from './phone-find-state';
import { Folded } from '../../../app/ui/Folded';
import { ListChips, ListFilter, ListHeader, type ListChip } from '../../../app/ui/ListHeader';
import { ReportToolsSlot } from '../../../app/ui/PeriodPicker';
import { Segmented } from '../../../app/ui/Segmented';
import { allOf, placesWord } from '../covers-words';
import { DELETED_NOT_KEPT, ItemOnPhone, PhoneListNote, ROWS_AT_A_TIME, findOnPhone, wasRefused, useKeepWhileChanging, usePhoneCopy, useSavedItem, useSentId, useSlow } from './phone-items';
import { ListPending, ShopNow, toTop, useTopOnSearch } from './phone-list';
import { ScreenToast } from './toast';
import { Gate, ItemPageLink, Problem, money, useBranchView, useCostAccess, useIsPhone, useProfitAccess, useToast, reloadIfStale } from './ui';
import { WORDS } from '../../../app/glossary';
import { foldText } from '../../../app/ui/fold';
import { Hint } from '../../../app/ui/Hint';
import { ReasonField, reasonGiven, useChangeReasons } from './change-reasons';
import { useAddressOpen } from '../../../app/back';
import { Amounts } from '../../../components/Amounts';
import { ActionBar } from '../../../app/ui/ActionBar';
import { useWhileHere } from '../../../app/ui/still-here';
import { Reach } from '../../../offline/not-the-internet';

// Items (#146): list with search, category and active filters; add and edit an item's
// description, category, unit and whether it is on sale (issue #493: added inside a category, the item
// takes that category and no dropdown is shown; issue #562: the app always makes the Item code, PREFIX-0001, and it is
// shown, never typed or changed); and change prices only through the price
// form, which keeps the history. Cost shows only to whoever may see buying prices (canSeeCost, ADR-247), and is typed only with
// retail.profit.read (the server never sends it otherwise). A price at or below cost is saved with a warning: the price floor is enforced when a sale
// is made (price_below_cost, unless the seller holds retail.price.below_cost).

const PRICE = 'retail.price.edit';

const SOURCES: Record<string, string> = { initial: 'First price', manual: 'Changed by hand', purchase: 'Purchase', import: 'Import' };

/** One price change in words: the old and new selling price, and the cost too when the server sent it. */
export function ChangeLine({ change }: { change: PriceChange }) {
  // The server sends null for a price the change has no earlier value of, and leaves cost out for whoever may not see buying prices.
  const sell = change.old_sell_minor == null ? `Selling price ${money(change.new_sell_minor ?? 0)}` : `Selling price ${money(change.old_sell_minor)} to ${money(change.new_sell_minor ?? 0)}`;
  const cost = change.new_cost_minor == null
    ? ''
    : change.old_cost_minor == null
      ? `, buying price ${money(change.new_cost_minor)}`
      : change.old_cost_minor === change.new_cost_minor
        ? `, buying price stays ${money(change.new_cost_minor)}`
        : `, buying price ${money(change.old_cost_minor)} to ${money(change.new_cost_minor)}`;
  return (
    <li className="rt-card">
      <p><strong>{showWhen(change.at)}</strong> <span className="badge badge-info">{SOURCES[change.source ?? ''] ?? change.source}</span></p>
      <p><Amounts>{sell}</Amounts><Amounts>{cost}</Amounts></p>
      {change.reason && <p className="hint">Reason: {change.reason}</p>}
    </li>
  );
}

export function PriceHistory({ changes }: { changes: PriceChange[] }) {
  if (changes.length === 0) return <p className="empty-state">No price changes yet.</p>;
  return <ul style={{ listStyle: 'none', padding: 0 }}>{[...changes].reverse().map((c) => <ChangeLine key={c.id} change={c} />)}</ul>;
}

export function ProductCard({ product, again, showCost, canPrice, onEdit, onPrice, extra }: {
  product: Product;
  /** A save has changed it and its new figures are not here yet (issue #1603). */
  again?: boolean;
  /** More beside the buttons, such as a link to the item's stock. */
  extra?: ReactNode;
  showCost: boolean;
  canPrice: boolean;
  onEdit: () => void;
  onPrice: () => void;
}) {
  return (
    <li className="rt-card">
      <ItemPhoto photoId={shownPhoto(product)} label={product.description ?? ''} />
      <p>
        <strong>{product.description}</strong> {product.active === false && <span className="badge badge-warning">Deleted</span>}
      </p>
      <p className="hint">{product.code}, {product.category}, per {product.unit}</p>
      <VariantNote product={product} />
      <p>
        Sells at <strong><Amounts>{money(product.sell_minor ?? 0)}</Amounts></strong>
        {showCost && product.cost_minor !== undefined && <>, last paid <Amounts>{money(product.cost_minor)}</Amounts></>}
      </p>
      {again && <p className="hint">{READING_AGAIN}</p>}
      <p className="cluster">
        <button type="button" className="btn-sm" onClick={onEdit} aria-label={`Change ${product.description}`}>Change</button>
        {canPrice && <button type="button" className="btn-sm" onClick={onPrice} aria-label={`Change the price of ${product.description}`}>Change price</button>}
        {extra}
      </p>
    </li>
  );
}

/**
 * Delete an item, the old app's word (issue #830): asked first, it switches the item off (the active flag of issue #342), which hides it
 * from lists and pickers while its sales, stock history and reports keep it; Bring back switches it on. Only for retail.catalogue.manage.
 * JUSTIFICATION-A3: #830 asks for a Delete button with a confirm on the item; it replaces the Inactive tick box and reuses its update.
 */
export function DeleteItem({ product, onDone }: { product: Product; onDone: (text: string) => void }) {
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState(false);
  const off = product.active === false;
  // toast-exempt: the Items page says it through onDone (the same success toast as Save changes)
  const change = useMutation({
    meta: { what: `The change to ${product.description ?? 'the item'}` },
    mutationFn: () => retail.updateProduct(product.id ?? '', product.version ?? 1, { active: off }),
    onSuccess: (saved) => {
      void queryClient.invalidateQueries({ queryKey: ['retail'] });
      onDone(saved.active === false ? `Deleted "${saved.description ?? ''}". Show deleted brings it back.` : `"${saved.description ?? ''}" is back.`);
    },
  });
  if (off) {
    return (
      <div className="stack" data-testid="item-deleted">
        <p className="hint"><span className="badge badge-warning">Deleted</span> Hidden from lists and pickers; its sales, stock history and reports keep it.</p>
        <Problem error={change.error} />
        <p><BusyButton busy={change.isPending} type="button" className="btn-sm" onClick={() => change.mutate()}>Bring back</BusyButton></p>
      </div>
    );
  }
  if (!asking) return <p><button type="button" className="btn-sm btn-danger" onClick={() => setAsking(true)}>Delete this item</button></p>;
  return (
    <div className="stack">
      <p className="alert alert-warning" data-testid="delete-item-question">
        <strong>Delete {product.description}?</strong> It is hidden from lists and pickers. Its sales, stock history and reports keep it, and Show deleted brings it back.
      </p>
      {(product.stock_branches ?? 0) > 0 && <p role="note" className="alert alert-warning">{inactiveWarning(product.stock_on_hand, product.stock_branches)}</p>}
      <Problem error={change.error} />
      <p className="cluster">
        <BusyButton busy={change.isPending} type="button" className="btn-danger" onClick={() => change.mutate()}>Yes, delete it</BusyButton>
        <button type="button" /* busy-exempt: keep waits for the delete */ className="btn-ghost" disabled={change.isPending} onClick={() => setAsking(false)}>Keep it</button>
      </p>
    </div>
  );
}

/** The plain warning shown while an item that still has stock in a branch you can see is marked inactive (issue #342). */
export function inactiveWarning(stockOnHand: string | undefined, branches: number | undefined): string {
  if (!branches) return '';
  return `This item still has stock in the branches you can see (${stockOnHand} in all). Deleted items cannot be sold, bought or moved, so that stock stays put until you correct it in My stock or bring the item back.`;
}

/** Issue #1055: Items needs the internet to add an item where the phone has no offline support (no outbox mounted). */
export const ADD_ITEM_OFFLINE = 'You are offline. Adding an item here needs the internet. To add one now, use Not in the list? Add it here on Sell or Buy stock: it is kept on this phone.';
/** Issue #1055, last slice (ADR-153): offline, a new item added on Items is kept on the phone and usable at once. */
export const ADD_ITEM_KEPT = 'You are offline. The new item is kept on this phone and can be sold and bought at once; it is sent when the phone is back online. Sizes and colours, packages and a photo need the internet: add them once it is sent.';
/** Said at Save when an offline item has what only the internet can add. */
export const ADD_ITEM_EXTRAS_OFFLINE = 'Sizes and colours, packages and a photo need the internet. Remove them to keep the item on this phone now, or save it when the phone is back online.';
export const CHANGE_ITEM_OFFLINE = 'You are offline. Changing an item needs the internet. Your change is not kept on this phone.';
/** A price change or a delivery of the item is still on the phone (fourth review of #1057): change it again once that is sent. */
export const PRICE_WAITS = 'A price change or a delivery of this item is saved on this phone and not sent yet. Change the price again once it is sent (see the bar), so this change is made on the price it sets.';
/** Issue #1055 (ADR-152): offline a price is changed only on an item the phone has a copy of (the items of the shops you sell in). */
export const PRICE_NOT_ON_PHONE = 'You are offline and this item is not on this phone, so its price cannot be changed now. Change it when the phone is back online.';

/** Issue #1286: at most this many other names per item; the server refuses more (CatalogueService.MAX_OTHER_NAMES). */
export const MAX_OTHER_NAMES = 5;
/** The longest other name the server keeps (CatalogueService.MAX_OTHER_NAME_LENGTH). */
export const MAX_OTHER_NAME_LENGTH = 120;

/**
 * The other names typed in one box: split at commas, semicolons or slashes, trimmed; blanks, repeats (any case or accent) and the
 * item's own name dropped, as the server does, so both count the same names.
 */
export function namesOf(typed: string, own = ''): string[] {
  const seen = new Set<string>([foldText(own.trim().replace(/\s+/g, ' '))]);
  return typed.split(/[,;/]/).map((n) => n.trim().replace(/\s+/g, ' ')).filter((n) => {
    const key = foldText(n);
    if (n === '' || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** What the item form shows of an item, to tell whether a change by someone else is in it. */
const itemFields = (p: Product) => [p.description, p.category_id, p.unit_id, p.also_called ?? [], p.variant?.size, p.variant?.colour];

interface ProductFormProps {
  product?: Product;
  /** Issue #493: the category the item is added in; the form then has no category dropdown. */
  category?: Category;
  /** Issue #689: a new item comes back too, so the list can show it. */
  onSaved: (text: string, added?: Product) => void;
  onCancel: () => void;
  onOpen?: (id: string) => void;
}

/** Add an item, or change one: a change is made over the item as it was when the form opened (issue #1436). */
export function ProductForm(props: ProductFormProps) {
  const edit = useEditForm<Product>(props.product ?? null);
  return <ProductFields key={edit.round} {...props} product={edit.from ?? undefined} live={props.product} edit={edit} />;
}

/** `product` is the item as the form opened on it, `live` as last read: what the parts below save by themselves shows from `live`. */
function ProductFields({ product, live = product, edit, category: fixed, onSaved, onCancel, onOpen }: ProductFormProps & { live?: Product; edit: EditForm<Product> }) {
  const { me, branch } = useStaff();
  // Issue #1055: offline the form says before anything is typed that saving it needs the internet.
  const online = useOnline();
  // Issue #1055, last slice (ADR-153): a new item is kept on the phone offline under a temporary id made once per form, as on
  // Sell and Buy stock (ADR-151), so it is sold and bought at once and made once however often it is sent.
  const offlineSupport = useOffline();
  const keeps = !product && offlineSupport !== null;
  const entries = useEntrySave();
  // A new temporary id after each item kept or saved (review of #1058), so a form left open never makes its next item under it.
  const [clientRef, setClientRef] = useState(() => newIdempotencyKey());
  const [extrasOffline, setExtrasOffline] = useState(false);
  const profit = useProfitAccess();
  const queryClient = useQueryClient();
  const categories = useQuery({ queryKey: ['retail', 'catalogue', 'categories'], queryFn: () => retail.listCategories() });
  const units = useQuery({ queryKey: ['retail', 'catalogue', 'units'], queryFn: () => retail.listUnits() });
  const [description, setDescription] = useState(product?.description ?? '');
  // Issue #1286 (ADR-201): the local names a seller may search by, typed with commas between them.
  const [otherNames, setOtherNames] = useState((product?.also_called ?? []).join(', '));
  const otherList = namesOf(otherNames, description);
  const othersChanged = otherList.join('|') !== (product?.also_called ?? []).join('|');
  const othersProblem = otherList.length > MAX_OTHER_NAMES ? `At most ${MAX_OTHER_NAMES} other names.`
    : otherList.some((n) => n.length > MAX_OTHER_NAME_LENGTH) ? `Use at most ${MAX_OTHER_NAME_LENGTH} letters for each name.` : null;
  const [categoryId, setCategoryId] = useState(product?.category_id ?? fixed?.id ?? '');
  const [showErrors, setShowErrors] = useState(false);
  const [unitId, setUnitId] = useState(product?.unit_id ?? '');
  const canManage = (me.permissions ?? []).includes('retail.catalogue.manage');
  // Issue #384: a size or colour of an item takes its name, category and unit from the item; it changes its own size and colour.
  const variant = product?.variant;
  const [size, setSize] = useState(variant?.size ?? '');
  const [colour, setColour] = useState(variant?.colour ?? '');
  const [sell, setSell] = useState('');
  const [cost, setCost] = useState('0');
  // Issue #617: a new item's optional photo, sent right after the item is made.
  const [photo, setPhoto] = useState<File | null>(null);
  const sellMinor = parseMinor(sell, RETAIL_CURRENCY);
  const costMinor = parseMinor(cost, RETAIL_CURRENCY);
  // A switched-off category or unit is offered only when it is the item's own.
  const categoryChoices = (categories.data ?? []).filter((c) => c.active !== false || c.id === product?.category_id);
  const unitChoices = (units.data ?? []).filter((u) => u.active !== false || u.id === product?.unit_id);
  // Issue #689 (ADR-106): a new item is added in its smallest unit, never a package, with its packages in the same save.
  const smallest = (units.data ?? []).find((u) => u.id === unitId);
  const unitProblem = unitId === '' ? 'Choose a unit.' : product ? null : packageAsUnit(smallest);
  const packsOn = !product && canManage && capabilityOn(me, 'retail', UNITS);
  const mayPrice = holds(me, PRICE);
  const [inPackages, setInPackages] = useState<'no' | 'yes'>('no');
  const [packRows, setPackRows] = useState<PackageRow[]>([newPackageRow(1)]);
  const packages = packsOn && inPackages === 'yes' ? packRows : [];
  // Issue #699: how the shop usually buys and sells it, and the price of one of that level; the piece price is worked out.
  const [buyAt, setBuyAt] = useState<UsualAnswer>({ key: 0, priceMinor: null });
  const [sellAt, setSellAt] = useState<UsualAnswer>({ key: 0, priceMinor: null });
  const buyPieces = answeredPieces(packages, units.data ?? [], smallest, 'buy', buyAt);
  const sellPieces = answeredPieces(packages, units.data ?? [], smallest, 'sell', sellAt);
  const costOf = buyPieces === null ? costMinor : piecePriceOf(buyAt, buyPieces);
  const sellOf = sellPieces === null ? sellMinor : piecePriceOf(sellAt, sellPieces);
  // Issue #1055 (ADR-153): a category or unit added on this phone offline may be chosen for a new item kept on the phone.
  const keptCategories = useKeptRecords('category', categories.data, keeps);
  const keptUnits = useKeptRecords('unit', units.data, keeps);
  const chosen = fixed ?? (categories.data ?? []).find((c) => c.id === categoryId);
  // Issue #697 (ADR-111): sizes, colours or types in the same form; each starts at the item's prices and is one product (ADR-051).
  const [sizing, setSizing] = useState<SizesAnswer>(NO_SIZES);
  const options = chosenOptions(sizing);
  const preview = usePreview(planVariants({ baseCode: chosen ? chosen.next_code ?? `${chosen.code_prefix ?? ''}-0001` : 'ITEM', ...options, costMinor: profit ? (costOf ?? 0) : 0, sellMinor: sellOf ?? 0 }));
  const sized = !product && canManage && sizing.answer === 'yes';
  // Owner, clarification on #723: each size's package price, worked out from its own price, shown and changeable before saving.
  const priced = packages.map((r) => (sellPieces !== null && r.key === sellAt.key ? { ...r, priceMinor: sellAt.priceMinor } : r));
  const [packEdits, setPackEdits] = useState<Record<string, number | null>>({});
  const sizePacks = !sized || !mayPrice ? [] : preview.rows.flatMap((row) => priced.filter((k) => k.unitId !== '' && k.purpose !== 'buy' && k.priceMinor !== null).map((k) => {
    const key = `${variantKey(row.size, row.colour)}|${k.unitId}`;
    const valueMinor = key in packEdits ? packEdits[key] ?? null : packPriceFor(k.priceMinor ?? 0, parseMinor(row.sellText, RETAIL_CURRENCY) ?? 0, sellOf ?? 0);
    const pieces = rowPieces(packages, k);
    const cost = profit && pieces !== null ? (parseMinor(row.costText, RETAIL_CURRENCY) ?? 0) * Number(pieces) : null;
    const label = `${unitWord((units.data ?? []).find((u) => u.id === k.unitId)?.name)} of ${variantLabel(row.size, row.colour)}`;
    return { key, row, unitId: k.unitId, label, valueMinor, hint: belowCostHint(valueMinor, cost) };
  }));
  const sizeProblem = !sized ? null : sizesProblem(preview.rows) ?? (sizePacks.some((p) => p.valueMinor === null) ? 'Type the price of every package.' : null);
  const complete = othersProblem === null && description.trim() !== '' && categoryId !== '' && unitProblem === null && (product ? true : sellOf !== null && (!profit || (costOf !== null && costOf > 0)))
    && (!variant || size.trim() !== '' || colour.trim() !== '') && packages.every((r) => rowProblem(r, packages) === null) && sizeProblem === null;
  const movedFrom = product && !variant && categoryId !== product.category_id ? product.category : null;
  // The name is kept once per unit (issue #352): a close name is a warning, the same name is refused, an administrator may add it anyway.
  const [similar, setSimilar] = useState<SimilarProduct[] | null>(null);
  const [exists, setExists] = useState<ExistingItem | null>(null);
  const [acceptedKey, setAcceptedKey] = useState('');
  const nameKey = `${description.trim()}|${unitId}`;
  const nameChanged = !variant && (!product || description.trim() !== product.description || unitId !== product.unit_id);
  const canAddAnyway = (me.permissions ?? []).includes('core.settings.manage');
  // Issue #1436: only what the person changed is sent, told against the item the form opened on.
  const changes = !product ? {} : variant ? {
    ...(size.trim() !== (variant.size ?? '') ? { variant_size: size.trim() } : {}),
    ...(colour.trim() !== (variant.colour ?? '') ? { variant_colour: colour.trim() } : {}),
  } : {
    ...(description.trim() !== product.description ? { description: description.trim() } : {}),
    ...(categoryId !== product.category_id ? { category_id: categoryId } : {}),
    ...(unitId !== product.unit_id ? { unit_id: unitId } : {}),
    ...(othersChanged ? { also_called: otherList } : {}),
  };
  const yours = inWords(
    'description' in changes && `name ${changes.description}`,
    'category_id' in changes && `category ${(categories.data ?? []).find((c) => c.id === categoryId)?.name ?? ''}`,
    'unit_id' in changes && `single unit ${(units.data ?? []).find((u) => u.id === unitId)?.name ?? ''}`,
    'also_called' in changes && (otherList.length > 0 ? `also called ${otherList.join(' and ')}` : 'no other names'),
    'variant_size' in changes && (size.trim() ? `size ${size.trim()}` : 'no size'),
    'variant_colour' in changes && (colour.trim() ? `colour ${colour.trim()}` : 'no colour'),
  );
  // A second press before the first request has started must not send another: the ref answers at once, the mutation state a render later.
  const sending = useRef(false);
  const save = useMutation({
    meta: { what: product ? `The change to ${product.description ?? 'the item'}` : `The new item ${description.trim()}` },
    mutationFn: async (duplicateReason?: string): Promise<{ saved: Product; made?: number; photoNote: string | null; kept?: string }> => {
      const reason = duplicateReason ? { duplicate_reason: duplicateReason } : {};
      if (product) return { saved: await edit.save({ send: (version) => retail.updateProduct(product.id ?? '', version, { ...changes, ...reason }), read: () => retail.getProduct(product.id ?? ''), fields: itemFields }, yours), photoNote: null };
      // Issue #699: the level it is usually sold at keeps the price typed for one of it; Buy stock opens on the usual buying level.
      const packs = packages.length > 0 ? { packs: packsToSend(priced, mayPrice, buyPieces !== null ? buyAt.key : null) } : {};
      if (sized) {
        // Issue #697: one save makes the item, each size as its product and each size's packages; all of it or none.
        const family = await retail.createFamily({ name: description.trim(), category_id: categoryId, unit_id: unitId, sell_minor: sellOf ?? 0, cost_minor: profit ? (costOf ?? 0) : 0, variants: linesOf(preview.rows, profit), ...reason, ...packs,
          ...(sizePacks.length > 0 ? { pack_prices: sizePacks.map((p) => ({ ...(p.row.size ? { size: p.row.size } : {}), ...(p.row.colour ? { colour: p.row.colour } : {}), unit_id: p.unitId, sell_minor: p.valueMinor ?? 0 })) } : {}) });
        const first = (family.variants ?? [])[0] ?? {};
        return { saved: { ...first, description: family.name }, made: family.variants?.length ?? 0, photoNote: await sendNewPhoto(family.id ?? '', photo, (id, f) => retail.setFamilyPhoto(id, f)) };
      }
      const body = { description: description.trim(), category_id: categoryId, unit_id: unitId, sell_minor: sellOf ?? 0, cost_minor: profit ? (costOf ?? 0) : 0, ...reason, ...packs,
        ...(otherList.length > 0 ? { also_called: otherList } : {}), ...(keeps && packages.length === 0 ? { client_ref: clientRef } : {}) };
      if (keeps && packages.length === 0) {
        // Offline, or when the network drops with no answer, the item is kept on the phone under its temporary id.
        const shown: Product = {
          id: clientRef, code: 'New item', description: body.description, category_id: categoryId, category: chosen?.name ?? keptCategories.find((c) => c.id === categoryId)?.name,
          unit_id: unitId, unit: (units.data ?? []).find((u) => u.id === unitId)?.name ?? keptUnits.find((u) => u.id === unitId)?.name,
          ...(otherList.length > 0 ? { also_called: otherList } : {}),
          sell_minor: body.sell_minor, ...(profit ? { cost_minor: body.cost_minor } : {}), active: true, qty: '0', version: 1,
        };
        const answer = await entries.save({ kind: 'item', body, key: clientRef, branchId: branch ?? '', detail: body.description, newItem: shown }, () => retail.createProduct(body));
        if (isKept(answer)) return { saved: shown, photoNote: null, kept: keptWords(answer.kept) };
        return { saved: answer, photoNote: await sendNewPhoto(answer.id ?? '', photo) };
      }
      const saved = await retail.createProduct(body);
      // The item stands whatever happens to its photo: a failed upload only adds a line to the message.
      return { saved, photoNote: await sendNewPhoto(saved.id ?? '', photo) };
    },
    onSuccess: ({ saved, made, photoNote, kept }) => {
      if (keeps) setClientRef(newIdempotencyKey());
      if (kept) return onSaved(photo ? `${kept} ${PHOTO_NOT_KEPT}` : kept, saved);
      void queryClient.invalidateQueries({ queryKey: ['retail'] });
      if (product) onSaved(`Saved the changes to "${saved.description}".`);
      else onSaved(`${saved.description} added ${made !== undefined ? inSizes(made, options.sizes.length, options.colours.length) : `as ${saved.code}`}${withPackages(packages, units.data ?? [])}.${photoNote ? ` ${photoNote}` : ''}`, saved);
    },
    onError: (error) => {
      if (error instanceof NotSaved) setClientRef(newIdempotencyKey());
      reloadIfStale(error, queryClient);
      const found = existingOf(error);
      if (found) setExists({ ...found, mayAddAnyway: found.mayAddAnyway && canAddAnyway });
    },
    onSettled: () => { sending.current = false; },
  });
  // toast-exempt: saves nothing: a look for items with the same name that saves nothing; the save it hands on to says it
  const check = useMutation({
    mutationFn: () => retail.similarProducts({ description: description.trim(), unitId, ...(product ? { excludeId: product.id } : {}) }),
    onSuccess: (found) => {
      const same = (found.exact ?? [])[0];
      if (same) setExists({ id: same.id ?? '', code: same.code ?? '', name: same.description ?? '', mayAddAnyway: canAddAnyway });
      else if ((found.similar ?? []).length > 0) setSimilar(found.similar ?? []);
      else {
        save.mutate(undefined);
        return;
      }
      sending.current = false;
    },
    onError: () => { sending.current = false; },
  });
  // Issue #689: a refused package is shown on its row, not under the form.
  const packError = packErrorOf(save.error);
  const busy = save.isPending || check.isPending;
  // Issue #353: while a new item's name is typed, the items it may already be and the category of items like it.
  const hints = useNameHints(description, !product && canManage);
  const form = useRef<HTMLFormElement>(null);
  const submit = () => {
    if (!complete) {
      // The send button stays enabled (docs/ui-rules.md rule 10): a press shows what is missing and goes to it.
      setShowErrors(true);
      if (form.current) focusFirstMissing(form.current);
      return;
    }
    if (busy || sending.current) return;
    if (product && Object.keys(changes).length === 0) {
      if (!edit.nothingToSave()) onCancel();
      return;
    }
    // Read at the press (issue #1055): offline a new item is kept on the phone, with no name check (the server checks its name
    // when it is sent); sizes and packages are never kept, so they are refused here, plainly, before anything is sent.
    const noNetwork = !online || (typeof navigator !== 'undefined' && navigator.onLine === false);
    setExtrasOffline(false);
    if (noNetwork && keeps && (sized || packages.length > 0 || photo !== null)) return setExtrasOffline(true);
    sending.current = true;
    if (noNetwork && keeps) save.mutate(undefined);
    else if (nameChanged && acceptedKey !== nameKey) check.mutate();
    else save.mutate(undefined);
  };
  const forget = () => { setExists(null); setSimilar(null); save.reset(); };
  return (
    <form ref={form} noValidate onSubmit={(e) => { e.preventDefault(); submit(); }}>
      {product && <ChangedMeanwhile name={product.description ?? 'the item'} refused={edit.refused} />}
      <h2>{product ? 'Change this item' : fixed ? `Add an item to ${fixed.name}` : 'Add an item'}</h2>
      {/* Issue #1055: said before anything is typed, never after Save. */}
      {!online && <p role="status" className="alert alert-warning" data-testid="item-offline-before"><Reach>{product ? CHANGE_ITEM_OFFLINE : keeps ? ADD_ITEM_KEPT : ADD_ITEM_OFFLINE}</Reach></p>}
      {extrasOffline && <p role="alert" className="alert alert-warning" data-testid="item-extras-offline"><Reach>{ADD_ITEM_EXTRAS_OFFLINE}</Reach></p>}
      <FieldsNeededNote />
      {fixed ? (
        <p data-tour="item-category-fixed">Category: <strong>{fixed.name}</strong></p>
      ) : !variant && (
        // The owner, 23 Oct 2026: the category comes first, before the description, so the code can follow from it.
        <CategoryPicker
          id="item-category"
          keeps={keeps}
          categories={categoryChoices}
          value={categoryId}
          onChange={setCategoryId}
          required
          error={categoryId === '' ? 'Choose a category.' : null}
          showError={showErrors}
          hint={movedFrom ? `Moving it from ${movedFrom} keeps its item code.` : undefined}
        />
      )}
      {product
        ? <p id="item-code" data-testid="item-code">{WORDS.itemCode}: <strong>{product.code}</strong>. It never changes.</p>
        : <ItemCodeLine id="item-code" category={chosen} />}
      {variant ? (
        <>
          <p>
            <strong>{product?.description}</strong>. {product?.category}, per {product?.unit}.{' '}
            <Link to={`/staff/retail/catalogue/products/sizes/${variant.family_id ?? ''}` as never}>Change the name or category of {variant.family_name}</Link>
          </p>
          <p className="hint">This is one size or colour of {variant.family_name}. Its name, category and unit come from the item, so all of its sizes and colours stay together.</p>
          <label htmlFor="item-size">Size</label>
          <input id="item-size" value={size} maxLength={30} onChange={(e) => setSize(e.target.value)} autoComplete="off" />
          <label htmlFor="item-colour">Colour or print</label>
          <input id="item-colour" value={colour} maxLength={30} onChange={(e) => setColour(e.target.value)} autoComplete="off" />
        </>
      ) : (
        <>
          <Field
            id="item-description"
            label="Description"
            required
            error={description.trim() === '' ? 'Type what the item is.' : null}
            showError={showErrors}
            value={description}
            maxLength={300}
            onChange={(e) => { setDescription(e.target.value); forget(); }}
            autoComplete="off"
          />
          {/* Issue #1286: other names are the item's own, so a size or colour of an item has none here; a new item made in
              sizes saves none either (each size is its own item). */}
          {!sized && (
            <Field
              id="item-also-called"
              label="Also called"
              optional
              hint="Other names sellers search by, with commas between them. For example: kifuba, chain cover."
              error={othersProblem}
              showError={showErrors}
              value={otherNames}
              maxLength={MAX_OTHER_NAMES * (MAX_OTHER_NAME_LENGTH + 2)}
              onChange={(e) => setOtherNames(e.target.value)}
              autoComplete="off"
            />
          )}
          {!product && !exists && !similar && (
            <NameHintsPanel id="item" hints={hints} categoryId={categoryId} categoryFixed={fixed !== undefined}
              choosable={(c) => categoryChoices.some((x) => x.id === c)} openLabel="Open" onOpen={(id) => (onOpen ?? (() => undefined))(id)} onUseCategory={setCategoryId} />
          )}
          {/* Issue #1207 (ADR-186): a tidier name, its unit and category for a tap, once Did you mean has nothing to say. */}
          {!product && !exists && !similar && (hints?.did_you_mean ?? []).length === 0 && (
            <NamingHints
              id="item-description"
              kind="item"
              name={description}
              canAsk={canManage}
              onUseName={(next) => { setDescription(next); forget(); }}
              onUseUnit={(next) => { setUnitId(next); forget(); setPackRows((rows) => forSmallest(rows, units.data ?? [], next)); }}
              {...(fixed === undefined ? { onUseCategory: (next: string) => { if (categoryChoices.some((x) => x.id === next)) setCategoryId(next); } } : {})}
            />
          )}
          <UnitPicker
            id="item-unit"
            keeps={keeps}
            {...(product ? {} : { hint: 'For example piece, bulb, metre, litre. Never a box or a carton.' })}
            // Round 2 of #709: a new item's Single unit lists no package; one added in place stays so its refusal shows.
            units={product ? unitChoices : unitChoices.filter((u) => u.is_package !== true || u.id === unitId)}
            loading={units.data === undefined} load={units}
            value={unitId}
            onChange={(next) => { setUnitId(next); forget(); setPackRows((rows) => forSmallest(rows, units.data ?? [], next)); }}
            error={unitProblem}
            showError={showErrors || (smallest?.is_package === true && !product)}
          />
          {!product && canManage && <NewItemSizes value={sizing} onChange={(next) => {
            // Issue #726: a size taken off loses its edited package prices, so tapped again it starts at the worked-out price.
            const left = new Set(planVariants({ baseCode: '', ...chosenOptions(next), costMinor: 0, sellMinor: 0 }).map((v) => variantKey(v.size, v.colour)));
            setPackEdits((e) => Object.fromEntries(Object.entries(e).filter(([k]) => left.has(k.slice(0, k.lastIndexOf('|'))))));
            setSizing(next);
            save.reset();
          }} />}
          {packsOn && (
            <NewItemPackages
              smallest={smallest}
              units={unitChoices.filter((u) => u.active !== false)}
              load={units}
              answer={inPackages}
              onAnswer={setInPackages}
              rows={packRows}
              onRows={(rows) => { setPackRows(rows); save.reset(); }}
              mayPrice={mayPrice}
              showErrors={showErrors}
              refused={packError}
              soldAt={sellPieces !== null ? sellAt.key : 0}
            />
          )}
        </>
      )}
      {product ? (
        <>
          {/* Issue #728: none here and some at another shop says where, with a switch there. */}
          <ItemElsewhere product={live ?? product} />
          {/* Issue #617: the photo comes first, under the name, not below the packs, barcodes and stock levels. Issue #1196
              (ADR-184): up to 8 photos in order, the first the main photo; each opens full screen. */}
          {canManage && <PhotoGallery owner="product" id={product.id ?? ''} label={product.description ?? ''} canManage />}
          {canManage && <DeleteItem product={live ?? product} onDone={onSaved} />}
          <p className="hint">To change the price, tap Change quantity, name or price above.</p>
          <PacksTurnOn />
          <PackEditor product={live ?? product} />
          <BarcodeEditor product={live ?? product} />
          <StockMinimumEditor productId={product.id ?? ''} item={product.description} unit={product.unit} />
          <MakeFamilyPanel product={live ?? product} />
        </>
      ) : (
        <>
          {profit ? (
            <UsualLevel id="item-buy" use="buy" on={packages.length > 0} rows={packages} units={units.data ?? []} smallest={smallest} answer={buyAt} onAnswer={setBuyAt} showErrors={showErrors}>
              <label htmlFor="item-cost">{`Buying price of one ${oneOf(smallest, 'item')} (${RETAIL_CURRENCY})`}{!product && <Star />}</label>
              <MoneyAmountInput id="item-cost" value={cost} onChange={setCost} aria-invalid={costMinor === null || (!product && showErrors && !costMinor)} aria-required={!product || undefined} autoComplete="off" />
              {/* Issue #1161 (ADR-174): a new item is added with what was paid for one. */}
              {!product && showErrors && !costMinor && <p role="alert" className="field-error" data-testid="item-cost-needed">Type what you paid for one.</p>}
              <Hint>What you pay the supplier for one.</Hint>
            </UsualLevel>
          ) : null}
          <UsualLevel id="item-sell-at" use="sell" on={packages.length > 0} rows={packages} units={units.data ?? []} smallest={smallest} answer={sellAt} onAnswer={setSellAt} showErrors={showErrors}>
            <Field
              id="item-sell"
              label={`Selling price of one ${oneOf(smallest, 'item')} (${RETAIL_CURRENCY})`}
              required
              error={sellMinor === null ? `Type the price you sell one at, in ${RETAIL_CURRENCY}.` : null}
              showError={showErrors}
              control={(props) => <MoneyAmountInput {...props} value={sell} onChange={setSell} autoComplete="off" />}
            />
          </UsualLevel>
          {!profit && <p className="hint">The buying price is set when you buy stock.</p>}
          {sized && <SizePrices rows={preview.rows} profit={profit} onEdit={preview.edit} codesKnown={chosen !== undefined} problem={sizeProblem} showErrors={showErrors}
            packPrices={sizePacks} onPackPrice={(key, v) => setPackEdits((e) => ({ ...e, [key]: v }))} />}
          <PhotoChoice id="item-photo" file={photo} onChange={setPhoto} />
          <PacksTurnOn />
        </>
      )}
      {exists && (
        <ExistsPanel
          item={exists}
          canAddAnyway={exists.mayAddAnyway}
          busy={save.isPending}
          onOpen={(id) => (onOpen ?? (() => undefined))(id)}
          onAddAnyway={(reason) => { if (sending.current) return; sending.current = true; save.mutate(reason); }}
          onChangeName={forget}
        />
      )}
      {similar && !exists && (
        <SimilarPanel
          items={similar}
          busy={save.isPending}
          onOpen={(id) => (onOpen ?? (() => undefined))(id)}
          onSaveAnyway={() => { if (sending.current) return; sending.current = true; setAcceptedKey(nameKey); setSimilar(null); save.mutate(undefined); }}
          onChangeName={forget}
        />
      )}
      {!exists && !packError && !isStale(save.error) && <Problem error={save.error ?? check.error} />}
      <ActionBar>
        <button type="button" className="btn-ghost" onClick={onCancel}>Cancel</button>
        <BusyButton busy={busy} type="submit" className="rt-primary" disabled={exists !== null || similar !== null}>{product ? 'Save changes' : 'Add item'}</BusyButton>
      </ActionBar>
    </form>
  );
}

/**
 * The price form's warning, only when the caller may see profit. The server accepts such a price (the rule is
 * enforced on a sale, `price_below_cost`, unless the seller holds retail.price.below_cost), so this only warns.
 */
export function belowCostHint(sellMinor: number | null, costMinor: number | null): string | null {
  if (sellMinor === null || costMinor === null || costMinor <= 0 || sellMinor > costMinor) return null;
  return `This price is not above the buying price, ${formatMinor(costMinor, RETAIL_CURRENCY)}. A sale at this price is refused unless the seller may sell below the buying price.`;
}

/** A price change as typed, kept with the entry on the phone so Fix opens it again (issue #1055, ADR-152). */
export interface PriceDraft { sell?: string; cost?: string; reason: string }

/** The draft name Fix puts a refused price change back under, for this person and item. */
export const priceFixName = (userId: string, productId: string): string => `price-fix:${userId}:${productId}`;

/** A price change put back by Fix (issue #1055), with the key that Fix gave it: read once as the form opens, then cleared, or null. */
function takeFixedPrice(name: string): { key: string; draft: PriceDraft } | null {
  try {
    const store = typeof sessionStorage === 'undefined' ? null : tabWork;
    if (!store || !draftInProgress(name, store)) return null;
    const saved = loadDraft<PriceDraft | null>(store, name, null);
    // Still held while its entry leaves the phone: the form is told once it can be read.
    if (saved.draft === null) return null;
    store.removeItem(`retail-draft:${name}`);
    store.removeItem(`retail-draft-busy:${name}`);
    return { key: saved.key, draft: saved.draft };
  } catch {
    return null;
  }
}

/** True while a price change or a delivery of this item is on the phone and not sent: it moves the item's version when it goes. A form's own request on its way is not one. */
export const priceWaits = ({ items, formHeld = [] }: ReturnType<typeof useOutbox>, productId: string): boolean => items.some((i) => !formHeld.includes(i.id) && i.state !== 'sent' && i.state !== 'discarded' && (
  (i.entry?.kind === 'price' && i.entry.path === `/api/v1/retail/products/${productId}/prices`)
  || (i.entry?.kind === 'purchase' && JSON.stringify(i.entry.body).includes(`"${productId}"`))));

/** How a price change is sent, or kept on the phone offline with the version it was made against; for useEditForm or saveOver. */
export function priceOver({ product, body, key, entries, userId, branchId, draft }: {
  product: Product; body: { sell_minor?: number; cost_minor?: number; reason: string }; key: string; entries: ReturnType<typeof useEntrySave>; userId: string;
  /** A price is the item's, not a shop's: the shop in use, else the person's first, so the entry shows under a shop. */
  branchId: string;
  draft: PriceDraft;
}) {
  const id = product.id ?? '';
  // Kept offline only with the version the phone read (review of #1057).
  const keepable = typeof product.version === 'number';
  return {
    read: () => retail.getProduct(id),
    send: (version: number) => !keepable ? retail.editPrices(id, version, body, key) : entries.save(
      {
        kind: 'price', path: `/api/v1/retail/products/${id}/prices`, body, key, branchId,
        // What changed, as the bar shows it (third review of #1057): the new selling price, else the new buying price.
        detail: `${product.description ?? 'item'}, ${body.sell_minor !== undefined ? money(body.sell_minor) : `bought at ${money(body.cost_minor ?? 0)}`}`,
        headers: { 'If-Match': `"${version}"` },
        fix: { to: '/staff/retail/catalogue/products', search: { price: id }, draftName: priceFixName(userId, id), draft },
      },
      () => retail.editPrices(id, version, body, key),
    ),
  };
}

interface PriceFormProps { product: Product; onSaved: (text: string) => void; onCancel: () => void }

/** Change an item's prices, over the item as it was when the form opened (issue #1436). */
export function PriceForm(props: PriceFormProps) {
  const staff = useOptionalStaff();
  const name = priceFixName(staff?.me.user_id ?? '', props.product.id ?? '');
  // It reads what Fix put back only as it opens, so it opens again when it was open already.
  const [round, setRound] = useState(0);
  // What was typed in it goes then. It could not be saved while the other change was on the phone, but it is said.
  const typed = useRef(false);
  const [replaced, setReplaced] = useState(false);
  useWhenRestored(name, () => {
    setReplaced(typed.current);
    typed.current = false;
    setRound((n) => n + 1);
  });
  return <PriceFormOf key={round} {...props} fixName={name} replaced={replaced} onTyped={() => { typed.current = true; }} />;
}

interface OverTyped { /** Fix put its change in the place of what was typed here. */ replaced: boolean; onTyped: () => void }

function PriceFormOf({ fixName, ...props }: PriceFormProps & OverTyped & { fixName: string }) {
  const edit = useEditForm<Product>(props.product);
  // Kept here, so that the form is still the one that Fix opened when it starts again over a newer price.
  const [fixed] = useState(() => takeFixedPrice(fixName));
  return <PriceFields key={edit.round} {...props} product={edit.from ?? props.product} edit={edit} typed={edit.round === 0 ? fixed?.draft : undefined} fixKey={fixed?.key} />;
}

function PriceFields({ product, edit, onSaved, onCancel, typed, fixKey, replaced, onTyped }: PriceFormProps & OverTyped & { edit: EditForm<Product>; typed?: PriceDraft; fixKey?: string }) {
  const profit = useProfitAccess();
  const queryClient = useQueryClient();
  const staff = useOptionalStaff();
  const [sell, setSell] = useState(typed?.sell ?? String(product.sell_minor ?? 0));
  const [cost, setCost] = useState(typed?.cost ?? String(product.cost_minor ?? 0));
  const [reason, setReason] = useState(typed?.reason ?? '');
  // Issue #1055 (ADR-152): one key per form, so a change whose answer was lost, or kept on the phone offline, is made once.
  const [key] = useState(() => fixKey ?? newIdempotencyKey());
  const entries = useEntrySave();
  const reasonsAsked = useChangeReasons();
  const sellMinor = parseMinor(sell, RETAIL_CURRENCY);
  const costMinor = profit ? parseMinor(cost, RETAIL_CURRENCY) : null;
  const history = useQuery({ queryKey: ['retail', 'price-history', product.id], queryFn: () => retail.priceHistory(product.id ?? '') });
  const sellChanged = sellMinor !== null && sellMinor !== product.sell_minor;
  const costChanged = profit && costMinor !== null && costMinor !== product.cost_minor;
  // Fourth review of #1057: a price change or a delivery of this item still on the phone (waiting, or refused and not fixed)
  // moves the item's version when it is sent, so a change made now on the version read would be refused as stale. It is said
  // before anything is typed, and nothing is saved until that entry is sent or put right in the bar.
  // The change that this form puts right (issue #1741) is not one of them.
  const outbox = withoutOwn(useOutbox(), key);
  const ahead = priceWaits(outbox, product.id ?? '');
  const valid = !ahead && sellMinor !== null && (!profit || costMinor !== null) && reasonGiven(reasonsAsked, reason.trim() !== '') && (sellChanged || costChanged);
  const hint = belowCostHint(sellMinor, profit ? costMinor : null);
  const body = {
    ...(sellChanged ? { sell_minor: sellMinor ?? 0 } : {}),
    ...(costChanged ? { cost_minor: costMinor ?? 0 } : {}),
    reason: reason.trim(),
  };
  const yours = inWords(sellChanged && `selling price ${money(sellMinor ?? 0)}`, costChanged && `last paid ${money(costMinor ?? 0)}`);
  const save = useMutation({
    meta: { what: `The price of ${product.description ?? 'the item'}`, key },
    // Offline, or when the network drops, the change is kept on the phone and sent with the version it was made against: a
    // price changed by someone else since is refused, and Fix opens this form on the item again (issue #1055, ADR-152).
    mutationFn: () => edit.save({
      fields: (p) => [p.sell_minor, p.cost_minor],
      // Only what was changed goes back into the form (issue #1436): an untouched price of that day would undo a newer one.
      ...priceOver({ product, body, key, entries, userId: staff?.me.user_id ?? '', branchId: staff?.branch ?? staff?.me.branches?.[0]?.id ?? '', draft: { ...(sellChanged ? { sell } : {}), ...(costChanged ? { cost } : {}), reason } }),
    }, yours),
    onError: (error) => reloadIfStale(error, queryClient),
    onSuccess: (saved) => {
      if (isKept(saved)) return;
      void queryClient.invalidateQueries({ queryKey: ['retail'] });
      onSaved(`The price of "${saved.description}" is now ${money(saved.sell_minor ?? 0)}.`);
    },
  });
  if (entries.kept) return <KeptOnPhone item={entries.kept} onNew={onCancel} onFix={entries.another} newLabel="Back to the items" />;
  return (
    <>
      <form onChange={onTyped} onSubmit={(e) => { e.preventDefault(); if (valid) save.mutate(); }}>
        <LookFirst formKey={key} />
        <BeingChanged formKey={key} onLeft={onCancel} />
        {replaced && <p role="status" className="hint">You now see the price change that you are fixing, in place of what you had typed.</p>}
        {entries.offlineMode && <OfflineFormNote what="price change" />}
        {ahead && <p role="status" className="alert alert-warning" data-testid="price-waits">{PRICE_WAITS}</p>}
        <ChangedMeanwhile name={product.description ?? 'the item'} refused={edit.refused} />
        <h2>Change the price of {product.description}</h2>
        <p>Now sells at <strong><Amounts>{money(product.sell_minor ?? 0)}</Amounts></strong>{profit && product.cost_minor !== undefined && <>, last paid <Amounts>{money(product.cost_minor)}</Amounts></>}.</p>
        {profit && (
          <>
            <label htmlFor="price-cost">Last paid ({RETAIL_CURRENCY})</label>
            <MoneyAmountInput id="price-cost" value={cost} onChange={setCost} aria-invalid={costMinor === null} autoComplete="off" />
            <Hint>The last price you paid for one, to help set the selling price. Profit uses the average buying price of the stock in each shop, which every purchase keeps up to date.</Hint>
          </>
        )}
        <label htmlFor="price-sell">New selling price ({RETAIL_CURRENCY})</label>
        <MoneyAmountInput id="price-sell" value={sell} onChange={setSell} aria-invalid={sellMinor === null} autoComplete="off" />
        {hint && <p role="note" className="alert alert-warning"><Amounts>{hint}</Amounts></p>}
        {/* Issue #1628: this form changes what the item costs and sells for; its wholesale prices are one tap away. */}
        {staff && setsPriceLists(staff.me) && canUse(staff.me, 'stock') && (
          <div data-testid="price-wholesale">
            <p className="hint">Wholesale prices stay as they are; change them on the item's own page.</p>
            <ItemPageLink productId={product.id} name={product.description} />
          </div>
        )}
        <ReasonField id="price-reason" label="Why is the price changing?" value={reason} onChange={setReason} asked={reasonsAsked} />
        <Problem error={isStale(save.error) ? null : save.error} />
        <ActionBar>
          <button type="button" className="btn-ghost" onClick={onCancel}>Cancel</button>
          <BusyButton busy={save.isPending} type="submit" className="rt-primary" notReady={!valid}>Save the new price</BusyButton>
        </ActionBar>
      </form>
      <h2>Price history</h2>
      {history.isPending && entries.offlineMode && <p className="muted"><Reach>The price history shows when the phone is back online.</Reach></p>}
      {history.isPending && !entries.offlineMode && <Loading />}
      {!entries.offlineMode && <Problem error={history.error} />}
      {history.data && <PriceHistory changes={history.data} />}
    </>
  );
}

type View = { mode: 'list' } | { mode: 'new' } | { mode: 'edit' | 'price'; id: string };

/**
 * The list, Add an item, or one item's form or price, in the address (`?item=new`, `?item=edit:<id>`, `?item=price:<id>`;
 * issue #1075 review): opening one is a history step, so Back and the header arrow go back to the list, and a reload keeps
 * the form open. Shared by Items and a category's page.
 */
export function useItemView(): [View, (next: View, options?: { push?: boolean }) => void] {
  const [opened, open, close] = useAddressOpen<View>('item', (v) => (v.mode === 'edit' || v.mode === 'price' ? `${v.mode}:${v.id}` : v.mode), (raw) => {
    if (raw === 'new') return { mode: 'new' };
    const [mode, id] = raw.split(':');
    return (mode === 'edit' || mode === 'price') && id ? { mode, id } : undefined;
  });
  return [opened ?? { mode: 'list' }, (next, options) => (next.mode === 'list' ? close() : open(next, options))];
}

/**
 * Issue #1568: closes the item just saved, unless another one was opened since, or the person went to another page, while the answer was on its
 * way. `also` runs with it.
 */
export function useCloseSaved(view: View, back: () => void): (also: () => void) => void {
  const now = useRef(view);
  now.current = view;
  const whileHere = useWhileHere();
  const same = (a: View, b: View) => a.mode === b.mode && ('id' in a ? a.id : '') === ('id' in b ? b.id : '');
  return (also) => whileHere(() => {
    if (!same(now.current, view)) return;
    also();
    back();
  });
}

export function Editing({ id: asked, mode, onSaved, onCancel, onOpen }: { id: string; mode: 'edit' | 'price'; onSaved: (text: string) => void; onCancel: () => void; onOpen: (id: string) => void }) {
  const { branchId } = useBranchView();
  // Issue #1597: the item as the phone has it, while the server's own cannot be had. One added on this phone is not on the server yet.
  const saved = useSavedItem(asked, branchId);
  // Once it was sent, the item is asked for and changed under the id the server gave it.
  const id = useSentId(asked);
  const product = useQuery({ queryKey: ['retail', 'product', id], queryFn: () => retail.getProduct(id), gcTime: 0, enabled: saved?.noServerId !== true });
  const slow = useSlow(product.data === undefined && !wasRefused(product));
  // Issue #1055 (ADR-152): offline the price is changed on the item as the phone's copy has it (its prices and version).
  const online = useOnline();
  const kept = useOffline()?.catalogue;
  // Only an item whose copy carries its version (review of #1057): a change sent with a guessed one would always be refused.
  const copy = !online && mode === 'price' ? Object.values(kept?.products ?? {}).flat().find((p) => p.id === id && typeof p.version === 'number') : undefined;
  // A price form opened on it stays while the server's item is on its way or cannot be read, so nothing typed is lost as the internet returns.
  const openedOn = useRef(copy);
  if (copy) openedOn.current = copy;
  const shown = product.data ?? copy ?? (mode === 'price' && openedOn.current?.id === id ? openedOn.current : undefined);
  const onPhone = useKeepWhileChanging(id, saved, !shown && saved !== null && (saved.noServerId || (mode === 'edit' && !wasRefused(product) && (!online || slow || product.isError))));
  useCrumbTail(shown?.description ?? saved?.product.description, onCancel);
  // Issue #1472: the quantity, the name and the price are one tap from here; the form under it is the rest of the item, and starts again
  // from the item as the sheet left it.
  const [round, setRound] = useState(0);
  const change = mode === 'edit' && <p className="cluster"><ChangeItem main productId={id} name="this item" branchId={branchId} label="Change quantity, name or price" onSaved={() => void product.refetch().then(() => setRound((n) => n + 1))} /> <span className="hint">What is saved there starts this form again, so save what you typed below first.</span></p>;
  if (onPhone.shown) return <ItemOnPhone saved={onPhone.shown} branchId={branchId} onChanging={onPhone.onChanging} />;
  if (!shown && product.isPending && online) return <>{change}<Loading /></>;
  if (!shown && !online) return <p role="status" className="alert alert-warning" data-testid="item-offline-before"><Reach>{mode === 'price' ? PRICE_NOT_ON_PHONE : CHANGE_ITEM_OFFLINE}</Reach></p>;
  if (!shown) return <Problem error={product.error} />;
  return mode === 'edit' ? <>{change}<ProductForm key={`${shown.id}:${round}`} product={shown} onSaved={onSaved} onCancel={onCancel} onOpen={onOpen} /></> : <PriceForm key={shown.id} product={shown} onSaved={onSaved} onCancel={onCancel} />;
}

/** Which items the list shows, in the old app's words (issue #830). */
const SHOWN = [{ value: 'active', label: 'On sale' }, { value: 'off', label: 'Deleted only' }, { value: 'all', label: 'Show deleted too' }] as const;

function SizesLinks() {
  return (
    <>
      <Link className="btn" to={SIZES_NEW as never} data-tour="product-add-sizes">Add an item with sizes and colours</Link>
      <Link className="btn" to={SIZES_JOIN as never} data-tour="product-join-sizes">Join items as sizes of one item</Link>
    </>
  );
}

/** On a phone the ways to add besides Quick add stand over Add an item in one row (issue #1402). */
function OtherWaysToAdd() {
  const { me } = useStaff();
  return (
    <Folded on label="Other ways to add items">
      <p className="cluster">
        {canUse(me, 'quickAdd') && <Link className="btn" to={'/staff/retail/quick-add' as never}>Quick add</Link>}
        {canUse(me, 'importer') && <Link className="btn" to={'/staff/retail/catalogue/import' as never}>Add many items</Link>}
        <SizesLinks />
      </p>
    </Folded>
  );
}

export function ProductList({ onEdit, onPrice, onAdd, added }: { onEdit: (id: string) => void; onPrice: (id: string) => void; onAdd: () => void; added?: Product }) {
  const { me } = useStaff();
  const canCost = useCostAccess();
  const search = useLiveSearch();
  // Issue #690: digits that are a known barcode search by that item's code.
  const { query, match, looking } = useFindTerm(search.term);
  const phone = useIsPhone();
  // Issue #690: the stock of each item in the branch in use, so a phone row shows it in packs and pieces.
  // The server refuses branch_id to a session that may not read stock there, so it is asked only then.
  const { all, branchId, branchName } = useBranchView();
  useTopOnSearch(search.term, phone);
  const stockAt = !all && branchId && holdsAt(me, 'retail.stock.read', branchId) ? branchId : '';
  const [activeFilter, setActiveFilter] = useState<'active' | 'off' | 'all'>('active');
  const categories = useQuery({ queryKey: ['retail', 'catalogue', 'categories'], queryFn: () => retail.listCategories() });
  // Issue #1597: the phone's own copy of these items stands in for a list the server has not answered.
  const online = useOnline();
  const copyLoading = useOffline()?.catalogueLoading === true;
  const copy = usePhoneCopy(all ? undefined : (branchId ?? undefined));
  const noCategories = !online || categories.isError || categories.fetchStatus === 'paused';
  const lateCategories = useSlow(categories.data === undefined && !wasRefused(categories));
  const known = categories.data ?? (!wasRefused(categories) && (noCategories || lateCategories) ? copy?.categories : undefined);
  const [categoryId, setCategoryId, chipReady, visitCategory] = useChosenChip('items', known, noCategories, categories.data !== undefined);
  // Issue #798: `?category=<id>` chooses that category's chip for this visit only (the remembered chip is left as it was), then
  // leaves the address, so a category elsewhere opens its items.
  const { search: asked, go } = useAddress();
  const fromAddress = typeof asked.category === 'string' ? asked.category : '';
  // The id asked for, kept so a category that is not in the list (removed, or never there) is said, not dropped in silence.
  const [askedCategory, setAskedCategory] = useState('');
  // Issue #863: `?unit=<id>` (a unit row on Units) shows that unit's items for this visit, every category, as a visit too: the
  // remembered chip is left as it was, and the unit is kept only on this screen until Show every unit.
  const fromUnit = typeof asked.unit === 'string' ? asked.unit : '';
  const [unitId, setUnitId] = useState('');
  useEffect(() => {
    if (fromAddress === '' && fromUnit === '') return;
    visitCategory(fromAddress);
    setAskedCategory(fromAddress);
    setUnitId(fromUnit);
    go('/staff/retail/catalogue/products', {}, true);
  }, [fromAddress, fromUnit, visitCategory, go]);
  const unknownCategory = askedCategory !== '' && categories.data !== undefined && !categories.data.some((c) => c.id === askedCategory);
  const units = useQuery({ queryKey: ['retail', 'catalogue', 'units'], queryFn: () => retail.listUnits(), enabled: unitId !== '' });
  const unitName = (units.data ?? []).find((u) => u.id === unitId)?.name
    ?? (units.data === undefined && unitId !== '' ? copy?.items.flatMap((p) => [{ id: p.unit_id, name: p.unit }, ...(p.packs ?? []).map((k) => ({ id: k.unit_id, name: k.unit }))]).find((u) => u.id === unitId)?.name : undefined);
  const unknownUnit = unitId !== '' && units.data !== undefined && unitName === undefined;
  const shownUnit = unknownUnit ? '' : unitId;
  const active = activeFilter === 'all' ? undefined : activeFilter === 'active';
  const pageKey = ['retail', 'catalogue', 'products', query, categoryId, shownUnit, activeFilter, stockAt];
  const page = useInfiniteQuery({
    queryKey: pageKey,
    queryFn: ({ pageParam, signal }) => retail.listCatalogue({ query, categoryId, unitId: shownUnit, branchId: stockAt, ...(active === undefined ? {} : { active }), ...(pageParam ? { cursor: pageParam } : {}), signal }),
    initialPageParam: '',
    getNextPageParam: (last) => last.next_cursor || undefined,
    // Another shop never shows the last one's stock under its name (issue #1395).
    placeholderData: (last, asked) => (asked?.queryKey[7] === stockAt ? last : undefined),
    // A unit from the address waits for the unit list, so one that is gone never shows an empty list first.
    enabled: chipReady && (unitId === '' || units.data !== undefined || units.isError || units.fetchStatus === 'paused' || !online),
  });
  const listed = onlyMatch((page.data?.pages ?? []).flatMap((p) => p.items ?? []), match, (p) => p.id) ?? [];
  // How far down the phone's list the person has gone, for this very list.
  const listKey = [search.term, categoryId, shownUnit, activeFilter, all ? 'all' : (branchId ?? '')].join('|');
  const [gone, setGone] = useState({ key: '', rows: ROWS_AT_A_TIME });
  const further = gone.key === listKey;
  const rows = further ? gone.rows : ROWS_AT_A_TIME;
  const unanswered = page.data === undefined || page.isPlaceholderData;
  const unreachable = !online || page.fetchStatus === 'paused';
  // A refusal is an answer: the wait ends there, and the next search or filter starts one of its own (review of #1601).
  const refused = wasRefused(page);
  const late = useSlow(unanswered && !refused);
  const onPhone = useMemo(() => (copy && (unanswered || further) ? findOnPhone(copy.items, { term: search.term, unitId: shownUnit, categoryId }) : null), [copy, unanswered, further, search.term, shownUnit, categoryId]);
  // The server's answer takes the place of the phone's list only once it reaches as far down, so nothing jumps under the person's thumb.
  const behind = further && !unanswered && !refused && page.hasNextPage && listed.length < Math.min(rows, onPhone?.found.length ?? 0);
  const fromPhone = onPhone !== null && (unanswered ? !refused && (unreachable || late || page.isError) : behind);
  const { fetchNextPage } = page;
  useEffect(() => {
    if (behind && !unreachable && !page.isFetching && !page.isError) void fetchNextPage();
  }, [behind, unreachable, page.isFetching, page.isError, fetchNextPage]);
  // With no internet and no copy the last filter's answer is not this one's.
  const waiting = !fromPhone && (page.isPending || (page.isPlaceholderData && unreachable));
  const finding = !fromPhone && !waiting && (page.isPlaceholderData || (page.isFetching && !page.isFetchingNextPage));
  // Issue #689: the item just added leads the unfiltered list, wherever it would fall in the pages, as the list last read it.
  const leads = added && (page.data || fromPhone) && query === '' && categoryId === '' && shownUnit === '' && activeFilter !== 'off' ? added : undefined;
  // The phone holds only the items in use: none of its rows is an answer to Deleted only.
  const every = waiting ? [] : !fromPhone ? listed : activeFilter === 'off' ? [] : (onPhone?.found ?? []);
  const whole = leads && !waiting ? [every.find((p) => p.id === leads.id) ?? leads, ...every.filter((p) => p.id !== leads.id)] : every;
  const items = fromPhone ? whole.slice(0, rows) : whole;
  const more = fromPhone ? items.length < whole.length : page.hasNextPage && !waiting;
  const showMore = () => {
    // A list kept from an earlier visit may stop at its first pages; with no internet the phone's copy goes on from there.
    if (fromPhone || (unreachable && copy && activeFilter === 'active')) setGone({ key: listKey, rows: items.length + ROWS_AT_A_TIME });
    else void page.fetchNextPage();
  };
  const columns = { stock: stockAt !== '', price: items.some((p) => p.sell_minor !== undefined) };
  // Which are low or finished, as My stock has them, read after the list and only where a row says its stock.
  // An item switched off is asked for too when the list shows them, or one that is finished would look as if the shop never had it.
  const phoneRows = fromPhone ? onPhone : null;
  const screen = useMemo(() => (phoneRows ? { at: copy?.at ?? 0, scope: itemsScope(stockAt), rows: phoneRows.found.filter((i) => i.qty !== undefined).map((i) => ({ id: i.id ?? '', qty: i.qty ?? '0' })) } : { at: page.dataUpdatedAt, scope: itemsScope(stockAt), rows: page.data?.pages.flatMap((p) => (p.items ?? []).filter((i) => i.qty !== undefined).map((i) => ({ id: i.id ?? '', qty: i.qty ?? '0' }))) }), [phoneRows, copy, page.data, page.dataUpdatedAt, stockAt]);
  const { levels: read } = useStockLevels({ branchId: stockAt, includeInactive: activeFilter !== 'active', includeClosed: false }, screen, phone && stockAt !== '' && page.data !== undefined && !fromPhone);
  // The phone's copy takes the new quantity of an item just changed, but its prices are all of one time (ADR-240 decision 8).
  const again = useCopyAgain(itemsScope(stockAt), phoneRows?.found);
  const levels = useMemo(() => (phoneRows ? { ...read, again } : read), [phoneRows, read, again]);
  const canPrice = (me.permissions ?? []).includes(PRICE);
  const g = useCategoryGroups({ screen: 'items', items, categoryOf: (p) => p.category, resetKey: [query, categoryId, shownUnit, activeFilter].join('|'), searching: query !== '', pending: page.isPlaceholderData && !fromPhone });
  const card = (p: Product) => <ProductCard key={p.id} product={p} again={levels.again?.has(p.id ?? '')} showCost={canCost} canPrice={canPrice} onEdit={() => onEdit(p.id ?? '')} onPrice={() => onPrice(p.id ?? '')} extra={<><ScreenLink screen="stock" to="/staff/retail/stock" search={p.id ? { item: p.id } : undefined} label={`See the stock of ${p.description}`}>Stock</ScreenLink> <ItemPageLink productId={p.id} name={p.description} /></>} />;
  // Each chip counts what a tap on it shows: on the phone's list, what is on the phone.
  const chipCounts = fromPhone ? activeFilter !== 'off' : categories.data !== undefined;
  const shownCategories = fromPhone ? (known ?? []).map((c) => ({ ...c, product_count: onPhone?.counts.get(c.id ?? '') ?? 0 })) : (known ?? []);
  const chosenName = shownCategories.find((c) => c.id === categoryId)?.name;
  // Issue #690: search first, the category chips under it, both kept at the top on a phone, where each item is one row that opens it.
  const exporting = <ExportButton exportKey="retail.export.items" what="the items on screen, every one, not only the ones loaded" params={{ q: query || undefined, category_id: categoryId || undefined, unit_id: shownUnit || undefined, active: active === undefined ? undefined : String(active) }} />;
  const unknown = (
    <>
      {unknownCategory && <p className="hint" role="status" data-testid="category-not-found">That category could not be found, so every category is shown.</p>}
      {unknownUnit && <p className="hint" role="status" data-testid="unit-not-found">That unit could not be found, so the items of every unit are shown.</p>}
    </>
  );
  // How many there are is known only once the last page is in.
  const counted = fromPhone ? (activeFilter === 'off' ? undefined : whole.length) : page.data && !page.hasNextPage && !finding && !waiting ? items.length : undefined;
  const count = fromPhone ? whole.length : page.data && !waiting ? items.length : undefined;
  const words = (n: number) => `${n.toLocaleString('en')} ${n === 1 ? 'item' : 'items'}`;
  const pick = (id: string) => { setCategoryId(id); toTop(); };
  // The category is what this list is narrowed by most, so each one is a chip, the chosen one first; the sheet has them too.
  const chosen = shownCategories.find((c) => c.id === categoryId);
  const chips: ListChip[] = [
    ...(shownUnit !== '' ? [{ key: 'unit', label: `Unit: ${unitName ?? 'one unit'}`, on: true, onTap: () => { setUnitId(''); toTop(); } }] : []),
    ...(activeFilter !== 'active' ? [{ key: 'active', label: activeFilter === 'off' ? 'Deleted only' : 'With deleted', on: true, onTap: () => { setActiveFilter('active'); toTop(); } }] : []),
    ...(chosen ? [{ key: chosen.id ?? '', label: chosen.name ?? '', count: counted, on: true, onTap: () => pick('') }] : []),
    ...chipsOf(shownCategories, categoryId, chipCounts).filter((c) => c.id !== '' && c.id !== categoryId).map((c) => ({ key: c.id, label: c.name, count: c.count, on: false, onTap: () => pick(c.id) })),
  ];
  const top = phone ? (
    <>
      {unknown}
      <ListHeader
        tour="product-search"
        search={
          <SearchBox
            id="items-search" label="Search by name, code, barcode or category" search={search} fetching={finding} count={count} more={!fromPhone && page.hasNextPage}
            placeholder={counted ? `Search ${words(counted)}` : 'Search items'}
            trailing={
              <ListFilter
                tour="product-filters" on={chips.filter((c) => c.on).length} done={counted === undefined ? 'Show the items' : `Show ${words(counted)}`} said={counted === undefined || search.term !== '' ? undefined : words(counted)}
                onClear={() => { setCategoryId(''); setActiveFilter('active'); setUnitId(''); toTop(); }}
              >
                <div>
                  <h3>Category</h3>
                  <CategoryChips categories={shownCategories} value={categoryId} onChange={pick} counts={chipCounts} />
                </div>
                <div>
                  <h3>Show</h3>
                  <Segmented label="Show" options={SHOWN} value={activeFilter} onChange={(next) => { setActiveFilter(next); toTop(); }} />
                </div>
              </ListFilter>
            }
          />
        }
        chips={<ListChips chips={chips} found={search.term !== '' && counted !== undefined ? `${counted} found` : undefined} />}
        tools={<ReportToolsSlot />}
        where={<ShopNow name={all ? allOf(placesWord(me)) : branchName} />}
      />
      {exporting}
    </>
  ) : (
    <>
      <FindBar>
        <div data-tour="product-search"><SearchBox id="items-search" label="Search by name, code, barcode or category" search={search} fetching={finding} count={count} more={!fromPhone && page.hasNextPage} /></div>
        <CategoryChips categories={shownCategories} value={categoryId} onChange={setCategoryId} counts={chipCounts} />
      </FindBar>
      {/* Issue #1317 (ADR-196): every item under the search, category, unit and in use switch on screen; the search is kept masked. */}
      {exporting}
      {unknown}
      {shownUnit !== '' && (unitName !== undefined || units.isError || fromPhone) && (
        <div role="status" className="alert alert-info" data-testid="one-unit">
          <p>Showing only the items whose single unit or package is {unitName ?? 'this unit'}.</p>
          <button type="button" className="btn-sm" onClick={() => setUnitId('')}>Show every unit</button>
        </div>
      )}
      <p className="cluster">
        {/* Issue #870: a list of items at once on Import items. Quick add is the page's main button, in the bar (issue #1506). */}
        {canUse(me, 'importer') && <Link className="btn" to={'/staff/retail/catalogue/import' as never}>Add many items</Link>}
        {mayAddItems(me) && <button type="button" onClick={onAdd} data-tour="product-add">Add an item</button>}
        {mayAddItems(me) && <SizesLinks />}
      </p>
      {/* Issue #1161 (ADR-174): only someone who may see profit adds items; anyone else is told so, once. */}
      {!mayAddItems(me) && <p className="hint" data-testid="items-needs-cost">{ADD_NEEDS_COST}</p>}
      <NextSteps at="items" steps={[
        { label: 'Count stock', screen: 'stocktake', to: '/staff/retail/stocktake' },
        { label: 'Buy stock', screen: 'restock', to: '/staff/retail/restock' },
      ]} />
      <div className="rt-row" data-tour="product-filters">
        <div>
          <label htmlFor="items-active">Show</label>
          <select id="items-active" value={activeFilter} onChange={(e) => setActiveFilter(e.target.value as 'active' | 'off' | 'all')}>
            {SHOWN.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </div>
      </div>
    </>
  );
  return (
    <>
      {top}
      {waiting && (copyLoading ? <p className="loading">Loading</p> : <ListPending paused={unreachable} />)}
      {fromPhone && <PhoneListNote why={unreachable ? 'offline' : page.isError ? 'failed' : 'slow'} at={copy?.at ?? 0} onRetry={() => void page.refetch()} />}
      {fromPhone && activeFilter === 'all' && <p className="hint" role="status">{DELETED_NOT_KEPT}</p>}
      <Problem error={fromPhone ? null : page.error} />
      {fromPhone && activeFilter === 'off' && <p className="empty-state" role="status">{DELETED_NOT_KEPT}</p>}
      {(fromPhone ? activeFilter !== 'off' : page.data && !waiting && !looking) && items.length === 0 && (search.term ? (
        <NoItem
          term={search.term}
          onClear={search.clear}
          category={chosenName}
          onSearchAll={() => { setCategoryId(''); setActiveFilter('all'); }}
          filtered={activeFilter === 'off'}
          onPhone={fromPhone}
        />
      ) : shownUnit !== ''
        ? <p className="empty-state">No items use this unit. Choose Show every unit, or give an item this unit with Change.</p>
        : <p className="empty-state">{phone && mayAddItems(me) ? 'No items found. Add one with Quick add, or choose another category.' : 'No items found. Add one with Add an item, or choose another category.'}</p>)}
      <div data-tour="product-list">
        <ReadingRest queryKey={pageKey} fetching={page.isFetching} />
        <SearchResults fetching={finding}>
          {phone ? (
            items.length > 0 && <ItemLines items={items} columns={columns} levels={levels} onOpen={onEdit} />
          ) : (
            <>
              {items.length > 0 && <GroupControls state={g} paged={more} />}
              {g.active ? <GroupedCards state={g} renderItem={card} /> : <ul style={{ listStyle: 'none', padding: 0 }}>{items.map(card)}</ul>}
            </>
          )}
        </SearchResults>
      </div>
      {more && <button type="button" onClick={showMore} disabled={!fromPhone && ((page.isFetchingNextPage && !unreachable) || page.isPlaceholderData)}>{page.isFetchingNextPage && !fromPhone && !unreachable ? 'Loading' : 'Show more items'}</button>}
      {mayAddItems(me)
        // Quick add is what a shop owner uses daily, so it is the one tap; its page leads to Add an item (review of #1424). Whoever may
        // add an item here may use it: both need the same rights.
        ? <AddButton screen="quickAdd" to="/staff/retail/quick-add" label="Quick add" {...(phone ? { tour: 'product-add', holds: 'product-add-sizes product-join-sizes' } : {})} />
        : phone && <p className="hint" data-testid="items-needs-cost">{ADD_NEEDS_COST}</p>}
    </>
  );
}

/** Issue #1080: the one line Items shows when opened from the menu's Cartons and boxes. */
export const PACKS_HINT = 'Tap an item to add its carton or box.';

export function ProductsPage() {
  const { me } = useStaff();
  const phone = useIsPhone();
  const [view, setView] = useItemView();
  // Issue #1055: Fix of a refused price change kept on the phone opens its item's price form, `?price=<id>`, once.
  const { search: asked, go } = useAddress();
  const priceOf = typeof asked.price === 'string' ? asked.price : '';
  useEffect(() => {
    if (priceOf === '') return;
    // In place of the handoff's own step, never one more on top of it: Back then leaves Items (review of 3b52dde).
    setView({ mode: 'price', id: priceOf }, { push: false });
    go('/staff/retail/catalogue/products', {}, true);
  }, [priceOf, go]);
  // Issue #1080: opened from the menu's Cartons and boxes, the list says in one line that a pack is set up inside its item.
  const fromPacks = asked.packs === 'yes' && mayAddPacks(me);
  // The menu's Cartons and boxes says so on the page it opens too (issue #1412).
  const title = fromPacks ? PRICES_AND_PACKS.packs.label : 'Items';
  useCrumbLabel(title);
  const [added, setAdded] = useState<Product | undefined>(undefined);
  const { show, toast } = useToast();
  const back = () => setView({ mode: 'list' });
  const open = (id: string) => { setAdded(undefined); setView({ mode: 'edit', id }); };
  const closeSaved = useCloseSaved(view, back);
  const saved = (text: string, item?: Product) => { closeSaved(() => setAdded(item)); show(text, 'success'); };
  return (
    <Gate screen="products" title={title}>
      {/* Issue #700: once Add an item saves, its next steps lead the list until another item is saved or opened. */}
      {view.mode === 'list' && added && <ItemAddedNext item={added} onAnother={() => setView({ mode: 'new' })} />}
      {view.mode === 'list' && fromPacks && <div data-testid="packs-hint"><Hint full>{PACKS_HINT}</Hint></div>}
      {view.mode === 'list' && <ProductList added={added} onAdd={() => setView({ mode: 'new' })} onEdit={open} onPrice={(id) => setView({ mode: 'price', id })} />}
      {/* What the item's card on a laptop also opens: its stock in each shop and every movement. */}
      {phone && view.mode === 'edit' && <p className="cluster"><ItemPageLink productId={view.id} /></p>}
      <ScreenToast.Provider value={show}>
        {view.mode === 'new' && phone && <OtherWaysToAdd />}
        {view.mode === 'new' && <ProductForm onSaved={saved} onCancel={back} onOpen={open} />}
        {(view.mode === 'edit' || view.mode === 'price') && <Editing id={view.id} mode={view.mode} onSaved={saved} onCancel={back} onOpen={open} />}
      </ScreenToast.Provider>
      {toast}
    </Gate>
  );
}

export const ProductsRoute = createLazyRoute('/staff/retail/catalogue/products')({ component: ProductsPage });
