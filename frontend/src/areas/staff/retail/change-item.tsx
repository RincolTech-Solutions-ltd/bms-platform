import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useRouter } from '@tanstack/react-router';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { droppedConnection } from '../../../api/client';
import { itemPageApi, type ItemStock } from '../../../api/item-page';
import { showWhen } from '../../../api/business-day';
import { LIST_PRICE_KEYS, RETAIL_CURRENCY, RetailError, isWaiting, retail, type Product, type Purchase, type SimilarProduct, type WholesaleSaved } from '../../../api/retail';
import { WORDS } from '../../../app/glossary';
import { ActionBar } from '../../../app/ui/ActionBar';
import { BusyButton } from '../../../app/ui/BusyButton';
import { ChangedByOther, saveOver, useOnScreen } from '../../../app/ui/edit-form';
import { Folded } from '../../../app/ui/Folded';
import { Hint } from '../../../app/ui/Hint';
import { MoneyAmountInput } from '../../../app/ui/MoneyInput';
import { Sheet } from '../../../app/ui/Sheet';
import { branchLabel } from '../../../auth/branch';
import { Amounts } from '../../../components/Amounts';
import { parseMinor } from '../../../components/money';
import { Loading, SkeletonList } from '../../../components/states';
import { isKept, useEntrySave } from '../../../offline/keep-entry';
import { setsPriceLists } from '../../../offline/price-lists';
import { useOffline, useOnline, useOutbox } from '../../../offline/offline-context';
import { useStaff } from '../context';
import { ExistsPanel, SimilarPanel, existingOf, type ExistingItem } from './catalogue-names';
import { PRICE_NOT_ON_PHONE, PRICE_WAITS, belowCostHint, priceOver, priceWaits } from './catalogue-products';
import { VariantNote } from './catalogue-variants';
import { ReasonField, reasonGiven, useChangeReasons } from './change-reasons';
import { newIdempotencyKey } from './idempotency';
import { milliOf, parseCount, qtyString, showDate, showQty } from './maths';
import { PURCHASING, UNITS, canUse, capabilityOn, holds, holdsAt } from './permissions';
import { REASONS, correctionRequest, correctionWords, differenceWords, movementTitle, quantityProblem, signedQty } from './stock-correct-state';
import { failureTeller, notSavedWords, useSayDone } from './toast';
import { useStillHere } from '../../../app/ui/still-here';
import { Problem, WaitingForApproval, money, useProfitAccess } from './ui';
import { qtyWords, unitWord } from './units-state';
import { WholesaleRow, useWholesale } from './wholesale-fields';
import { forOtherList, pricesToSend, typedFor, unitsOfItem, wholesaleHold, wholesaleUnitsOf, type ListName, type TypedPrices } from './wholesale-state';
import { Reach, reachWords, useBackWords } from '../../../offline/not-the-internet';

// Change an item in one sheet: how many are in stock here, its name, its selling and buying price (issue #1865) and its wholesale prices (issue
// #1628), each filled in with what is there now. Only what was changed is sent, by the routes there always were: a stock correction with its reason
// and trail (ADR-044), the item's own change and its price change (ADR-221), each over the record as the sheet opened on it and under a key
// of its own, and the wholesale prices in their list (ADR-243), which never touch the item. They are up to four saves, so one may go through and another not: the sheet then says which is which and keeps the rest.
//
// A part is Saved only once the server answered yes to that very change. When its answer is lost (a weak connection) the sheet asks what is
// there now: still the old value, it was not saved; something else, the same request goes again under its own key, which the server answers
// as it did the first time; no answer to that either, it is not known yet, and the part keeps what was typed, unchanged, until it is.
//
// The buying price typed here is the last price paid for one, as on the price form, and goes with the selling price as one change with one line
// in the price history. The shop's average of what was paid moves with purchases only (ADR-079), so stock value and past profit stay right:
// it is said under the box, with the way to the purchase that would change it.

const COUNT = 'retail.stocktake.commit';
const MANAGE = 'retail.catalogue.manage';
const PRICE = 'retail.price.edit';

type Session = Parameters<typeof holds>[0] & Parameters<typeof holdsAt>[0] & { branches?: { id?: string }[] };

/** True when this person may change something of an item: its quantity at the shop (at any shop when none is chosen), its name or its prices. */
export function mayChange(me: Session, branchId: string | null): boolean {
  return holds(me, MANAGE) || holds(me, PRICE) || setsPriceLists(me) || (branchId !== null ? holdsAt(me, COUNT, branchId) : (me.branches ?? []).some((b) => holdsAt(me, COUNT, b.id ?? '')));
}

