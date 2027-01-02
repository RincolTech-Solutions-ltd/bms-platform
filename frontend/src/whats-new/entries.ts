import { showMyRequests, type Me } from '../api/client';
import { businessToday, daysBefore } from '../api/business-day';
import { canUse, SCREENS, showRetail } from '../areas/staff/retail/permissions';
import { capabilityEnabled, stepVisible, type Module } from '../tour/model';

// What is new (issue #1623, ADR-244): one small file in ./entries for each change a person can see or do, written in the pull request
// that makes the change. The files are built into the app, so the list needs no internet; they are loaded after Home is drawn and never
// with the app's first files. entries.test.ts checks every file.

/** What a file says. Its name gives the day and the id: `2026-12-28-wholesale-prices.json`. */
export interface EntryFile {
  /** One plain sentence, at most 90 characters: what the person can do now. */
  text: string;
  /** The screen it is on, by its address. A shop screen is offered by its own rights, as in the menu. */
  to?: string;
  /** Who sees it: the business uses this module, */
  module?: Module;
  /** has this feature of the module switched on, */
  capability?: string;
  /** and the person holds every one of `needs` and one of `needs_any`. */
  needs?: string[];
  needs_any?: string[];
  /** Said out loud when it is for every person of every business. */
  everyone?: true;
}

export interface NewEntry extends EntryFile {
  id: string;
  /** The day of the change, 2026-12-28. */
  date: string;
}

/** After this many days a change is no longer news: long enough for a person who opens the app once a month to meet it twice. */
export const NEWS_DAYS = 60;
/** The page is a short list: this many of the newest that fit the person. */
export const LIST_MOST = 20;

const FILES = import.meta.glob<EntryFile>('./entries/*.json', { eager: true, import: 'default' });

const newestFirst = (a: NewEntry, b: NewEntry) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id);

/** Every change in the app, newest first. */
export const ENTRIES: readonly NewEntry[] = Object.entries(FILES)
  .map(([path, file]) => {
    const id = path.replace(/^.*\/|\.json$/g, '');
    return { ...file, id, date: id.slice(0, 10) };
  })
  .sort(newestFirst);

/** A screen outside the shop that the menu offers by its own rule: an entry about it goes to whoever the menu shows it to (issue #1877). */
export const SCREEN_RULES: Record<string, (me: Me) => boolean> = { '/staff/my-requests': showMyRequests };

/** Whether the change is for this person: the business has it, and the person may do it and open its screen. */
export function forPerson(entry: EntryFile, me: Me): boolean {
  const rule = SCREEN_RULES[entry.to ?? ''];
  if (rule && !rule(me)) return false;
  if (!stepVisible({ id: '', title: '', body: '', module: entry.module, needs: entry.needs, needsAny: entry.needs_any }, me)) return false;
  if (entry.capability && !(entry.module && capabilityEnabled(me, { module: entry.module, key: entry.capability }))) return false;
  const screen = SCREENS.find((s) => s.path === entry.to);
  return !screen || (showRetail(me) && canUse(me, screen.screen));
}

/** What is new for this person now, newest first. */
export function newsFor(me: Me, entries: readonly NewEntry[] = ENTRIES, today: string = businessToday()): NewEntry[] {
  const from = daysBefore(today, NEWS_DAYS);
  return entries.filter((entry) => entry.date > from && forPerson(entry, me)).slice(0, LIST_MOST);
}
