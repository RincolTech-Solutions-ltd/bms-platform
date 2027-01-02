import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BeingChanged, LookFirst, useChanging } from '../../../offline/being-changed';
import { useOffline, useOnline, useOutbox } from '../../../offline/offline-context';
import { createLazyRoute, useRouter } from '@tanstack/react-router';
import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { flushSync } from 'react-dom';
import { useBackCloses } from '../../../app/back';
import { useIsPhone } from '../../../components/side-menu';
import { filterItems } from '../../../app/ui/itemFilter';
import { AddItemBelow, ItemCombobox } from '../../../app/ui/ItemCombobox';
import { useLiveSearch } from '../../../app/ui/useLiveSearch';
import { Hint } from '../../../app/ui/Hint';
import { CountInput, countChangeHandler, groupedCount } from '../../../app/ui/MoneyInput';
import { businessNow } from '../../../api/server-time';
import { RetailError, businessZone, retail, type Product, type StockRow, type Stocktake, type StocktakeLine } from '../../../api/retail';
import { bigDrop, milliOf, parseCount, parseQty, qtyString, showQty } from './maths';
import { ScanBar, type ScannedElsewhere } from './scan';
import { scannerTyping } from './scanner-typing';
import { PACK_UNUSABLE, plusOne } from './barcode-state';
import { SkeletonList } from '../../../components/states';
import { scanBeside } from './scan-button';
import { ALL_ITEMS_KEY, BranchRequired, CategoryLabel, Gate, ITEMS_FRESH_MS, ITEMS_KEPT_MS, Note, PacksAndPiecesFields, PickerOption, PickerRow, Problem, sortedItems, useProfitAccess, useStockingBranch } from './ui';
import { COMMIT_COUNT, COUNT_STOCK, SEE_EXPECTED, UNITS, canUse, capabilityOn, holdsAt, needsOf } from './permissions';
import { OwnCounts, WaitingCounts } from './stocktake-waiting';
import { Segmented } from '../../../app/ui/Segmented';
import { chosenPack, packsAndPieces, packsAndPiecesMilli, qtyWords, samePack, unitWords, type PackSize } from './units-state';
import { useStaff } from '../context';
import { BusyButton } from '../../../app/ui/BusyButton';
import { ActionBar } from '../../../app/ui/ActionBar';
import { WORDS, plural } from '../../../app/glossary';
import { icons } from '../../../components/icons';
import { NewItemHere, type AddedItem } from './new-item-here';
import { ScreenToast, useItemAdded, useSayDone } from './toast';
import { entryWarnings } from './entry-checks-state';
import { useEntryChecks, useEntryNorms } from './entry-checks';
import { SuccessScreen } from '../../../app/ui/SuccessScreen';
import { HelpTip } from '../../../app/ui/HelpTip';
import { WideTable } from '../../../app/ui/PhoneRows';
import { useFromTheTop } from '../../../app/ui/kept-place';
import { UnfinishedCounts, savingCount, unfinishedKey } from './unfinished-counts';
import { NextSteps, mayCountAt } from './next-steps';
import { branchLabel } from '../../../auth/branch';
import { COUNT_FIX_DRAFT, PHONE_REVIEW, PHONE_REVIEW_WORDS, carriedWindows, changeWords, clearCount, countChanges, countKey, keptCountBody, mergeCounts, recountNamed, otherTabWords, phoneReview, readCount, savedAt, saveWords, setCountChanges, useCountSave, whenSaved, type CountFix, type CountState, type CountWindow } from './count-save-state';
import { countSaves, forgetSave, keepSave, markSave, stillThere, typedAt, unsettledSend, wentIn, type CountSave } from './count-saves';
import { useOnScreen } from '../../../app/ui/edit-form';
import { useStillHere } from '../../../app/ui/still-here';
import { formMayHold } from '../../../offline/outbox';
import { KeptOnPhone, isKept, refusedForCertain, useEntrySave } from '../../../offline/keep-entry';
import { keptWords, type Kept } from '../../../offline/entries';
import { lastOnline } from '../../../offline/connectivity';
import { newItemsOf } from '../../../offline/catalogue';
import { beingSaved, draftKey, forgetDraft, isToLookFirst, newIdempotencyKey, restoredDraft, savesEnded, useWhenRestored, whileSaved } from './idempotency';
import { Reach } from '../../../offline/not-the-internet';

// Stock-take (FR-RET-08): count the products of a branch, review the variance the server works
// out, then commit to write the adjustments. Only counted rows are sent.

/** The variance written at commit once committed, otherwise the draft's (counted less expected). */
const variance = (l: StocktakeLine): string => l.committed_variance_qty ?? l.variance_qty ?? '0';
const sameWindow = (a: CountWindow | undefined, b: CountWindow | undefined) => a !== undefined && a.occurred_at === b?.occurred_at && a.online_as_of === b.online_as_of;
const itemsOf = (n: number) => `${n} ${n === 1 ? 'item' : 'items'}`;
const stockWords = (n: number) => `Stock updated for ${itemsOf(n)}`;
const ownerWords = (st: Stocktake) => `Count of ${itemsOf(st.lines?.length ?? 0)} sent to the owner`;
/** Issue #1828: on the sheet the person came back to, until the save they left has ended. */
export const STILL_SAVING = 'Your last count is still being saved.';
/** Issue #1828: a number was typed while the page asked what became of an earlier save. */
export const TYPED_MEANWHILE = 'Your counts changed. Review them again.';
/** Said when another tab committed this count while this tab's review was on its way or open (review of #686). */
export const CHANGED_ELSEWHERE = 'This count was just saved in another tab. Check what is left here, then review again.';

/**
 * "This removes 8 pieces. Is that right?" for a big drop, in the item's unit when the sheet gives it, and in its standard pack
 * and pieces when it has one (issue #650): "This removes 2 Cartons and 3 Pieces (51 Pieces). Is that right?".
 */
export function dropWords(l: StocktakeLine, unit: string | undefined, pack?: PackSize): string {
  const removed = milliOf(l.expected_qty ?? '0') - milliOf(l.counted_qty ?? '0');
  if (unit && pack) return `This removes ${packsAndPieces(qtyString(removed), unit, pack)}. Is that right?`;
  const word = unit ? ` ${removed === 1000 ? unit : plural(unit)}` : '';
  return `This removes ${showQty(qtyString(removed))}${word}. Is that right?`;
}

/** Re-review of #1071: the first five names of the items a save refused, then "and N more", as the server words a refusal. */
export function recountNames(names: string[]): string {
  return names.length <= 5 ? names.join(', ') : `${names.slice(0, 5).join(', ')} and ${names.length - 5} more`;
}

/** Issue #1069 (ADR-157): a typed count beside what the app holds, both in thousandths: "2 fewer than the app". */
export function appWords(countedMilli: number, appMilli: number): string {
  const d = countedMilli - appMilli;
  if (d === 0) return 'Matches the app';
  return `${showQty(qtyString(Math.abs(d)))} ${d < 0 ? 'fewer' : 'more'} than the app`;
}

/** The two answers to a count that differs from the app (issue #1069): take the count, or leave the line out of it. */
const APP_CHOICES = [{ value: 'use', label: 'Use my count' }, { value: 'keep', label: 'Keep the app number' }] as const;

/** Issue #1069 (ADR-158): the last button for someone whose count waits for the owner. */
export const SEND_TO_OWNER = 'Send to the owner';
/** Review of #1071: the count sheet's one primary action for someone who saves to stock, in the sticky bar. */
export const REVIEW_COUNT = 'Review the count';

/** How to count, in short: at the top of the sheet on a laptop, after the list on a phone. */
const HOW_TO_COUNT = 'Find or scan each item you count, or work down the list Not counted yet. Type how many you counted, or 0 for an item that is gone. An item kept in cartons takes cartons and pieces, or pieces alone. Leave an item empty if you did not count it.';

export function StocktakeReview({ stocktake, onCommit, busy, units, packs, saveLabel = 'Save the count' }: {
  stocktake: Stocktake;
  /** Issue #1069: Send to the owner for someone whose count waits for the owner. */
  saveLabel?: string;
  /** Called with the product ids of the big drops ticked as right, which the server checks too (issue #636). */
  onCommit?: (acknowledged: string[]) => void;
  busy?: boolean;
  /** Each item's unit by product id, for the words of a big drop. */
  units?: ReadonlyMap<string, string | undefined>;
  /** Each item's standard pack by product id (issue #650), for the same words in packs and pieces. */
  packs?: ReadonlyMap<string, PackSize | undefined>;
}) {
  const changed = (stocktake.lines ?? []).filter((l) => milliOf(variance(l)) !== 0);
  const draft = stocktake.status === 'draft';
  // The big drops ticked as right; Commit the count waits for every one of them. A line without a product id has a key of its
  // own, so one tick never answers for another (issue #636).
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const hintId = useId();
  const keyOf = (l: StocktakeLine, i: number) => l.product_id ?? `line-${i}`;
  const asked = draft ? changed.flatMap((l, i) => (bigDrop(l) ? [keyOf(l, i)] : [])) : [];
  const open = asked.filter((id) => !ticked.has(id)).length;
  const tick = (id: string, on: boolean) => setTicked((t) => { const n = new Set(t); if (on) n.add(id); else n.delete(id); return n; });
  const phone = useIsPhone();
  const difference = (l: StocktakeLine) => {
    const v = milliOf(variance(l));
    return <><strong>{v > 0 ? '+' : ''}{showQty(variance(l))}</strong> {v > 0 ? '(more)' : '(less)'}</>;
  };
  /** The question a big drop asks: under its line in the table, or under its row on a phone, never in both. */
  const drop = (l: StocktakeLine, id: string) => (
    <div className="alert alert-warning entry-warning" data-testid={`count-drop-${id}`}>
      <span className="entry-warning-icon" aria-hidden="true">{icons.warning}</span>
      <div>
        <p id={`count-drop-${id}-words`}>{dropWords(l, units?.get(id), packs?.get(id))}</p>
        <label className="count-drop-tick">
          <input type="checkbox" checked={ticked.has(id)} aria-describedby={`count-drop-${id}-words`}
            data-needed={ticked.has(id) ? undefined : ''} onChange={(e) => tick(id, e.target.checked)} />
          {`Yes, ${l.description ?? 'this item'} is right`}
        </label>
      </div>
    </div>
  );
  return (
    <form aria-label="Stock count review" noValidate onSubmit={(e) => e.preventDefault()}>
      {/* Issue #656: a discarded count never reads as committed. */}
      <h2>{stocktake.status === 'committed' ? 'Stock count saved' : stocktake.status === 'discarded' ? 'Stock count cancelled' : 'Review the difference'}</h2>
      {changed.length === 0 ? (
        <p>Every counted item matches the system.</p>
      ) : (
        <WideTable label="Items that differ" heads={['Item', 'Difference']} rows={changed.map((l, i) => {
          const id = keyOf(l, i);
          return {
            key: id,
            title: l.description ?? l.product_id,
            note: `System ${showQty(l.expected_qty ?? '0')}, counted ${showQty(l.counted_qty ?? '0')}`,
            amount: difference(l),
            below: asked.includes(id) ? drop(l, id) : undefined,
          };
        })}><table>
          <thead>
            <tr>
              <th>Item</th>
              <th className="num">System</th>
              <th className="num">Counted</th>
              <th className="num">Difference</th>
            </tr>
          </thead>
          <tbody>
            {changed.map((l, i) => {
              const id = keyOf(l, i);
              return (
                <Fragment key={id}>
                  <tr>
                    <td>{l.description ?? l.product_id}</td>
                    <td className="num">{showQty(l.expected_qty ?? '0')}</td>
                    <td className="num">{showQty(l.counted_qty ?? '0')}</td>
                    <td className="num">{difference(l)}</td>
                  </tr>
                  {/* On a phone the table is for paper only (issue #1877): the words of the question, with no box to tick. */}
                  {asked.includes(id) && <tr className="count-drop-row row-detail"><td colSpan={4}>{phone ? dropWords(l, units?.get(id), packs?.get(id)) : drop(l, id)}</td></tr>}
                </Fragment>
              );
            })}
          </tbody>
        </table></WideTable>
      )}
      {draft && onCommit && (
        <>
          {/* Issue #636: the button names its hint, so a press that goes to a tick says why. */}
          {open > 0 && <p className="hint" id={hintId}>{open === 1 ? 'Tick the line marked above before you save the count.' : `Tick the ${open} lines marked above before you save the count.`}</p>}
          {/* Issue #728: the word a shop worker knows, and that nothing changes before it. */}
          <ActionBar>
            <HelpTip tip="saveCount" />
            <BusyButton type="button" className="rt-primary" busy={busy === true} notReady={open > 0}
              aria-describedby={open > 0 ? hintId : undefined} onClick={() => onCommit(changed.flatMap((l, i) => (l.product_id && ticked.has(keyOf(l, i)) ? [l.product_id] : [])))}>
              {saveLabel}
            </BusyButton>
          </ActionBar>
        </>
      )}
    </form>
  );
}