/** The one button, wherever an item is shown, and its sheet. `branchId`: the shop chosen at the top, null while every shop is. */
export function ChangeItem({ productId, name, branchId, label = 'Change', main = false, bar = false, onSaved, onOpen }: { productId: string; name: string; branchId: string | null; label?: string; main?: boolean; /** The main button of an item's own page: in the bar at the bottom (rule 6). */ bar?: boolean; onSaved?: () => void; /** The sheet was opened or closed, for a page that must keep it while something is typed. */ onOpen?: (open: boolean) => void }) {
  const { me } = useStaff();
  const [open, setOpened] = useState(false);
  const setOpen = (next: boolean) => { setOpened(next); onOpen?.(next); };
  if (!mayChange(me, branchId)) return null;
  const button = <button type="button" className={bar ? 'rt-primary' : main ? 'btn-secondary' : 'btn-sm'} data-tour="item-change" aria-haspopup="dialog" aria-label={`${label}: ${name}`} onClick={() => setOpen(true)}>{label}</button>;
  return (
    <>
      {bar ? <ActionBar>{button}</ActionBar> : button}
      <Sheet full open={open} onClose={() => setOpen(false)} title={label === 'Change' ? `Change ${name}` : label}>
        <ChangeSheet productId={productId} branchId={branchId} onClose={() => setOpen(false)} onSaved={onSaved} />
      </Sheet>
    </>
  );
}

interface SheetProps { productId: string; branchId: string | null; onClose: () => void; onSaved?: () => void }

interface Opened { product: Product; stock?: ItemStock; offline?: boolean }

/**
 * Reads the item and what each shop holds, afresh, so the sheet never opens on an old quantity or price. Once the form is open it stays as
 * it is: a later read that fails, or a phone that goes offline, takes nothing typed away (review of #1474). The lists behind the sheet are
 * read again when it closes, however it is closed.
 */
export function ChangeSheet(props: SheetProps) {
  const { me } = useStaff();
  const online = useOnline();
  const queryClient = useQueryClient();
  const { productId, onSaved } = props;
  const [opened, setOpened] = useState<Opened | null>(null);
  const reading = opened === null;
  const product = useQuery({ queryKey: ['retail', 'product', productId], queryFn: () => retail.getProduct(productId), gcTime: 0, enabled: reading });
  const stock = useQuery({ queryKey: ['retail', 'item-stock', productId], queryFn: ({ signal }) => itemPageApi.item(productId, signal), enabled: reading && canUse(me, 'stock') });
  // Offline a price is changed on the phone's own copy, with its version (ADR-152); nothing else is.
  const kept = useOffline()?.catalogue;
  const copy = online || !reading ? undefined : Object.values(kept?.products ?? {}).flat().find((p) => p.id === productId && typeof p.version === 'number');

  const refresh = useRef(() => undefined as void);
  refresh.current = () => { void queryClient.invalidateQueries({ queryKey: ['retail'] }); onSaved?.(); };
  const sheet = useRef({ changed: false, closed: false });
  useEffect(() => {
    const now = sheet.current;
    now.closed = false;
    return () => {
      now.closed = true;
      if (now.changed) refresh.current();
      now.changed = false;
    };
  }, []);
  // An answer that comes after the sheet was closed refreshes at once.
  const onChanged = () => { if (sheet.current.closed) refresh.current(); else sheet.current.changed = true; };

  let ready: Opened | null = null;
  if (!online) ready = copy ? { product: copy, offline: true } : null;
  else if (!product.error && !stock.error && product.data && product.isFetchedAfterMount && (!canUse(me, 'stock') || stock.isFetchedAfterMount)) ready = { product: product.data, stock: stock.data };
  if (reading && ready) setOpened(ready);
  const form = opened ?? ready;
  if (form) return <ChangeForm {...props} {...form} online={online} onChanged={onChanged} />;
  if (!online) return <p role="status" className="alert alert-warning" data-testid="item-offline-before"><Reach>{PRICE_NOT_ON_PHONE}</Reach></p>;
  if (product.error || stock.error) return <Problem error={product.error ?? stock.error} />;
  return <SkeletonList label="Loading the item" />;
}

/** What became of one part of a save. */
interface Part { of: 'qty' | 'name' | 'sell' | 'wholesale'; as: 'saved' | 'now' | 'kept' | 'waits' | 'refused' | 'unknown'; words: string; /** The same as it is said once the sheet has gone, for a part that was not saved or is not known. */ told?: string }

const inOrder = (parts: Part[], as: Part['as']) => parts.filter((p) => p.as === as).map((p) => p.words);

/** "Wholesale price, UGX 900 for one piece", with what was taken off. */
const savedPrices = (saved: WholesaleSaved): string => {
  const prices = saved.prices ?? [];
  const each = prices.map((p) => (p.price_minor === undefined ? `none for one ${(unitWord(p.unit) || 'item').toLowerCase()}` : `${money(p.price_minor)} for one ${(unitWord(p.unit) || 'item').toLowerCase()}`));
  return `${saved.price_list} price${prices.length === 1 ? '' : 's'}, ${each.join(', ')}`;
};

/** The prices that were changed, "Selling price, UGX 5,500, and buying price, UGX 3,200" or the one of them. */
const changedPrices = (p: { sell_minor?: number; cost_minor?: number }): string => {
  const both = p.sell_minor !== undefined && p.cost_minor !== undefined;
  const sell = p.sell_minor === undefined ? '' : `${WORDS.sellingPrice}, ${money(p.sell_minor)}`;
  const cost = p.cost_minor === undefined ? '' : `${both ? WORDS.buyingPrice.toLowerCase() : WORDS.buyingPrice}, ${money(p.cost_minor)}`;
  return both ? `${sell}, and ${cost}` : sell || cost;
};

/** What those prices are on a record: the amount of the one that was changed, or both by name. */
const pricesNow = (p: { sell_minor?: number; cost_minor?: number }): string =>
  p.sell_minor !== undefined && p.cost_minor !== undefined
    ? `${money(p.sell_minor)} to sell and ${money(p.cost_minor)} to buy`
    : money(p.sell_minor ?? p.cost_minor ?? 0);

