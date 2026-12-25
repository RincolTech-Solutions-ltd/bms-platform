import { foldText } from './fold';
import { normaliseSearch } from './useLiveSearch';

// The phone's own item search (issues #999 and #1544): the whole list is held in memory and each key filters it there. Words match
// in any order, ignoring case and accents, and each typed word only at the start of a word: at the start of the text or after a
// space or punctuation (- / ( ) . , and the like). Letters inside a word never match, so "aa" finds "PLUTO AA" and not "Saachi".
// The texts of an item are its name first, then its code, then any others (a category): a word is looked for in the name and the
// others, never in the code. The code finds an item when the whole typed text equals it (a typed or scanned code), and that item
// goes to the top; when the typed text has a digit or a dash (it looks like a code, issue #1546) an item whose code starts with it
// is found too, after the name matches. The code is trimmed, its spaces collapsed and folded like the typed text. The folded texts of an item are made once and kept with the item object, so a key costs one pass of
// `indexOf` over the list (5,000 items take a few milliseconds).

interface Folded { words: string; name: string; code: string; others: string }
const folded = new WeakMap<object, Folded>();

/** The most different words looked at; the rest of the text is ignored. The server has the same number (Search.MAX_ITEM_WORDS). */
export const MAX_ITEM_WORDS = 12;

/**
 * A letter or a digit: a typed word may start only after a character that is neither. A fraction or a raised digit is neither, so
 * "inch" finds "½inch Pipe": this is what the database's own letters and digits are ([:alnum:], in Search.java).
 */
const WORD_CHAR = /[\p{Alphabetic}\p{Nd}]/u;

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
    const [rawName = '', rawCode = '', ...extra] = texts(item);
    const name = foldText(rawName);
    h = { words: joinFolded([rawName, ...extra]), name, code: foldCode(rawCode), others: joinFolded(others?.(item) ?? []) };
    folded.set(item, h);
  }
  return h;
}

/** A code as the typed text is compared with it: trimmed, its spaces collapsed, folded. */
const foldCode = (code: string): string => foldText(normaliseSearch(code));

/** A digit or a dash: typed text with one looks like a code, so the start of a code finds an item too (issue #1546). */
const CODE_LIKE = /[\p{N}-]/u;

/** The folded typed text, its first different words (MAX_ITEM_WORDS), and whether it looks like a code. */
function typedWords(text: string): { typed: string; words: string[]; codeLike: boolean } {
  const typed = foldText(normaliseSearch(text));
  return { typed, words: [...new Set(typed.split(' ').filter(Boolean))].slice(0, MAX_ITEM_WORDS), codeLike: CODE_LIKE.test(typed) };
}

/** Where every word starts a word: 'own' in the name or the extra texts, 'others' only with the other names too, else null. */
function wordsFound(h: Folded, words: readonly string[]): 'own' | 'others' | null {
  let found: 'own' | 'others' = 'own';
  for (const w of words) {
    if (startsWord(h.words, w)) continue;
    if (h.others === '' || !startsWord(h.others, w)) return null;
    found = 'others';
  }
  return found;
}

/**
 * The items found by `text`: its code equals the whole typed text, or every typed word starts a word of its name or its other
 * texts (never inside a word, never in the code). No words keeps the list as it is. The matches keep the list's order, except that
 * an item whose code equals the typed text comes first, then items whose name starts with the first word, then the rest, then (when
 * the typed text has a digit or a dash, issue #1546) items whose code starts with the typed text and no name matched. `others`
 * are the item's other names (issue #1286), matched by the same word-start rule: an item found only with one of them comes after
 * every item its own texts match, so a local name never pushes down an item that is really called that.
 */
export function filterItems<T extends object>(items: readonly T[], text: string, texts: (item: T) => string[], others?: (item: T) => readonly string[] | undefined): T[] {
  const { typed, words, codeLike } = typedWords(text);
  if (words.length === 0) return items as T[];
  const code: T[] = [];
  const first: T[] = [];
  const rest: T[] = [];
  const prefix: T[] = [];
  const late: T[] = [];
  for (const item of items) {
    const h = haystack(item, texts, others);
    if (h.code !== '' && h.code === typed) {
      code.push(item);
      continue;
    }
    const found = wordsFound(h, words);
    if (found === 'own') (h.name.startsWith(words[0] as string) ? first : rest).push(item);
    else if (codeLike && h.code !== '' && h.code.startsWith(typed)) prefix.push(item);
    else if (found === 'others') late.push(item);
  }
  return [...code, ...first, ...rest, ...prefix, ...late];
}

/**
 * The other name to show under an item found by it (issue #1286): the first of `others` where a typed word starts a word, when
 * the item's own texts (`own`: name, code, then any others, as `filterItems` takes them) do not find it by the same rule. Null when
 * the item's own name or code already explains the match, the start of the code included when the text looks like a code.
 */
export function otherNameMatched(own: readonly string[], others: readonly string[] | undefined, text: string): string | null {
  if (!others || others.length === 0) return null;
  const { typed, words, codeLike } = typedWords(text);
  if (words.length === 0) return null;
  const [name = '', rawCode = '', ...extra] = own;
  const code = foldCode(rawCode);
  if (code !== '' && (code === typed || (codeLike && code.startsWith(typed)))) return null;
  const mine = joinFolded([name, ...extra]);
  if (words.every((w) => startsWord(mine, w))) return null;
  return others.find((o) => words.some((w) => startsWord(foldText(o), w))) ?? null;
}

/** Folds every item's text now, as the list loads, so the first key typed does not pay for it. */
export function warmItems<T extends object>(items: readonly T[], texts: (item: T) => string[], others?: (item: T) => readonly string[] | undefined): readonly T[] {
  for (const item of items) haystack(item, texts, others);
  return items;
}
