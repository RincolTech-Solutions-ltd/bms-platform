// The right name for a new business's shops (issue #1153 slice 3, ADR-182; the dev lead's ask of 17 Dec 2026: "a first time user
// really should name their shop(s) the right name"). A shop's name is what its customers know it by: never a placeholder such as
// "Shop 1", "Main" or "Head Office", never fewer than three letters, and never the name of another shop on the same form. The checks
// run in the app only (ADR-182 decision 7): the branch endpoints also serve the Branches page, where such names stay allowed.

/** The name activation gives the head office (`ApplicationService.activate`). */
export const HEAD_OFFICE_NAME = 'Head Office';

export const NAME_NEEDED = 'Type the name of your shop.';
export const NAME_TOO_SHORT = 'A shop name has at least 3 letters.';
export const NAME_TWICE = 'Two shops have this name. Give each shop its own name.';
export const namePlaceholder = (typed: string) => `"${typed.trim()}" is not a shop name. Type the name your customers know it by.`;

/** Lower case, single spaces, no spaces at either end: how two names are compared. */
export const normalName = (name: string | undefined) => (name ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

/** True while the head office still has the name activation gave it. */
export const isActivationName = (name: string | undefined) => normalName(name) === HEAD_OFFICE_NAME.toLowerCase();

// Head Office, HQ, Main, Main shop, Test, Default, New shop; Shop and Branch alone or with a number ("Shop 1", "shop2", "Branch 3").
const PLACEHOLDERS = new Set(['head office', 'hq', 'main', 'main shop', 'test', 'default', 'new shop']);
const NUMBERED = /^(shop|branch)( ?(no\.?|number|#)? ?\d+)?$/;

/** True for a name that only holds a shop's place: "Shop 1", "Main", "Head Office" and the like, in any case. */
export function isPlaceholderName(name: string): boolean {
  const n = normalName(name);
  return PLACEHOLDERS.has(n) || NUMBERED.test(n);
}

/** The letters in a name, in any alphabet; digits, spaces and signs do not count. */
const letters = (name: string) => [...name].filter((c) => /\p{L}/u.test(c)).length;

/** What is wrong with each name on the form, in order, or null for a name that is right. */
export function nameProblems(names: readonly string[]): (string | null)[] {
  const seen = new Map<string, number>();
  for (const name of names) {
    const n = normalName(name);
    if (n) seen.set(n, (seen.get(n) ?? 0) + 1);
  }
  return names.map((name) => {
    if (normalName(name) === '') return NAME_NEEDED;
    if (isPlaceholderName(name)) return namePlaceholder(name);
    if (letters(name) < 3) return NAME_TOO_SHORT;
    if ((seen.get(normalName(name)) ?? 0) > 1) return NAME_TWICE;
    return null;
  });
}
