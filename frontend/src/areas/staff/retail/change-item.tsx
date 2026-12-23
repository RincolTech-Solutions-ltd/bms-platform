import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useRouter } from '@tanstack/react-router';
import { useRef, useState, type ReactNode } from 'react';
import { itemPageApi, type ItemStock } from '../../../api/item-page';
import { RETAIL_CURRENCY, RetailError, isWaiting, retail, type Product, type SimilarProduct } from '../../../api/retail';
import { WORDS } from '../../../app/glossary';
import { BusyButton } from '../../../app/ui/BusyButton';
import { ChangedByOther, saveOver, useOnScreen } from '../../../app/ui/edit-form';
import { Folded } from '../../../app/ui/Folded';
import { Hint } from '../../../app/ui/Hint';
import { MoneyAmountInput } from '../../../app/ui/MoneyInput';
import { Segmented } from '../../../app/ui/Segmented';
import { Sheet } from '../../../app/ui/Sheet';
import { branchLabel } from '../../../auth/branch';
import { Amounts } from '../../../components/Amounts';
import { parseMinor } from '../../../components/money';
import { SkeletonList } from '../../../components/states';
import { isKept, useEntrySave } from '../../../offline/keep-entry';
import { useOffline, useOnline, useOutbox } from '../../../offline/offline-context';
import { useStaff } from '../context';
import { ExistsPanel, SimilarPanel, existingOf, type ExistingItem } from './catalogue-names';
import { PRICE_NOT_ON_PHONE, PRICE_WAITS, belowCostHint, priceOver, priceWaits, showWhen } from './catalogue-products';
import { VariantNote } from './catalogue-variants';
import { ReasonField, reasonGiven, useChangeReasons } from './change-reasons';
import { newIdempotencyKey } from './idempotency';
import { milliOf, parseCount, qtyString, showQty } from './maths';
import { canUse, holds, holdsAt } from './permissions';
import { REASONS, correctionRequest, correctionWords, differenceWords, movementTitle, quantityProblem, signedQty, type ReasonCode } from './stock-correct-state';
import { sayDone } from './toast';
import { Problem, WaitingForApproval, money, useProfitAccess } from './ui';
import { qtyWords } from './units-state';

// Change an item in one sheet: how many are in stock here, its name and its selling price, each filled in with what is there now, and the
// buying price with where it comes from. Only what was changed is sent, by the routes there always were: a stock correction with its reason
// and trail (ADR-044), the item's own change and its price change (ADR-221), each over the record as the sheet opened on it and under a key
// of its own. They are three saves, so one may go through and another not: the sheet then says which is which and keeps the rest.
//
// The buying price is the shop's average of what was paid (ADR-079). It moves with purchases only, so stock value and past profit stay
// right; here it is shown, with the way to the purchase that would change it.

const COUNT = 'retail.stocktake.commit';
const MANAGE = 'retail.catalogue.manage';
const PRICE = 'retail.price.edit';

type Session = Parameters<typeof holds>[0] & Parameters<typeof holdsAt>[0] & { branches?: { id?: string }[] };

/** True when this person may change something of an item: its quantity at the shop (at any shop when none is chosen), its name or its price. */
export function mayChange(me: Session, branchId: string | null): boolean {
  return holds(me, MANAGE) || holds(me, PRICE) || (branchId !== null ? holdsAt(me, COUNT, branchId) : (me.branches ?? []).some((b) => holdsAt(me, COUNT, b.id ?? '')));
}

