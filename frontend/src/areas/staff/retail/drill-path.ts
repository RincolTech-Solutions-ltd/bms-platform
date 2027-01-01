// A place in a drill-down as the address and the phone keep it: pure rules, with nothing drawn (issue #1019; drill-ui.tsx draws).

/** The open groups, a path from the root down, each key built by pathOf/pathKey as `${parent}/${level}:${key}`. */
export type DrillOpen = ReadonlyMap<string, string>;

/** The key of the All row at a level: never a real group's id, so it can never collide with one. */
export const ALL_KEY = '\u0000all';

const levelOf = (key: string) => key.split(':')[0] ?? '';

/** The levels an open path names, from the root down (not what was chosen at each, just which level it was). */
function pathLevels(open: DrillOpen): string[] {
  const last = [...open.keys()].at(-1);
  return last ? last.split('/').slice(1).map(levelOf) : [];
}

/** True when a remembered path's levels are exactly a prefix of the chain in use now; a changed Group by order, or a
 * level taken out of it, discards an old remembered path rather than show it somewhere that no longer matches. */
export function pathFollowsChain<L extends string>(open: DrillOpen, chain: readonly L[]): boolean {
  const levels = pathLevels(open);
  return levels.length > 0 && levels.length <= chain.length && levels.every((level, i) => level === chain[i]);
}

/** True when every level a path in the address names is one the list knows, each once (issue #1075): the screen may leave
 * a level out (one shop chosen at the top) or add one (the item under a fixed chain), so the address is not held to the
 * stored Group by order the way a remembered path is; a level the list does not have is a link that is not this list's. */
export function pathUsesLevels<L extends string>(open: DrillOpen, known: readonly L[]): boolean {
  const levels = pathLevels(open);
  return levels.every((level) => known.includes(level as L)) && new Set(levels).size === levels.length;
}