/**
 * The count sheet lists the active items and every inactive item that still holds stock (issue #342): a shelf is counted
 * whatever the catalogue says, so a held quantity never drops off the sheet and hides a shortage.
 */
export async function countableStock(branchId: string, api: Pick<typeof retail, 'listStock'> = retail) {
  const [active, withInactive] = await Promise.all([api.listStock({ branchId }), api.listStock({ branchId, includeInactive: true })]);
  const shown = new Set(active.map((r) => r.product_id));
  return [...active, ...withInactive.filter((r) => !shown.has(r.product_id) && Number(r.qty) !== 0)].sort((x, y) => (x.code ?? '').localeCompare(y.code ?? ''));
}

function CountSheet({ branchId, item, from, reopen }: { branchId: string; item?: string; from?: string; reopen?: string }) {
  const queryClient = useQueryClient();
  const { me, chooseBranch } = useStaff();
  // Issue #700: once a count is committed, Count another branch offers the others that keep goods where this person counts.
  const others = (me.branches ?? []).filter((b) => b.id && b.id !== branchId && mayCountAt(me, b.id));
  // Issue #1069 (ADR-158): a counter without commit counts too, so a new item may be counted at any branch where they count.
  const countsAt = (id: string | undefined) => mayCountAt(me, id) || (canUse(me, 'stocktake') && holdsAt(me, COUNT_STOCK, id ?? ''));
  // Issue #1069 (ADR-158): without commit here the count is sent to the owner and waits; stock changes when it is approved.
  const commits = holdsAt(me, COMMIT_COUNT, branchId);
  const [choosing, setChoosing] = useState(false);
  // Issue #681: a count in progress is kept on this device for this business, branch and person, and comes back on a reload.
  const saveKey = countKey(typeof window === 'undefined' ? '' : window.location.host, branchId, me.user_id ?? me.email ?? 'staff');
  const unitsOn = capabilityOn(me, 'retail', UNITS);
  const search = useLiveSearch();
  // Issue #1055 (ADR-154): Fix of a count kept on the phone and refused puts its counts back here, taken in over what is kept.
  // The items the refusal names come back empty, to be counted again (review of #1059, round 3).
  // So are those of items this phone moved after the refused count (review of #1059, round 4): a sale of one, released while
  // the count waited, is already recorded, and a count typed before it would undo it.
  const offlineAtStart = useOffline();
  const [fixed] = useState(() => {
    const f = restoredDraft<CountFix>(COUNT_FIX_DRAFT);
    if (!f || f.branchId !== branchId) return null;
    const own = draftKey(COUNT_FIX_DRAFT) ?? '';
    // A failed one recorded nothing, but is counted again all the same: an extra recount, never an undone sale. The server
    // judges the lines carried over from the refused count's own times too (round 5), so an own sale this phone no longer
    // holds (made online, or on another device) is a clash there.
    const later = (offlineAtStart?.engine.snapshot().items ?? []).filter((i) => i.state !== 'discarded' && !i.fixing?.includes(own) && Date.parse(i.occurredAt) > (f.madeAt ?? 0));
    const texts = later.map((i) => JSON.stringify(i.request ?? i.entry?.body ?? {}));
    return recountNamed(f, new Set(Object.keys(f.counts).filter((id) => texts.some((t) => t.includes(`"${id}"`)))));
  });
  // Issue #1741: a count that waited on the phone stays there, not sent, until this one is saved in its place. This device keeps which one it is.
  const [fixKey, setFixKey] = useState(() => (fixed ? draftKey(COUNT_FIX_DRAFT) : countChanges(saveKey)));
  const [lookFirst] = useState(() => fixed !== null && isToLookFirst(COUNT_FIX_DRAFT));
  const changing = useChanging(fixKey ?? '');
  // One that the server refused is off the phone already.
  const [refused] = useState(fixed !== null && changing === undefined);
  const changes = (key: string | null) => { setCountChanges(saveKey, key); setFixKey(key); };
  useEffect(() => {
    if (!fixed) return;
    setCountChanges(saveKey, fixKey);
    forgetDraft(COUNT_FIX_DRAFT);
  }, [fixed]);
  /** Saved online, so the one on the phone is put right and never goes. */
  const changedOnline = () => {
    if (changing) void offlineAtStart?.engine.takeBack(changing.id, 'fixed').catch(() => undefined);
    changes(null);
  };
  // Issue #681: a count in progress is kept on this device for this business, branch and person, and comes back on a reload.
  // A count already in progress on this device is kept: the counts brought back are merged in, each item's own the newer
  // (review of #1059).
  const [restored] = useState(() => {
    const onDevice = readCount(saveKey);
    if (!fixed) return onDevice;
    // Stamped with when the refused count was made, never now: an item recounted on this device since keeps its newer count,
    // so a stale count never comes back over it (review of #1059).
    const made = fixed.madeAt ?? 0;
    const back = { counts: fixed.counts, packCounts: fixed.packCounts, listed: fixed.listed, done: fixed.done, at: Object.fromEntries(Object.keys(fixed.counts).map((id) => [id, made])) };
    // Only what is counted on the device now competes: an item cleared there when this very count was kept (its time is
    // newer than the count's) must not hide the count Fix brings back (review of #1059, round 5).
    const live = onDevice
      ? { ...onDevice, at: Object.fromEntries(Object.entries(onDevice.at).filter(([id]) => (onDevice.counts[id] ?? '').trim() !== '' || (onDevice.packCounts[id]?.text ?? '').trim() !== '')) }
      : null;
    return live ? mergeCounts(live, back) : back;
  });
  // Owner, round 3 of the review of #686: counts brought back on opening say when they were saved, in the business's zone.
  // Those of the same business day are filled in with a line saying so; those of an earlier day wait for Use them.
  const [kept, setKept] = useState(() => { const t = savedAt(restored); return t === null ? null : whenSaved(t, businessZone()); });
  const [goneElsewhere, setGoneElsewhere] = useState(false);
  // Counts brought back by Fix are taken in at once, never held behind the earlier-day question (review of #1059).
  const [asking, setAsking] = useState(() => !fixed && kept?.earlier === true);
  const [keptLine, setKeptLine] = useState(() => kept !== null && !kept.earlier);
  const [clearing, setClearing] = useState(false);
  const [first] = useState(() => (kept?.earlier && !fixed ? null : restored));
  const [counts, setCounts] = useState<Record<string, string>>(first?.counts ?? {});
  // Issue #650: the cartons typed for an item with a standard pack, with the pack they were typed in, so a pack changed or
  // removed while counting never reads the same number in another size; its pieces stay in counts, the total is what is sent.
  const [packCounts, setPackCounts] = useState<Record<string, { text: string; pack: PackSize }>>(first?.packCounts ?? {});
  // Every pick, scan or new item says so (issue #498): a short toast with the count it now has, and the line flashes once.
  // The counts as of the last add are kept, as on the sale, so a scan answered after a render sees the latest.
  const { added, flashOf, show, toast } = useItemAdded();
  const current = useRef(counts);
  current.current = counts;
  /** Adds `milli` to the item's count and says so. */
  const countUp = (p: Pick<Product, 'id' | 'description'>, milli: number) => {
    const id = p.id ?? '';
    const now = plusOne(current.current[id], milli);
    current.current = { ...current.current, [id]: now };
    setCounts((c) => ({ ...c, [id]: now }));
    added(id, p.description, now);
  };
  const [draft, setDraft] = useState<Stocktake | null>(null);
  // Re-review of #1071: the items a save refused because their stock moved, or another count of them was saved, since this
  // count was made. They come back to the sheet empty, to be counted again.
  const [recount, setRecount] = useState<string[]>([]);
  // The reviews this sheet made (issue #728), told from a count opened with Finish it.
  const madeHere = useRef(new Set<string>());
  // The line the last scan counted, marked so the counter sees which one went up; the cursor stays in the Scan box.
  const [scanned, setScanned] = useState<string | null>(null);
  // The items on the count, in the order they were picked or scanned (issue #534): the sheet is searched, not shown whole.
  const [listed, setListed] = useState<string[]>(first?.listed ?? []);
  const list = (id: string) => setListed((l) => (l.includes(id) ? l : [...l, id]));
  // The lines whose count is entered, in the order they were done; and the question asked before a count with lines left.
  const [done, setDone] = useState<string[]>(first?.done ?? []);
  // The question answers the counts it was asked about: it shows only while the counts are those it was asked on, so any
  // change to a count withdraws it in the same render and Review the difference anyway never sends counts it was not asked about (#535).
  const [askedOn, setAskedOn] = useState<Record<string, string> | null>(null);
  // A picked item's count box takes the cursor, after the picker has put it back in the search (review of #535).
  const [focusOn, setFocusOn] = useState<{ id: string; pick: number } | null>(null);
  useEffect(() => {
    if (focusOn) (document.getElementById(`count-${focusOn.id}-packs`) ?? document.getElementById(`count-${focusOn.id}`))?.focus();
  }, [focusOn]);
  const read = useQuery({ queryKey: ['retail', 'stock', branchId, '', false], queryFn: () => countableStock(branchId) });
  // Issue #1055 (ADR-154): a new item added on this phone (New item here, offline) is on the sheet too, holding nothing yet;
  // online only one the server has. The count names it by its temporary id, which the count route resolves.
  const outbox = useOutbox();
  const outboxNow = () => offlineAtStart?.engine.snapshot() ?? outbox;
  const online = useOnline();
  const keptNew = useMemo(() => newItemsOf(outbox.items, [], online), [outbox.items, online]);
  const stock = useMemo(() => {
    if (!read.data || keptNew.length === 0) return read;
    const rows: StockRow[] = keptNew.filter((p) => !read.data.some((r) => r.product_id === p.id))
      .map((p) => ({ product_id: p.id, code: p.code, description: p.description, category: p.category, unit: p.unit, qty: '0' }));
    return { ...read, data: [...read.data, ...rows] };
  }, [read, keptNew]);
  const entries = useEntrySave();
  useFromTheTop(entries.kept ? 'kept' : draft?.status ?? '');
  const offline = useOffline();
  const reviewedAt = useRef<{ occurred_at: string; online_as_of?: string } | null>(null);
  // Review of #1059, round 5: the lines Fix carried over keep the times of the count they were first counted in, until they
  // are counted again (any change to their count), so the server judges every movement since then.
  // Round 6: only a line whose count is still the one Fix brought back; one the device counted later is its own.
  const carried = useRef<Record<string, CountWindow>>(
    fixed ? Object.fromEntries(Object.entries(carriedWindows(fixed)).filter(([id]) => (first?.counts[id] ?? '') === (fixed.counts[id] ?? '') && JSON.stringify(first?.packCounts[id]) === JSON.stringify(fixed.packCounts[id]))) : {},
  );
  const lastCounts = useRef({ counts, packCounts });
  useEffect(() => {
    const before = lastCounts.current;
    for (const id of new Set([...Object.keys(counts), ...Object.keys(packCounts), ...Object.keys(before.counts), ...Object.keys(before.packCounts)])) {
      if (counts[id] !== before.counts[id] || JSON.stringify(packCounts[id]) !== JSON.stringify(before.packCounts[id])) delete carried.current[id];
    }
    lastCounts.current = { counts, packCounts };
  }, [counts, packCounts]);
  // The whole sheet is loaded, so the matches are found in the browser, on the settled term, ignoring case and accents.
  // Issue #999: on a phone the picker shows the whole sheet before anything is typed and filters it on each key.
  const phone = useIsPhone();
  const found = useMemo(
    () => (!stock.data ? undefined : !phone && search.term === '' ? undefined : filterItems(stock.data, phone ? search.text : search.term, (r) => [r.description ?? '', r.code ?? '', r.category ?? ''])),
    [stock.data, phone, search.text, search.term],
  );
  // Issue #1476: on a phone the item being counted stands alone, so no count goes to the item above or below it. `scan`: it was opened by
  // a scan, so the Scan box stays in reach for the next one. Only what is shown changes; the count is kept as on the list.
  const [alone, setAlone] = useState<{ id: string; scan: boolean; /** A barcode was scanned into its count: the Scan box shows what became of it. */ bar?: boolean } | null>(null);
  const single = phone && alone !== null && !draft && !asking ? alone : null;
  const leftFrom = useRef<string[]>([]);
  // Every way out settles the count, the phone's own Back too (review of #1477).
  const toList = () => {
    if (alone) settle(alone.id);
    setAlone(null);
  };
  // Its history step is taken once the search it was chosen from has given back its own, so neither is left over.
  const [stepped, setStepped] = useState(false);
  const isAlone = single !== null;
  useEffect(() => {
    if (!isAlone) return setStepped(false);
    const timer = setTimeout(() => setStepped(true), 100);
    return () => clearTimeout(timer);
  }, [isAlone]);
  useBackCloses(isAlone && stepped, toList);
  const countAlone = (id: string) => { setAlone({ id, scan: false }); setFocusOn((f) => ({ id, pick: (f?.pick ?? 0) + 1 })); };
  // Back on the list at the item left, or, once it is counted, at the one after it.
  const wasAlone = useRef(false);
  useEffect(() => {
    if (wasAlone.current && !isAlone) {
      const at = leftFrom.current.map((id) => document.getElementById(`count-row-${id}`)).find(Boolean);
      at?.scrollIntoView?.({ block: 'center' });
      at?.focus({ preventScroll: true });
    }
    wasAlone.current = isAlone;
  }, [isAlone]);
  // Issue #700: Count it now brings the item just added; once the sheet is read it heads the list, its box focused to type.
  const brought = useRef(false);
  useEffect(() => {
    if (brought.current || !item || !stock.data?.some((r) => r.product_id === item)) return;
    brought.current = true;
    setListed((l) => (l.includes(item) ? l : [...l, item]));
    setScanned(item);
    setAlone({ id: item, scan: false });
    setFocusOn({ id: item, pick: 1 });
  }, [item, stock.data]);
  const packOf = useMemo(() => new Map((stock.data ?? []).map((r) => [r.product_id ?? '', r.standard_pack])), [stock.data]);
  // Each count as it is sent, in pieces (issue #650): the cartons and pieces of an item with a standard pack added up, or the
  // pieces typed. A count that cannot be read stays as typed, so it is marked as not valid and never sent.
  const totals = useMemo(() => {
    const out: Record<string, string> = { ...counts };
    for (const [id, { text, pack }] of Object.entries(packCounts)) {
      if (text.trim() === '') continue;
      const milli = packsAndPiecesMilli(text, counts[id] ?? '', pack);
      out[id] = milli === null ? `${text} ${counts[id] ?? ''}` : qtyString(milli);
    }
    return out;
  }, [counts, packCounts]);
  // Issue #1069 (ADR-157): the owner, and anyone given retail.stocktake.see_expected at this branch, sees what the app holds
  // beside each item; everyone else counts blind and meets it on Review the difference. A count that differs is taken (Use my
  // count) unless Keep the app number is chosen for that very count, which leaves the line out; a changed count asks again.
  const seeExpected = holdsAt(me, SEE_EXPECTED, branchId);
  const expected = useQuery({ queryKey: ['retail', 'stocktake-expected', branchId], queryFn: () => retail.stocktakeExpected(branchId), enabled: seeExpected });
  const appHolds = useMemo(() => (seeExpected && expected.data ? new Map(expected.data.map((e) => [e.product_id ?? '', milliOf(e.expected_qty ?? '0')])) : null), [seeExpected, expected.data]);
  const [keptAt, setKeptAt] = useState<Record<string, string>>({});
  const keptAtApp = (id: string) => appHolds !== null && keptAt[id] !== undefined && keptAt[id] === totals[id];
  const confirming = askedOn !== null && askedOn === totals;
  const setConfirming = (on: boolean) => setAskedOn(on ? totals : null);
  /** A line leaves Not counted yet once its count is in, and goes back if the count is emptied. */
  const settle = (id: string) => setDone((d) => ((totals[id] ?? '').trim() === '' ? d.filter((x) => x !== id) : d.includes(id) ? d : [...d, id]));
  const profit = useProfitAccess();
  // Issue #505: a first count of an item not in the list. The new item joins the sheet once it is read again, with its count done.
  // An item already counted (one chosen from the name warning) has the count added to it, as a scan adds; an item the sheet of
  // this branch does not hold is refused, as a scan is, rather than counted out of sight.
  const addNew = async ({ product, qty }: AddedItem) => {
    const id = product.id ?? '';
    // An item kept on this phone (issue #1055, ADR-154) joins the sheet from the outbox, not from a read of the server.
    const kept = newItemsOf(outbox.items).some((p) => p.id === id);
    const sheet = kept ? { data: [], isError: false } : await read.refetch();
    if (!kept && !(sheet.data ?? []).some((r) => r.product_id === id)) {
      return `${product.description ?? 'The item'} is saved, but it is not on the count sheet of this branch${sheet.isError ? ', which could not be read again' : ''}. Find it in the search to count it, or count it at its own branch.`;
    }
    list(id);
    countUp(product, parseCount(qty) ?? 0);
    setDone((d) => (d.includes(id) ? d : [...d, id]));
    setScanned(id);
  };

  // Issue #1508: the sheet does not say at what quantity an item is low, the item list does. It is read when the search is first used, and
  // only for whoever sees the app's number; offline the copy on the phone has it. Without it a match says no more than Out of stock.
  const [searched, setSearched] = useState(false);
  const itemList = useQuery({
    queryKey: [...ALL_ITEMS_KEY, branchId],
    queryFn: ({ signal }) => retail.listAllProducts({ branchId, signal }).then(sortedItems),
    enabled: seeExpected && (searched || search.text !== ''),
    retry: 1,
    staleTime: ITEMS_FRESH_MS,
    gcTime: ITEMS_KEPT_MS,
  });
  const levelled = itemList.data ?? offline?.catalogue?.products[branchId];
  const lowAt = useMemo(() => new Map((levelled ?? []).map((p) => [p.id ?? '', p.low_stock_level])), [levelled]);

  // Review of #1477: a hand scanner with the cursor in a count types the barcode there. What the count held before it is remembered.
  const [scannedHere, setScannedHere] = useState<ScannedElsewhere | null>(null);
  const beforeScan = useRef<{ id: string; count?: string; packs?: { text: string; pack: PackSize } } | null>(null);
  const remember = useRef(() => undefined as void);
  remember.current = () => { beforeScan.current = single ? { id: single.id, count: counts[single.id], packs: packCounts[single.id] } : null; };
  const [heard] = useState(() => scannerTyping(() => remember.current()));
  const notOnSheet = (p: Product) => `${p.description ?? p.code ?? 'This item'} is not on the count sheet of this branch. Buy stock of it first, or count it at its own branch.`;

  // A scan (issue #345) counts one more of the item, or a whole pack when the barcode is on a pack, and puts it on the count.
  // The search is cleared so the counted line shows; an item not on this branch's sheet is refused rather than counted out of sight.
  const scanAdd = (p: Product, unitId?: string) => {
    const id = p.id ?? '';
    if (!stock.data) return 'The count sheet is still loading. Scan again in a moment.';
    if (!stock.data.some((r) => r.product_id === id)) return notOnSheet(p);
    const pack = unitsOn ? chosenPack(p, unitId) : undefined;
    if (unitId && !pack) return PACK_UNUSABLE;
    search.clear();
    countUp(p, pack ? (parseQty(pack.factor ?? '') ?? 1000) : 1000);
    setDone((d) => (d.includes(id) ? d : [...d, id]));
    setScanned(id);
    setAlone({ id, scan: true });
    return undefined;
  };
  // A count restored for an item no longer on the sheet is left out (issue #681), so it is never sent out of sight.
  const onSheet = useMemo(() => (stock.data ? new Set(stock.data.map((r) => r.product_id ?? '')) : null), [stock.data]);
  const entered = Object.entries(totals).filter(([id, v]) => v.trim() !== '' && (!onSheet || onSheet.has(id)) && !keptAtApp(id));
  const bad = entered.some(([, v]) => parseCount(v) === null);
  const valid = entered.flatMap(([productId, v]) => { const c = parseCount(v); return c === null ? [] : [{ product_id: productId, counted_qty: qtyString(c) }]; });
  // The last commit of this count that this tab had taken in when the review was asked for (review of #686), never the one in
  // storage: a tab that missed another tab's commit would otherwise review and commit counts that already went in. A review that
  // comes back after the mark moved, or a Commit pressed after it, would take the same difference again, so both check it.
  const reviewMark = useRef(0);
  const markMoved = () => (readCount(saveKey)?.committed ?? 0) > reviewMark.current;
  // success-screen: it opens the review and saves nothing; the count itself is saved by commit or keep below, which draw the screens
  // key-exempt: it only makes the key that keep saves the count under, and keep names it
  const review = useMutation({
    meta: { what: 'The stock count' },
    mutationFn: async () => {
      // Storage holds a commit this tab missed: it is taken in first, so the sheet drops what went in, and no review is made.
      if (saving.catchUp()) {
        show(CHANGED_ELSEWHERE, 'info');
        return null;
      }
      // Issue #1828: nor is one made of numbers that a save without an answer took already, until it is known what became of them.
      // The numbers and when each was typed are taken at one moment, here; the asking may take a while, and the sheet stays open.
      const ids = [...valid.map((l) => l.product_id), ...Object.keys(totals).filter(keptAtApp)];
      const taken = { at: typedAt(saveKey, ids), items: valid.length };
      reviewMark.current = saving.heardCommit();
      // Issue #1874: the same numbers sent to the owner before with no answer that settled it are that send again, under its key.
      const again = commits ? undefined : unsettledSend(saveKey, taken.at);
      const found = await askSaves(true, again);
      if (found || markMoved()) {
        // Found by the sheet's own question, or by another tab: these numbers have gone in. Only a tab that has not heard of it has to say so.
        if (saving.catchUp() && !found) show(CHANGED_ELSEWHERE, 'info');
        return null;
      }
      const typed = typedAt(saveKey, ids);
      if (ids.some((id) => typed[id] !== taken.at[id])) {
        show(TYPED_MEANWHILE, 'info');
        return null;
      }
      const lastSeen = lastOnline(offline?.catalogue?.pricesAsOf);
      const now = { occurred_at: new Date(businessNow()).toISOString(), ...(lastSeen ? { online_as_of: lastSeen } : {}) };
      savingNow.current = { ...taken, ...(now.online_as_of ? { window: { ...now, online_as_of: now.online_as_of } } : {}) };
      phoneKey.current = again ?? newIdempotencyKey();
      resending.current = again ?? null;
      reviewedAt.current = null;
      // Issue #1055 (ADR-154): offline the difference is worked out on the phone, against its copy of the sheet; nothing is
      // sent until Save the count keeps the whole count.
      // A count with lines carried over by Fix is reviewed so too, online as well, so it is sent with their times.
      if (entries.offlineMode || valid.some((l) => carried.current[l.product_id] !== undefined)) {
        // When the count was made, and when the phone was last online then: a count sent online at the press (the network
        // came back meanwhile) still carries them, so the server never measures it against sales made after it (ADR-154).
        // Review of #1059, round 4: without the server's time of the last contact the count cannot be judged, so it is not
        // reviewed on the phone at all rather than judged later from the time of Save.
        if (!lastSeen) throw new Error(NEVER_ONLINE);
        reviewedAt.current = { ...now, online_as_of: lastSeen };
      } else if (commits) {
        const st = await whileSaved(COUNT_FIX_DRAFT, retail.createStocktake({ branch_id: branchId, lines: valid }));
        keepSave(saveKey, st.id ?? '', savingNow.current);
        return st;
      }
      return phoneReview(valid, new Map((stock.data ?? []).map((r) => [r.product_id ?? '', r])), branchId);
    },
    onSuccess: (st) => {
      if (!st) return;
      // Someone who may not commit sends the count to the owner: also online under a key and from the phone (issue #1828), so one whose answer
      // is lost is never sent as a second count. Review of #1071 (ADR-158): whoever may not see the app's number never sees the phone's review.
      if (st.id === PHONE_REVIEW && !commits && (!seeExpected || reviewedAt.current === null)) return keep.mutate({ acknowledged: [], from: st, key: keyOfPhone() });
      madeHere.current.add(st.id ?? '');
      setRecount([]);
      // Their right to save it ended since this page was opened: the server put it to the owner.
      if (st.status === 'waiting') {
        wentIn(saveKey, st.id ?? '');
        setDraft(st);
        void queryClient.invalidateQueries({ queryKey: ['retail'] });
        return tell(ownerWords(st));
      }
      // Issue #730: a save that failed on the last review says nothing about this one.
      commit.reset();
      keep.reset();
      if (!markMoved()) return setDraft(st);
      // Committed in another tab while this review was on its way: the review is thrown away, never shown.
      void retail.discardStocktake(st.id ?? '').catch(() => undefined);
      show(CHANGED_ELSEWHERE, 'info');
    },
  });
  // Issue #681: the same count changed in another tab is merged in item by item; committed there, this one starts empty.
  const apply = useCallback((next: CountState | null) => {
    current.current = next?.counts ?? {};
    setCounts(next?.counts ?? {}); setPackCounts(next?.packCounts ?? {}); setListed(next?.listed ?? []); setDone(next?.done ?? []);
    if (!next) setDraft((d) => (d?.status === 'draft' ? null : d));
  }, []);
  const saving = useCountSave({ saveKey, restored, saved: { counts, packCounts, listed, done }, apply, hold: asking });
  // Issue #1828: a save whose sheet was left runs on. Here is what the sheet the person comes back to knows of it.
  const onScreen = useOnScreen();
  const stillHere = useStillHere();
  const sayDone = useSayDone();
  /** Says that a save went in: on this page, or, once the person has left it, in the app's own toast. */
  const tell = (words: string) => (stillHere() ? show(words, 'success') : sayDone(words));
  /** The numbers under review, for the save they may go in. */
  const savingNow = useRef<CountSave>({ at: {}, items: 0 });
  // One key for one review on the phone, so Save the count tapped again after an answer that says nothing is the same count.
  const phoneKey = useRef('');
  /** The key of a send to the owner that goes again as it was (issue #1874). */
  const resending = useRef<string | null>(null);
  const keyOfPhone = () => (changing && fixKey ? fixKey : phoneKey.current || newIdempotencyKey());
  /** Whether the box of an item still holds the number that `from` sent for it. */
  const stillSent = (from: Stocktake) => {
    const sent = new Map((from.lines ?? []).map((l) => [l.product_id ?? '', milliOf(l.counted_qty ?? '0')]));
    return (id: string) => sent.has(id) && parseCount(totals[id] ?? '') === sent.get(id);
  };
  const [stillSaving, setStillSaving] = useState(() => beingSaved(COUNT_FIX_DRAFT) && Object.values(countSaves(saveKey)).some((s) => s.sent));
  useEffect(() => {
    if (!stillSaving) return undefined;
    let here = true;
    void savesEnded(COUNT_FIX_DRAFT).then(() => { if (here) setStillSaving(false); });
    return () => { here = false; };
  }, [stillSaving]);
  /**
   * What became of the saves without an answer: the numbers of one that went in leave the sheet, and that is said. With `deciding`, before the same
   * numbers go again, one that did not go in is ended on the server, so it never goes in later; the numbers of one that cannot be asked about keep the
   * time they were counted, so the server judges them against whatever moved since, the first save included (ADR-154). True when the numbers must
   * not go now: a save went in, also when somebody else took its numbers off the sheet meanwhile, or is still on its way. `resending`: the save
   * that goes again under its own key, which needs no time of its own (issue #1874).
   */
  const askSaves = async (deciding: boolean, resending?: string): Promise<boolean> => {
    let gone = false;
    for (const [id, save] of Object.entries(countSaves(saveKey))) {
      if (!save.sent) continue;
      // Another tab's entry, or one of an app that was closed, is on the phone before this tab has read it.
      if (save.phone) await offline?.engine.settledAs(id).catch(() => undefined);
      const waiting = save.phone ? outboxNow().items.find((i) => i.id === id) : undefined;
      if (waiting && !formMayHold(waiting, Date.now())) {
        wentIn(saveKey, id);
        gone = true;
        continue;
      }
      // Its form, in another tab or in an app that was closed, may still be sending it: seconds, and then it is known.
      if (waiting) {
        if (deciding) show(STILL_SAVING, 'info');
        gone = true;
        continue;
      }
      if (save.phone ? outboxNow().settled?.[id] : false) {
        forgetSave(saveKey, id);
        continue;
      }
      const became = save.phone || entries.offlineMode ? 'unknown' : await (deciding ? retail.discardStocktake(id) : retail.getStocktake(id)).then(
        (st) => st.status ?? '',
        (e: unknown) => (e instanceof RetailError && e.code === 'stocktake_committed' ? 'committed' : e instanceof RetailError && e.status === 404 ? 'discarded' : 'unknown'),
      );
      if (became === 'committed') {
        gone = true;
        if (wentIn(saveKey, id) === null) continue;
        tell(stockWords(save.items));
        void queryClient.invalidateQueries({ queryKey: ['retail'] });
      } else if (became === 'discarded' || became === 'sent_back') {
        // It never goes in, so its numbers need its time no more.
        for (const item of Object.keys(save.at)) if (sameWindow(carried.current[item], save.window)) delete carried.current[item];
        forgetSave(saveKey, id);
      } else if (became === 'unknown' && deciding && id !== resending) {
        // Issue #1874: a phone that has been online was not told to connect; it did not know the time of its last contact when it sent.
        if (!save.window) throw new Error(lastOnline(offline?.catalogue?.pricesAsOf) || !entries.offlineMode ? NO_TIME : NEVER_ONLINE);
        for (const item of stillThere(saveKey, save)) carried.current[item] ??= save.window;
      }
    }
    return gone;
  };
  const askNow = useRef(askSaves);
  askNow.current = askSaves;
  const readyToAsk = draft === null && !stillSaving && !asking;
  useEffect(() => {
    if (readyToAsk) void askNow.current(false).catch(() => undefined);
  }, [readyToAsk, entries.offlineMode]);
  // A commit in another tab ends a review here (review of #686): its expected stock is gone, so committing it would take the
  // same difference again. Back on the sheet the person sees what went in there and reviews what is left afresh.
  const otherKind = saving.other?.kind;
  useEffect(() => {
    if (otherKind === 'saved') setFixKey(countChanges(saveKey));
    if (otherKind === 'committed' || otherKind === 'partly' || otherKind === 'saved') setDraft((d) => (d?.status === 'draft' ? null : d));
  }, [otherKind, saving.other, saveKey]);
  /** Takes in the counts of an earlier day the person chose to use. */
  const useThem = () => {
    const taken = saving.takeStored();
    const t = savedAt(taken);
    // Dated from the count as taken now, which another tab may have added to today; gone, the page says so.
    setKept(t === null ? null : whenSaved(t, businessZone()));
    setGoneElsewhere(t === null);
    setAsking(false);
    setKeptLine(t !== null);
  };
  /** Clears this sheet and its saved count (Start again), here and in another tab of it; stock does not change. */
  const startAgain = () => {
    clearCount(saveKey);
    changes(null);
    apply(null);
    setConfirming(false); setAsking(false); setKeptLine(false); setClearing(false);
  };
  const savedWords = saveWords(valid.length, saving.onDevice);
  // A restored count for an item no longer on the sheet is dropped once the sheet is read, so the device never keeps it.
  const pruned = useRef(restored === null);
  useEffect(() => {
    // A count taken with Use them is pruned once the question is answered.
    if (pruned.current || !onSheet || asking) return;
    pruned.current = true;
    const keep = <T,>(m: Record<string, T>) => Object.fromEntries(Object.entries(m).filter(([id]) => onSheet.has(id)));
    setCounts((c) => keep(c)); setPackCounts((c) => keep(c)); setListed((l) => l.filter((id) => onSheet.has(id))); setDone((d) => d.filter((id) => onSheet.has(id)));
  }, [onSheet, asking]);
  // Issue #353: each count against what the records hold here, or, where they hold nothing, against the item's usual purchase;
  // said before the review, never blocking. Only the counts whose records hold nothing read the item's history.
  const sheet = new Map((stock.data ?? []).map((r) => [r.product_id ?? '', r]));
  const recorded = new Map([...sheet].map(([id, r]) => [id, milliOf(r.qty ?? '0')]));
  const norms = useEntryNorms(entered.filter(([id]) => (recorded.get(id) ?? 0) <= 0).map(([id]) => id));
  const warnings = entered.flatMap(([id, v]) => {
    const row = sheet.get(id);
    if (!row) return [];
    const product: Product = { id, description: row.description, unit: row.unit };
    const here = recorded.get(id) ?? 0;
    // Records that hold some need no history: they are the comparison. A record of nothing reads the purchases.
    const usual = here > 0 ? { product_id: id, unit: row.unit, quantity_factor: norms(id)?.quantity_factor ?? 10 } : norms(id);
    return entryWarnings(usual, { screen: 'count', product, lineKey: id, qtyMilli: parseCount(v), qtyFieldId: `count-${id}`, recordedMilli: here });
  });
  const entry = useEntryChecks('count', branchId, warnings, () => review.mutate(), totals);
  // success-screen: the review turns into Stock updated for N items, with the toast issue #681 asks for too;
  // setDone there is the list of counted items, not a success note
  const commit = useMutation({
    meta: { what: 'The stock count' },
    mutationFn: (acknowledged: string[]) => {
      const id = draft?.id ?? '';
      const before = markSave(saveKey, id, true);
      return whileSaved(COUNT_FIX_DRAFT, savingCount(id, retail.commitStocktake(id, acknowledged).catch((e: unknown) => {
        // Issue #1828: an earlier try of this very save went in, and its answer was lost. It is saved, once.
        if (e instanceof RetailError && e.code === 'stocktake_committed') return retail.getStocktake(id);
        if (refusedForCertain(e) && !before) markSave(saveKey, id, false);
        throw e;
      })));
    },
    // Re-review of #1071 (ADR-158): the review has no Keep the app number, so the items the server names go back to the sheet
    // empty, with a line saying so; nothing was saved, and the review made here is thrown away.
    onError: (e) => {
      const ids = e instanceof RetailError && e.code === 'stock_moved_since_count' ? e.problem?.['product_ids'] : undefined;
      if (!Array.isArray(ids) || ids.length === 0 || !draft) return;
      const moved = new Set(ids.filter((x): x is string => typeof x === 'string'));
      const lines = draft.lines ?? [];
      setRecount(lines.filter((l) => moved.has(l.product_id ?? '')).map((l) => l.description ?? l.code ?? ''));
      const drop = <T,>(m: Record<string, T>) => Object.fromEntries(Object.entries(m).filter(([id]) => !moved.has(id)));
      // A count opened with Finish it never held what is on this sheet, so its other counts come to the sheet first (where the
      // sheet has none of its own for them) and are not lost when it is thrown away; the moved items join the list empty.
      const reopened = !madeHere.current.has(draft.id ?? '');
      const carriedOver: Record<string, string> = reopened
        ? Object.fromEntries(lines.filter((l) => l.product_id && !moved.has(l.product_id) && (counts[l.product_id] ?? '').trim() === '' && !packCounts[l.product_id])
          .map((l) => [l.product_id ?? '', showQty(l.counted_qty ?? '0')]))
        : {};
      setCounts({ ...drop(counts), ...carriedOver }); setPackCounts(drop(packCounts)); setKeptAt(drop(keptAt));
      setDone([...done.filter((id) => !moved.has(id)), ...Object.keys(carriedOver).filter((id) => !done.includes(id))]);
      if (reopened) setListed((l) => [...l, ...lines.map((x) => x.product_id ?? '').filter((id) => id !== '' && !l.includes(id))]);
      // A count opened with Finish it is thrown away too: it can no longer be saved as it is (re-review of #1071 at 46d12e0).
      if (draft.id) forgetSave(saveKey, draft.id);
      if (draft.id) void retail.discardStocktake(draft.id).then(() => queryClient.invalidateQueries({ queryKey: unfinishedKey(branchId) }), () => undefined);
      setDraft(null);
    },
    onSuccess: (st) => {
      // Issue #353: a count is saved when it is committed, so that is when its confirmed warnings are recorded.
      entry.saved();
      setDraft(st);
      // Issue #681: the count is done, so this device keeps nothing more of it, another tab of it hears so, and the screen says so.
      // Only the counts that went in leave the page; one changed or added since the review, here or in another tab, stays.
      // A count opened with Finish it never held what is typed on this sheet, so the sheet keeps all of it (issue #730).
      // One reviewed here and left took its numbers from this sheet too, so those leave it, whichever page is open (issue #1828).
      if (!madeHere.current.has(st.id ?? '') || !onScreen()) {
        if (wentIn(saveKey, st.id ?? '') !== null) changedOnline();
      } else {
        saving.committed(wentIn(saveKey, st.id ?? '', true));
        changedOnline();
        const sent = new Map((st.lines ?? []).map((l) => [l.product_id ?? '', milliOf(l.counted_qty ?? '0')]));
        // A line kept at the app's number (issue #1069) is done with too: it leaves the page with the count it was part of.
        const left = (id: string) => !keptAtApp(id) && (!sent.has(id) || parseCount(totals[id] ?? '') !== sent.get(id));
        const keep = <T,>(m: Record<string, T>) => Object.fromEntries(Object.entries(m).filter(([id]) => left(id)));
        setCounts(keep(counts)); setPackCounts(keep(packCounts)); setListed(listed.filter(left)); setDone(done.filter(left));
        setKeptLine(false);
      }
      setConfirming(false);
      tell(stockWords(st.lines?.length ?? 0));
      // Everything retail is read again, the list of counts not saved among it (issue #728).
      void queryClient.invalidateQueries({ queryKey: ['retail'] });
      void queryClient.invalidateQueries({ queryKey: unfinishedKey(branchId) });
    },
  });
  // Issue #1055 (ADR-154): the whole count kept on the phone, under one key, and committed by the server once online. Online
  // again by the press, it is sent at once and answers as a saved count. Its counts leave this device once kept, as a saved
  // count's do; Fix of a refusal brings them back.
  // success-screen: Saved on this phone (kept), or Stock updated for N items (sent at once), replaces the review
  const keep = useMutation({
    meta: { success: (answer: Stocktake | Kept) => (isKept(answer) ? keptWords(answer.kept) : answer.status === 'waiting' ? ownerWords(answer) : answer.status === 'draft' ? null : stockWords(answer.lines?.length ?? 0)), what: 'The stock count', key: (sent: { key: string }) => sent.key },
    mutationFn: ({ acknowledged, from, key }: { acknowledged: string[]; from: Stocktake; key: string }) => {
      const lines = (from.lines ?? []).map((l) => {
        const since = carried.current[l.product_id ?? ''];
        return { product_id: l.product_id ?? '', counted_qty: l.counted_qty ?? '0', ...(since ? { since } : {}) };
      });
      // Issue #1874: a send to the owner that no answer settled goes again with the body it had, under its key, and with the time it was sent, which
      // the key leaves out: answered as it was if it went in, judged from then if not. Someone who may not save asks for no commit, so a right
      // gained since the page opened brings the review back rather than saving unseen.
      const before = key === resending.current ? countSaves(saveKey)[key] : undefined;
      const resent = before?.phone && before.sent && before.body ? before : undefined;
      const body = resent?.body ?? keptCountBody(branchId, lines, acknowledged, commits);
      const sentAt = resent ? resent.offline ?? resent.window ?? null : reviewedAt.current;
      const counted = new Set(lines.map((l) => l.product_id));
      const only = <T,>(m: Record<string, T>) => Object.fromEntries(Object.entries(m).filter(([id]) => counted.has(id)));
      const fix: CountFix = {
        branchId, counts: only(counts), packCounts: only(packCounts), listed: listed.filter((id) => counted.has(id)), done: done.filter((id) => counted.has(id)),
        madeAt: reviewedAt.current ? Date.parse(reviewedAt.current.occurred_at) : businessNow(),
        names: Object.fromEntries((from.lines ?? []).map((l) => [l.product_id ?? '', l.description ?? l.code ?? ''])),
        ...(reviewedAt.current?.online_as_of ? { onlineAsOf: reviewedAt.current.online_as_of } : {}),
        since: Object.fromEntries(lines.flatMap((l) => (l.since ? [[l.product_id, l.since]] : []))),
      };
      if (!resent) keepSave(saveKey, key, { ...savingNow.current, sent: true, phone: true, body, ...(sentAt ? { offline: sentAt } : {}) });
      return entries.save(
        { kind: 'stocktake', body, key, branchId, ...(sentAt ? { madeAt: new Date(sentAt.occurred_at), ...(sentAt.online_as_of ? { onlineAsOf: sentAt.online_as_of } : {}) } : {}), detail: `${lines.length} ${lines.length === 1 ? 'item' : 'items'}`, fix: { to: '/staff/retail/stocktake', draftName: COUNT_FIX_DRAFT, draft: fix } },
        () => retail.createStocktake({ ...body, ...(sentAt ? { offline: sentAt } : {}) } as unknown as Parameters<typeof retail.createStocktake>[0], key),
      ).catch((e: unknown) => {
        if (refusedForCertain(e)) forgetSave(saveKey, key);
        throw e;
      });
    },
    // Issue #1828: numbers that an earlier save without an answer took, and that moved since, are counted again.
    onError: (e, { from }) => {
      if (!(e instanceof RetailError) || e.code !== 'stock_changed_since_count') return;
      const names = Object.fromEntries((from.lines ?? []).map((l) => [l.product_id ?? '', l.description ?? l.code ?? '']));
      const left = recountNamed({ branchId, counts: Object.fromEntries(Object.keys(names).map((id) => [id, ''])), packCounts: {}, listed: [], done: [], names, why: e.message });
      const named = Object.keys(names).filter((id) => !(id in left.counts));
      if (named.length === 0) return;
      const moved = new Set(named.filter(stillSent(from)));
      const drop = <T,>(m: Record<string, T>) => Object.fromEntries(Object.entries(m).filter(([id]) => !moved.has(id)));
      setRecount([...moved].map((id) => names[id] ?? ''));
      setCounts(drop(counts)); setPackCounts(drop(packCounts)); setDone(done.filter((id) => !moved.has(id)));
      setDraft(null);
    },
    onSuccess: (answer, { from, key }) => {
      // Issue #1874: they may save the count now, which they could not when the page opened. Nothing was saved: the count is open on the server,
      // and they review it as anyone who saves does. Its numbers stay on the sheet until it is saved.
      if (!isKept(answer) && answer.status === 'draft') {
        forgetSave(saveKey, key);
        keepSave(saveKey, answer.id ?? '', savingNow.current);
        madeHere.current.add(answer.id ?? '');
        reviewedAt.current = null;
        commit.reset();
        setDraft(answer);
        return;
      }
      const t = wentIn(saveKey, key, onScreen());
      saving.committed(t);
      changes(null);
      setRecount([]);
      // The sheet of someone who sends to the owner stays open during the send: a number typed again since stays (issue #1828).
      const gone = stillSent(from);
      const left = (id: string) => !gone(id) && !keptAtApp(id);
      const only = <T,>(m: Record<string, T>) => Object.fromEntries(Object.entries(m).filter(([id]) => left(id)));
      setCounts(only(counts)); setPackCounts(only(packCounts)); setListed(listed.filter(left)); setDone(done.filter(left));
      setKeptLine(false);
      setConfirming(false);
      // The review's times belong to that count only (review of #1059, round 4).
      reviewedAt.current = null;
      if (isKept(answer)) return setDraft(null);
      setDraft(answer);
      void queryClient.invalidateQueries({ queryKey: ['retail'] });
    },
  });
  const units = new Map((stock.data ?? []).map((r) => [r.product_id ?? '', r.unit]));
  // Re-review of #1071 at 46d12e0: on a long sheet the question about items not counted, and an error from Review, are far from
  // the top; each is brought into view once, when it appears, never on every render.
  const questionAt = useRef<HTMLDivElement>(null);
  const reviewErrorAt = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (confirming) questionAt.current?.scrollIntoView?.({ block: 'nearest' });
  }, [confirming]);
  useEffect(() => {
    if (review.error) reviewErrorAt.current?.scrollIntoView?.({ block: 'nearest' });
  }, [review.error]);
  // JUSTIFICATION-A3: Finish it and Back to the count of issue #728 belong to the sheet that holds the review.
  // Issue #728: Finish it shows the review of a count left unsaved, here or from My stock, ready to save.
  // Issue #730: it is measured against the commits this tab has heard, as a review made here is, so a count saved here earlier
  // never reads as saved in another tab; and a failed save of an earlier review says nothing about it.
  const { reset: resetCommit } = commit;
  const openDraft = useCallback((id: string) => {
    retail.getStocktake(id).then(
      (st) => {
        if (st.status !== 'draft') return show('That count is no longer open. Count again.', 'info');
        saving.catchUp();
        reviewMark.current = saving.heardCommit();
        resetCommit();
        setDraft(st);
      },
      () => show('That count could not be opened. Try again.', 'error'),
    );
  }, [show, saving, resetCommit]);
  const finishing = useRef(false);
  useEffect(() => {
    if (!reopen || finishing.current) return;
    finishing.current = true;
    openDraft(reopen);
  }, [reopen, openDraft]);
  // Issue #728: a review made here and left with Back to the count is thrown away, so it never shows as a count not finished;
  // the next review is a new one. A count opened with Finish it stays as it was, and so does one whose save was sent (review of
  // #729): a discard that overtook it would cancel the save the person asked for. Only a save whose answer was lost may have
  // landed; one the server refused for certain did not, so its review is thrown away too (issue #730).
  const backToCount = () => {
    if (commit.isPending) return;
    keep.reset();
    reviewedAt.current = null;
    const mayHaveLanded = commit.isError && !refusedForCertain(commit.error);
    if (draft?.id && madeHere.current.has(draft.id) && !mayHaveLanded) {
      forgetSave(saveKey, draft.id);
      void retail.discardStocktake(draft.id).then(() => queryClient.invalidateQueries({ queryKey: unfinishedKey(branchId) }), () => undefined);
    }
    setDraft(null);
  };

  // The waiting count that this one was to change is not to be changed any more: what is saved now is a count of its own, which is right for the stock.
  const wentAs = fixKey && !changing && valid.length > 0 ? outbox.settled?.[fixKey] : undefined;
  const countedAnew = wentAs && <p role="status" className="alert alert-info" data-testid="count-anew">{wentAs === 'went' ? 'The first count was already sent.' : 'The first count was changed or left as it was somewhere else.'} This is saved as a new count.</p>;
  if (entries.kept) {
    return <KeptOnPhone item={entries.kept} onNew={entries.another} newLabel="Start another count" />;
  }
  if (draft?.status === 'waiting') {
    const n = draft.lines?.length ?? 0;
    return (
      <>
        <SuccessScreen level={2} title="Sent to the owner"
          detail={`Your count of ${n} ${n === 1 ? 'item' : 'items'} is waiting for the owner. Stock changes when the owner approves it.`}
          actions={[
            { label: 'Start another count', onClick: () => setDraft(null) },
            { label: 'Back to My stock', to: '/staff/retail/stock' },
          ]} />
        {toast}
      </>
    );
  }
  if (draft?.status === 'committed') {
    const n = draft.lines?.length ?? 0;
    const { summary, changes } = changeWords(draft.lines ?? [], units);
    return (
      <>
        <SuccessScreen level={2} title={`Stock updated for ${n} ${n === 1 ? 'item' : 'items'}`}
          detail={<>{summary}{changes.map((c, i) => <Fragment key={i}><br />{c}</Fragment>)}</>}
          actions={[
            { label: 'Start another count', onClick: () => setDraft(null) },
            { label: 'Back to My stock', to: '/staff/retail/stock' },
            ...(chooseBranch && others.length > 0
              ? [{ label: 'Count another branch', onClick: () => (others.length === 1 ? chooseBranch(others[0]?.id ?? '') : setChoosing(true)) }]
              : []),
          ]} />
        {choosing && chooseBranch && (
          <div role="group" aria-label="Count another branch" className="next-steps">
            {others.map((b) => <button key={b.id} type="button" onClick={() => chooseBranch(b.id ?? '')}>{`Count stock at ${branchLabel(b)}`}</button>)}
          </div>
        )}
        {toast}
      </>
    );
  }
  if (draft) {
    return (
      <>
        {countedAnew}
        {draft.id === PHONE_REVIEW && <p className="hint" data-testid="count-phone-review"><Reach>{PHONE_REVIEW_WORDS}</Reach></p>}
        <StocktakeReview key={draft.id} stocktake={draft} busy={commit.isPending || keep.isPending} onCommit={(acknowledged) => {
          if (draft.id === PHONE_REVIEW) return keep.mutate({ acknowledged, from: draft, key: keyOfPhone() });
          if (!markMoved()) return commit.mutate(acknowledged);
          // Another tab committed since this review was made, and this tab has not heard yet: that commit is taken in, so the
          // sheet drops what went in, and the review ends instead.
          saving.catchUp();
          setDraft(null);
          show(CHANGED_ELSEWHERE, 'info');
        }} units={units} packs={packOf} saveLabel={commits || draft.id !== PHONE_REVIEW ? undefined : SEND_TO_OWNER} />
        <Problem error={commit.error ?? keep.error} />
        {draft.status === 'draft' && !commit.isPending && !keep.isPending && <button type="button" onClick={backToCount}>Back to the count</button>}
      </>
    );
  }
  // Review of #686, round 4: the question about an earlier day stands alone, so nothing is typed, unsaved, before it is answered.
  if (asking && kept) {
    return (
      <div className="alert alert-warning" role="group" aria-label="Counts from an earlier day" data-testid="count-earlier">
        {/* date-ok: whenSaved gives the day in words */}
        <p>{`You have counts from ${kept.day}. Use them or start again?`}</p>
        <p className="cluster">
          <button type="button" className="btn-sm" onClick={useThem}>Use them</button>
          <button type="button" className="btn-sm" onClick={startAgain}>Start again</button>
        </p>
      </div>
    );
  }
  const byId = new Map((stock.data ?? []).map((r) => [r.product_id ?? '', r]));
  const rows = listed.flatMap((id) => byId.get(id) ?? []);
  // Owner decision on #535: the whole sheet stays below the search, as "Not counted yet", so a full count walks the shelf list.
  // A line leaves it once its count is entered (on leaving the box, on Enter, or on 0), and "Counted items" holds the done
  // ones. An item found or scanned and not yet counted heads the list, marked, for its count.
  const isCounted = (id: string) => (totals[id] ?? '').trim() !== '';
  // Sets, so a sheet of thousands of lines is not walked line by line for every key in a count box.
  // The rows of a phone have no box, so a count that was kept but not settled (a reload with the cursor in it) is counted there.
  const unsettled = phone ? Object.keys(totals).filter((id) => isCounted(id) && !done.includes(id)) : [];
  const doneSet = new Set([...done, ...unsettled]);
  const listedSet = new Set(listed);
  const notCounted = [...rows.filter((r) => !doneSet.has(r.product_id ?? '')), ...(stock.data ?? []).filter((r) => !doneSet.has(r.product_id ?? '') && !listedSet.has(r.product_id ?? ''))];
  const counted = [...done, ...unsettled].flatMap((id) => byId.get(id) ?? []);
  const uncounted = (stock.data ?? []).filter((r) => !isCounted(r.product_id ?? '')).length;
  const finish = () => {
    if (stillSaving) return;
    setDone((d) => [...d, ...Object.keys(totals).filter((id) => isCounted(id) && !d.includes(id))]);
    if (uncounted > 0 && !confirming) return setConfirming(true);
    setConfirming(false);
    entry.check();
  };
  // Issue #681: each count kept on this device says so under its box, the moment it is stored.
  const savedOn = new Set(saving.savedHere ? valid.map((l) => l.product_id) : []);
  const savedMark = (id: string) => savedOn.has(id) && <p className="hint count-saved" data-testid={`count-saved-${id}`}>Saved</p>;
  // Issue #1476: the item standing alone, the next one not counted yet in the order of the list, and the two ways on.
  const only = single ? byId.get(single.id) : undefined;
  const order = [...rows, ...(stock.data ?? []).filter((r) => !listedSet.has(r.product_id ?? ''))].map((r) => r.product_id ?? '');
  const after = only ? order.slice(order.indexOf(only.product_id ?? '') + 1).filter((id) => !doneSet.has(id) && !isCounted(id)) : [];
  leftFrom.current = only ? [only.product_id ?? '', ...after.slice(0, 1)] : leftFrom.current;
  const unread = only && isCounted(only.product_id ?? '') && parseCount(totals[only.product_id ?? ''] ?? '') === null;
  const saveAndNext = () => {
    if (!only || !single || unread) return;
    settle(only.product_id ?? '');
    if (single.scan) {
      document.getElementById('count-scan')?.focus();
      return setScanned(null);
    }
    // The next box takes the cursor inside this tap, so a phone keeps its keyboard up.
    if (after[0]) return flushSync(() => countAlone(after[0] ?? ''));
    toList();
  };
  /** A scan typed into the count of the item open: its count goes back to what it was, and the item scanned opens. */
  const scannedInto = (code: string) => {
    const was = beforeScan.current;
    if (!was || !single) return;
    const back = <T,>(value: T | undefined) => (m: Record<string, T>) => {
      const n = { ...m };
      if (value === undefined) delete n[was.id];
      else n[was.id] = value;
      return n;
    };
    setCounts(back(was.count));
    setPackCounts(back(was.packs));
    setAlone({ ...single, bar: true });
    setScannedHere({ code, onFound: single.scan ? scanAdd : (p) => {
      if (!byId.has(p.id ?? '')) return notOnSheet(p);
      countAlone(p.id ?? '');
      return undefined;
    } });
  };
  const row = (r: StockRow) => {
    const id = r.product_id ?? '';
    const holds = appHolds?.get(id);
    return (
      <li key={id}>
        <button type="button" id={`count-row-${id}`} className="list-row" onClick={() => flushSync(() => countAlone(id))}>
          <span className="list-row-text">
            <span className="list-row-title">{r.description}</span>
            <span className="list-row-meta">{[r.category, appHolds ? `In the app: ${qtyWords(qtyString(holds ?? 0), r.unit)}` : r.unit].filter(Boolean).join('. ')}</span>
          </span>
          <span className="list-row-chevron" aria-hidden="true">{icons.chevron}</span>
        </button>
      </li>
    );
  };
  const line = (r: StockRow, waiting: boolean) => {
    const id = r.product_id ?? '';
    // The pack the cartons were typed in, while any are typed; else the item's standard pack now.
    const typed = packCounts[id];
    const pack = typed && typed.text.trim() !== '' ? typed.pack : r.standard_pack;
    const enter = (e: KeyboardEvent<HTMLInputElement>) => {
      if (e.key !== 'Enter') return;
      if (single) return saveAndNext();
      settle(id);
      // A keypad counter goes on down the list: the line moves up to Counted items, the cursor to the next line.
      const next = waiting ? notCounted[notCounted.findIndex((x) => x.product_id === id) + 1]?.product_id : undefined;
      if (next) setFocusOn((f) => ({ id: next, pick: (f?.pick ?? 0) + 1 }));
    };
    // Issue #1069: the button says what it means, so a bare 0 is never read as the stock.
    const zero = waiting && (
      <button type="button" className="btn-sm" aria-label={`Finished (0): ${r.description ?? ''}`} onClick={() => { setCounts((c) => ({ ...c, [id]: '0' })); setPackCounts((c) => { const n = { ...c }; delete n[id]; return n; }); setDone((d) => (d.includes(id) ? d : [...d, id])); }}>
        Finished (0)
      </button>
    );
    // JUSTIFICATION-A3: issue #1069 asks for the app's number and a differing count's two answers on every count line.
    // Issue #1069 (ADR-157): what the app holds, and a differing count's two answers, for a holder of see_expected only.
    const app = appHolds && (() => {
      const holds = appHolds.get(id) ?? 0;
      const typed = (totals[id] ?? '').trim() === '' ? null : parseCount(totals[id] ?? '');
      const unit = r.unit ? ` ${holds === 1000 ? r.unit : plural(r.unit)}` : '';
      return (
        <div className="count-app" data-testid={`count-app-${id}`}>
          <p className="hint">{`In the app: ${showQty(qtyString(holds))}${unit}`}</p>
          {typed !== null && typed === holds && <p className="hint">{appWords(typed, holds)}</p>}
          {typed !== null && typed !== holds && (
            <>
              {/* Review of #1071: the difference and its two answers share one row, which wraps on a narrow phone. */}
              <div className="count-app-row">
                <p><strong>{appWords(typed, holds)}</strong></p>
                <Segmented label={`Your count of ${r.description ?? 'this item'}`} options={APP_CHOICES} value={keptAtApp(id) ? 'keep' : 'use'}
                  onChange={(v) => setKeptAt((k) => { const n = { ...k }; if (v === 'keep') n[id] = totals[id] ?? ''; else delete n[id]; return n; })} />
              </div>
              {keptAtApp(id) && <p className="hint">{`Left out of the count. The app keeps ${showQty(qtyString(holds))}.`}</p>}
            </>
          )}
        </div>
      );
    })();
    if (pack?.unit && r.unit) {
      // Issue #650: an item with a standard pack is counted in cartons and pieces, or pieces alone, and shows its total in pieces.
      return (
        <div key={id} className={id === scanned ? 'rt-card line-card scan-hit' : 'rt-card line-card'} data-testid={id === scanned ? 'scan-hit' : undefined}
          ref={id === scanned ? (el) => el?.scrollIntoView?.({ block: 'nearest' }) : undefined}>
          {flashOf(id)}
          <strong id={`count-${id}-name`}>{r.description}</strong>
          <CategoryLabel category={r.category} />
          <PacksAndPiecesFields id={`count-${id}`} nameId={`count-${id}-name`} unit={r.unit} pack={{ unit: pack.unit, factor: pack.factor, levels: pack.levels }} totalWord="Counted"
            packs={typed?.text ?? ''} pieces={counts[id] ?? ''} onBlur={() => settle(id)} onPiecesKeyDown={enter} after={zero}
            onPacks={(v) => setPackCounts((c) => ({ ...c, [id]: { text: v, pack: c[id] && c[id].text.trim() !== '' ? c[id].pack : { unit: pack.unit, factor: pack.factor, levels: pack.levels } } }))}
            onPieces={(v) => setCounts((c) => ({ ...c, [id]: v }))} />
          {typed && typed.text.trim() !== '' && !samePack(typed.pack, r.standard_pack) && (
            <p className="hint">{`Your count uses ${unitWords(pack.unit).toLowerCase()} of ${showQty(pack.factor ?? '')}, as when you started. This item's pack has changed since.`}</p>
          )}
          {app}
          {entry.notes(id)}
          {savedMark(id)}
        </div>
      );
    }
    return (
      <div key={id} className={id === scanned ? 'rt-card line-card scan-hit' : 'rt-card line-card'} data-testid={id === scanned ? 'scan-hit' : undefined}
        ref={id === scanned ? (el) => el?.scrollIntoView?.({ block: 'nearest' }) : undefined}>
        {flashOf(id)}
        <label htmlFor={`count-${id}`}>{r.description} ({r.unit})</label>
        <CategoryLabel category={r.category} />
        <div className="count-entry">
          <CountInput id={`count-${id}`} inputMode="decimal" value={groupedCount(counts[id] ?? '')} placeholder="Counted"
            aria-invalid={(counts[id] ?? '').trim() !== '' && parseCount(counts[id] ?? '') === null}
            onChange={countChangeHandler(counts[id] ?? '', (v) => setCounts((c) => ({ ...c, [id]: v })))}
            onBlur={() => settle(id)}
            onKeyDown={enter} />
          {zero}
        </div>
        {app}
        {entry.notes(id)}
        {savedMark(id)}
      </div>
    );
  };
  // The search, the new item and the Scan box stay as they are under an item standing alone: only out of sight.
  const seen = (shown: boolean) => ({ style: { display: shown ? 'contents' : 'none' } });
  /** What the waiting count that is being changed holds. */
  const waited = (changing?.entry?.fix?.draft as CountFix | undefined)?.counts ?? {};
  /** The waiting count is left as it was, so what it brought to the sheet goes. */
  const leftAsItWas = () => {
    const only = <T,>(m: Record<string, T>) => Object.fromEntries(Object.entries(m).filter(([id]) => !(id in waited)));
    setCounts(only(counts)); setPackCounts(only(packCounts)); setListed(listed.filter((id) => !(id in waited))); setDone(done.filter((id) => !(id in waited)));
    changes(null);
  };
  return (
    <>
      {!only && <>
      {fixKey && <LookFirst formKey={fixKey} shown={lookFirst} />}
      {fixKey && <BeingChanged formKey={fixKey} onLeft={leftAsItWas} />}
      {countedAnew}
      <WaitingCounts folded={phone} />
      <OwnCounts branchId={branchId} folded={phone} />
      <UnfinishedCounts branchId={branchId} onFinish={openDraft} folded={phone} />
      {!phone && <Note>{HOW_TO_COUNT}</Note>}
      {/* Issue #681: the person counting always sees that their work is kept, and where. */}
      <p className="hint count-saved-all" role="status" data-testid="count-saved-all">{savedWords}</p>
      {saving.other && <p className="hint" data-testid="count-other-tab">{otherTabWords(saving.other)}</p>}
      {changing && fixed && Object.keys(waited).some((id) => !(id in fixed.counts)) && <p role="status" className="alert alert-warning" data-testid="count-fix-moved">What this phone sold or moved since this count is back on the list empty. Count it again, then save the count.</p>}
      {refused && fixed && (
        <div role="status" className="alert alert-warning" data-testid="count-fix">
          <p>These are the counts that were not saved. The items named below are back on the list empty: count them again, then review the difference and save the count. A count you leave as it is is checked against what was sold or moved since it was first counted.</p>
          {fixed.why && <p>{fixed.why}</p>}
        </div>
      )}
      {recount.length > 0 && (
        <div role="alert" className="alert alert-warning" data-testid="count-recount">
          <p>{`Stock of ${recountNames(recount)} changed or was counted again since this count, so the count was not saved. ${recount.length === 1 ? 'It is' : 'They are'} back on the list empty: count ${recount.length === 1 ? 'it' : 'them'} again, then review the count.`}</p>
        </div>
      )}
      {goneElsewhere && valid.length === 0 && <p className="hint" data-testid="count-gone">Those counts were saved or cleared in another tab, so this count starts empty.</p>}
      {keptLine && kept && valid.length > 0 && (
        <div className="alert alert-info" data-testid="count-kept">
          {/* date-ok: whenSaved gives the day in words */}
          <p>{kept.earlier ? `Counted on ${kept.day} at ${kept.time}` : `Counted today at ${kept.time}`}</p>
          {clearing ? (
            <p className="cluster">
              <span>{`Clear all ${valid.length} ${valid.length === 1 ? 'count' : 'counts'}? Your stock does not change.`}</span>
              <button type="button" className="btn-sm" onClick={startAgain}>Clear the counts</button>
              <button type="button" className="btn-sm" onClick={() => setClearing(false)}>Keep them</button>
            </p>
          ) : (
            <button type="button" className="btn-sm" onClick={() => setClearing(true)}>Start again</button>
          )}
        </div>
      )}
      </>}
      <div {...seen(!only)}>
      <div data-tour="count-search">
        <ItemCombobox
          id="count-search"
          onOpen={() => setSearched(true)}
          fullScreen
          beside={scanBeside('count-scan')}
          local={phone}
          label="Find an item by name, code or category"
          search={search}
          results={found}
          optionKey={(r) => r.product_id ?? ''}
          onPick={(r) => { if (phone) return countAlone(r.product_id ?? ''); list(r.product_id ?? ''); added(r.product_id ?? '', r.description, current.current[r.product_id ?? '']); setScanned(r.product_id ?? ''); setFocusOn((f) => ({ id: r.product_id ?? '', pick: (f?.pick ?? 0) + 1 })); }}
          // Issue #1508: the row of Sell's search, its price and stock. What the app holds shows only to whoever sees it on the count
          // itself (ADR-157), as its own number; anyone else counts blind and is told the price alone, never that an item is out.
          renderOption={(r, compact) => {
            const known = appHolds !== null;
            const p: Product = { ...r, id: r.product_id, qty: known ? qtyString(appHolds.get(r.product_id ?? '') ?? 0) : undefined, low_stock_level: known ? lowAt.get(r.product_id ?? '') : undefined };
            const facts = { product: p, term: search.term, showPrice: true, showStock: known, warnStock: known };
            return compact ? <PickerRow {...facts} showCategory /> : <PickerOption {...facts} verb={listed.includes(r.product_id ?? '') ? 'On the count' : 'Count'} />;
          }}
        />
      </div>
      <ScreenToast.Provider value={show}>
        <NewItemHere id="count-new" counting keepsOffline askCost={profit} qtyLabel="How many you counted" onAdded={addNew}
          at={{ value: branchId, lead: 'Counted at', places: (me.branches ?? []).filter((b) => b.stocks_goods !== false && countsAt(b.id)) }} />
      </ScreenToast.Provider>
      </div>
      <div {...seen(!only || single?.scan === true || single?.bar === true)}>
        <ScanBar id="count-scan" inSearch={!only} branchId={branchId} onFound={scanAdd} autoFocus toasts elsewhere={scannedHere} />
      </div>
      {only && (
        <section className="count-alone" aria-label={`Count ${only.description ?? 'this item'}`} data-testid="count-alone"
          onKeyDownCapture={(e) => {
            if (!(e.target instanceof HTMLInputElement)) return;
            const code = heard(e);
            if (code === null) return;
            e.preventDefault();
            e.stopPropagation();
            scannedInto(code);
          }}>
          {line(only, true)}
          {unread && <p role="alert" className="rt-flag">Type the count as a number.</p>}
          <button type="button" className="rt-primary" onClick={saveAndNext}>{single?.scan ? 'Save and scan the next' : after.length > 0 ? 'Save and next' : 'Save'}</button>
          <button type="button" onClick={toList}>Back to the list</button>
        </section>
      )}
      {stock.isPending && <SkeletonList label="Loading stock" />}
      <Problem error={stock.error} />
      {stock.data && !only && (
        <div data-testid="count-lists">
          {/* Review of #1071: the review is reachable from the top of a long sheet too, beside the counted items. */}
          <div className="count-head">
            <h2>Counted items ({counted.length})</h2>
            {entered.length > 0 && !bad && !stillSaving && <button type="button" className="btn-link" onClick={finish} data-testid="count-review-top">Review</button>}
          </div>
          {counted.length === 0 && <p className="empty-state">No items yet. Find an item above, scan it, or count it in the list below.</p>}
          {counted.map((r) => line(r, false))}
          {/* Issue #1048: count the next item from here; the pick puts the cursor in its count itself, as from the search. */}
          <AddItemBelow picker="count-search" lines={counted.map((r) => r.product_id ?? '')} />
          <h2>Not counted yet ({notCounted.length})</h2>
          {notCounted.length === 0 ? <p className="empty-state">Every item on the sheet is counted.</p> : phone ? <p className="hint">Tap an item to count it, and leave an item empty if you did not count it.</p> : <p className="hint">Type how many are on the shelf, or tap Finished (0) for an item that is gone.</p>}
          {phone ? notCounted.length > 0 && <ul className="row-list">{notCounted.map(row)}</ul> : notCounted.map((r) => line(r, true))}
        </div>
      )}
      {/* On a phone the help comes after the list (issue #1407); How do I? in the account menu says it too. */}
      {phone && !only && <Hint full>{HOW_TO_COUNT}</Hint>}
      {!only && <>
      {/* Review of #1071, owner of 12 Dec: on a phone the one primary action sticks to the bottom of the screen, outside the
          lists, so it is in reach on a sheet of a thousand items. */}
      {/* Re-review of #1071: the longer question and any error sit just above the bar, scrolled into view once when they come. */}
      <div ref={reviewErrorAt} data-testid="count-review-error"><Problem error={review.error ?? (recount.length === 0 ? keep.error : null)} /></div>
      {confirming && uncounted > 0 && (
        <div role="alert" className="alert alert-warning" data-testid="count-not-done" ref={questionAt}>
          <p>{`${uncounted} ${uncounted === 1 ? 'item' : 'items'} not counted. ${commits ? REVIEW_COUNT : SEND_TO_OWNER} anyway?`}</p>
          <p className="cluster">
            <button type="button" className="btn-sm" onClick={() => setConfirming(false)}>Keep counting</button>
            <BusyButton type="button" className="btn-sm" busy={review.isPending || keep.isPending} disabled={entered.length === 0 || bad} onClick={finish}>{`${commits ? REVIEW_COUNT : SEND_TO_OWNER} anyway`}</BusyButton>
          </p>
        </div>
      )}
      {/* The bar holds the button and at most one short line. */}
      <ActionBar testId="count-action" step={confirming ? 'anyway' : 'review'}>
        {bad && <p role="alert" className="rt-flag">Some counts are not valid quantities.</p>}
        {!bad && stillSaving && <p role="status" className="hint">{STILL_SAVING}</p>}
        <BusyButton type="button" className="rt-primary" busy={review.isPending || keep.isPending} notReady={entered.length === 0 || bad || stillSaving} onClick={finish} data-tour="count-review">
          {`${commits ? REVIEW_COUNT : SEND_TO_OWNER} (${entered.length} counted)`}
        </BusyButton>
      </ActionBar>
      </>}
      {from === 'items' && !only && <NextSteps at="countFromAdd" steps={[{ label: 'Back to Items', screen: 'products', to: '/staff/retail/catalogue/products' }]} />}
      {toast}

    </>
  );
}

