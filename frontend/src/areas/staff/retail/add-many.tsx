import { HowPaid } from '../../../app/ui/HowPaid';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { RETAIL_CURRENCY, RetailError, retail, type ImportResult } from '../../../api/retail';
import { WORDS } from '../../../app/glossary';
import { ActionBar } from '../../../app/ui/ActionBar';
import { BusyButton } from '../../../app/ui/BusyButton';
import { EmptyChoice } from '../../../app/ui/EmptyChoice';
import { Field } from '../../../app/ui/Field';
import { Hint } from '../../../app/ui/Hint';
import { MoneyAmountInput } from '../../../app/ui/MoneyInput';
import { useStillHere } from '../../../app/ui/still-here';
import { failureTeller } from './toast';
import { parseMinor } from '../../../components/money';
import { useChanging } from '../../../offline/being-changed';
import { EntryState } from '../../../offline/entry-state';
import { NamesDiscarded, OfflineFormNote, isKept, refusedForCertain, useEntrySave } from '../../../offline/keep-entry';
import { setsPriceLists } from '../../../offline/price-lists';
import { useOutbox } from '../../../offline/offline-context';
import type { OutboxItem } from '../../../offline/outbox';
import { AddsTo } from '../branch-picker';
import { useStaff } from '../context';
import {
  COLUMNS, checkRows, emptyRow, fillRows, groupsOf, isBlank, listCsv, nameKey, nextKey, resultLine, rowsFromPaste, startRows,
  type ListRow, type RowCheck,
} from './add-many-state';
import { CategoryPicker } from './category-picker';
import { existsText, type ExistingItem } from './catalogue-names';
import { SENT_EARLIER, sentTooLongAgo } from '../../../api/sent-keys';
import { MaybeSaved, SaveButton, SentEarlier } from './clear-form';
import { newIdempotencyKey, usePersistedDraft, useWhenRestored } from './idempotency';
import { branchesWhere, holdsAt } from './permissions';
import { ADD_NEEDS_COST, HAD_BEFORE, NO_COUNT_HERE, NO_PLACE, PAID_WITH, notSureLine, pieceUnit, readLastGroup, writeLastGroup, type PaidWith } from './quick-add';
import { parseCount } from './maths';
import { SupplierField, useSuppliers } from './purchasing-ui';
import { Problem, money, useProfitAccess, useStockingBranch } from './ui';
import { UnitPicker } from './unit-picker';
import { Amounts } from '../../../components/Amounts';
import { Reach } from '../../../offline/not-the-internet';

// Add many items on Import items (issue #870, folded into #146 on the Lead's review): a pilot shop owner stopped using the app
// after adding about 20 items one at a time. Rows of the item's name, group, unit, how many now at the shop chosen at the top,
// buying price (only for whoever may see it, as on Quick add) and selling price; five to start and Add another row; Tab or
// Enter moves to the next cell; on a phone each row is a small card. Paste a list fills the rows from lines copied out of
// Excel, Google Sheets or WhatsApp, for the owner to check. Each row is checked where it is (a missing name, the same name twice,
// a number that is not one, a comma used as a decimal point; selling below buying is a warning). Save the list turns the good
// rows into the import's own file and runs the import's check, which also finds a name already in the items (Add to its stock
// instead); then one apply adds every row the check passed, each with its opening stock at the chosen shop, under the list's
// one key, so a resend adds nothing twice. The rows that need a look stay. Offline the apply is kept on the phone as one entry
// and sent once (ADR-067 decision 13); the import checks it when it arrives.

export const ADD_MANY = 'Add many items';
const COUNT = 'retail.stocktake.commit';
const SAVE = 'Save the list';
const BUY = 'retail.purchase.create';
/** A list that waited on the phone is changed as a whole: a row left out would be nowhere (issue #1741). */
export const WHOLE_LIST = 'Nothing was saved. Put every item on the list right, or take it off the list, then tap Save the list.';
/** Review of #1163: Add to its stock on credit before the supplier is chosen. */
export const SUPPLIER_FIRST = 'Choose the supplier you owe, then tap Save the list.';
export const PAID_OFFLINE = 'You are offline. Paying for stock needs the internet. Save the list when the phone is back online, or choose Stock I had before using the app to keep it on this phone.';