/** The one button, wherever an item is shown, and its sheet. `branchId`: the shop chosen at the top, null while every shop is. */
export function ChangeItem({ productId, name, branchId, label = 'Change', main = false, onSaved }: { productId: string; name: string; branchId: string | null; label?: string; main?: boolean; onSaved?: () => void }) {
  const { me } = useStaff();
  const [open, setOpen] = useState(false);
  if (!mayChange(me, branchId)) return null;
  return (
    <>
      <button type="button" className={main ? 'btn-secondary' : 'btn-sm'} data-tour="item-change" aria-haspopup="dialog" aria-label={`${label}: ${name}`} onClick={() => setOpen(true)}>{label}</button>
      <Sheet open={open} onClose={() => setOpen(false)} title={label === 'Change' ? `Change ${name}` : label}>
        <ChangeSheet productId={productId} branchId={branchId} onClose={() => setOpen(false)} onSaved={onSaved} />
      </Sheet>
    </>
  );
}

interface SheetProps { productId: string; branchId: string | null; onClose: () => void; onSaved?: () => void }

/** Reads the item and what each shop holds, afresh, so the sheet never opens on an old quantity or price. */
export function ChangeSheet(props: SheetProps) {
  const { me } = useStaff();
  const online = useOnline();
  const { productId } = props;
  const product = useQuery({ queryKey: ['retail', 'product', productId], queryFn: () => retail.getProduct(productId), gcTime: 0 });
  const stock = useQuery({ queryKey: ['retail', 'item-stock', productId], queryFn: ({ signal }) => itemPageApi.item(productId, signal), enabled: canUse(me, 'stock') });
  // Offline a price is changed on the phone's own copy, with its version (ADR-152); nothing else is.
  const kept = useOffline()?.catalogue;
  const copy = online ? undefined : Object.values(kept?.products ?? {}).flat().find((p) => p.id === productId && typeof p.version === 'number');
  if (!online) return copy ? <ChangeForm {...props} product={copy} offline /> : <p role="status" className="alert alert-warning" data-testid="item-offline-before">{PRICE_NOT_ON_PHONE}</p>;
  if (product.error || stock.error) return <Problem error={product.error ?? stock.error} />;
  if (!product.data || !product.isFetchedAfterMount || (canUse(me, 'stock') && !stock.isFetchedAfterMount)) return <SkeletonList label="Loading the item" />;
  return <ChangeForm {...props} product={product.data} stock={stock.data} />;
}

/** What became of one part of a save. */
interface Part { as: 'saved' | 'kept' | 'waits' | 'refused'; words: string }

const inOrder = (parts: Part[], as: Part['as']) => parts.filter((p) => p.as === as).map((p) => p.words);