/**
 * Issue #1055 (ADR-152): what Count stock does with no network, said at the top before anything is counted. The counts are
 * kept on this phone as they are typed (issue #681); the difference is reviewed and the count saved once the phone is back.
 */
/** Review of #1059, round 4: a phone never online with this app cannot say when it last was, so a count is not judged. */
export const NEVER_ONLINE = 'This phone has not been online with this app yet, so the count cannot be reviewed here. Connect once, then review the difference.';
/** Issue #1874: said to a phone that has been online, about a count that got no answer and was sent before the phone knew when it was last online. */
export const NO_TIME = 'Your last count got no answer, and this phone does not know when it was last online before it, so it cannot be sent again. Tap Start again, then count again.';

export const COUNT_OFFLINE_BEFORE =
  'You are offline. Your counts are kept on this phone as you type them. Review the difference and save the count here: it is kept on this phone and saved when the phone is back online.';

export function StocktakePage() {
  const { branchId } = useStockingBranch();
  const online = useOnline();
  const { item, from, finish } = (useRouter({ warn: false })?.state.location.search ?? {}) as { item?: string; from?: string; finish?: string };
  // The item and where it came from belong to the branch the count first opened at: Count another branch starts a plain count.
  const [opened, setOpened] = useState<string | null>(branchId);
  if (opened === null && branchId !== null) setOpened(branchId);
  // Fix put a count back (issue #1815): the sheet takes one in only as it opens, so it opens again, also when the page was open already. The counts typed
  // here are on the phone as they are typed and come back with it, and what the address asked for was for the first sheet.
  const [round, setRound] = useState(0);
  // In two steps: a save that ended just now has first to take what went in off the sheet that is there, and so off this device, where the next one reads it.
  const [asked, setAsked] = useState(0);
  useWhenRestored(COUNT_FIX_DRAFT, () => setAsked((n) => n + 1));
  useEffect(() => setRound(asked), [asked]);
  const fresh = round === 0 && branchId !== null && branchId === (opened ?? branchId);
  return (
    <Gate screen="stocktake" title={WORDS.countStock}>
      {!online && <p role="status" className="alert alert-warning" data-testid="count-offline-before"><Reach>{COUNT_OFFLINE_BEFORE}</Reach></p>}
      {branchId === null ? (
        <BranchRequired permissions={needsOf('stocktake')} stocking />
      ) : (
        <>
          {/* Keyed by branch, so a branch switch starts afresh from that branch's own saved count (review of #681). */}
          <CountSheet key={`${branchId}-${round}`} branchId={branchId} item={fresh && typeof item === 'string' ? item : undefined} from={fresh && typeof from === 'string' ? from : undefined}
            reopen={fresh && typeof finish === 'string' ? finish : undefined} />
        </>
      )}
    </Gate>
  );
}

export const Route = createLazyRoute('/staff/retail/stocktake')({ component: StocktakePage });
