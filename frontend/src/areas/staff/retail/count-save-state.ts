import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { showDayMonth } from '../../../api/business-day';
import type { StockRow, Stocktake, StocktakeLine } from '../../../api/retail';
import { plural } from '../../../app/glossary';
import { milliOf, qtyString, showQty } from './maths';
import type { PackSize } from './units-state';

// Count stock keeps every count on this device as it is typed (issue #681), per business (the host), branch and person, so
// a reload, a lost connection or a deploy never loses a number. Nothing goes to the server until Review the difference, as
// before. The rules live here, out of the page, so they can be tested.

/** What the count page keeps of a count in progress. */
export interface SavedCount {
  counts: Record<string, string>;
  packCounts: Record<string, { text: string; pack: PackSize }>;
  listed: string[];
  done: string[];
  /** When each item's count last changed, so two tabs merge item by item, the newest count of each item winning. */
  at: Record<string, number>;
  /** When a tab of this count last committed it, so another tab can say its counts went in. */
  committed?: number;
}

/** The event the sheet of a count hears, under its save key, when numbers of it went in by a save that is not its own (issue #1828). */
export const COUNT_WENT_IN = 'count-went-in';

export type CountState = Omit<SavedCount, 'at' | 'committed'>;

export const countKey = (host: string, branchId: string, userId: string) => `bms.count.${host}.${branchId}.${userId}`;

const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
const isMap = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const textMap = (v: unknown): v is Record<string, string> => isMap(v) && Object.values(v).every((x) => typeof x === 'string');
const numberMap = (v: unknown): v is Record<string, number> => isMap(v) && Object.values(v).every((x) => typeof x === 'number');

/** A stored count, or null when the text is not one. */
export function parseSaved(raw: string | null): SavedCount | null {
  if (raw === null) return null;
  try {
    const v = JSON.parse(raw) as Partial<SavedCount>;
    if (!textMap(v.counts) || !strings(v.listed) || !strings(v.done)) return null;
    return {
      counts: v.counts,
      packCounts: isMap(v.packCounts) ? (v.packCounts as SavedCount['packCounts']) : {},
      listed: v.listed,
      done: v.done,
      at: numberMap(v.at) ? v.at : {},
      ...(typeof v.committed === 'number' ? { committed: v.committed } : {}),
    };
  } catch {
    return null;
  }
}

/** The saved count, or null when there is none, storage is blocked or what is stored is not a count. */
export function readCount(key: string): SavedCount | null {
  try {
    return parseSaved(localStorage.getItem(key));
  } catch {
    return null;
  }
}

/** Saves the count on this device; false when storage is blocked or full, so the page never says Saved for it. */
export function writeCount(key: string, saved: SavedCount): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(saved));
    return true;
  } catch {
    return false;
  }
}

export function clearCount(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // Blocked storage held nothing.
  }
}

const idsOf = (...states: CountState[]) => [...new Set(states.flatMap((s) => [...Object.keys(s.counts), ...Object.keys(s.packCounts)]))];
const itemOf = (s: CountState, id: string) => JSON.stringify([s.counts[id] ?? '', s.packCounts[id] ?? null]);
const filled = (s: CountState, id: string) => (s.counts[id] ?? '').trim() !== '' || (s.packCounts[id]?.text ?? '').trim() !== '';
// The same count whatever the order of its items or keys: two tabs that merge in different orders agree, so neither writes
// back to the other for ever (review of #686).
const sorted = <T>(o: Record<string, T>) => Object.keys(o).sort().map((k) => [k, o[k]]);
/** The same counts, found and counted items, whatever their order. */
export const sameCount = (a: CountState, b: CountState) =>
  JSON.stringify([sorted(a.counts), sorted(a.packCounts), [...a.listed].sort(), [...a.done].sort()]) ===
  JSON.stringify([sorted(b.counts), sorted(b.packCounts), [...b.listed].sort(), [...b.done].sort()]);
