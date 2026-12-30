import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useContext, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { RETAIL_CURRENCY, RetailError, retail, type Category, type Product, type SimilarProduct } from '../../../api/retail';
import { BusyButton } from '../../../app/ui/BusyButton';
import { Field, FieldsNeededNote, focusFirstMissing } from '../../../app/ui/Field';
import { MoneyAmountInput } from '../../../app/ui/MoneyInput';
import { WORDS } from '../../../app/glossary';
import { parseMinor } from '../../../components/money';
import { isKept, keptWords } from '../../../offline/entries';
import { NotSaved, useEntrySave } from '../../../offline/keep-entry';
import { useKeptRecords, useOffline, useOnline } from '../../../offline/offline-context';
import { newIdempotencyKey } from './idempotency';
import { useStaff } from '../context';
import { AddsTo } from '../branch-picker';
import type { Me } from '../../../api/client';

type Branch = NonNullable<Me['branches']>[number];
import { ExistsPanel, SimilarPanel, existingOf, type ExistingItem } from './catalogue-names';
import { NameHintsPanel, useNameHints } from './name-hints';
import { parseCount, parseQty } from './maths';
import { CategoryPicker } from './category-picker';
import { PHOTO_NOT_KEPT, PhotoChoice, sendNewPhoto } from './item-photo';
import { UnitPicker } from './unit-picker';
import { ScreenToast } from './toast';
import { Problem, money } from './ui';
import { ADD_NEEDS_COST } from './permissions';
import { Reach, useReachWords } from '../../../offline/not-the-internet';

// Add an item while buying or counting stock (issue #505): under the item search, "Not in the list? Add it here" opens a
// short form in the order of the owner's AppSheet form (the owner, 23 Oct 2026): Item code (shown, made by the app from the
// category, never typed: issue #562), Category (the first field the person fills), Description, Counted in, Buying price,
// Selling price, the quantity, one Save. Saving creates the item through the same create call as Items, so the server makes the code
// (ADR-081) and keeps the name rules (issue #352); the screen then puts it on the purchase or the count without leaving.
// Only retail.catalogue.manage may add items; anyone else is told to ask their manager. The form is a group, not a <form>:
// it sits inside the purchase form, and Enter in it saves the item, never the purchase. Sell offers it too (issue #615), only
// when the search finds nothing, with the Description already holding what was typed and its own words for who to ask.

export const ASK_MANAGER = 'Ask your manager to add this item.';
export const OFFLINE_TEXT = 'You are offline. Adding a new item needs the internet. Connect, then tap Save the item again.';
/** Issue #1055: said before the form opens on a screen that cannot keep its work on the phone, never after typing. */
export const OFFLINE_BEFORE = 'Not in the list? You are offline, and adding a new item on this screen needs the internet. Connect, then add it here.';
/** Issue #1055 (ADR-151): offline on Sell and Buy stock, the new item is kept on the phone and usable at once. */
export const KEPT_NOTE = 'You are offline. The new item is kept on this phone and can be sold and bought at once. It is sent when the phone is back online, before the sales and deliveries that use it.';

/** Where a new item's quantity goes (issue #728): the shop in use, its lead words, and the shops Change may switch to. */
export type AddsAt = { value: string; lead?: string; places: Branch[] };

/** The new item and what was typed with it, for the screen to put on its line. */
export interface AddedItem {
  product: Product;
  /** The quantity typed, as typed; empty when the screen asked for none. */
  qty: string;
  cost: string;
  /** Absent for an item already in the list the person chose instead: it keeps its own selling price. */
  sell?: string;
  /** The new item is kept on this phone and not sent yet (issue #1055): the server has nothing of it to read. */
  kept?: boolean;
}

/** The fetch never reached the server: no status and no problem body. */
function unreachable(error: unknown): boolean {
  return error instanceof TypeError || (error instanceof RetailError && error.status === 0);
}

/**
 * The item code line of a new item (issue #562, owner decision of 25 Oct 2026): the app always makes the code from the
 * category, so it is shown as text, never asked. The number is the category's next; another add may take it first.
 */
