import { COUNT_WENT_IN, readCount, writeCount, type CountWindow } from './count-save-state';

// Issue #1828: a save of a count ends whether or not its sheet is still open, and its answer may never come. So this device keeps, beside the
// count, which of its numbers each save took. When the save is known to have gone in, those very numbers leave the count kept here, whichever
// page is open; until it is known, they are never sent as new ones. The rules live here, out of the page, so they hold when the page is gone.

/** One save of a count: a draft of the server, by its id, or an entry of the phone (`phone`), by its key. */
export interface CountSave {
  /** When each number in it was typed: a number typed again since is another one, and stays. */
  at: Record<string, number>;
  /** The items counted in it. */
  items: number;
  /** It was asked to be saved, and no answer has said what became of it. Without it only the review was made. */
  sent?: boolean;
  phone?: boolean;
  /** When its numbers were counted, for a server that has to judge what moved since (ADR-154). */
  window?: CountWindow;
  /** What a send to the owner sent (issue #1874): the body and the times of the request, so it goes again as it was. */
  body?: Record<string, unknown>;
  offline?: { occurred_at: string; online_as_of?: string };
}

const nameOf = (saveKey: string) => `${saveKey}.saves`;
type Saves = Record<string, CountSave>;

function write(saveKey: string, saves: Saves): void {
  try {
    if (Object.keys(saves).length === 0) localStorage.removeItem(nameOf(saveKey));
    else localStorage.setItem(nameOf(saveKey), JSON.stringify(saves));
  } catch {
    // Blocked storage keeps no count either, so there is nothing to come back to.
  }
}

/** The numbers of `save` that the count kept here still has as they were. */
export function stillThere(saveKey: string, save: CountSave): string[] {
  const now = readCount(saveKey);
  if (!now) return [];
  return Object.keys(save.at).filter((id) => (now.at[id] ?? 0) === save.at[id] && ((now.counts[id] ?? '').trim() !== '' || (now.packCounts[id]?.text ?? '').trim() !== ''));
}

/** The saves that still matter to the count kept here. One whose numbers were all counted again or cleared is done with. */
export function countSaves(saveKey: string): Saves {
  try {
    const all = JSON.parse(localStorage.getItem(nameOf(saveKey)) ?? '{}') as Saves;
    return Object.fromEntries(Object.entries(all).filter(([, s]) => typeof s?.at === 'object' && stillThere(saveKey, s).length > 0));
  } catch {
    return {};
  }
}

/** When each of `ids` was typed, as the count kept here has it: taken as the review or the save is asked for. */
export function typedAt(saveKey: string, ids: readonly string[]): Record<string, number> {
  const at = readCount(saveKey)?.at ?? {};
  return Object.fromEntries(ids.map((id) => [id, at[id] ?? 0]));
}

/**
 * Issue #1874: the send to the owner of exactly the numbers typed at `at` that no answer has settled (a 502, say). Sent again, those numbers go
 * under its key with the body it first had, so the owner never gets the same count twice, and the answer says what became of it. Only one with
 * its time: one that did not go in is judged from then (ADR-258 decision 5), so a sale since is never counted back.
 */
export function unsettledSend(saveKey: string, at: Record<string, number>): string | undefined {
  const same = (s: CountSave) => Object.keys(s.at).length === Object.keys(at).length && Object.entries(at).every(([id, t]) => s.at[id] === t);
  return Object.entries(countSaves(saveKey)).find(([, s]) => s.phone === true && s.sent === true && s.body !== undefined && (s.offline ?? s.window) !== undefined && same(s))?.[0];
}

export const keepSave = (saveKey: string, id: string, save: CountSave): void => write(saveKey, { ...countSaves(saveKey), [id]: save });
export function forgetSave(saveKey: string, id: string): void {
  const { [id]: _gone, ...rest } = countSaves(saveKey);
  write(saveKey, rest);
}
/** Marks the save `id` as sent, or as not sent after all. True when it was marked as sent before. */
export function markSave(saveKey: string, id: string, sent: boolean): boolean {
  const saves = countSaves(saveKey);
  const save = saves[id];
  if (!save) return false;
  write(saveKey, { ...saves, [id]: { ...save, sent } });
  return save.sent === true;
}

/**
 * The save `id` went in, or waits on the phone to go: its numbers leave the count kept here, and the sheet that is open hears it unless `quiet`
 * (the sheet that made the save takes them off itself). The time it was taken, or null when nothing of it was left here.
 */
export function wentIn(saveKey: string, id: string, quiet = false): number | null {
  const save = countSaves(saveKey)[id];
  const now = readCount(saveKey);
  if (!save || !now) return null;
  const gone = new Set(stillThere(saveKey, save));
  const left = <T,>(m: Record<string, T>) => Object.fromEntries(Object.entries(m).filter(([item]) => !gone.has(item)));
  // Later than what it takes away, also when a clock was moved back, so no other tab brings the numbers back.
  const t = Math.max(Date.now(), (now.committed ?? 0) + 1, ...[...gone].map((item) => (now.at[item] ?? 0) + 1));
  writeCount(saveKey, {
    counts: left(now.counts), packCounts: left(now.packCounts), listed: now.listed.filter((item) => !gone.has(item)), done: now.done.filter((item) => !gone.has(item)),
    at: { ...now.at, ...Object.fromEntries([...gone].map((item) => [item, t])) }, committed: t,
  });
  forgetSave(saveKey, id);
  if (!quiet) window.dispatchEvent(new CustomEvent(COUNT_WENT_IN, { detail: saveKey }));
  return t;
}