interface ListDraft {
  rows: ListRow[];
  /** The shop chosen at the top; null follows the branch in use. */
  where: string | null;
  /** The apply sent, with its key, while its answer is not certain: Save sends exactly it again, under that key. */
  pending: Plan | null;
  /**
   * The list's one Idempotency-Key once a list was answered for certain on this screen: a new one after each answer, so the
   * next list is a new request. Absent, the draft's own key (a fresh one when Fix put the draft back).
   */
  listKey?: string;
  /** In a draft kept with an outbox entry: the row keys in the order its lines were sent, so skipped rows come back. */
  keys?: number[];
  /** Issue #1161: how the list's stock came in; absent is Cash, as on Quick add. */
  paidWith?: PaidWith;
  /** Issue #1161: the supplier owed, with On credit. */
  supplierId?: string;
}

/** One apply: the import file of the rows it carries (by row key), the shop, and the key it goes under. */
interface Plan { csv: string; branchId?: string; keys: number[]; key: string; paidFrom?: string; supplierId?: string }
/** Review of #1163: how it is paid goes to the import only for a bought list; a list with no quantities carries no paid_from at all. */
const paidSent = (plan: Plan) => ({ ...(plan.paidFrom ? { paidFrom: plan.paidFrom } : {}), ...(plan.supplierId ? { supplierId: plan.supplierId } : {}) });

/** The item already in the list under a row's name, for the name it was found for (from the import's check). */
type Found = Record<number, { forName: string; item: ExistingItem }>;

/** The import's answer for one line of a file: line 2 is the first row after the header. */
const rowOf = (line: number | undefined) => (line ?? 0) - 2;

/** Issue #1628: where a wholesale price is set for items added here. */
export const WHOLESALE_LATER = 'Save the list first, then set wholesale prices on each item\'s own page.';

export function AddManyForm() {
  // Issue #1161 (ADR-174): no buying price, no new item; the server refuses it too (add_item_needs_buying_prices).
  if (!useProfitAccess()) return <p role="status" className="alert alert-info" data-testid="am-needs-cost">{ADD_NEEDS_COST}</p>;
  return <AddManyFields />;
}