export function ItemCodeLine({ id, category }: { id: string; category: Category | undefined }) {
  return (
    <p id={id} data-testid={id}>
      {WORDS.itemCode}:{' '}
      {category && (category.next_code || category.code_prefix)
        ? <><strong>{category.next_code ?? `${category.code_prefix ?? ''}-0001`}</strong>, made by the app</>
        : category
          // A category added on this phone offline (issue #1055) has no code start until the server makes it.
          ? 'made by the app once the new category is sent'
          : 'made by the app once you choose the category'}
    </p>
  );
}

/** What is said of a quantity the phone cannot keep: while the form is open, and once the item is saved. */
export interface QtyNotKept { open: string[]; saved: string }

/** Why this person may not add an item here now, or null when they may. */
function useWhyNot(ask: string, keepsOffline: boolean): { test: string; words: string } | null {
  const { me } = useStaff();
  const offline = useOffline();
  const online = useOnline();
  const reach = useReachWords();
  const may = me.permissions ?? [];
  if (!may.includes('retail.catalogue.manage')) return { test: 'ask', words: `Not in the list? ${ask}` };
  // Issue #1161 (ADR-174): every item is added with its buying price, so only someone who may see profit adds one.
  if (!may.includes('retail.profit.read')) return { test: 'ask', words: `Not in the list? ${ADD_NEEDS_COST}` };
  // Issue #1055: a screen that cannot keep its work on the phone says so before anything is typed.
  if (!online && !(keepsOffline && offline)) return { test: 'offline-before', words: reach(OFFLINE_BEFORE) };
  return null;
}

/** The same offer inside the phone's full screen search (issue #1746): `onAdd` closes it and opens the form on the page. */
export function AddMissingItem({ ask = ASK_MANAGER, keepsOffline = false, onAdd }: { ask?: string; keepsOffline?: boolean; onAdd: () => void }) {
  const whyNot = useWhyNot(ask, keepsOffline);
  return whyNot ? <p className="hint">{whyNot.words}</p> : <button type="button" className="btn-ghost" onClick={onAdd}>Not in the list? Add it here</button>;
}

export function NewItemHere({ id, qtyLabel, qtyError, qtyNotKept, counting = false, askCost, description, ask = ASK_MANAGER, at, keepsOffline = false, onHold, start, focusAfter, onAdded }: {
  id: string;
  /**
   * Issue #1055 (ADR-151): the screen keeps its own work on the phone offline (Sell, Buy stock), so a new item is kept there
   * too, with a temporary id, and goes on the screen's line at once. Without it, offline is said before the form opens.
   */
  keepsOffline?: boolean;
  /** The shop the quantity is for, shown beside it (issue #728), and the shops this screen may work at, for Change. */
  at?: AddsAt;
  /** What a missing or wrong quantity says, when the screen's words differ from buying or counting (Sell, issue #615). */
  qtyError?: string;
  /**
   * Issue #1746: the quantity needs the internet on this screen (Sell sends it as a count). Offline it is not asked, and these words
   * say so of a quantity already typed: `open` on the form, a line each, and `saved` once the item is kept without it.
   */
  qtyNotKept?: QtyNotKept;
  /** What the Description starts with: on Sell, what was typed in the search. */
  description?: string;
  /** What someone who may not add items is told, after "Not in the list?". */
  ask?: string;
  /** The quantity's label; absent when the screen takes the quantity on its own line. */
  qtyLabel?: string;
  /** A count, where 0 is a quantity; a purchase needs more than 0. */
  counting?: boolean;
  /** The buying price is asked for: always on Buy stock; on Count stock only for someone who may see it. */
  askCost: boolean;
  /** Told true while the form is open or its last words show, so the screen keeps it drawn that long, and whether the form is open. */
  onHold?: (hold: boolean, open: boolean) => void;
  /** Opens the form with this name, from the full screen search (issue #1746). A form already open keeps what was typed. */
  start?: { name: string } | null;
  /** What takes the cursor once the form has closed and its button is gone. */
  focusAfter?: string;
  /** Puts the item on the screen's line; a returned text says why it could not, and shows under the button. */
  onAdded: (added: AddedItem) => string | void | Promise<string | void>;
}) {
  const offline = useOffline();
  const [open, setOpen] = useState(start != null);
  const [note, setNote] = useState<string | null>(null);
  const whyNot = useWhyNot(ask, keepsOffline);
  const hold = useRef(onHold);
  hold.current = onHold;
  useEffect(() => {
    if (!start) return;
    setNote(null);
    setOpen(true);
    hold.current?.(true, true);
  }, [start]);
  // An open form stays when the network goes: Save says what is needed.
  if (whyNot && !(open && whyNot.test === 'offline-before')) return <p className="hint" data-testid={`${id}-${whyNot.test}`}>{whyNot.words}</p>;
  if (!open) {
    return (
      <>
        <button type="button" id={`${id}-open`} className="btn-ghost" aria-expanded={false} onClick={() => { setNote(null); setOpen(true); onHold?.(true, true); }}>
          Not in the list? Add it here
        </button>
        {note && <p role="alert" className="alert alert-warning" data-testid={`${id}-note`}>{note}</p>}
      </>
    );
  }
  // Focus goes back to the button that opened the form, so it never falls to the page.
  const close = (refused?: string | void) => {
    setNote(refused || null);
    setOpen(false);
    onHold?.(Boolean(refused), false);
    setTimeout(() => {
      const button = document.getElementById(`${id}-open`);
      if (button) button.focus();
      else if (focusAfter && document.activeElement === document.body) document.getElementById(focusAfter)?.focus();
    });
  };
  return <NewItemForm id={id} qtyLabel={qtyLabel} qtyError={qtyError} qtyNotKept={qtyNotKept} counting={counting} askCost={askCost} initial={start?.name ?? description} at={at} keeps={keepsOffline && offline !== null} onAdded={onAdded} onClose={close} />;
}

