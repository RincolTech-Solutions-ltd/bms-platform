import type { Me } from '../api/client';
import { isFresh } from '../tour/model';

// Which changes this person has met on this phone (issue #1623, ADR-244): the ids, kept in the browser by person. Ids and not a day, since
// pull requests are not merged in the order of the days in their names.

const keyOf = (userId: string) => `bms.whatsNew.${userId}`;
/** The person's first visit: nothing in the app is new to them. The ids take its place once the list is read. */
const FIRST_VISIT = 'first';

/**
 * Called as the staff shell opens: a person who has never used BMS (no guided tour seen or closed, kept by the server) has nothing to
 * compare with, so what the app has today is not news. Anyone else without a mark here has used the app from before there was one.
 */
export function noteFirstVisit(me: Pick<Me, 'user_id' | 'tours'> | undefined): void {
  if (!me?.user_id || !isFresh(me.tours as Parameters<typeof isFresh>[0])) return;
  try {
    if (localStorage.getItem(keyOf(me.user_id)) === null) localStorage.setItem(keyOf(me.user_id), FIRST_VISIT);
  } catch {
    // Storage is blocked: no line is ever shown (unseen, below).
  }
}

/** The most ids kept: many times what one version of the app holds. */
const KEPT_MOST = 500;

/** The ids kept, `first` on a first visit. Throws where storage is blocked. */
function kept(userId: string): string[] | typeof FIRST_VISIT {
  const raw = localStorage.getItem(keyOf(userId));
  if (raw === FIRST_VISIT) return FIRST_VISIT;
  try {
    const ids: unknown = JSON.parse(raw ?? '[]');
    return Array.isArray(ids) ? (ids as string[]) : [];
  } catch {
    // Not ours to read: as if nothing was met.
    return [];
  }
}

/**
 * The person has met all of these too. What was kept stays: another tab may still run the version before, which does not know the newest
 * ones. False when it cannot be remembered.
 */
export function markSeen(userId: string | undefined, ids: readonly string[]): boolean {
  if (!userId) return false;
  try {
    const before = kept(userId);
    const others = before === FIRST_VISIT ? [] : before.filter((id) => !ids.includes(id));
    localStorage.setItem(keyOf(userId), JSON.stringify([...others, ...ids].slice(-KEPT_MOST)));
    return true;
  } catch {
    return false;
  }
}

/** The ids of `ids` this person has not met here. None when that cannot be remembered: a line that comes back after Close is worse than none. */
export function unseen(userId: string | undefined, ids: readonly string[]): string[] {
  if (!userId) return [];
  try {
    const met = kept(userId);
    if (met === FIRST_VISIT) {
      markSeen(userId, ids);
      return [];
    }
    // Written back at once, so a phone that keeps nothing shows no line it could not take away for good.
    return markSeen(userId, met) ? ids.filter((id) => !met.includes(id)) : [];
  } catch {
    return [];
  }
}
