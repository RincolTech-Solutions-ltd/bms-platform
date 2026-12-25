import { foldText } from './fold';
import { normaliseSearch } from './useLiveSearch';

// The phone's own item search (issues #999 and #1544): the whole list is held in memory and each key filters it there. Words match
// in any order, ignoring case and accents, and each typed word only at the start of a word: at the start of the text or after a
// space or punctuation (- / ( ) . , and the like). Letters inside a word never match, so "aa" finds "PLUTO AA" and not "Saachi".
// The texts of an item are its name first, then its code, then any others (a category): a word is looked for in the name and the
// others, never in the code. The code finds an item only when the whole typed text equals it (a typed or scanned code), and that
// item goes to the top. The folded texts of an item are made once and kept with the item object, so a key costs one pass of
// `indexOf` over the list (5,000 items take a few milliseconds).

interface Folded { words: string; name: string; code: string; others: string }
const folded = new WeakMap<object, Folded>();

/** A letter or a digit: a typed word may start only after a character that is neither. */
const WORD_CHAR = /[\p{L}\p{N}]/u;

/** Whether `word` starts a word of `text` (folded both): at its start, or after a space or punctuation. */
function startsWord(text: string, word: string): boolean {
  for (let i = text.indexOf(word); i !== -1; i = text.indexOf(word, i + 1)) {
    if (i === 0 || !WORD_CHAR.test(text.charAt(i - 1))) return true;
  }
  return false;
}

/** Folds texts and joins them with a line break, which is never a letter, so a word never runs from one text into the next. */
const joinFolded = (texts: readonly string[]): string => texts.map(foldText).join('\n');

/** The texts of an item that the words are matched in, folded once. */
function haystack<T extends object>(item: T, texts: (item: T) => string[], others?: (item: T) => readonly string[] | undefined): Folded {
  let h = folded.get(item);
  if (h === undefined) {
    const [name = '', code = '', ...extra] = texts(item).map(foldText);
    h = { words: [name, ...extra].join('\n'), name, code, others: joinFolded(others?.(item) ?? []) };
    folded.set(item, h);
  }
  return h;
}

/** The folded typed text and its words. */
function typedWords(text: string): { typed: string; words: string[] } {
  const typed = foldText(normaliseSearch(text));
  return { typed, words: typed.split(' ').filter(Boolean) };
}

/**
 * The items found by `text`: its code equals the whole typed text, or every typed word starts a word of its name or its other
 * texts (never inside a word, never in the code). No words keeps the list as it is. The matches keep the list's order, except that
 * an item whose code equals the typed text comes first, then items whose name starts with the first word, then the rest. `others`
 * are the item's other names (issue #1286), matched by the same word-start rule: an item found only with one of them comes after
 * every item its own texts match, so a local name never pushes down an item that is really called that.
 */
export function filterItems<T extends object>(items: readonly T[], text: string, texts: (item: T) => string[], others?: (item: T) => readonly string[] | undefined): T[] {
  const { typed, words } = typedWords(text);
  if (words.length === 0) return items as T[];
  const code: T[] = [];
  const first: T[] = [];
  const rest: T[] = [];
  const late: T[] = [];
  for (const item of items) {
    const h = haystack(item, texts, others);
    if (h.code !== '' && h.code === typed) code.push(item);
    else if (words.every((w) => startsWord(h.words, w))) (h.name.startsWith(words[0] as string) ? first : rest).push(item);
    else if (h.others !== '' && words.every((w) => startsWord(h.words, w) || startsWord(h.others, w))) late.push(item);
  }
  return [...code, ...first, ...rest, ...late];
}

/**
 * The other name to show under an item found by it (issue #1286): the first of `others` where a typed word starts a word, when
 * the item's own texts (`own`: name, code, then any others, as `filterItems` takes them) do not find it by the same rule. Null when
 * the item's own name or code already explains the match.
 */
export function otherNameMatched(own: readonly string[], others: readonly string[] | undefined, text: string): string | null {
  if (!others || others.length === 0) return null;
  const { typed, words } = typedWords(text);
  if (words.length === 0) return null;
  const [name = '', code = '', ...extra] = own;
  if (code !== '' && foldText(code) === typed) return null;
  const mine = joinFolded([name, ...extra]);
  if (words.every((w) => startsWord(mine, w))) return null;
  return others.find((o) => words.some((w) => startsWord(foldText(o), w))) ?? null;
}

/** Folds every item's text now, as the list loads, so the first key typed does not pay for it. */
export function warmItems<T extends object>(items: readonly T[], texts: (item: T) => string[], others?: (item: T) => readonly string[] | undefined): readonly T[] {
  for (const item of items) haystack(item, texts, others);
  return items;
}
