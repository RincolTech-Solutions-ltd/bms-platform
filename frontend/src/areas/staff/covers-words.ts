import type { Me } from '../../api/client';
import type { components } from '../../api/schema';
import { businessToday } from '../../api/retail';
import { WORDS } from '../../app/glossary';
import { showDate } from '../../app/ui/DateField';

// What figures cover, in words (issue #1401, docs/ui-rules.md rule 54). The server that read the figures says which shops and whose
// records they are (`covers` of the answer, FiguresCover); nothing here works it out from the person's rights.

export type FiguresCover = components['schemas']['FiguresCover'];
/** Whose records a figure counts, when they are only the person's own: their sales in a shop, their loans at a lender. */
export type Records = 'sales' | 'loans';
type Word = 'shops' | 'branches';

/** One word everywhere for the places of a business: shops where it keeps a shop, branches for a business that only lends. */
export const placesWord = (me: Pick<Me, 'permissions'> & { modules?: string[] } | undefined): Word => (me?.modules && !me.modules.includes('retail') ? 'branches' : 'shops');
export const allOf = (word: Word): string => (word === 'branches' ? WORDS.allBranches : WORDS.allShops);

function placesOf(c: FiguresCover, word: Word): string {
  if (c.branch) return c.branch_closed ? `${c.branch} (closed)` : c.branch;
  if (c.every) return c.open_only ? `All open ${word}` : allOf(word);
  return c.count ? `${c.count} of ${c.of} ${word}` : `No ${word.replace(/e?s$/, '')}`;
}

/** "All shops", "Town Shop", "2 of 3 shops", "Your own loans, Town Branch". Empty when the answer does not say (one saved before it did). */
export function coversWords(c: FiguresCover | null | undefined, word: Word, records: Records = 'sales'): string {
  if (!c) return '';
  const places = placesOf(c, word);
  if (c.people === 'own') return `Your own ${records}, ${/^(All|No) /.test(places) ? places.toLowerCase() : places}`;
  return c.people === 'some' ? `The ${records} you may see, ${/^(All|No) /.test(places) ? places.toLowerCase() : places}` : places;
}

/** The day an answer stands at: "as of today" only while that day is today, so a copy saved on the phone says its own. */
export function asOf(date: string | null | undefined): string | undefined {
  if (!date) return undefined;
  return date === businessToday() ? 'as of today' : `as of ${showDate(date)}`;
}