/** Whether the server never answered a request, so what became of it is not known. Any other error is its answer. */
const noAnswer = (error: unknown) => droppedConnection(error) || !(error instanceof RetailError) || error.status === 0 || error.status >= 500 || error.code === 'idempotency_in_progress';

/** No answer came and what is there now could not be read either, or its answer was lost again. */
class NotKnownYet extends Error {}
/** No answer came, and the server still holds what was there before. */
class StillBefore extends Error {}

/**
 * Sends a change, and when its answer is lost asks whether anything moved. Something did: the same request goes again, and since it carries
 * the same key (or the same version) the server answers for that very change and never makes it twice.
 */
async function answered<R>(send: () => Promise<R>, moved: () => Promise<boolean>): Promise<R> {
  try {
    return await send();
  } catch (error) {
    if (!noAnswer(error) || error instanceof ChangedByOther) throw error;
  }
  if (!(await moved().catch(() => { throw new NotKnownYet(); }))) throw new StillBefore();
  try {
    return await send();
  } catch (error) {
    throw noAnswer(error) && !(error instanceof ChangedByOther && error.now) ? new NotKnownYet() : error;
  }
}

function ChangeForm({ productId, product, stock, branchId, offline = false, online, onClose, onChanged }: SheetProps & Opened & { online: boolean; onChanged: () => void }) {
  const back = useBackWords(online);
  const sayDone = useSayDone();
  const { me, branch } = useStaff();
  const router = useRouter({ warn: false });
  const queryClient = useQueryClient();
  const profit = useProfitAccess();
  const reasonsAsked = useChangeReasons();
  const entries = useEntrySave();
  const waitsOnPhone = priceWaits(useOutbox(), productId);
  const wanted = useOnScreen();
  const stillHere = useStillHere();
  // The item as the sheet opened on it, or as a save here left it.
  const [from, setFrom] = useState(product);
  const unit = from.unit;

  const shops = (me.branches ?? []).filter((b) => holdsAt(me, COUNT, b.id ?? ''));
  const [shop, setShop] = useState(branchId ?? (shops.length === 1 ? (shops[0]?.id ?? '') : ''));
  const mayCount = !offline && shop !== '' && holdsAt(me, COUNT, shop);
  const mayName = !offline && holds(me, MANAGE) && !from.variant;
  const mayPrice = holds(me, PRICE);
  // As on the price form: whoever may change prices and sees profit, on an item that came with its buying price.
  const mayCost = mayPrice && profit && from.cost_minor !== undefined;
  // What each shop held when the sheet opened: the server compares it with the shelf, so nothing sold meanwhile is lost.
  const [shelf, setShelf] = useState<Record<string, string>>(() => Object.fromEntries((stock?.shops ?? []).map((s) => [s.branch_id ?? '', s.qty ?? '0'])));
  const held = shelf[shop] ?? '0';
  const shopName = branchLabel((me.branches ?? []).find((b) => b.id === shop)) || (stock?.shops ?? []).find((s) => s.branch_id === shop)?.name || 'this shop';

  const [qty, setQty] = useState(showQty(held));
  const [reason, setReason] = useState('');
  const [name, setName] = useState(from.description ?? '');
  const [sell, setSell] = useState(String(from.sell_minor ?? 0));
  const [cost, setCost] = useState(String(from.cost_minor ?? 0));
  const [why, setWhy] = useState('');
  // Issue #1628 (ADR-243): the wholesale prices, by the rules of Quick add and Buy stock; what the item sells for itself is another part.
  const unitsOn = capabilityOn(me, 'retail', UNITS);
  const [wholesaleList, setWholesaleList] = useState<string>();
  const [wholesaleTyped, setWholesaleTyped] = useState<TypedPrices>({});
  const wholesale = useWholesale(wholesaleList, [from]);
  const mayWholesale = !offline && wholesale.on;
  const wholesaleIds = wholesaleUnitsOf(from, unitsOn);
  const wholesaleNow = wholesale.nowOf(from.id);
  const wholesaleHeld = mayWholesale && wholesaleHold(wholesaleTyped, wholesaleIds, wholesale.state, wholesaleNow) !== null;
  const wholesalePrices = mayWholesale ? pricesToSend(wholesaleTyped, wholesaleIds) : [];
  const [pressed, setPressed] = useState(false);
  const [parts, setParts] = useState<Part[]>([]);
  /** The request a quantity sent for approval waits under, so the note leads to it (issue #1850). */
  const [asked, setAsked] = useState<string>();
  const [similar, setSimilar] = useState<SimilarProduct[] | null>(null);
  const [exists, setExists] = useState<ExistingItem | null>(null);
  const [accepted, setAccepted] = useState('');
  // A new key for each new change; the same key only for the same change sent again after its answer was lost.
  const lost = useRef<Partial<Record<Part['of'], { text: string; key: string }>>>({});
  const keyFor = (of: Part['of'], change: unknown) => {
    const text = JSON.stringify(change);
    const was = lost.current[of];
    lost.current[of] = was?.text === text ? was : { text, key: newIdempotencyKey() };
    return lost.current[of].key;
  };
  const tried = useRef(new Set<string>());

  const forget = () => { setSimilar(null); setExists(null); };
  const chooseShop = (id: string) => { setShop(id); setQty(showQty(shelf[id] ?? '0')); setReason(''); setParts((was) => was.filter((p) => p.of !== 'qty')); };
  const milli = parseCount(qty);
  const qtyChanged = mayCount && milli !== milliOf(held);
  const nameChanged = mayName && name.trim() !== (from.description ?? '');
  const sellMinor = parseMinor(sell, RETAIL_CURRENCY);
  const sellChanged = mayPrice && !waitsOnPhone && sellMinor !== from.sell_minor;
  const costMinor = mayCost ? parseMinor(cost, RETAIL_CURRENCY) : null;
  const costChanged = mayCost && !waitsOnPhone && costMinor !== from.cost_minor;
  const pricesChanged = sellChanged || costChanged;
  const problems = {
    qty: qtyChanged ? quantityProblem(qty, held) : null,
    reason: qtyChanged && milli !== null && !reasonGiven(reasonsAsked, reason.trim() !== '') ? 'Say why the quantity changes.' : null,
    name: nameChanged && name.trim() === '' ? 'Type the name.' : null,
    sell: sellChanged && sellMinor === null ? 'Type the selling price.' : null,
    cost: costChanged && costMinor === null ? 'Type the buying price.' : null,
    why: pricesChanged && !reasonGiven(reasonsAsked, why.trim() !== '') ? 'Say why the price changes.' : null,
    // The row says why, and opens on it.
    wholesale: wholesaleHeld ? 'Check the wholesale prices.' : null,
  };
  const changed = qtyChanged || nameChanged || pricesChanged || wholesaleHeld || wholesalePrices.length > 0;
  const hint = pricesChanged ? belowCostHint(sellMinor, costMinor) : null;
  // Opened with the internet and the phone lost it: the form stays, and Save waits.
  const waitsForNet = !offline && !online;
  // A part that is being sent, or whose answer is not known yet, stays as it was sent.
  const fixed = (of: Part['of'], sending = save.isPending) => sending || parts.some((p) => p.of === of && p.as === 'unknown');
  const typing = <T,>(of: Part['of'], set: (value: T) => void) => (value: T) => { if (!fixed(of)) set(value); };
  const said = (problem: string | null) => pressed && problem && <p role="alert" className="rt-flag">{problem}</p>;

  const send = async (duplicateReason?: string): Promise<Part[]> => {
    const done: Part[] = [];
    const itemName = product.description ?? 'The item';
    /** Says what became of a part that was not saved. `before`: what is there while it is not; `value`: what was sent. */
    const failed = (of: Part['of'], words: string, before: string, value: string, error: unknown) => {
      // Not known before, and now it was changed but cannot be read: it may be this person's own save, so it is still not known.
      if (error instanceof ChangedByOther && fixed(of, false)) error = new NotKnownYet();
      const silent = error instanceof NotKnownYet || error instanceof StillBefore;
      const key = lost.current[of]?.key;
      const named = `${itemName}, ${words}`;
      const told = error instanceof StillBefore ? `${named} was not saved. ${reachWords('The internet dropped')}, and it is still ${before}.` : notSavedWords(named, error, key);
      if (silent) tried.current.add(`${of}:${value}`);
      else delete lost.current[of];
      if (error instanceof NotKnownYet) done.push({ of, as: 'unknown', words, told });
      else if (error instanceof StillBefore) done.push({ of, as: 'refused', words: `${words}: ${reachWords('the internet dropped')}, and it is still ${before}. Tap Save to send it again.`, told });
      else done.push({ of, as: 'refused', words: `${words}: ${error instanceof Error ? error.message : 'Something went wrong.'}`, told });
    };
    /** What is there now is not what the sheet opened on: a colleague's change, or an earlier one of this person that came in late. */
    const moved = (of: Part['of'], words: string, now: string, value: string) => {
      delete lost.current[of];
      done.push({ of, as: 'refused', words: tried.current.has(`${of}:${value}`)
        ? `${words}: it is ${now} now, as you had put in before. Put yours in again if it is still right.`
        : `${words}: someone else changed it to ${now} while this was open. It shows here now. Put yours in again if it is still right.`, told: `${itemName}, ${words} was not saved. It is ${now} now.` });
    };
    let base = from;
    const versionMoved = async () => (await retail.getProduct(productId)).version !== base.version;
    if (qtyChanged) {
      const what = `Quantity at ${shopName}`;
      const words = `${what}, ${qtyWords(qty, unit)}`;
      const body = correctionRequest(shop, productId, qty, reason, held);
      const key = keyFor('qty', body);
      const shelfNow = async () => (await itemPageApi.item(productId)).shops?.find((s) => s.branch_id === shop)?.qty ?? '0';
      let seen: string | undefined;
      const nowIs = (now: string) => { setShelf((s) => ({ ...s, [shop]: now })); setQty(showQty(now)); setReason(''); };
      try {
        const answer = await answered(() => retail.correctStock(body, key), async () => { seen = await shelfNow(); return milliOf(seen) !== milliOf(held); });
        delete lost.current.qty;
        if (isWaiting(answer)) {
          done.push({ of: 'qty', as: 'waits', words: `The quantity at ${shopName} stays ${qtyWords(held, unit)}. Changing it to ${qtyWords(qty, unit)} waits for an administrator.` });
          setAsked(answer.approval_id);
          setQty(showQty(held));
          setReason('');
        } else {
          done.push({ of: 'qty', as: 'saved', words });
          nowIs(seen ?? answer.new_qty ?? qtyString(milli ?? 0));
        }
       
      } catch (error) {
        if (error instanceof RetailError && error.code === 'stock_moved') {
          // The refusal names the quantity now; without it the shelf is read again.
          const told = error.problem?.current_qty;
          const now = typeof told === 'string' ? told : await shelfNow().catch(() => undefined);
          if (now === undefined) failed('qty', words, '', qty, error);
          else if (milliOf(now) === milli) {
            delete lost.current.qty;
            done.push({ of: 'qty', as: 'now', words: `${what}: it is ${qtyWords(now, unit)} now` });
            nowIs(now);
          } else {
            moved('qty', words, qtyWords(now, unit), `${shop}:${showQty(now)}`);
            nowIs(now);
          }
        } else failed('qty', words, qtyWords(held, unit), `${shop}:${showQty(qtyString(milli ?? 0))}`, error);
      }
    }
    if (nameChanged) {
      const typed = name.trim();
      const words = `Name, ${typed}`;
      try {
        const saved = await answered(() => saveOver(base, {
          send: (version) => retail.updateProduct(productId, version, { description: typed, ...(duplicateReason ? { duplicate_reason: duplicateReason } : {}) }),
          read: () => retail.getProduct(productId), fields: (p) => p.description, already: (p) => p.description?.toLowerCase() === typed.toLowerCase(),
        }, wanted), versionMoved);
        base = saved;
        done.push({ of: 'name', as: 'saved', words: `Name, ${saved.description ?? typed}` });
        setName(saved.description ?? typed);
      } catch (error) {
        const found = existingOf(error);
        if (found) setExists({ ...found, mayAddAnyway: found.mayAddAnyway && holds(me, 'core.settings.manage') });
        const now = error instanceof ChangedByOther ? (error.now as Product | undefined) : undefined;
        if (now) { base = now; moved('name', words, `"${now.description}"`, now.description ?? ''); setName(now.description ?? ''); } else failed('name', words, `"${base.description}"`, typed, error);
      }
    }
    if (pricesChanged) {
      // One change of the item's prices, with only what was typed in it: an untouched price of when the sheet opened would undo a newer one.
      const body = { ...(sellChanged ? { sell_minor: sellMinor ?? 0 } : {}), ...(costChanged ? { cost_minor: costMinor ?? 0 } : {}), reason: why.trim() };
      const words = changedPrices(body);
      /** The same prices of a record of the item. */
      const ofThese = (p: Product) => ({ ...(sellChanged ? { sell_minor: p.sell_minor ?? 0 } : {}), ...(costChanged ? { cost_minor: p.cost_minor ?? 0 } : {}) });
      const typed = JSON.stringify(ofThese({ sell_minor: sellMinor ?? 0, cost_minor: costMinor ?? 0 }));
      const key = keyFor('sell', body);
      try {
        const saved = await answered(() => saveOver(base, {
          fields: ofThese, already: (p) => JSON.stringify(ofThese(p)) === typed,
          ...priceOver({ product: base, body, key, entries, userId: me.user_id ?? '', branchId: branch ?? me.branches?.[0]?.id ?? '', draft: { ...(sellChanged ? { sell } : {}), ...(costChanged ? { cost } : {}), reason: why } }),
        }, wanted), versionMoved);
        delete lost.current.sell;
        if (isKept(saved)) {
          done.push({ of: 'sell', as: 'kept', words });
          base = { ...base, ...ofThese({ sell_minor: sellMinor ?? 0, cost_minor: costMinor ?? 0 }) };
        } else {
          base = saved;
          done.push({ of: 'sell', as: 'saved', words });
        }
        setWhy('');
      } catch (error) {
        const now = error instanceof ChangedByOther ? (error.now as Product | undefined) : undefined;
        if (now) {
          base = now;
          moved('sell', words, pricesNow(ofThese(now)), JSON.stringify(ofThese(now)));
          if (sellChanged) setSell(String(now.sell_minor ?? 0));
          if (costChanged) setCost(String(now.cost_minor ?? 0));
        } else failed('sell', words, pricesNow(ofThese(base)), typed, error);
      }
    }
    if (wholesalePrices.length > 0) {
      const body = { ...wholesale.send, wholesale_prices: wholesalePrices };
      const key = keyFor('wholesale', body);
      try {
        // Under its key the same request is made once, so one whose answer was lost simply goes again.
        const saved = await answered(() => retail.setWholesalePrices(productId, body, key), () => Promise.resolve(true));
        delete lost.current.wholesale;
        done.push({ of: 'wholesale', as: 'saved', words: savedPrices(saved) });
        setWholesaleTyped({});
        for (const k of LIST_PRICE_KEYS) void queryClient.invalidateQueries({ queryKey: [...k] });
      } catch (error) {
        failed('wholesale', 'Wholesale prices', '', '', error);
      }
    }
    setFrom(base);
    // The price's answer carries the item, so it may also answer for a name that was not known.
    return done.map((p) => (p.of === 'name' && p.as === 'unknown' && base.description === name.trim() ? { ...p, as: 'saved' } : p));
  };

  // toast-exempt: said elsewhere: sayDone names exactly the parts that were saved, and the sheet the ones that were not
  // key-exempt: each part goes under a key of its own, and `failed` asks for that key when it is refused
  const save = useMutation({
    meta: { what: `The change to ${product.description ?? 'the item'}` },
    mutationFn: async ({ sure, duplicateReason }: { sure?: boolean; duplicateReason?: string }): Promise<Part[] | null> => {
      // The name is looked up before anything is sent, so a name that is taken stops the whole save (issue #352).
      if (nameChanged && !sure && accepted !== name.trim()) {
        const found = await retail.similarProducts({ description: name.trim(), unitId: from.unit_id ?? '', excludeId: productId });
        const same = (found.exact ?? [])[0];
        if (same) { setExists({ id: same.id ?? '', code: same.code ?? '', name: same.description ?? '', mayAddAnyway: holds(me, 'core.settings.manage') }); return null; }
        if ((found.similar ?? []).length > 0) { setSimilar(found.similar ?? []); return null; }
        setAccepted(name.trim());
      }
      return send(duplicateReason);
    },
    onMutate: () => {
      forget();
      return failureTeller();
    },
    onSuccess: (done, _how, tell) => {
      const gone = !stillHere();
      if (!done) {
        if (gone) tell(`The change to ${product.description ?? 'the item'} was not saved. Another item has the same or nearly the same name.`);
        return;
      }
      if (gone) done.forEach((p) => p.told && tell(p.told));
      if (done.some((p) => p.as !== 'refused' && p.as !== 'kept')) onChanged();
      const all = done.every((p) => p.as === 'saved');
      if (all) sayDone(`Saved. ${inOrder(done, 'saved').join('. ')}.`);
      if (!wanted()) return;
      setPressed(false);
      if (all) onClose();
      else setParts(done);
    },
  });
  /** Every way to save comes through here, so nothing that was typed and is not right is passed over (review of #1474). */
  const press = (how: { sure?: boolean; duplicateReason?: string } = {}) => {
    if (save.isPending) return;
    setPressed(true);
    if (!changed) return onClose();
    if (waitsForNet || Object.values(problems).some((p) => p !== null)) return;
    save.mutate(how);
  };
  const openOther = (id: string) => { onClose(); void router?.navigate({ to: '/staff/retail/items/$productId', params: { productId: id } }); };
  const [saved, now, notSaved, notKnown, onPhone, waits] = (['saved', 'now', 'refused', 'unknown', 'kept', 'waits'] as const).map((as) => inOrder(parts, as)) as [string[], string[], string[], string[], string[], string[]];
  const wrong = notSaved.length + notKnown.length > 0;
  const average = (stock?.shops ?? []).find((s) => s.branch_id === shop)?.avg_cost_minor;
  const id = `change-${productId}`;
  return (
    <form className="stack change-item" noValidate onSubmit={(e) => { e.preventDefault(); press(); }}>
      {offline && online && <p role="status" className="alert alert-info" data-testid="change-offline"><strong>{back}</strong> Close this and open it again to change the {wholesale.on ? 'quantity, the name or wholesale prices' : 'quantity or the name'}.</p>}
      {offline && !online && <p role="status" className="alert alert-warning" data-testid="change-offline"><strong><Reach>You are offline.</Reach></strong> {mayPrice ? <><Reach>{`A new selling ${mayCost ? 'or buying ' : ''}price is kept on this phone and sent when it is back online.`}</Reach> </> : 'Changing an item needs the internet.'}{mayPrice && (wholesale.on ? 'The quantity, the name and wholesale prices need the internet.' : 'The quantity and the name need the internet.')}</p>}
      {waitsForNet && <p role="status" className="alert alert-warning" data-testid="change-offline"><strong><Reach>You are offline.</Reach></strong> What you typed stays here. <Reach>Save works again when the internet is back.</Reach></p>}
      {parts.length > waits.length && (
        <div role={wrong ? 'alert' : 'status'} className={`alert ${wrong ? 'alert-warning' : 'alert-info'}`} data-testid="change-parts">
          {saved.length > 0 && <p><strong>Saved:</strong> <Amounts>{saved.join('. ')}</Amounts>.</p>}
          {now.length > 0 && <p><Amounts>{now.join('. ')}</Amounts>.</p>}
          {onPhone.length > 0 && <p><strong><Reach>Kept on this phone, sent when it is back online:</Reach></strong> <Amounts>{onPhone.join('. ')}</Amounts>.</p>}
          {notSaved.length > 0 && <><p><strong>Not saved:</strong></p><ul>{notSaved.map((w) => <li key={w}><Amounts>{w}</Amounts></li>)}</ul></>}
          {notKnown.length > 0 && <p><strong>Not known yet:</strong> <Amounts>{notKnown.join('. ')}</Amounts>. <Reach>The internet dropped before the answer came. Tap Save to check.</Reach></p>}
        </div>
      )}
      {waits.length > 0 && <WaitingForApproval what={waits.join(' ')} see={asked ?? true} />}
      {!offline && branchId === null && shops.length > 1 && (
        <div>
          <label htmlFor={`${id}-shop`}>Which shop is the quantity of?</label>
          {/* empty: shown only with two shops or more to count at. */}
          <select id={`${id}-shop`} value={shop} disabled={fixed('qty')} onChange={(e) => chooseShop(e.target.value)}>
            <option value="">Choose a shop</option>
            {shops.map((b) => <option key={b.id} value={b.id}>{branchLabel(b)}</option>)}
          </select>
        </div>
      )}
      {mayCount && (
        <div>
          <label htmlFor={`${id}-qty`}>In stock at {shopName}{unit ? ` (${unit})` : ''}</label>
          <input id={`${id}-qty`} inputMode="decimal" autoComplete="off" value={qty} readOnly={fixed('qty')} onChange={(e) => typing('qty', setQty)(e.target.value)} aria-invalid={problems.qty !== null} />
          {said(problems.qty)}
          {qtyChanged && milli !== null && (
            <div className="change-why">
              <p className="hint" aria-live="polite">{differenceWords(qty, held, unit)}</p>
              <label htmlFor={`${id}-reason`}>{reasonsAsked ? 'Reason' : 'Reason (if you like)'}</label>
              <input id={`${id}-reason`} autoComplete="off" maxLength={280} value={reason} readOnly={fixed('qty')} onChange={(e) => typing('qty', setReason)(e.target.value)} aria-invalid={problems.reason !== null} />
              {said(problems.reason)}
              <div className="chip-row" role="group" aria-label="Ready reasons">
                {REASONS.map((r) => <button key={r.value} type="button" className="chip" aria-pressed={reason === r.label} onClick={() => typing('qty', setReason)(r.label)}>{r.label}</button>)}
              </div>
            </div>
          )}
        </div>
      )}
      {mayName ? (
        <div>
          <label htmlFor={`${id}-name`}>Name</label>
          <input id={`${id}-name`} autoComplete="off" maxLength={200} value={name} readOnly={fixed('name')} onChange={(e) => typing('name', (v: string) => { setName(v); forget(); })(e.target.value)} aria-invalid={problems.name !== null} />
          {said(problems.name)}
        </div>
      ) : from.variant && <div><p className="change-shown"><span>Name</span> <strong>{from.description}</strong></p><VariantNote product={from} /></div>}
      {similar && <SimilarPanel items={similar} busy={save.isPending} onOpen={openOther} onChangeName={forget} onSaveAnyway={() => { setAccepted(name.trim()); press({ sure: true }); }} />}
      {exists && <ExistsPanel item={exists} canAddAnyway={exists.mayAddAnyway} busy={save.isPending} onOpen={openOther} onChangeName={forget} onAddAnyway={(duplicateReason) => press({ sure: true, duplicateReason })} />}
      {mayPrice && (
        <div>
          <label htmlFor={`${id}-sell`}>{WORDS.sellingPrice} ({RETAIL_CURRENCY})</label>
          <MoneyAmountInput id={`${id}-sell`} autoComplete="off" disabled={waitsOnPhone} readOnly={fixed('sell')} value={sell} onChange={typing('sell', setSell)} aria-invalid={problems.sell !== null} />
          {waitsOnPhone && <p role="status" className="hint">{PRICE_WAITS}</p>}
          {said(problems.sell)}
          {hint && <p role="note" className="hint"><Amounts>{hint}</Amounts></p>}
        </div>
      )}
      {mayCost && (
        <BuyingPrice product={from} average={average} shopName={shop === '' ? '' : shopName} offline={offline}>
          {/* Issue #1872: for one of the unit, so the price of a roll never goes in the box of a metre. */}
          <label htmlFor={`${id}-cost`}>{`${WORDS.buyingPrice} for one ${unitWord(unit) || 'item'} (${RETAIL_CURRENCY})`}</label>
          <MoneyAmountInput id={`${id}-cost`} autoComplete="off" disabled={waitsOnPhone} readOnly={fixed('sell')} value={cost} onChange={typing('sell', setCost)} aria-invalid={problems.cost !== null} />
          {said(problems.cost)}
        </BuyingPrice>
      )}
      {pricesChanged && reasonsAsked && <div><ReasonField id={`${id}-why`} label="Why is the price changing?" value={why} onChange={typing('sell', setWhy)} asked />{said(problems.why)}</div>}
      {mayWholesale && (
        <ul className="row-list fold-rows line-fold">
          <WholesaleRow
            id={id}
            standing
            wholesale={wholesale}
            item={{ productId: from.id }}
            units={unitsOfItem(from, { unitsOn, costMinor: profit ? from.cost_minor : undefined, retailMinor: sellMinor ?? from.sell_minor ?? null })}
            typed={wholesaleTyped}
            now={wholesaleNow}
            onTyped={typing('wholesale', setWholesaleTyped)}
            onList={typing('wholesale', (next: ListName) => { setWholesaleList(next.id); setWholesaleTyped((was) => forOtherList(was, typedFor({ kind: 'one', list: next, on: [] }))); })}
            showErrors={pressed}
            disabled={fixed('wholesale')}
          />
        </ul>
      )}
      {profit && !mayCost && <BuyingPrice product={from} average={average} shopName={shop === '' ? '' : shopName} offline={offline} />}
      <Problem error={save.error} />
      <div className="change-save"><BusyButton type="submit" className="btn-primary btn-block" busy={save.isPending} disabled={waitsForNet && changed}>{parts.length > 0 && !changed ? 'Close' : 'Save'}</BusyButton></div>
      <More product={from} shop={offline ? '' : shop} unit={unit} />
    </form>
  );
}

