// The free naming checks (issue #1207 slice 1, ADR-186): no AI, the same on the phone and on the server
// (retail.catalogue.internal.NamingRules), and both tested against fixtures/retail/naming-1207.json. They find a category or
// item the business already has under another spelling, tidy shouting capitals and write a unit after a number in its short
// form. A result is only ever offered as a suggestion to tap; nothing here changes what the person typed or blocks a save.

/** Common short codes that stay in capitals whatever their length: "HDMI Cable" is never "Hdmi Cable". */
const KEPT_CODES = new Set([
  'AC', 'AM', 'ATM', 'AUX', 'CCTV', 'CPU', 'DC', 'DSTV', 'DVD', 'FM', 'GPS', 'GSM', 'HD', 'HDD', 'HDMI', 'LCD', 'LED', 'OLED',
  'PVC', 'QLED', 'RAM', 'RCA', 'ROM', 'SIM', 'SSD', 'TV', 'UHD', 'UPS', 'USB', 'VCD', 'WIFI', 'XL', 'XXL',
]);

/** Short joining words that stay in lower case after the first word, as CatalogueNames.display keeps them. */
const SMALL_WORDS = new Set(['an', 'and', 'at', 'by', 'for', 'in', 'of', 'on', 'or', 'per', 'the', 'to', 'with', 'x']);

/** A unit word after a number, and its short standard form. Only these change; a unit already short stays as typed. */
const UNIT_WORDS: [RegExp, string][] = [
  [/^(?:watts?|wts?)$/i, 'W'],
  [/^(?:litres?|liters?|ltrs?|lts?)$/i, 'L'],
  [/^(?:millilitres?|milliliters?|mls)$/i, 'ml'],
  [/^(?:metres?|meters?|mtrs?)$/i, 'm'],
  [/^(?:kgs|kilos?|kilograms?)$/i, 'kg'],
  [/^(?:grams?|gms?)$/i, 'g'],
  [/^volts?$/i, 'V'],
];

const UNIT_AFTER_NUMBER = /(\d+(?:[.,]\d+)?)\s*([A-Za-z]+)\b/g;

/** The display style names are stored in (D86 = A), as CatalogueNames.display on the server. */
export function displayName(name: string): string {
  const words = name.trim().split(/\s+/).filter((w) => w !== '');
  return words.map((w, i) => {
    const measure = i > 0 && /\d/.test(words[i - 1] ?? '') && /^\p{L}{1,2}$/u.test(w);
    return measure ? w : styled(w, i === 0);
  }).join(' ');
}

function styled(w: string, first: boolean): string {
  if (/\d/.test(w)) return /^\d[\d.,/]*\p{Ll}$/u.test(w) ? w.slice(0, -1) + w.slice(-1).toUpperCase() : w;
  const letters = [...w].filter((c) => /\p{L}/u.test(c));
  if (letters.length >= 2 && letters.every((c) => c === c.toUpperCase() && c !== c.toLowerCase())) return w;
  if (!first && SMALL_WORDS.has(w)) return w;
  const at = [...w].findIndex((c) => /\p{L}/u.test(c));
  if (at < 0) return w;
  const chars = [...w];
  chars[at] = (chars[at] ?? '').toUpperCase();
  return chars.join('');
}

/** "5 Wts" is "5 W", "1.75 litres" is "1.75 L"; a unit already in its short form, or a word with no number before it, stays. */
export function normaliseUnits(name: string): string {
  return name.replace(UNIT_AFTER_NUMBER, (whole, number: string, word: string) => {
    const found = UNIT_WORDS.find(([pattern]) => pattern.test(word));
    return found && found[1] !== word ? `${number} ${found[1]}` : whole;
  });
}