function AddManyFields() {
  const { me } = useStaff();
  const queryClient = useQueryClient();
  const profit = useProfitAccess();
  const here = useStockingBranch();
  const categories = useQuery({ queryKey: ['retail', 'catalogue', 'categories'], queryFn: () => retail.listCategories() });
  const units = useQuery({ queryKey: ['retail', 'catalogue', 'units'], queryFn: () => retail.listUnits() });
  const places = branchesWhere(me, COUNT).filter((b) => b.id && b.stocks_goods !== false);
  const mayCount = places.length > 0;
  const { key: draftKey, draft, setDraft, discard, name: draftName } = usePersistedDraft<ListDraft>(
    `add-many:${me.user_id ?? ''}`,
    { rows: startRows(), where: null, pending: null },
  );
  const entries = useEntrySave();
  // The shop, the way of paying and the supplier of the last list, for the next one on this screen. Not in the draft: an empty form that holds a choice
  // counts as work, and then Fix of the list just kept on the phone could not open it (review of #1806).
  const [last, setLast] = useState<Partial<Pick<ListDraft, 'where' | 'paidWith' | 'supplierId'>>>({});
  const where = draft.where ?? last.where ?? places.find((b) => b.id === here.branchId)?.id ?? places[0]?.id ?? '';
  const whereName = places.find((b) => b.id === where)?.name ?? 'this shop';
  const active = (categories.data ?? []).filter((c) => c.active !== false);
  const switchedOn = (units.data ?? []).filter((u) => u.active !== false);
  const piece = pieceUnit(units.data ?? []);
  const lastSaved = readLastGroup(me.user_id ?? '', where || here.branchId || '') ?? '';
  const lastGroup = active.some((c) => c.id === lastSaved) ? lastSaved : '';
  const groups = groupsOf(draft.rows, lastGroup);
  const [found, setFound] = useState<Found>({});
  const [showErrors, setShowErrors] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [keptItem, setKeptItem] = useState<OutboxItem | null>(null);
  // Fix of a list from the sheet: what was said of the last one is not of the rows that are in the form now.
  useWhenRestored(draftName, () => { setResult(null); setKeptItem(null); });
  const [notSure, setNotSure] = useState(false);
  const [refusal, setRefusal] = useState<unknown>(null);
  const [checking, setChecking] = useState(false);
  const [paste, setPaste] = useState('');
  const [pasteNote, setPasteNote] = useState<string | null>(null);
  const list = useRef<HTMLOListElement>(null);
  const held = draft.pending !== null;
  // Issue #1161: the list's stock is bought (Cash, Mobile money or On credit) unless the shop had it before using the app.
  const mayBuy = mayCount && holdsAt(me, BUY, where);
  // Review of #1163 (finding 6): moving Stock goes to a shop where the person may not buy keeps their choice on the screen and
  // says it, and Save waits for Stock I had before using the app or another shop: a list chosen as Cash never goes in as
  // opening stock unseen. Someone who may buy at no shop sees no how it is paid, and their list is stock they had, as before.
  const mayBuyAny = places.some((b) => holdsAt(me, BUY, b.id));
  const paidWith: PaidWith = !mayBuyAny ? 'had' : draft.paidWith ?? last.paidWith ?? 'cash';
  const cannotBuyHere = paidWith !== 'had' && !mayBuy;
  const cannotBuyLine = `You cannot buy stock for ${whereName}, so these can go in only as stock you already had. Choose ${HAD_BEFORE}, or a shop where you buy.`;
  const supplierId = draft.supplierId ?? last.supplierId ?? '';
  const suppliers = useSuppliers(supplierId);
  const bought = paidWith !== 'had';
  const context = {
    groups,
    pieceId: piece?.id,
    categoryName: (id: string) => (categories.data ?? []).find((c) => c.id === id)?.name,
    unitName: (id: string) => (units.data ?? []).find((u) => u.id === id)?.name,
    profit,
    mayCount,
    bought,
  };

  const checksWith = (rows: ListRow[], map: Found): RowCheck[] => checkRows(rows, context).map((c, i) => {
    const r = rows[i];
    const hit = r && !r.addTo ? map[r.key] : undefined;
    // A name already in the items is not saved twice: the row asks to add to its stock, or a new name.
    if (r && hit && hit.forName === nameKey(r.name) && !c.errors.name) return { ...c, errors: { ...c.errors, name: existsText(hit.item) }, send: undefined };
    return c;
  });
  const checks = checksWith(draft.rows, found);
  const filled = draft.rows.filter((r) => !isBlank(r)).length;
  const ready = checks.filter((c) => c.send).length;
  // Issue #1161: what the rows ready to save come to, shown before Save for a list bought.
  const totalMinor = checks.reduce((t, c) => {
    const q = c.send?.qty === undefined ? 0 : parseCount(c.send.qty) ?? 0;
    const each = c.send?.cost === undefined ? 0 : parseMinor(c.send.cost, RETAIL_CURRENCY) ?? 0;
    return t + Math.round((q * each) / 1000);
  }, 0);

  const change = (rowKey: number, patch: Partial<ListRow>) => {
    setResult(null);
    setDraft((d) => ({ ...d, rows: d.rows.map((r) => (r.key === rowKey ? { ...r, ...patch, refused: undefined } : r)) }));
  };

  const addRow = () => {
    const k = nextKey(draft.rows);
    setDraft((d) => ({ ...d, rows: [...d.rows, emptyRow(k)] }));
    setTimeout(() => document.getElementById(`am-name-${k}`)?.focus());
  };
  const removeRow = (rowKey: number) => setDraft((d) => {
    const rows = d.rows.filter((r) => r.key !== rowKey);
    return { ...d, rows: rows.length > 0 ? rows : startRows(nextKey(d.rows)) };
  });

  /** Enter moves to the next cell, as Tab does; on the last cell it adds a row. */
  const onKey = (e: KeyboardEvent<HTMLElement>) => {
    const t = e.target;
    if (e.key !== 'Enter' || e.shiftKey || !(t instanceof HTMLInputElement) || t.dataset.cell === undefined) return;
    e.preventDefault();
    const cells = [...(list.current?.querySelectorAll<HTMLInputElement>('input[data-cell]') ?? [])];
    const next = cells[cells.indexOf(t) + 1];
    if (next) next.focus();
    else addRow();
  };

  const fill = () => {
    const pasted = rowsFromPaste(paste, { categories: categories.data ?? [], units: units.data ?? [], profit, firstKey: nextKey(draft.rows) });
    if (pasted.rows.length === 0) {
      setPasteNote('Nothing to fill. Paste one item on each line.');
      return;
    }
    setDraft((d) => ({ ...d, rows: fillRows(d.rows, pasted.rows) }));
    setPaste('');
    setShowErrors(true);
    setPasteNote(`${pasted.rows.length} ${pasted.rows.length === 1 ? 'line' : 'lines'} filled in. Check each row, then tap ${SAVE}.`
      + (pasted.droppedCost ? ' The buying prices were left out: only someone who sees the profit can put buying prices in this list.' : ''));
  };

  const stillHere = useStillHere();
  const listKey = draft.listKey ?? draftKey;
  const changing = useChanging(listKey) !== undefined;
  const outbox = useOutbox();
  const save = useMutation({
    // An entry kept on the phone is said by the toast itself (doneToasts); a saved list says how many were added.
    meta: { success: (done: ImportResult) => resultLine((done?.added ?? 0) + (done?.stock_added ?? 0), 0).replace(/\.$/, ''), what: 'The list of items', key: (plan: Plan) => plan.key },
    mutationFn: async (plan: Plan) => {
      setDraft((d) => ({ ...d, pending: plan }));
      const count = plan.keys.length;
      return entries.save(
        {
          kind: 'items', body: { csv: plan.csv, ...(plan.branchId ? { branch_id: plan.branchId } : {}), ...(plan.paidFrom ? { paid_from: plan.paidFrom } : {}), ...(plan.supplierId ? { supplier_id: plan.supplierId } : {}) }, key: plan.key, formKey: draftKey, branchId: where,
          detail: `${count} ${count === 1 ? 'item' : 'items'}`,
          // Fixed later, the list comes back without its spent key, so it is a new request.
          // It holds what the entry holds (review of #1806): its rows alone, and what the form filled in by itself: the shop, how it was paid and the categories.
          fix: {
            to: '/staff/retail/catalogue/import', draftName,
            draft: { rows: draft.rows.flatMap((r, i) => (plan.keys.includes(r.key) ? [{ ...r, categoryId: groups[i] ?? '', categoryChosen: true }] : [])), where: where || null, paidWith, supplierId, pending: null, keys: plan.keys },
          },
        },
        () => retail.importProducts(plan.csv, false, false, { branchId: plan.branchId, key: plan.key, ...paidSent(plan) }),
      );
    },
    onMutate: failureTeller,
    onSuccess: (answer, plan, tell) => {
      if (entries.replaced()) {
        const lost = isKept(answer) ? 0 : (answer.rows ?? []).filter((row) => row.outcome !== 'added' && row.outcome !== 'stock').length;
        if (lost > 0) tell(`${lost} of the ${plan.keys.length} items on the list ${lost === 1 ? 'was' : 'were'} not saved. Add ${lost === 1 ? 'it' : 'them'} again.`);
        return void queryClient.invalidateQueries({ queryKey: ['retail'] });
      }
      const kept = isKept(answer);
      // The Lead on the review of #871: every row of the answer maps back. A row the apply did not add stays on the screen,
      // counted under need a look; one the answer names as already held offers Add to its stock at once.
      const missed = kept ? [] : (answer.rows ?? []).filter((row) => row.outcome !== 'added' && row.outcome !== 'stock');
      // The rows left stay in the list, but with the form gone nothing there says so.
      if (missed.length > 0 && !stillHere()) tell(`${missed.length} of the ${plan.keys.length} items on the list ${missed.length === 1 ? 'was' : 'were'} not saved. Open the list to see why.`);
      const notAdded = new Set(missed.map((row) => plan.keys[rowOf(row.line)]));
      const named = missed.flatMap((row) => {
        const r = draft.rows.find((x) => x.key === plan.keys[rowOf(row.line)]);
        return r && row.existing_code ? [[r.key, { forName: nameKey(r.name), item: { id: row.existing_code, code: row.existing_code, name: r.name.trim(), mayAddAnyway: false } }] as const] : [];
      });
      if (named.length > 0) setFound((m) => ({ ...m, ...Object.fromEntries(named) }));
      const sent = new Set(plan.keys.filter((k) => !notAdded.has(k)));
      const left = draft.rows.filter((r) => !sent.has(r.key) && !isBlank(r));
      const needLook = left.length;
      // The group is remembered as on Quick add, once an item is added with it at that shop.
      const usedGroup = [...draft.rows].reverse().map((r) => (sent.has(r.key) ? groups[draft.rows.indexOf(r)] : '')).find(Boolean);
      if (usedGroup) writeLastGroup(me.user_id ?? '', where || here.branchId || '', usedGroup);
      // A new key for the next list: all saved, a fresh blank list; some left, those rows under a new key.
      if (left.length === 0) {
        discard();
        setLast({ where: draft.where ?? last.where, paidWith: draft.paidWith ?? last.paidWith, supplierId });
      } else setDraft({ rows: left, where: draft.where ?? last.where ?? null, pending: null, listKey: newIdempotencyKey(), paidWith: draft.paidWith ?? last.paidWith, supplierId });
      setNotSure(false);
      setRefusal(null);
      setShowErrors(needLook > 0);
      if (kept) {
        setKeptItem(answer.kept);
        setResult(`${plan.keys.length} ${plan.keys.length === 1 ? 'item' : 'items'} saved on this phone. They are sent when the phone is back online.`
          + (needLook > 0 ? ` ${needLook} ${needLook === 1 ? 'needs' : 'need'} a look.` : ''));
        return;
      }
      setKeptItem(null);
      setResult(resultLine((answer.added ?? 0) + (answer.stock_added ?? 0), needLook)
        + (answer.purchase_no && answer.paid_minor !== undefined ? ` Recorded as Buy stock ${answer.purchase_no}, ${money(answer.paid_minor)}.` : ''));
      void queryClient.invalidateQueries({ queryKey: ['retail'] });
    },
    onError: (error) => {
      // The list in the form is another one now: it stays as it is, and what became of the one that was sent is said.
      if (entries.replaced()) {
        setNotSure(false);
        setRefusal(error);
        return;
      }
      // Too old to be sent again (issue #1734), or the entry that it changes went or was settled meanwhile (issue #1741): the key stays, it is said, and
      // the way to a new list asks first.
      if ((error as { code?: string }).code === SENT_EARLIER) {
        setNotSure(false);
        setRefusal(error);
        return;
      }
      if (!refusedForCertain(error)) {
        // It may have gone through: the key and the request are kept, every field is locked, Save sends exactly it again.
        setNotSure(true);
        return;
      }
      // Nothing was saved: a new key for the next try, and the import's words say why.
      setNotSure(false);
      setDraft({ ...draft, pending: null, listKey: error instanceof NamesDiscarded ? draft.listKey : newIdempotencyKey() });
      setResult(null);
      setRefusal(error);
    },
  });

  /**
   * The Lead on the review of #871: Add to its stock is one tap. The row becomes the item already in the list and, when its
   * quantity is good and nothing else is on its way, its quantity is posted to that item at once, alone; otherwise the row
   * says what to fix and Save the list sends it with the others.
   */
  const addToStockNow = (r: ListRow, index: number, item: ExistingItem) => {
    const next: ListRow = { ...r, addTo: { id: item.id, code: item.code, name: item.name }, refused: undefined };
    setResult(null);
    setDraft((d) => ({ ...d, rows: d.rows.map((x) => (x.key === r.key ? next : x)) }));
    const [c] = checkRows([next], { ...context, groups: [groups[index] ?? ''] });
    // A list that waits on the phone (issue #1741) is saved whole, in its place.
    if (!c?.send || save.isPending || checking || draft.pending || changing) return;
    // Review of #1163: what holds the one tap is said, never a silent no-op; the row waits for Save the list.
    if (buys([c.send]) && cannotBuyHere) return setResult(cannotBuyLine);
    if (buys([c.send]) && entries.offlineMode) return setResult(PAID_OFFLINE);
    if (buys([c.send]) && paidWith === 'credit' && supplierId === '') return setResult(SUPPLIER_FIRST);
    save.mutate({ csv: listCsv([c.send], profit, mayCount), branchId: mayCount ? where : undefined, keys: [r.key], key: draft.listKey ?? draftKey, ...paidOf([c.send]) });
  };

  /** Review of #1163: a list is bought only when a row sent has how many; a list of prices alone bought nothing. */
  const buys = (sends: { qty?: string }[]) => bought && mayCount && sends.some((s) => (s.qty ?? '').trim() !== '' && Number(s.qty) > 0);
  /** Issue #1161: how the list was paid, for the import; nothing for stock the shop had, or for a list with no quantities. */
  const paidOf = (sends: { qty?: string }[]): { paidFrom?: string; supplierId?: string } => (buys(sends) ? { paidFrom: paidWith, ...(paidWith === 'credit' ? { supplierId } : {}) } : {});

  /** The import's check of the rows sent: the rows it would add, and the others marked on the screen. */
  const checkOnServer = async (plan: Plan): Promise<number[]> => {
    const answer = await retail.importProducts(plan.csv, true, false, { branchId: plan.branchId, ...paidSent(plan) });
    const ok: number[] = [];
    const nextFound: Found = { ...found };
    const marks = new Map<number, { field: string; message: string }>();
    for (const row of answer.rows ?? []) {
      const rowKey = plan.keys[rowOf(row.line)];
      if (rowKey === undefined) continue;
      const r = draft.rows.find((x) => x.key === rowKey);
      if (row.outcome === 'added' || row.outcome === 'stock') ok.push(rowKey);
      else if (row.outcome === 'skipped' && row.existing_code && r) {
        nextFound[rowKey] = { forName: nameKey(r.name), item: { id: row.existing_code, code: row.existing_code, name: r.name.trim(), mayAddAnyway: false } };
      } else marks.set(rowKey, { field: 'row', message: row.message ?? 'This row has a problem.' });
    }
    setFound(nextFound);
    if (marks.size > 0) setDraft((d) => ({ ...d, rows: d.rows.map((r) => (marks.has(r.key) ? { ...r, refused: marks.get(r.key) } : r)) }));
    return ok;
  };

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (save.isPending || checking) return;
    setRefusal(null);
    setResult(null);
    if (draft.pending) return save.mutate(draft.pending);
    const now = checksWith(draft.rows, found);
    setShowErrors(true);
    const good = draft.rows.flatMap((r, i) => (now[i]?.send ? [{ key: r.key, send: now[i].send }] : []));
    if (good.length === 0) {
      setResult(filled === 0 ? 'Type or paste at least one item.' : resultLine(0, filled));
      const first = draft.rows.find((r, i) => !isBlank(r) && Object.keys(now[i]?.errors ?? {}).length > 0);
      if (first) setTimeout(() => document.getElementById(`am-name-${first.key}`)?.focus());
      return;
    }
    // Issue #1741: what is left out would no longer be on the phone.
    if (changing && good.length < filled) return setResult(WHOLE_LIST);
    // Issue #1161: money leaves a till only online, and a credit purchase names its supplier; said before anything is sent.
    const buying = buys(good.map((g) => g.send));
    if (buying && cannotBuyHere) return setResult(cannotBuyLine);
    if (buying && entries.offlineMode) return setResult(PAID_OFFLINE);
    if (buying && paidWith === 'credit' && supplierId === '') return setResult('Choose the supplier you owe.');
    const key = draft.listKey ?? draftKey;
    const branchId = mayCount ? where : undefined;
    const planOf = (rows: typeof good): Plan => ({ csv: listCsv(rows.map((g) => g.send), profit, mayCount), branchId, keys: rows.map((g) => g.key), key, ...paidOf(rows.map((g) => g.send)) });
    // Offline nothing can be checked now: the apply goes to the phone's outbox, and the import checks it when it arrives.
    if (entries.offlineMode) return save.mutate(planOf(good));
    setChecking(true);
    try {
      const ok = new Set(await checkOnServer(planOf(good)));
      const passed = good.filter((g) => ok.has(g.key));
      if (passed.length === 0) {
        setResult(resultLine(0, filled));
        return;
      }
      if (changing && passed.length < good.length) return setResult(WHOLE_LIST);
      save.mutate(planOf(passed));
    } catch (error) {
      setRefusal(error);
    } finally {
      setChecking(false);
    }
  };

  const thisEntry = { save, formKey: draftKey, heldKey: listKey, onClear: () => { discard(); setRefusal(null); save.reset(); }, children: 'Start a new list' };
  return (
    <form className="stack am-form" onSubmit={(e) => void submit(e)} noValidate aria-label={ADD_MANY} onKeyDown={onKey}>
      <SentEarlier {...thisEntry} />
      {entries.offlineMode && <OfflineFormNote what="list" />}
      {mayCount ? (
        <AddsTo id="am-where" lead="Stock goes to" value={where} places={places} onChoose={held ? undefined : (id) => setDraft((d) => ({ ...d, where: id }))} />
      ) : (
        <EmptyChoice id="am-where" label="Where" text={NO_PLACE} ask={NO_COUNT_HERE.replace('The item is', 'The items are').replace('its stock', 'their stock')} />
      )}
      {mayBuyAny && (
        <div className="stack" data-testid="am-paid-with">
          <HowPaid ways={PAID_WITH} value={paidWith} onChange={(next) => !held && setDraft((d) => ({ ...d, paidWith: next }))} />
          {paidWith === 'credit' && (
            <SupplierField id="am-supplier" value={supplierId} suppliers={suppliers} required disabled={held} onChange={(next) => setDraft((d) => ({ ...d, supplierId: next }))} />
          )}
          {cannotBuyHere && <p role="alert" className="alert alert-warning" data-testid="am-paid-here">{cannotBuyLine}</p>}
          {bought && entries.offlineMode && <p role="status" className="alert alert-warning" data-testid="am-paid-offline"><Reach>{PAID_OFFLINE}</Reach></p>}
          {!bought && <Hint full>{`Only for stock you had before you started using the app. Goods you buy go in as Cash, Mobile money or On credit.`}</Hint>}
        </div>
      )}
      <fieldset disabled={held} className="form-lock stack">
        <details className="am-paste" data-tour="add-many-paste">
          <summary className="btn">Paste a list</summary>
          <div className="stack">
            <label htmlFor="am-paste">Paste lines from Excel, Google Sheets or WhatsApp, one item on each line</label>
            <textarea id="am-paste" rows={5} value={paste} onChange={(e) => { setPaste(e.target.value); setPasteNote(null); }} />
            <Hint full>{`Put a tab, a comma or two spaces between the columns, in this order: name, category, unit, how many, ${WORDS.buyingPrice.toLowerCase()}, ${WORDS.sellingPrice.toLowerCase()}. With fewer columns: ${columnsHint()}. With commas between columns, write numbers without commas.`}</Hint>
            <p className="cluster">
              <button type="button" className="btn" onClick={fill} disabled={paste.trim() === ''}>Fill the rows</button>
            </p>
          </div>
        </details>
        {pasteNote && <p role="status" className="hint" data-testid="am-paste-note">{pasteNote}</p>}
        <ol ref={list} className="am-rows" data-tour="add-many-rows" aria-label="Items">
          {draft.rows.map((r, i) => (
            <RowCard
              key={r.key}
              row={r}
              index={i}
              check={checks[i] ?? { errors: {} }}
              group={groups[i] ?? ''}
              categories={active}
              units={switchedOn.filter((u) => u.is_package !== true)}
              unitsLoad={units}
              pieceId={piece?.id ?? ''}
              profit={profit}
              mayCount={mayCount}
              whereName={whereName}
              showErrors={showErrors}
              bought={bought}
              found={found[r.key]?.forName === nameKey(r.name) ? found[r.key]?.item : undefined}
              onChange={(patch) => change(r.key, patch)}
              onRemove={() => removeRow(r.key)}
              onAddToStock={(item) => addToStockNow(r, i, item)}
            />
          ))}
        </ol>
        {/* Issue #1628: the list goes in as an import file, one selling price an item, so its wholesale prices are typed afterwards. */}
        {setsPriceLists(me) && <p className="hint" data-testid="am-wholesale">{WHOLESALE_LATER}</p>}
        <button type="button" className="btn am-another" onClick={addRow}>Add another row</button>
      </fieldset>
      {result && <p role="status" className={`alert ${result.startsWith('0 ') ? 'alert-warning' : 'alert-success'}`} data-testid="am-result"><Reach>{result}</Reach></p>}
      {keptItem && <EntryState item={keptItem} />}
      {notSure && <p role="alert" className="alert alert-warning" data-testid="am-not-sure">{notSureLine(SAVE)}</p>}
      {!save.isPending && (sentTooLongAgo(listKey) || (held && outbox.settled?.[listKey] !== undefined) || (refusal as { code?: string } | null)?.code === SENT_EARLIER) && <MaybeSaved sentKey={listKey} error={refusal} onClear={thisEntry.onClear}>{thisEntry.children}</MaybeSaved>}
      <Problem error={refusal instanceof RetailError || refusal instanceof Error ? refusal : null} />
      <ActionBar testId="am-save-bar">
        <p className="hint am-count" data-tour="add-many-save" data-testid="am-count">
          <span className="num">{ready}</span> ready{filled > ready ? <>, <span className="num">{filled - ready}</span> {filled - ready === 1 ? 'needs' : 'need'} a look</> : ''}
          {bought && !cannotBuyHere && totalMinor > 0 && (
            <span data-testid="am-paid-total">{'. '}<span className="num"><Amounts>{money(totalMinor)}</Amounts></span>{paidWith === 'credit' ? ` owed for ${whereName}` : ` out of ${paidWith === 'cash' ? 'Cash' : 'Mobile money'} at ${whereName}`}</span>
          )}
        </p>
        <SaveButton {...thisEntry} button={<BusyButton busy={save.isPending || checking} type="submit" className="rt-primary">{SAVE}</BusyButton>} />
      </ActionBar>
    </form>
  );
}