/** The buying price: the box of whoever may change the last price paid (`children`), or what it is; then the average, which purchases alone move, and the way to one. */
function BuyingPrice({ product, average, shopName, offline, children }: { product: Product; average: number | null | undefined; shopName: string; offline: boolean; children?: ReactNode }) {
  const { me } = useStaff();
  // From the purchases that still stand, by the day each was made: the price history also has a line for a purchase that was voided, with
  // the price from before it (review of #1474). Goods received against an order are not in that list, so with orders on no day is said.
  const buys = !offline && canUse(me, 'restock') && !capabilityOn(me, 'retail', PURCHASING);
  const purchases = useQuery({ queryKey: ['retail', 'last-purchase', product.id], queryFn: ({ signal }) => retail.listPurchases({ productId: product.id, status: 'posted', limit: 20, signal }), enabled: buys });
  const last = (purchases.data?.items ?? []).reduce<Purchase | undefined>((newest, p) => (!newest || (p.purchased_on ?? '') > (newest.purchased_on ?? '') ? p : newest), undefined);
  const paid = last?.lines?.filter((l) => l.product_id === product.id).at(-1)?.cost_minor;
  const shown = average ?? product.cost_minor;
  if (shown === undefined) return null;
  const about = children
    ? `What you paid last for one. Profit uses the average${average != null ? ` at ${shopName}, ${money(average)}` : ' of what you paid'}.`
    : average != null ? `The average of what you paid for the stock at ${shopName}.` : 'What you paid last.';
  return (
    <div data-testid="change-cost">
      {children ?? <p className="change-shown"><span>{WORDS.buyingPrice}</span> <strong><Amounts>{shown > 0 ? money(shown) : 'None yet'}</Amounts></strong></p>}
      <p className="hint">
        <Amounts>{about}</Amounts>
        <Amounts>{last && paid !== undefined ? ` Last bought ${showDate(last.purchased_on)} at ${money(paid)}.` : ''}</Amounts>
        {' '}{children ? 'Only purchases change the average' : 'To change it, correct the purchase'}{canUse(me, 'restock') ? <>{children ? '. Correct one in ' : ' in '}<Link to="/staff/retail/restocks">{WORDS.pastPurchases}</Link></> : ''}.
      </p>
    </div>
  );
}