/** Shouting capitals tidied: a word of four letters or more all in capitals takes one capital; codes ("S&L", "T102", "DDS") stay. */
export function tidyCapitals(name: string): string {
  return name.split(/(\s+)/).map((w) => {
    if (!/^[\p{L}']+$/u.test(w) || KEPT_CODES.has(w)) return w;
    const letters = [...w].filter((c) => /\p{L}/u.test(c));
    if (letters.length < 4 || !letters.every((c) => c === c.toUpperCase() && c !== c.toLowerCase())) return w;
    return w.charAt(0) + w.slice(1).toLowerCase();
  }).join('');
}

/** The name as Use '...'? offers it: units, then capitals, then the display style. */
export function tidyName(name: string): string {
  return displayName(tidyCapitals(normaliseUnits(name)));
}

/** The tidy name when it differs from what saving the typed name would store anyway, else null. */
export function tidySuggestion(name: string): string | null {
  if (name.trim() === '') return null;
  const tidy = tidyName(name);
  return tidy !== displayName(name) ? tidy : null;
}

function singular(w: string): string {
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  if (/(ch|sh|x|z|ss)es$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') && /\p{L}/u.test(w.charAt(w.length - 2))) return w.slice(0, -1);
  return w;
}

/** The words two names are compared by: lower case, accents and punctuation gone ("BENDER'S" is "bender"), each singular. */
export function nameWords(name: string): string[] {
  return name
    .normalize('NFKD').replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/'/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .filter((w) => w !== '')
    .map(singular);
}

function numbersOf(name: string): string {
  return (name.match(/\d+(?:[.,]\d+)?/g) ?? []).join(' ');
}

/** The Levenshtein distance, as CatalogueService.editDistance. */
export function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      const change = (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1);
      current[j] = Math.min(change, (previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1);
    }
    previous = current;
  }
  return previous[b.length] ?? 0;
}

/** How many letters may differ, as CatalogueService.allowedDistance: none under 5, then 1, 2 and 3. */
export function allowedDistance(a: string, b: string): number {
  const longest = Math.max(a.length, b.length);
  return longest < 5 ? 0 : longest < 10 ? 1 : longest < 20 ? 2 : 3;
}

/** Letters a misspelling swaps without making another word: drier and dryer, organiser and organizer, licence and license. */
const SWAPS = new Set(['iy', 'yi', 'sz', 'zs', 'cs', 'sc']);

/**
 * One word misspelt rather than two words, as NamingRules.closeWord: the same, or a few letters apart with the same first
 * letter, every changed letter after the second and one of SWAPS. "Bender" is "Blender"; "Shirts" and "Skirts" are two things.
 */
export function closeWord(a: string, b: string): boolean {
  if (a === b) return true;
  if (a === '' || b === '' || a[0] !== b[0]) return false;
  // Letters added at the end make another word, once plurals are gone: Cloth and Clothes (clothe), Plan and Plane.
  if (a.startsWith(b) || b.startsWith(a)) return false;
  if (editDistance(a, b) > allowedDistance(a, b)) return false;
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const change = (d[i - 1]?.[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1);
      (d[i] as number[])[j] = Math.min(change, (d[i - 1]?.[j] ?? 0) + 1, (d[i]?.[j - 1] ?? 0) + 1);
    }
  }
  let i = a.length;
  let j = b.length;
  while (i > 0 && j > 0) {
    const same = a[i - 1] === b[j - 1];
    if (d[i]?.[j] === (d[i - 1]?.[j - 1] ?? 0) + (same ? 0 : 1)) {
      if (!same && (i - 1 < 2 || !SWAPS.has(`${a[i - 1]}${b[j - 1]}`))) return false;
      i--;
      j--;
    } else if (d[i]?.[j] === (d[i - 1]?.[j] ?? 0) + 1) {
      i--;
    } else {
      j--;
    }
  }
  return true;
}

/** How a name compares with one the business has: the same thing twice, a kind of it, or neither. */
export type Likeness = 'same' | 'related' | null;

export function likeness(typed: string, existing: string): Likeness {
  if (numbersOf(typed) !== numbersOf(existing)) return null;
  const a = nameWords(typed);
  const b = nameWords(existing);
  if (a.length === 0 || b.length === 0) return null;
  const joinedA = a.join('');
  const joinedB = b.join('');
  if (joinedA === joinedB) return 'same';
  if (a.length === b.length) {
    const each = a.every((w, k) => closeWord(w, b[k] ?? ''));
    return each && editDistance(joinedA, joinedB) <= allowedDistance(joinedA, joinedB) ? 'same' : null;
  }
  const [shorter, longer] = a.length < b.length ? [a, b] : [b, a];
  const head = longer[longer.length - 1] ?? '';
  const every = shorter.every((w) => longer.some((l) => closeWord(w, l)));
  return every && shorter.some((w) => closeWord(w, head)) ? 'related' : null;
}

/** The existing name most like the typed one (the same thing before a kind of it), or null. The typed name itself is skipped. */
export function closestName<T extends { name: string }>(typed: string, existing: T[]): { row: T; likeness: 'same' | 'related' } | null {
  let related: T | null = null;
  for (const row of existing) {
    if (row.name.trim().toLowerCase() === typed.trim().toLowerCase()) continue;
    const l = likeness(typed, row.name);
    if (l === 'same') return { row, likeness: 'same' };
    if (l === 'related' && related === null) related = row;
  }
  return related ? { row: related, likeness: 'related' } : null;
}

/** A name kept all in capitals, in ordinary case for the screen, short codes with no vowel (LPG) aside: "BULBS AND TV STANDS" reads "Bulbs and TV stands". Any other name, and what is stored, stays. */
export function ordinaryCase(name: string): string {
  if (!/\p{Lu}{2}/u.test(name) || /\p{Ll}/u.test(name)) return name;
  const words = name.replace(/[\p{L}\d]+/gu, (w) => (KEPT_CODES.has(w) || /\d/.test(w) || /^[^AEIOUY]{2,4}$/.test(w) ? w : w.toLowerCase()));
  return words.replace(/\p{L}/u, (c) => c.toUpperCase());
}