/** "name, selling price" and the others, from COLUMNS. */
function columnsHint(): string {
  const words: Record<string, string> = { name: 'name', category: 'category', unit: 'unit', qty: 'how many', cost: 'buying', sell: 'selling' };
  return [2, 3, 4, 5].map((n) => (COLUMNS[n] ?? []).map((c) => words[c]).join(', ')).join('; or ');
}

function RowCard({ row: r, index, check, group, categories, units, unitsLoad, pieceId, profit, mayCount, whereName, showErrors, bought, found, onChange, onRemove, onAddToStock }: {
  /** Issue #1161: the list was bought, so a row adding to an item already in the list asks its price too. */
  bought: boolean;
  row: ListRow;
  index: number;
  check: RowCheck;
  group: string;
  categories: Parameters<typeof CategoryPicker>[0]['categories'];
  units: Parameters<typeof UnitPicker>[0]['units'];
  unitsLoad: { isError: boolean; refetch: () => unknown; data?: unknown };
  pieceId: string;
  profit: boolean;
  mayCount: boolean;
  whereName: string;
  showErrors: boolean;
  found?: ExistingItem;
  onChange: (patch: Partial<ListRow>) => void;
  onRemove: () => void;
  /** One tap: the row adds its quantity to the stock of the item already in the list (posted at once when it can be). */
  onAddToStock: (item: ExistingItem) => void;
}) {
  const id = (f: string) => `am-${f}-${r.key}`;
  const e = check.errors;
  const blank = isBlank(r);
  const shown = showErrors && !blank;
  const label = `Row ${index + 1}`;
  return (
    <li className="am-row" aria-label={label} data-testid={`am-row-${index + 1}`}>
      <div className="am-row-head">
        <span className="am-row-no">{label}</span>
        <button type="button" className="btn-ghost" onClick={onRemove} aria-label={`Remove row ${index + 1}`}>Remove</button>
      </div>
      {e.row && shown && <p role="alert" className="field-error" data-testid={`am-problem-${index + 1}`}>{e.row}</p>}
      {r.addTo && (
        <div className="stack am-adds-to">
          <p data-testid={`am-adds-to-${index + 1}`}>Adds to the stock of <strong>{r.addTo.name}</strong> ({r.addTo.code}) at {whereName}.</p>
          <p className="cluster">
            <button type="button" className="btn-ghost" onClick={() => onChange({ addTo: undefined })}>Make it a new item instead</button>
          </p>
        </div>
      )}
      <div className="am-cells">
        {!r.addTo && (
          <Field
            id={id('name')}
            className="am-wide"
            label="Name"
            required
            value={r.name}
            maxLength={300}
            autoComplete="off"
            data-cell=""
            error={blank ? null : e.name ?? null}
            showError={shown || found !== undefined}
            onChange={(ev) => onChange({ name: ev.target.value })}
          />
        )}
        {found && !r.addTo && (
          <div className="am-full stack" data-testid={`am-exists-${index + 1}`}>
            {mayCount ? (
              <p className="cluster">
                <button type="button" className="btn" onClick={() => onAddToStock(found)}>Add to its stock instead</button>
              </p>
            ) : <p className="hint">Change the name, or remove this row: it is already in your items.</p>}
          </div>
        )}
        {!r.addTo && (
          <div className="am-wide">
            <CategoryPicker
              id={id('category')}
              label="Category"
              thing="category"
              placeholder={r.pastedCategory ?? 'General'}
              noneLabel="General"
              categories={categories}
              value={r.pastedCategory ? '' : group}
              onChange={(next) => onChange({ categoryId: next, categoryChosen: true, pastedCategory: undefined })}
              error={e.category ?? null}
              showError={shown}
              hint={r.pastedCategory ? `New category: ${r.pastedCategory}.` : !r.categoryChosen && group ? (index === 0 ? 'The category you used last time.' : 'The same as the row above.') : undefined}
            />
          </div>
        )}
        {!r.addTo && (
          <div>
            <UnitPicker
              id={id('unit')}
              units={units}
              loading={unitsLoad.data === undefined}
              load={unitsLoad}
              value={r.pastedUnit ? '' : r.unitId || pieceId}
              onChange={(next) => onChange({ unitId: next === pieceId ? '' : next, pastedUnit: undefined })}
              required={false}
              error={e.unit ?? null}
              showError={shown}
              hint={r.pastedUnit ? `New unit: ${r.pastedUnit}.` : undefined}
            />
          </div>
        )}
        {mayCount && (
          <Field
            id={id('qty')}
            className="am-num"
            label={r.addTo ? 'How many to add' : 'How many now'}
            required
            inputMode="decimal"
            autoComplete="off"
            data-cell=""
            value={r.qty}
            error={blank ? null : e.qty ?? null}
            showError={shown}
            onChange={(ev) => onChange({ qty: ev.target.value })}
          />
        )}
        {profit && (!r.addTo || bought) && (
          <Field
            id={id('cost')}
            className="am-num"
            label={`${WORDS.buyingPrice} (${RETAIL_CURRENCY})`}
            required
            error={blank ? null : e.cost ?? null}
            showError={shown}
            control={(props) => <MoneyAmountInput {...props} autoComplete="off" data-cell="" value={r.cost} onChange={(v) => onChange({ cost: v })} />}
          />
        )}
        {!r.addTo && (
          <Field
            id={id('sell')}
            className="am-num"
            label={`${WORDS.sellingPrice} (${RETAIL_CURRENCY})`}
            required
            error={blank ? null : e.sell ?? null}
            showError={shown}
            hint={check.warning}
            control={(props) => <MoneyAmountInput {...props} autoComplete="off" data-cell="" value={r.sell} onChange={(v) => onChange({ sell: v })} />}
          />
        )}
      </div>
    </li>
  );
}