export const sameStored = (a: SavedCount, b: SavedCount) =>
  JSON.stringify([sorted(a.counts), sorted(a.packCounts), [...a.listed].sort(), [...a.done].sort(), sorted(a.at), a.committed ?? 0]) ===
  JSON.stringify([sorted(b.counts), sorted(b.packCounts), [...b.listed].sort(), [...b.done].sort(), sorted(b.at), b.committed ?? 0]);

/**
 * Two tabs counting the same branch (review of #681): each item takes the newer of the two counts, never the whole sheet of one
 * tab. The items found keep this tab's order with the other tab's added after; an item emptied in the newer count leaves the
 * counted ones. Two counts of the same moment go to the greater value, so both tabs merge alike and settle after one write
 * each; the times of items no longer counted (committed or emptied) are kept, so a tab that missed the change cannot bring
 * them back.
 */
export function mergeCounts(mine: SavedCount, theirs: SavedCount): SavedCount {
  const out: SavedCount = { counts: {}, packCounts: {}, listed: [], done: [], at: {} };
  // The newer count of the item; on the same millisecond both tabs pick the same one, by its words.
  const newer = (id: string) => {
    const t = theirs.at[id] ?? 0;
    const m = mine.at[id] ?? 0;
    return t > m || (t === m && itemOf(theirs, id) > itemOf(mine, id)) ? theirs : mine;
  };
  // The times of items no longer counted are kept too, so a tab that missed a commit cannot bring them back.
  for (const id of new Set([...idsOf(mine, theirs), ...Object.keys(mine.at), ...Object.keys(theirs.at)])) {
    const pick = newer(id);
    if (pick.counts[id] !== undefined) out.counts[id] = pick.counts[id];
    const pack = pick.packCounts[id];
    if (pack) out.packCounts[id] = pack;
    const at = pick.at[id];
    if (at !== undefined) out.at[id] = at;
  }
  // An item whose newer side no longer lists it (committed or emptied there) leaves the list of found items too.
  const stays = (id: string) => (mine.at[id] === undefined && theirs.at[id] === undefined) || newer(id).listed.includes(id) || filled(out, id);
  out.listed = [...mine.listed, ...theirs.listed.filter((id) => !mine.listed.includes(id))].filter(stays);
  out.done = [...mine.done, ...theirs.done.filter((id) => !mine.done.includes(id))].filter((id) => filled(out, id));
  const committed = Math.max(mine.committed ?? 0, theirs.committed ?? 0);
  if (committed > 0) out.committed = committed;
  return out;
}

/** When the kept count was last saved, or null when nothing is counted: what a count restored on opening dates from. */
export function savedAt(saved: SavedCount | null): number | null {
  if (!saved) return null;
  const times = idsOf(saved).filter((id) => filled(saved, id)).map((id) => saved.at[id] ?? 0).filter((t) => t > 0);
  return times.length === 0 ? null : Math.max(...times);
}

const dayOf = (t: number, zone: string) => new Date(t).toLocaleDateString('en-CA', { timeZone: zone });

/**
 * When a kept count was saved, in the business's time zone (owner, round 3 of #686): "today" for the same business day,
 * "Monday" within the last week, else "26 Oct"; the time as "14:05"; and whether it is from an earlier business day than
 * `now`, which the page asks about.
 */
export function whenSaved(t: number, zone: string, now: number = Date.now()): { day: string; time: string; earlier: boolean } {
  const recent = now - t < 6 * 24 * 60 * 60 * 1000;
  const day = recent ? new Intl.DateTimeFormat('en-GB', { timeZone: zone, weekday: 'long' }).format(t) : showDayMonth(dayOf(t, zone));
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hour12: false }).format(t);
  const earlier = dayOf(t, zone) < dayOf(now, zone);
  return { day: earlier ? day : 'today', time, earlier };
}