/** The rest of an item, behind one row, so the four things changed daily keep the sheet. */
function More({ product, shop, unit }: { product: Product; shop: string; unit?: string }) {
  const { me } = useStaff();
  const [history, setHistory] = useState(false);
  const row = (to: string, label: ReactNode, search?: Record<string, string>) => <Link className="link-row" to={to as never} {...(search ? { search: search as never } : {})}>{label}</Link>;
  const id = product.id ?? '';
  return (
    <Folded on label="More">
      {holds(me, MANAGE) && row('/staff/retail/catalogue/products', 'Category, unit, other names, sizes and photo', { item: `edit:${id}` })}
      {holds(me, PRICE) && row('/staff/retail/catalogue/products', 'The history of its prices', { item: `price:${id}` })}
      {shop !== '' && canUse(me, 'stock') && <button type="button" className="btn-sm" aria-expanded={history} onClick={() => setHistory(!history)}>See its history here</button>}
      {history && <StockHistory productId={id} unit={unit} branchId={shop} />}
      <Hint full>
        Bought in the wrong pack or at the wrong price? Open {WORDS.pastPurchases} and choose Correct this purchase. Kept in the wrong unit? A unit is never
        converted once there is stock, since 10 rolls would become 10 metres: add a new item in the right unit, set this one to 0 here, and buy the
        new one. The old quantity stays in the history, with who changed it and why, and does not count as lost, damaged or used.
      </Hint>
    </Folded>
  );
}