function NewItemForm({ id, qtyLabel, qtyError, qtyNotKept, counting, askCost, initial = '', at, keeps, onAdded, onClose }: {
  id: string;
  /** Issue #1055: the item may be kept on the phone (offline support, on a screen that keeps its own work there). */
  keeps: boolean;
  at?: AddsAt;
  qtyError?: string;
  qtyNotKept?: QtyNotKept;
  initial?: string;
  qtyLabel?: string;
  counting: boolean;
  askCost: boolean;
  onAdded: (added: AddedItem) => string | void | Promise<string | void>;
  onClose: (refused?: string | void) => void;
}) {
  const { me, chooseBranch, branch } = useStaff();
  const online = useOnline();
  const entries = useEntrySave();
  // Issue #1055 (ADR-151): the temporary id of this new item, made once per form, so the item is made once however often it
  // is sent, and a sale or a delivery kept on the phone can name it before the server has it.
  const [clientRef, setClientRef] = useState(() => newIdempotencyKey());
  const queryClient = useQueryClient();
  const categories = useQuery({ queryKey: ['retail', 'catalogue', 'categories'], queryFn: () => retail.listCategories() });
  const units = useQuery({ queryKey: ['retail', 'catalogue', 'units'], queryFn: () => retail.listUnits() });
  const [categoryId, setCategoryId] = useState('');
  const [description, setDescription] = useState(initial.trim());
  const [unitId, setUnitId] = useState('');
  const [cost, setCost] = useState('');
  const [sell, setSell] = useState('');
  const [qty, setQty] = useState('');
  // Issue #617: the optional photo, sent once the item is on the line; a failed upload leaves the item and says so.
  const [photo, setPhoto] = useState<File | null>(null);
  const screenToast = useContext(ScreenToast);
  const [showErrors, setShowErrors] = useState(false);
  const [offline, setOffline] = useState(false);
  const [similar, setSimilar] = useState<SimilarProduct[] | null>(null);
  const [exists, setExists] = useState<ExistingItem | null>(null);
  const [acceptedKey, setAcceptedKey] = useState('');
  const sending = useRef(false);
  const group = useRef<HTMLDivElement>(null);
  // The category is the first field the person fills (#493): it takes the cursor when the form opens.
  useEffect(() => { document.getElementById(`${id}-category`)?.focus(); }, [id]);

  // Issue #1055 (ADR-153): a category or a unit added on this phone offline may be chosen too, under its temporary id.
  const keptCategories = useKeptRecords('category', categories.data, keeps);
  const keptUnits = useKeptRecords('unit', units.data, keeps);
  const chosen: Category | undefined = (categories.data ?? []).find((c) => c.id === categoryId)
    ?? keptCategories.filter((c) => c.id === categoryId).map((c) => ({ id: c.id, name: c.name, active: true }))[0];
  const costMinor = askCost ? parseMinor(cost, RETAIL_CURRENCY) : 0;
  const sellMinor = parseMinor(sell, RETAIL_CURRENCY);
  const qtyOff = qtyNotKept !== undefined && keeps && !online;
  const qtyMilli = qtyLabel === undefined || qtyOff ? 0 : counting ? parseCount(qty) : parseQty(qty);
  const complete = categoryId !== '' && description.trim() !== '' && unitId !== '' && costMinor !== null && (!askCost || costMinor > 0) && sellMinor !== null && qtyMilli !== null;
  const nameKey = `${description.trim()}|${unitId}`;
  const canAddAnyway = (me.permissions ?? []).includes('core.settings.manage');

  /** The new item as the phone shows it until the server has it (issue #1055): its temporary id, no code yet, no stock. */
  const shownNew = (): Product => ({
    id: clientRef,
    code: 'New item',
    description: description.trim(),
    category_id: categoryId,
    category: chosen?.name,
    unit_id: unitId,
    unit: (units.data ?? []).find((u) => u.id === unitId)?.name ?? keptUnits.find((u) => u.id === unitId)?.name,
    sell_minor: sellMinor ?? 0,
    // Review of #1056: the cost is kept in the phone's lists only for someone who was asked it (who may read it).
    ...(askCost ? { cost_minor: costMinor ?? 0 } : {}),
    active: true,
    qty: '0',
    version: 1,
  });
  const added = async (product: Product, own: boolean, left?: string, kept = false) => {
    const said = await onAdded({ product, qty: qtyLabel === undefined ? '' : qty.trim(), cost: askCost ? cost.trim() : '', ...(own ? { sell: sell.trim() } : {}), ...(kept ? { kept } : {}) });
    onClose([said, left].filter(Boolean).join(' '));
  };
  const save = useMutation({
    meta: { what: `The new item ${description.trim()}` },
    mutationFn: async (duplicateReason?: string) => {
      const body = {
        description: description.trim(),
        category_id: categoryId,
        unit_id: unitId,
        sell_minor: sellMinor ?? 0,
        cost_minor: costMinor ?? 0,
        ...(duplicateReason ? { duplicate_reason: duplicateReason } : {}),
        ...(keeps ? { client_ref: clientRef } : {}),
      };
      const send = () => retail.createProduct(body);
      // Issue #1055 (ADR-151): offline, or when the network drops with no answer, the item is kept on the phone under its
      // temporary id and goes on the line at once, shown as the phone will show it in every list until the server has it.
      const answer = keeps
        ? await entries.save({ kind: 'item', body, key: clientRef, branchId: at?.value ?? branch ?? '', detail: body.description, newItem: shownNew() }, send)
        : await send();
      if (isKept(answer)) {
        screenToast?.(keptWords(answer.kept), 'info');
        // Issue #1739: the photo stays behind, said under the button once the form closes: the line's own toast takes the place of the one above.
        const left = [qtyNotKept !== undefined && qty.trim() !== '' ? qtyNotKept.saved : '', photo ? PHOTO_NOT_KEPT : ''].filter(Boolean).join(' ');
        await added(shownNew(), true, left, true);
        return;
      }
      const product = answer;
      void queryClient.invalidateQueries({ queryKey: ['retail', 'catalogue'] });
      // The line first, then the photo (review of #616): a large photo on a slow connection never keeps the item off the
      // purchase or the sale, and the form closes at once. A failed upload leaves the item and says so after the line's own word.
      await added(product, true);
      const photoNote = await sendNewPhoto(product.id ?? '', photo);
      if (photoNote) screenToast?.(`${product.description ?? 'The item'} is saved. ${photoNote}`, 'info');
      // The item's photo is read again once it is on the item.
      else if (photo) void queryClient.invalidateQueries({ queryKey: ['retail', 'catalogue'] });
    },
    onError: (error) => {
      if (error instanceof NotSaved) setClientRef(newIdempotencyKey());
      const found = existingOf(error);
      if (found) setExists({ ...found, mayAddAnyway: found.mayAddAnyway && canAddAnyway });
      if (unreachable(error)) setOffline(true);
    },
    onSettled: () => { sending.current = false; },
  });
  // toast-exempt: saves nothing: a look for items with the same name that saves nothing; the save it hands on to says it
  const check = useMutation({
    mutationFn: () => retail.similarProducts({ description: description.trim(), unitId }),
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
    onError: (error) => {
      // Issue #1055: the name check got no answer, so the item is kept on the phone and the server checks its name when it is sent.
      if (unreachable(error) && keeps) return save.mutate(undefined);
      sending.current = false;
      if (unreachable(error)) setOffline(true);
    },
  });
  // An item already in the list, chosen from the warning: it goes on the line instead, with the quantity typed.
  const pickExisting = useMutation({
    meta: { what: 'The choice of the item' },
    mutationFn: async (productId: string) => added(await retail.getProduct(productId), false),
    onSettled: () => { sending.current = false; },
  });
  // A second tap on Use before the first has answered would put the item on the line twice.
  const chooseExisting = (productId: string) => {
    if (sending.current) return;
    sending.current = true;
    pickExisting.mutate(productId);
  };
  const busy = save.isPending || check.isPending || pickExisting.isPending;
  // Issue #353: while the name is typed, the items it may already be and the category of items like it.
  const activeCategories = (categories.data ?? []).filter((c) => c.active !== false);
  const hints = useNameHints(description, (me.permissions ?? []).includes('retail.catalogue.manage'));

  const submit = () => {
    if (!complete) {
      setShowErrors(true);
      if (group.current) focusFirstMissing(group.current);
      return;
    }
    // While a name warning is open its own buttons decide; Enter in a field (or the reason box) does not check the name again.
    if (busy || sending.current || exists !== null || similar !== null) return;
    // Read at the press: the browser's flag does not render the form again when the connection drops. Where the screen keeps
    // its work on the phone (issue #1055), the item is kept there with no name check (the server checks it when it is sent);
    // anywhere else nothing is kept for later, so without the internet it is refused here, plainly.
    const noNetwork = !online || (typeof navigator !== 'undefined' && navigator.onLine === false);
    if (noNetwork && keeps) {
      sending.current = true;
      save.mutate(undefined);
      return;
    }
    if (noNetwork) return setOffline(true);
    setOffline(false);
    sending.current = true;
    if (acceptedKey !== nameKey) check.mutate();
    else save.mutate(undefined);
  };
  const forget = () => { setExists(null); setSimilar(null); save.reset(); };
  const enter = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Enter' || (e.target as HTMLElement).tagName === 'BUTTON') return;
    e.preventDefault();
    submit();
  };
  const fail = save.error ?? check.error ?? pickExisting.error;

  return (
    <div ref={group} id={`${id}-form`} role="group" aria-labelledby={`${id}-title`} className="rt-card" onKeyDown={enter}>
      <h3 id={`${id}-title`}>Add a new item</h3>
      {keeps && !online && <p role="status" className="alert alert-warning" data-testid={`${id}-kept-note`}><Reach>{KEPT_NOTE}</Reach></p>}
      <FieldsNeededNote />
      <ItemCodeLine id={`${id}-code`} category={chosen} />
      <CategoryPicker
        id={`${id}-category`}
        keeps={keeps}
        categories={activeCategories}
        value={categoryId}
        onChange={setCategoryId}
        required
        error={categoryId === '' ? 'Choose a category.' : null}
        showError={showErrors}
      />
      <Field
        id={`${id}-description`}
        label="Description"
        required
        error={description.trim() === '' ? 'Type what the item is.' : null}
        showError={showErrors}
        value={description}
        maxLength={300}
        onChange={(e) => { setDescription(e.target.value); forget(); }}
        autoComplete="off"
      />
      {!exists && !similar && (
        <NameHintsPanel id={`${id}-name`} hints={hints} categoryId={categoryId} choosable={(c) => activeCategories.some((x) => x.id === c)}
          openLabel="Use this item" onOpen={chooseExisting} onUseCategory={setCategoryId} />
      )}
      <UnitPicker
        id={`${id}-unit`}
        keeps={keeps}
        // Round 2 of #709: a new item's Single unit lists no package (the server refuses one anyway).
        units={(units.data ?? []).filter((u) => u.active !== false && (u.is_package !== true || u.id === unitId))}
        loading={units.data === undefined} load={units}
        value={unitId}
        onChange={(next) => { setUnitId(next); forget(); }}
        error={unitId === '' ? 'Choose a unit.' : null}
        showError={showErrors}
      />
      {askCost && (
        <Field
          id={`${id}-cost`}
          label={`${WORDS.buyingPrice} (${RETAIL_CURRENCY})`}
          required
          error={costMinor === null || costMinor <= 0 ? `Type what you pay for one, in ${RETAIL_CURRENCY}.` : null}
          showError={showErrors}
          hint={counting ? 'What you pay the supplier for one.' : undefined}
          control={(props) => <MoneyAmountInput {...props} value={cost} onChange={setCost} autoComplete="off" />}
        />
      )}
      <Field
        id={`${id}-sell`}
        label={`${WORDS.sellingPrice} (${RETAIL_CURRENCY})`}
        required
        error={sellMinor === null ? `Type the price you sell one at, in ${RETAIL_CURRENCY}.` : null}
        showError={showErrors}
        hint={sellMinor !== null && costMinor !== null && costMinor > 0 && sellMinor <= costMinor ? `This is not above the buying price, ${money(costMinor)}.` : undefined}
        control={(props) => <MoneyAmountInput {...props} value={sell} onChange={setSell} autoComplete="off" />}
      />
      {qtyOff && qty.trim() !== '' && (
        <div role="status" data-testid={`${id}-qty-not-kept`}>{qtyNotKept.open.map((line) => <p key={line} className="hint">{line}</p>)}</div>
      )}
      {qtyLabel !== undefined && !qtyOff && (
        <Field
          id={`${id}-qty`}
          label={qtyLabel}
          required
          error={qtyMilli === null ? (qtyError ?? (counting ? 'Type how many you counted, or 0.' : 'Type how many you bought.')) : null}
          showError={showErrors}
          inputMode="decimal"
          value={qty}
          onChange={(e) => setQty(e.target.value)}
          autoComplete="off"
        />
      )}
      {/* Issue #728: the shop the quantity is for, beside it; Change switches the shop in use, as the shop under the title does. */}
      {qtyLabel !== undefined && !qtyOff && at && <AddsTo id={`${id}-where`} lead={at.lead} value={at.value} places={at.places} onChoose={chooseBranch} />}
      {/* A photo is not kept on the phone (issue #1055): offline it is added on Items once the item is sent. */}
      {online && <PhotoChoice id={`${id}-photo`} file={photo} onChange={setPhoto} />}
      {exists && (
        <ExistsPanel
          item={exists}
          canAddAnyway={exists.mayAddAnyway}
          busy={busy}
          openLabel="Use this item"
          onOpen={chooseExisting}
          onAddAnyway={(reason) => { if (sending.current) return; sending.current = true; save.mutate(reason); }}
          onChangeName={forget}
        />
      )}
      {similar && !exists && (
        <SimilarPanel
          items={similar}
          busy={busy}
          openLabel="Use"
          onOpen={chooseExisting}
          onSaveAnyway={() => { if (sending.current) return; sending.current = true; setAcceptedKey(nameKey); setSimilar(null); save.mutate(undefined); }}
          onChangeName={forget}
        />
      )}
      {offline ? (
        <p role="alert" className="alert alert-warning" data-testid={`${id}-offline`}><Reach>{OFFLINE_TEXT}</Reach></p>
      ) : (
        !exists && <Problem error={fail} />
      )}
      <p className="cluster">
        <BusyButton busy={busy} type="button" disabled={exists !== null || similar !== null} onClick={submit}>Save the item</BusyButton>
        <button type="button" className="btn-ghost" onClick={() => onClose()}>Cancel</button>
      </p>
    </div>
  );
}