/** The line at the top of the count (owner, round 2 of #681): plain words for where the counts are kept. Empty before a count. */
export function saveWords(items: number, onDevice: boolean): string {
  if (items === 0) return '';
  return onDevice ? `Saved on this phone, ${items} ${items === 1 ? 'item' : 'items'}` : 'Not saved on this phone. Keep this page open.';
}

/**
 * What another tab of the same count did: it is open there too, it committed every count, it committed `n` of this tab's counts
 * and left the others, or it cleared the count with Start again. `saved`: no other tab, but a save of this one whose sheet was left (issue #1828).
 */
export type OtherTab = { kind: 'open' | 'committed' | 'cleared' | 'saved' } | { kind: 'partly'; n: number } | null;

/** The words for what another tab did. */
export function otherTabWords(other: Exclude<OtherTab, null>): string {
  if (other.kind === 'partly' && other.n === 0) return 'A count was saved from another tab; your newer counts on this page are kept';
  if (other.kind === 'partly') return `${other.n} ${other.n === 1 ? 'count was' : 'counts were'} saved from another tab; your other counts are still here`;
  if (other.kind === 'saved') return 'The count you saved has left this page';
  if (other.kind === 'open') return 'This count is also open in another tab';
  return other.kind === 'committed' ? 'Counted and saved in another tab' : 'This count was cleared in another tab';
}

/** How long "This count is also open in another tab" stays after the last change heard from it. */
export const OTHER_TAB_MS = 60_000;

/**
 * Keeps the count on this device on every change, written before the screen is drawn so Saved never shows for a count not
 * stored (issue #681), and stamps each item when its count changes. A change from another tab of the same count arrives as a
 * storage event and is merged item by item into this one (`apply`), the newer count of each item winning.
 *
 * A commit never clears counts it did not send (review of #686): `committed` marks the time, the page then drops only the
 * items whose count went in, and that drop is stamped like any change, so another tab drops exactly those items, keeps any
 * newer count of its own, and hears from the mark whether all or some of its counts went in. The stored count removed
 * outright (Start again in another tab, or storage cleared) empties this tab too.
 *
 * `hold` keeps the stored count as it is, unwritten and unmerged, while the page asks whether to use a count from an
 * earlier day.
 */
