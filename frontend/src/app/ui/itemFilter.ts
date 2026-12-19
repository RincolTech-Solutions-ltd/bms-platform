import { foldText } from './fold';
import { normaliseSearch } from './useLiveSearch';

// The phone's own item search (issue #999): the whole list is held in memory and each key filters it there. Words match in any
// order, on the name and the code, ignoring case and accents. The folded text of an item is made once and kept with the item
// object, so a key costs one pass of `includes` over the list (5,000 items take a few milliseconds).

interface Folded { all: string; name: string; code: string; others: string }
const folded = new WeakMap<object, Folded>();

/** The text of an item that the words are matched in, folded once. */
function haystack<T extends object>(item: T, texts: (item: T) => string[], others?: (item: T) => readonly string[] | undefined): Folded {
  let h = folded.get(item);
  if (h === undefined) {
    const [name = '', code = ''] = texts(item).map(foldText);
    h = { all: texts(item).map(foldText).join(' '), name, code, others: (others?.(item) ?? []).map(foldText).join(' ') };
    folded.set(item, h);
  }
  return h;
}

/**
 * The items whose texts hold every word of `text`. No words keeps the list as it is. The matches keep the list's order, except
 * that an item whose first text (the name) starts with the first word, or whose second text (the code) equals the typed text,
 * comes before the rest, so a typed code or the start of a name is at the top. `others` are the item's other names (issue #1286):
 * an item found only through one of them comes after every item its own texts match, so a local name never pushes down an item
 * that is really called that.
 */
export function filterItems<T extends object>(items: readonly T[], text: string, texts: (item: T) => string[], others?: (item: T) => readonly string[] | undefined): T[] {
  const typed = foldText(normaliseSearch(text));
  const words = typed.split(' ').filter(Boolean);
  if (words.length === 0) return items as T[];
  const first: T[] = [];
  const rest: T[] = [];
  const late: T[] = [];
  for (const item of items) {
    const h = haystack(item, texts, others);
    let all = true;
    for (const w of words) if (!h.all.includes(w)) { all = false; break; }
    if (all) (h.name.startsWith(words[0] as string) || h.code === typed ? first : rest).push(item);
    else if (h.others !== '' && words.every((w) => h.all.includes(w) || h.others.includes(w))) late.push(item);
  }
  return [...first, ...rest, ...late];
}

/**
 * The other name to show under an item found by it (issue #1286): the first of `others` holding a typed word, when the item's
 * own texts do not hold every word. Null when the item's own name or code already explains the match.
 */
export function otherNameMatched(own: readonly string[], others: readonly string[] | undefined, text: string): string | null {
  if (!others || others.length === 0) return null;
  const words = foldText(normaliseSearch(text)).split(' ').filter(Boolean);
  if (words.length === 0) return null;
  const all = own.map(foldText).join(' ');
  if (words.every((w) => all.includes(w))) return null;
  return others.find((o) => words.some((w) => foldText(o).includes(w))) ?? null;
}

/** Folds every item's text now, as the list loads, so the first key typed does not pay for it. */
export function warmItems<T extends object>(items: readonly T[], texts: (item: T) => string[], others?: (item: T) => readonly string[] | undefined): readonly T[] {
  for (const item of items) haystack(item, texts, others);
  return items;
}