/** What moved the item at one shop, newest first: deliveries, sales, counts and changes of the quantity, with who and why. */
export function StockHistory({ productId, unit, branchId }: { productId: string; unit?: string; branchId: string }) {
  const { me } = useStaff();
  const history = useQuery({
    queryKey: ['retail', 'stock-history', branchId, productId],
    queryFn: ({ signal }) => retail.stockHistory({ productId, branchId, limit: 30, signal }),
  });
  if (history.isPending) return <Loading />;
  if (!history.data) return <Problem error={history.error} />;
  if (history.data.items.length === 0) return <p className="empty-state">Nothing has moved this item here yet.</p>;
  return (
    <ul style={{ listStyle: 'none', padding: 0 }} aria-label="Stock history">
      {history.data.items.map((m) => (
        <li key={m.id} className="rt-card" data-testid="history-line">
          <p><strong>{showWhen(m.at)}</strong> {movementTitle(m)}: <strong>{signedQty(m, unit)}</strong></p>
          {correctionWords(m) && <p>{correctionWords(m)}</p>}
          {m.note && <p className="hint">{m.note}</p>}
          <p className="hint">By {m.by === me.user_id ? 'you' : 'a colleague'}</p>
        </li>
      ))}
      {history.data.next_cursor && <li className="hint">Older lines are not shown here.</li>}
    </ul>
  );
}