export function useCountSave({ saveKey, restored, saved, apply, hold }: {
  saveKey: string;
  restored: SavedCount | null;
  saved: CountState;
  apply: (next: CountState | null) => void;
  hold: boolean;
}) {
  const at = useRef<Record<string, number>>(restored?.at ?? {});
  const commitAt = useRef<number | undefined>(restored?.committed);
  // A restored count taken in later is not stamped as typed now.
  const before = useRef<CountState>(restored ?? saved);
  const latest = useRef(saved);
  latest.current = saved;
  const holding = useRef(hold);
  holding.current = hold;
  const quiet = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [onDevice, setOnDevice] = useState(true);
  const [stored, setStored] = useState<string | null>(null);
  const [other, setOther] = useState<OtherTab>(null);
  const here = JSON.stringify([saved.counts, saved.packCounts]);
  const { counts, packCounts, listed, done } = saved;
  useLayoutEffect(() => {
    if (hold) return;
    const now = Date.now();
    let typed = false;
    for (const id of idsOf(before.current, saved)) {
      if (itemOf(before.current, id) !== itemOf(saved, id)) {
        at.current = { ...at.current, [id]: now };
        typed = true;
      }
    }
    before.current = saved;
    if (typed) setOther((o) => (o && o.kind !== 'open' ? null : o));
    // Nothing found or counted, and nothing kept before: there is nothing to write.
    if (listed.length === 0 && idsOf(saved).every((id) => !filled(saved, id)) && readCount(saveKey) === null) {
      setOnDevice(true);
      return setStored(here);
    }
    // A commit in another tab this tab never heard of is taken in, never written over (review of #686, round 7): writing this
    // sheet as it is would put back counts that already went in and wipe the commit mark.
    const kept = readCount(saveKey);
    if (kept && (kept.committed ?? 0) > (commitAt.current ?? 0)) return takeIn.current(kept);
    const ok = writeCount(saveKey, { counts, packCounts, listed, done, at: at.current, ...(commitAt.current ? { committed: commitAt.current } : {}) });
    setOnDevice(ok);
    setStored(ok ? here : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [counts, packCounts, listed, done, saveKey, here, hold]);
  useEffect(() => () => {
    if (quiet.current !== null) clearTimeout(quiet.current);
  }, []);
  // Takes in another tab's stored count, item by item: from its storage event, or read by this tab itself when it may have
  // missed one (a phone tab woken late; review of #686).
  const takeIn = useRef<(theirs: SavedCount, own?: boolean) => void>(() => undefined);
  takeIn.current = (theirs: SavedCount, own = false) => {
      const merged = mergeCounts({ ...latest.current, at: at.current, ...(commitAt.current ? { committed: commitAt.current } : {}) }, theirs);
      const fresh = (theirs.committed ?? 0) > (commitAt.current ?? 0);
      at.current = merged.at;
      commitAt.current = merged.committed;
      const { at: _at, committed: _committed, ...next } = merged;
      if (fresh && own) setOther({ kind: 'saved' });
      else if (fresh) {
        // How many of this tab's counts went in there; the rest stay.
        const gone = idsOf(latest.current).filter((id) => filled(latest.current, id) && !filled(next, id)).length;
        // With none of this tab's counts gone (each changed here since), n is 0 and the words say so plainly.
        setOther(idsOf(next).some((id) => filled(next, id)) ? { kind: 'partly', n: gone } : { kind: 'committed' });
      } else {
        // Open there too, said until that tab has been quiet for a minute.
        setOther({ kind: 'open' });
        if (quiet.current !== null) clearTimeout(quiet.current);
        quiet.current = setTimeout(() => setOther((o) => (o?.kind === 'open' ? null : o)), OTHER_TAB_MS);
      }
      // What this tab holds that the other did not store goes back to storage, so a reload there or here keeps it (review of #686).
      // Saved is said only for what is stored (issue #681): the merged count, or the other tab's when they already agree.
      const ok = sameStored(merged, theirs) || writeCount(saveKey, merged);
      setOnDevice(ok);
      setStored(ok ? JSON.stringify([next.counts, next.packCounts]) : null);
      if (sameCount(next, latest.current)) return;
      // Taken as it is, so it is not stamped as typed here.
      before.current = next;
      apply(next);
  };
  useEffect(() => {
    const seen = (e: StorageEvent) => {
      if (e.key !== saveKey || holding.current) return;
      if (e.newValue === null) {
        at.current = {};
        before.current = { counts: {}, packCounts: {}, listed: [], done: [] };
        setOther({ kind: 'cleared' });
        return apply(null);
      }
      const theirs = parseSaved(e.newValue);
      if (theirs) takeIn.current(theirs);
    };
    // Issue #1828: a save whose sheet was left went in, or was found to have gone in.
    const ended = (e: Event) => {
      const now = (e as CustomEvent<string>).detail === saveKey && !holding.current ? readCount(saveKey) : null;
      if (now) takeIn.current(now, true);
    };
    window.addEventListener('storage', seen);
    window.addEventListener(COUNT_WENT_IN, ended);
    return () => {
      window.removeEventListener('storage', seen);
      window.removeEventListener(COUNT_WENT_IN, ended);
    };
  }, [saveKey, apply]);
  return {
    onDevice,
    /** Every count on the page is the one stored on this device. */
    savedHere: stored === here,
    other,
    /** This tab committed, at `t` when the count kept here says so already: the page then drops the items that went in, and another tab hears which. */
    committed: (t: number | null = null) => {
      commitAt.current = t ?? Date.now();
    },
    /** The last commit of this count that this tab has taken in; a review is measured against it, never against storage. */
    heardCommit: () => commitAt.current ?? 0,
    /**
     * Before a review or a commit: when storage holds a commit this tab has not taken in (its storage event was missed), takes
     * it in now, so the sheet drops what went in there, and says true. The page then does not review or commit this time.
     */
    catchUp: () => {
      if (holding.current) return false;
      const now = readCount(saveKey);
      if (!now || (now.committed ?? 0) <= (commitAt.current ?? 0)) return false;
      takeIn.current(now);
      return true;
    },
    /**
     * Use them, after the question about an earlier day: the count as stored now, which another tab may have changed since
     * this page opened, taken in with its own times so nothing is stamped as typed here.
     */
    takeStored: () => {
      const now = readCount(saveKey);
      if (!now) return null;
      at.current = now.at;
      commitAt.current = now.committed;
      const { at: _at, committed: _committed, ...next } = now;
      before.current = next;
      apply(next);
      return now;
    },
  };
}

/** The changed lines named on the success screen; the rest are counted in one line. */
export const CHANGES_SHOWN = 5;

/** What a committed count changed, in plain words: "3 went up, 1 went down, 4 matched" and each changed line, the first few named. */
export function changeWords(lines: readonly StocktakeLine[], units?: ReadonlyMap<string, string | undefined>): { summary: string; changes: string[] } {
  const diff = (l: StocktakeLine) => milliOf(l.committed_variance_qty ?? l.variance_qty ?? '0');
  const up = lines.filter((l) => diff(l) > 0);
  const down = lines.filter((l) => diff(l) < 0);
  const same = lines.length - up.length - down.length;
  const parts = [up.length > 0 && `${up.length} went up`, down.length > 0 && `${down.length} went down`, same > 0 && `${same} matched`].filter(Boolean);
  const changed = [...up, ...down];
  const more = changed.length - CHANGES_SHOWN;
  const changes = changed.slice(0, CHANGES_SHOWN).map((l) => {
    const d = diff(l);
    const unit = units?.get(l.product_id ?? '');
    const qty = showQty(qtyString(Math.abs(d)));
    const word = unit ? ` ${Math.abs(d) === 1000 ? unit : plural(unit)}` : '';
    return `${l.description ?? 'An item'}: ${qty}${word} ${d > 0 ? 'more' : 'less'}`;
  });
  if (more > 0) changes.push(`and ${more} more ${more === 1 ? 'item' : 'items'} changed`);
  return { summary: `${parts.join(', ')}.`, changes };
}

/**
 * Issue #1055 (ADR-154): Count stock with no network. Review the difference is worked out on the phone, against the stock its
 * read copy holds, under this id; Save the count keeps the whole count in the outbox, and the server commits it once online.
 */
export const PHONE_REVIEW = 'on-this-phone';

/** The draft name Fix of a refused count puts its counts back under, for Count stock to take in. */
export const COUNT_FIX_DRAFT = 'count-fix';

/** The key that Fix gave a waiting count (issue #1741): the count kept on this device under `countKey` changes it, also after a reload. */
export function countChanges(key: string): string | null {
  try {
    return localStorage.getItem(`${key}.fix`);
  } catch {
    return null;
  }
}
export function setCountChanges(key: string, fixKey: string | null): void {
  try {
    if (fixKey === null) localStorage.removeItem(`${key}.fix`);
    else localStorage.setItem(`${key}.fix`, fixKey);
  } catch {
    // Blocked storage: the entry still waits in the list, where it is fixed again or sent as it was.
  }
}

/** What Fix of a refused count brings back: the branch, the counts as they were saved, and why it was refused. */
export interface CountFix extends CountState {
  branchId: string;
  why?: string;
  /** When the refused count was made (epoch ms): its counts are that old, so a recount on the device since wins (review of #1059). */
  madeAt?: number;
  /** Each counted item's name, so the items the refusal names come back to be counted again, not pre-filled (review of #1059). */
  names?: Record<string, string>;
  /** When the phone was last online as of the refused count (the server's time). */
  onlineAsOf?: string;
  /**
   * Review of #1059, round 5: when each line was counted, when that was before this count: a line carried over by an earlier
   * Fix keeps its first count's times.
   */
  since?: Record<string, CountWindow>;
}

/** When a line was counted, as the count route takes it: the phone's time, and the server's time of the last contact. */
export interface CountWindow {
  occurred_at: string;
  online_as_of: string;
}

/**
 * Review of #1059, round 5: the times each line Fix brings back was counted in, so the server judges every movement since
 * then (the counter's own online sale, or one from another device, included) and a carried-over count never undoes it.
 */
export function carriedWindows(fixed: CountFix): Record<string, CountWindow> {
  const own = fixed.madeAt !== undefined && fixed.onlineAsOf ? { occurred_at: new Date(fixed.madeAt).toISOString(), online_as_of: fixed.onlineAsOf } : undefined;
  return Object.fromEntries(Object.keys(fixed.counts).flatMap((id) => {
    const w = fixed.since?.[id] ?? own;
    return w ? [[id, w]] : [];
  }));
}

/**
 * Review of #1059, rounds 3 and 4: the counts Fix brings back, less those that are stale by definition, which stay on the
 * list to be counted again: the items the refusal names ("Test Soap (2 out)", by name or by code, exactly), and every counted
 * item `movedSince` names, the ids of items this phone sold, bought, moved or used after the refused count was made (a sale
 * released while the count waited is recorded before the count saved again, so a count typed before it would undo it).
 */
export function recountNamed(fixed: CountFix, movedSince: ReadonlySet<string> = new Set()): CountFix {
  const why = fixed.why ?? '';
  // A name as the refusal lists it: after "of " or ", ", before " (" (round 5: "Big Test Soap" never clears "Test Soap").
  const listed = (name: string) => why.includes(`of ${name} (`) || why.includes(`, ${name} (`) || why.startsWith(`${name} (`);
  const named = Object.entries(fixed.names ?? {}).filter(([, name]) => name !== '' && listed(name)).map(([id]) => id);
  const stale = new Set([...named, ...Object.keys(fixed.counts).filter((id) => movedSince.has(id))]);
  if (stale.size === 0) return fixed;
  const keep = <T,>(m: Record<string, T>) => Object.fromEntries(Object.entries(m).filter(([id]) => !stale.has(id)));
  return { ...fixed, counts: keep(fixed.counts), packCounts: keep(fixed.packCounts), done: fixed.done.filter((id) => !stale.has(id)) };
}

/** The review of a count worked out on the phone (ADR-154): each line against what the phone's copy of the sheet holds. */
export function phoneReview(lines: { product_id: string; counted_qty: string }[], sheet: ReadonlyMap<string, StockRow>, branchId: string): Stocktake {
  return {
    id: PHONE_REVIEW,
    branch_id: branchId,
    status: 'draft',
    lines: lines.map((l) => {
      const row = sheet.get(l.product_id);
      const expected = row?.qty ?? '0';
      return {
        product_id: l.product_id,
        code: row?.code,
        description: row?.description,
        counted_qty: l.counted_qty,
        expected_qty: expected,
        variance_qty: qtyString(milliOf(l.counted_qty) - milliOf(expected)),
      };
    }),
  } as Stocktake;
}

/**
 * The body of a count kept on the phone (ADR-154): every counted line, the big drops ticked, committed in one request. `commit` false for someone
 * who may not save the count (issue #1874): it waits for the owner as before, and one who gained the right since gets the review back, not a saved count.
 */
export function keptCountBody(branchId: string, lines: { product_id: string; counted_qty: string; since?: CountWindow }[], acknowledged: string[], commit = true): Record<string, unknown> {
  return { branch_id: branchId, lines, commit, acknowledged };
}

/** Said under the review worked out on the phone, so its maker knows whose figures System holds and what happens next. */
export const PHONE_REVIEW_WORDS =
  'System is what this phone last loaded. Save the count to keep it on this phone: it is saved when the phone is back online. If someone else sells or moves a counted item meanwhile, you are asked to check it first, so their sale is never undone.';
