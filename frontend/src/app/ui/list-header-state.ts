// When the top bar and the chips of a phone's list slide away and come back (issue #1395, ADR-216): the arithmetic of ListHeader,
// apart from the page so it is tested on its own.

/** `small`: only the search, the shop's name and the column headings stay. `turn`: where the scroll last changed direction. */
export interface HeaderState { small: boolean; turn: number }

/** How far, in px, a scroll goes one way before the header answers: a resting thumb never makes it flicker. */
export const TRAVEL = 8;

/**
 * The header after a scroll to `y`. `past` is true once the list has gone far enough up that the small header leaves no gap over
 * it; before that the whole header always shows. Down hides it, up brings it back, each after TRAVEL.
 */
export function nextHeader(was: HeaderState, y: number, past: boolean): HeaderState {
  if (!past) return { small: false, turn: y };
  const turn = was.small ? Math.max(was.turn, y) : Math.min(was.turn, y);
  if (was.small ? turn - y >= TRAVEL : y - turn >= TRAVEL) return { small: !was.small, turn: y };
  return { small: was.small, turn };
}