function ChangeForm({ productId, product, stock, branchId, offline = false, onClose, onSaved }: SheetProps & { product: Product; stock?: ItemStock; offline?: boolean }) {
  const { me, branch } = useStaff();
  const queryClient = useQueryClient();
  const router = useRouter({ warn: false });
  const profit = useProfitAccess();
  const reasonsAsked = useChangeReasons();
  const entries = useEntrySave();
  const waitsOnPhone = priceWaits(useOutbox().items, productId);
  const wanted = useOnScreen();
  // The item as the sheet opened on it, or as a save here left it.
  const [from, setFrom] = useState(product);
  const unit = from.unit;

  const shops = (me.branches ?? []).filter((b) => holdsAt(me, COUNT, b.id ?? ''));
  const [shop, setShop] = useState(branchId ?? (shops.length === 1 ? (shops[0]?.id ?? '') : ''));
  const mayCount = !offline && shop !== '' && holdsAt(me, COUNT, shop);
  const mayName = !offline && holds(me, MANAGE) && !from.variant;
  const mayPrice = holds(me, PRICE);
  // What each shop held when the sheet opened: the server compares it with the shelf, so nothing sold meanwhile is lost.
  const [shelf, setShelf] = useState<Record<string, string>>(() => Object.fromEntries((stock?.shops ?? []).map((s) => [s.branch_id ?? '', s.qty ?? '0'])));
  const held = shelf[shop] ?? '0';
  const shopName = branchLabel((me.branches ?? []).find((b) => b.id === shop)) || (stock?.shops ?? []).find((s) => s.branch_id === shop)?.name || 'this shop';

  const [qty, setQty] = useState(showQty(held));
  const [reason, setReason] = useState<ReasonCode | null>(null);
  const [note, setNote] = useState('');
  const [name, setName] = useState(from.description ?? '');
  const [sell, setSell] = useState(String(from.sell_minor ?? 0));
  const [why, setWhy] = useState('');
  const [pressed, setPressed] = useState(false);
  const [parts, setParts] = useState<Part[]>([]);
  const [similar, setSimilar] = useState<SimilarProduct[] | null>(null);
  const [exists, setExists] = useState<ExistingItem | null>(null);
  const [accepted, setAccepted] = useState('');
  // The same change sent again (a lost answer) carries the same key, a different one a new key.
  const keys = useRef(new Map<string, string>());
  const keyFor = (change: unknown) => {
    const text = JSON.stringify(change);
    const key = keys.current.get(text) ?? newIdempotencyKey();
    keys.current.set(text, key);
    return key;
  };

  const chooseShop = (id: string) => { setShop(id); setQty(showQty(shelf[id] ?? '0')); setReason(null); setNote(''); };
  const milli = parseCount(qty);
  const qtyChanged = mayCount && milli !== milliOf(held);
  const nameChanged = mayName && name.trim() !== (from.description ?? '');
  const sellMinor = parseMinor(sell, RETAIL_CURRENCY);
  const sellChanged = mayPrice && !waitsOnPhone && sellMinor !== from.sell_minor;
  const problems = {
    qty: qtyChanged ? quantityProblem(qty, held) : null,
    reason: qtyChanged && milli !== null && reason === null ? 'Tap why the quantity changes.' : null,
    name: nameChanged && name.trim() === '' ? 'Type the name.' : null,
    sell: sellChanged && sellMinor === null ? 'Type the selling price.' : null,
    why: sellChanged && !reasonGiven(reasonsAsked, why.trim() !== '') ? 'Say why the price changes.' : null,
  };
  const changed = qtyChanged || nameChanged || sellChanged;
  const hint = sellChanged ? belowCostHint(sellMinor, profit ? (from.cost_minor ?? null) : null) : null;
  const said = (problem: string | null) => pressed && problem && <p role="alert" className="rt-flag">{problem}</p>;

  const send = async (duplicateReason?: string): Promise<Part[]> => {
    const done: Part[] = [];
    const refuse = (what: string, error: unknown) => done.push({ as: 'refused', words: `${what}: ${error instanceof Error ? error.message : 'Something went wrong.'}` });
    const theirs = (what: string, now: string) => done.push({ as: 'refused', words: `${what}: someone else changed it to ${now} while this was open. It shows here now. Put yours in again if it is still right.` });
    let base = from;
    if (qtyChanged && reason) {
      const words = `Quantity at ${shopName}, ${qtyWords(qty, unit)}`;
      const body = correctionRequest(shop, productId, qty, reason, note, held);
      try {
        const answer = await retail.correctStock(body, keyFor(body));
        if (isWaiting(answer)) {
          done.push({ as: 'waits', words: `The quantity at ${shopName} stays ${qtyWords(held, unit)}. Changing it to ${qtyWords(qty, unit)} waits for an administrator.` });
          setQty(showQty(held));
        } else {
          done.push({ as: 'saved', words });
          setShelf((s) => ({ ...s, [shop]: answer.new_qty ?? qtyString(milli ?? 0) }));
        }
        setReason(null);
        setNote('');
      } catch (error) {
        if (error instanceof RetailError && error.code === 'stock_moved') {
          // The refusal names the quantity now; without it the shelf is read again.
          const told = error.problem?.current_qty;
          const now = typeof told === 'string' ? told : (await itemPageApi.item(productId).catch(() => undefined))?.shops?.find((s) => s.branch_id === shop)?.qty;
          if (now === undefined) refuse(words, error);
          else {
            theirs(words, qtyWords(now, unit));
            setShelf((s) => ({ ...s, [shop]: now }));
            setQty(showQty(now));
            setReason(null);
          }
        } else refuse(words, error);
      }
    }
    if (nameChanged) {
      const words = `Name, ${name.trim()}`;
      const typed = name.trim();
      try {
        const saved = await saveOver(base, {
          send: (version) => retail.updateProduct(productId, version, { description: typed, ...(duplicateReason ? { duplicate_reason: duplicateReason } : {}) }),
          read: () => retail.getProduct(productId), fields: (p) => p.description, already: (p) => p.description?.toLowerCase() === typed.toLowerCase(),
        }, wanted);
        base = saved;
        done.push({ as: 'saved', words: `Name, ${saved.description ?? typed}` });
        setName(saved.description ?? typed);
      } catch (error) {
        const found = existingOf(error);
        if (found) setExists({ ...found, mayAddAnyway: found.mayAddAnyway && holds(me, 'core.settings.manage') });
        const now = error instanceof ChangedByOther ? (error.now as Product | undefined) : undefined;
        if (now) { base = now; theirs(words, `"${now.description}"`); setName(now.description ?? ''); } else refuse(words, error);
      }
    }
    if (sellChanged && sellMinor !== null) {
      const words = `Selling price, ${money(sellMinor)}`;
      const body = { sell_minor: sellMinor, reason: why.trim() };
      try {
        const saved = await saveOver(base, {
          fields: (p) => p.sell_minor, already: (p) => p.sell_minor === sellMinor,
          ...priceOver({ product: base, body, key: keyFor(body), entries, userId: me.user_id ?? '', branchId: branch ?? me.branches?.[0]?.id ?? '', draft: { sell, reason: why } }),
        }, wanted);
        if (isKept(saved)) {
          done.push({ as: 'kept', words });
          base = { ...base, sell_minor: sellMinor };
        } else {
          base = saved;
          done.push({ as: 'saved', words });
        }
        setWhy('');
      } catch (error) {
        const now = error instanceof ChangedByOther ? (error.now as Product | undefined) : undefined;
        if (now) { base = now; theirs(words, money(now.sell_minor ?? 0)); setSell(String(now.sell_minor ?? 0)); } else refuse(words, error);
      }
    }
    setFrom(base);
    return done;
  };

  // toast-exempt: said elsewhere: sayDone names exactly the parts that were saved, and the sheet the ones that were not
  const save = useMutation({
    mutationFn: async ({ sure, duplicateReason }: { sure?: boolean; duplicateReason?: string }): Promise<Part[] | null> => {
      // The name is looked up before anything is sent, so a name that is taken stops the whole save (issue #352).
      if (nameChanged && !sure && accepted !== name.trim()) {
        const found = await retail.similarProducts({ description: name.trim(), unitId: from.unit_id ?? '', excludeId: productId });
        const same = (found.exact ?? [])[0];
        if (same) { setExists({ id: same.id ?? '', code: same.code ?? '', name: same.description ?? '', mayAddAnyway: holds(me, 'core.settings.manage') }); return null; }
        if ((found.similar ?? []).length > 0) { setSimilar(found.similar ?? []); return null; }
      }
      return send(duplicateReason);
    },
    onMutate: () => { setSimilar(null); setExists(null); setParts([]); },
    onSuccess: (done) => {
      if (!done) return;
      setPressed(false);
      if (done.some((p) => p.as === 'saved' || p.as === 'waits')) void queryClient.invalidateQueries({ queryKey: ['retail'] });
      if (done.some((p) => p.as === 'saved')) onSaved?.();
      if (done.every((p) => p.as === 'saved')) {
        sayDone(`Saved. ${inOrder(done, 'saved').join('. ')}.`);
        onClose();
      } else setParts(done);
    },
  });
  const press = () => {
    if (save.isPending) return;
    setPressed(true);
    if (!changed) return onClose();
    if (Object.values(problems).some((p) => p !== null)) return;
    save.mutate({});
  };
  const forget = () => { setSimilar(null); setExists(null); };
  const openOther = (id: string) => { onClose(); void router?.navigate({ to: '/staff/retail/items/$productId', params: { productId: id } }); };
  const [saved, notSaved, onPhone, waits] = (['saved', 'refused', 'kept', 'waits'] as const).map((as) => inOrder(parts, as)) as [string[], string[], string[], string[]];
  const id = `change-${productId}`;
  return (
    <form className="stack change-item" noValidate onSubmit={(e) => { e.preventDefault(); press(); }}>
      {offline && <p role="status" className="alert alert-warning" data-testid="change-offline"><strong>You are offline.</strong> {mayPrice ? 'A new selling price is kept on this phone and sent when it is back online. The quantity and the name need the internet.' : 'Changing an item needs the internet.'}</p>}
      {parts.length > 0 && (
        <div role={notSaved.length > 0 ? 'alert' : 'status'} className={`alert ${notSaved.length > 0 ? 'alert-warning' : 'alert-info'}`} data-testid="change-parts">
          {saved.length > 0 && <p><strong>Saved:</strong> <Amounts>{saved.join('. ')}</Amounts>.</p>}
          {onPhone.length > 0 && <p><strong>Kept on this phone, sent when it is back online:</strong> <Amounts>{onPhone.join('. ')}</Amounts>.</p>}
          {notSaved.length > 0 && <><p><strong>Not saved:</strong></p><ul>{notSaved.map((w) => <li key={w}><Amounts>{w}</Amounts></li>)}</ul></>}
        </div>
      )}
      {waits.length > 0 && <WaitingForApproval what={waits.join(' ')} />}
      {!offline && branchId === null && shops.length > 1 && (
        <div>
          <label htmlFor={`${id}-shop`}>Which shop is the quantity of?</label>
          {/* empty: shown only with two shops or more to count at. */}
          <select id={`${id}-shop`} value={shop} onChange={(e) => chooseShop(e.target.value)}>
            <option value="">Choose a shop</option>
            {shops.map((b) => <option key={b.id} value={b.id}>{branchLabel(b)}</option>)}
          </select>
        </div>
      )}
      {mayCount && (
        <div>
          <label htmlFor={`${id}-qty`}>In stock at {shopName}{unit ? ` (${unit})` : ''}</label>
          <input id={`${id}-qty`} inputMode="decimal" autoComplete="off" value={qty} onChange={(e) => setQty(e.target.value)} aria-invalid={problems.qty !== null} />
          {said(problems.qty)}
          {qtyChanged && milli !== null && (
            <div className="change-why">
              <p className="hint" aria-live="polite">{differenceWords(qty, held, unit)}</p>
              <Segmented label="Why the quantity changes" options={REASONS.map((r) => ({ value: r.value, label: r.label }))} value={reason} onChange={(next) => setReason(next)} />
              {said(problems.reason)}
              <ReasonField id={`${id}-note`} label="A note" value={note} onChange={setNote} asked={false} maxLength={280} />
            </div>
          )}
        </div>
      )}
      {mayName ? (
        <div>
          <label htmlFor={`${id}-name`}>Name</label>
          <input id={`${id}-name`} autoComplete="off" maxLength={200} value={name} onChange={(e) => { setName(e.target.value); forget(); }} aria-invalid={problems.name !== null} />
          {said(problems.name)}
        </div>
      ) : from.variant && <div><p className="change-shown"><span>Name</span> <strong>{from.description}</strong></p><VariantNote product={from} /></div>}
      {similar && <SimilarPanel items={similar} busy={save.isPending} onOpen={openOther} onChangeName={forget} onSaveAnyway={() => { setAccepted(name.trim()); save.mutate({ sure: true }); }} />}
      {exists && <ExistsPanel item={exists} canAddAnyway={exists.mayAddAnyway} busy={save.isPending} onOpen={openOther} onChangeName={forget} onAddAnyway={(duplicateReason) => save.mutate({ sure: true, duplicateReason })} />}
      {mayPrice && (
        <div>
          <label htmlFor={`${id}-sell`}>{WORDS.sellingPrice} ({RETAIL_CURRENCY})</label>
          <MoneyAmountInput id={`${id}-sell`} autoComplete="off" disabled={waitsOnPhone} value={sell} onChange={setSell} aria-invalid={problems.sell !== null} />
          {waitsOnPhone && <p role="status" className="hint">{PRICE_WAITS}</p>}
          {said(problems.sell)}
          {hint && <p role="note" className="hint"><Amounts>{hint}</Amounts></p>}
          {sellChanged && reasonsAsked && <><ReasonField id={`${id}-why`} label="Why is the price changing?" value={why} onChange={setWhy} asked />{said(problems.why)}</>}
        </div>
      )}
      {profit && <BuyingPrice product={from} average={(stock?.shops ?? []).find((s) => s.branch_id === shop)?.avg_cost_minor} shopName={shop === '' ? '' : shopName} offline={offline} />}
      <Problem error={save.error} />
      <div className="change-save"><BusyButton type="submit" className="btn-primary btn-block" busy={save.isPending}>{parts.length > 0 && !changed ? 'Close' : 'Save'}</BusyButton></div>
      <More product={from} shop={offline ? '' : shop} unit={unit} />
    </form>
  );
}

