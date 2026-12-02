import { foldText } from './fold';
import { normaliseSearch } from './useLiveSearch';

// The phone's own item search (issue #999): the whole list is held in memory and each key filters it there. Words match in any
// order, on the name and the code, ignoring case and accents. The folded text of an item is made once and kept with the item
// object, so a key costs one pass of `includes` over the list (5,000 items take a few milliseconds).

interface Folded { all: string; name: string; code: string }
const folded = new WeakMap<object, Folded>();

/** The text of an item that the words are matched in, folded once. */
function haystack<T extends object>(item: T, texts: (item: T) => string[]): Folded {
  let h = folded.get(item);
  if (h === undefined) {
    const [name = '', code = ''] = texts(item).map(foldText);
    h = { all: texts(item).map(foldText).join(' '), name, code };
    folded.set(item, h);
  }
  return h;
}

/**
 * The items whose texts hold every word of `text`. No words keeps the list as it is. The matches keep the list's order, except
 * that an item whose first text (the name) starts with the first word, or whose second text (the code) equals the typed text,
 * comes before the rest, so a typed code or the start of a name is at the top.
 */
export function filterItems<T extends object>(items: readonly T[], text: string, texts: (item: T) => string[]): T[] {
  const typed = foldText(normaliseSearch(text));
  const words = typed.split(' ').filter(Boolean);
  if (words.length === 0) return items as T[];
  const first: T[] = [];
  const rest: T[] = [];
  for (const item of items) {
    const h = haystack(item, texts);
    let all = true;
    for (const w of words) if (!h.all.includes(w)) { all = false; break; }
    if (!all) continue;
    (h.name.startsWith(words[0] as string) || h.code === typed ? first : rest).push(item);
  }
  return first.length === 0 ? rest : [...first, ...rest];
}

/** Folds every item's text now, as the list loads, so the first key typed does not pay for it. */
export function warmItems<T extends object>(items: readonly T[], texts: (item: T) => string[]): readonly T[] {
  for (const item of items) haystack(item, texts);
  return items;
}