/** The buying price, which purchases make and nobody types: what it is, where it comes from, and the way to change it. */
function BuyingPrice({ product, average, shopName, offline }: { product: Product; average: number | null | undefined; shopName: string; offline: boolean }) {
  const { me } = useStaff();
  const history = useQuery({ queryKey: ['retail', 'price-history', product.id], queryFn: () => retail.priceHistory(product.id ?? ''), enabled: !offline });
  const bought = [...(history.data ?? [])].reverse().find((c) => c.source === 'purchase');
  const shown = average ?? product.cost_minor;
  if (shown === undefined) return null;
  return (
    <div data-testid="change-cost">
      <p className="change-shown"><span>{WORDS.buyingPrice}</span> <strong><Amounts>{shown > 0 ? money(shown) : 'None yet'}</Amounts></strong></p>
      <p className="hint">
        <Amounts>{average != null ? `The average of what you paid for the stock at ${shopName}.` : 'What you paid last.'}</Amounts>
        <Amounts>{bought ? ` Last bought ${showWhen(bought.at).split(',')[0]}${bought.new_cost_minor != null ? ` at ${money(bought.new_cost_minor)}` : ''}.` : ''}</Amounts>
        {' '}To change it, correct the purchase{canUse(me, 'restock') ? <> in <Link to="/staff/retail/restocks">{WORDS.pastPurchases}</Link></> : ''}.
      </p>
    </div>
  );
}

/** The rest of an item, behind one row, so the four things changed daily keep the sheet. */
function More({ product, shop, unit }: { product: Product; shop: string; unit?: string }) {
  const { me } = useStaff();
  const [history, setHistory] = useState(false);
  const row = (to: string, words: ReactNode, search?: Record<string, string>) => <Link className="link-row" to={to as never} {...(search ? { search: search as never } : {})}>{words}</Link>;
  const id = product.id ?? '';
  return (
    <Folded on label="More">
      {holds(me, MANAGE) && row('/staff/retail/catalogue/products', 'Category, unit, other names, sizes and photo', { item: `edit:${id}` })}
      {holds(me, PRICE) && row('/staff/retail/catalogue/products', 'Last paid, and the history of its prices', { item: `price:${id}` })}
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
  if (history.isPending) return <p className="loading">Loading</p>;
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
