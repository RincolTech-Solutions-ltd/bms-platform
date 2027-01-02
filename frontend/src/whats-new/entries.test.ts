import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Me } from '../api/client';
import { mockMe } from '../api/retail-mock';
import { offendingWords } from '../app/glossary';
import { router } from '../app/router';
import { SCREENS } from '../areas/staff/retail/permissions';
import { ENTRIES, forPerson, LIST_MOST, NEWS_DAYS, newsFor, SCREEN_RULES, type EntryFile, type NewEntry } from './entries';

// Issue #1623 (ADR-244): every file in ./entries is one plain sentence about something a person can see or do, says who sees it and leads
// to a screen that is there; and each person gets only what is theirs. The names of clients are looked for by src/app/client-names.test.ts,
// which reads these files too; here no name of any person or shop passes.

const DIR = join(process.cwd(), 'src/whats-new/entries');
const NAMES = readdirSync(DIR).filter((name) => !name.startsWith('.'));
const FIELDS = ['text', 'to', 'module', 'capability', 'needs', 'needs_any', 'everyone'];
const MOST_FILES = 100;
/** Capital letters inside a sentence are for the names of screens and these; any other could be the name of a person or a shop. */
const PROPER = ['BMS', 'WhatsApp', 'Excel', 'PDF', 'SMS', 'MTN', 'Airtel', 'MoMo', 'AI', 'Android', 'Uganda', 'Kampala', 'All items'];
const screens = () => {
  const crumbs = Object.values(router.routesByPath as Record<string, { options?: { staticData?: { crumb?: string } } }>).flatMap((r) => r.options?.staticData?.crumb ?? []);
  return [...new Set([...crumbs, ...SCREENS.map((s) => s.label), ...PROPER])].sort((a, b) => b.length - a.length);
};

/** What is wrong with a file, in words for the person who wrote it. */
export function faults(name: string, entry: EntryFile): string[] {
  const { text } = entry;
  const found: string[] = [];
  const day = /^(\d{4}-\d{2}-\d{2})-[a-z0-9]+(?:-[a-z0-9]+)*\.json$/.exec(name)?.[1];
  if (!day || Number.isNaN(Date.parse(day)) || new Date(day).toISOString().slice(0, 10) !== day) found.push('name it by the day and a few words: 2026-12-28-wholesale-prices.json');
  for (const field of Object.keys(entry)) if (!FIELDS.includes(field)) found.push(`there is no field "${field}"`);
  if (typeof text !== 'string' || text.trim() !== text || text === '') return [...found, 'text is one sentence'];
  if (text.length > 90) found.push(`at most 90 characters, this is ${text.length}`);
  if (!/^[A-Z][^.!?\n]*\.$/.test(text)) found.push('one sentence, with a capital at the start and a full stop at the end');
  if (/[\u2010-\u2015\u2212]|\s-|-\s|--/.test(text)) found.push('no dashes');
  if (/\b(?:version|v\d|release|fix(?:ed|es)?|bug|issue)\b|#\d|\d\.\d/i.test(text)) found.push('what a person can do now, with no version, fix or issue');
  if (offendingWords(text).length > 0) found.push(`plain words, not: ${offendingWords(text).join(', ')}`);
  const rest = screens().reduce((left, screen) => left.split(screen).join(' '), text).replace(/^\s*[A-Z]/, '');
  if (/[A-Z]/.test(rest)) found.push(`capitals only for the names of screens, never of a person or a shop: ${rest.match(/[A-Z]\w*/)?.[0]}`);
  if (entry.to !== undefined && (entry.to.includes('$') || !(entry.to in router.routesByPath) || !entry.to.startsWith('/staff'))) found.push(`there is no screen ${entry.to}`);
  const shop = SCREENS.some((s) => s.path === entry.to) || (entry.to ?? '') in SCREEN_RULES;
  const said = shop || entry.module !== undefined || (entry.needs ?? []).length > 0 || (entry.needs_any ?? []).length > 0;
  if (said === (entry.everyone === true)) found.push('say who sees it: module, capability, needs or needs_any; or "everyone": true, and then none of them');
  if (entry.capability !== undefined && entry.module === undefined) found.push('a capability is of a module: say which');
  if (entry.to?.startsWith('/staff/retail') && entry.module !== 'retail') found.push('a shop screen is for "module": "retail"');
  if (entry.to?.startsWith('/staff/lending') && (entry.module !== 'lending' || (entry.needs ?? entry.needs_any ?? []).length === 0)) found.push('a lending screen is for "module": "lending", with the permission it needs');
  for (const need of [...(entry.needs ?? []), ...(entry.needs_any ?? [])]) if (!/^(?:core|retail|lending)\.[a-z_]+(?:\.[a-z_]+)+$/.test(need)) found.push(`"${need}" is not a permission`);
  return found;
}

const read = (name: string) => JSON.parse(readFileSync(join(DIR, name), 'utf8')) as EntryFile;

describe('the files of What is new', () => {
  it.each(NAMES)('%s', (name) => {
    expect(faults(name, read(name))).toEqual([]);
  });

  it('are all in the app, newest first, and not too many', () => {
    expect(ENTRIES.map((e) => `${e.id}.json`).sort()).toEqual([...NAMES].sort());
    expect(ENTRIES.map((e) => e.date)).toEqual(ENTRIES.map((e) => e.date).sort().reverse());
    expect(NAMES.length, `the list drops a file after ${NEWS_DAYS} days by itself: delete the oldest ones now`).toBeLessThanOrEqual(MOST_FILES);
  });

  const good: EntryFile = { text: 'Set wholesale prices when you add an item.', to: '/staff/retail/quick-add', module: 'retail' };
  it.each<[string, string, Partial<EntryFile> & Record<string, unknown>, RegExp]>([
    ['two sentences', '2026-12-28-a.json', { text: 'Set prices. Then sell.' }, /one sentence/],
    ['no full stop', '2026-12-28-a.json', { text: 'Set prices' }, /one sentence/],
    ['too long', '2026-12-28-a.json', { text: `Set ${'a'.repeat(90)}.` }, /at most 90/],
    ['a dash', '2026-12-28-a.json', { text: 'Set prices - also for rolls.' }, /no dashes/],
    ['a long dash', '2026-12-28-a.json', { text: 'Set prices \u2014 also for rolls.' }, /no dashes/],
    ['a version', '2026-12-28-a.json', { text: 'Version 2 is here.' }, /no version/],
    ['a name', '2026-12-28-a.json', { text: 'You can sell faster, as Testperson asked.' }, /Testperson/],
    ['a screen that is not there', '2026-12-28-a.json', { to: '/staff/retail/nowhere' }, /no screen/],
    ['nobody said', '2026-12-28-a.json', { to: '/staff/notifications', module: undefined }, /who sees it/],
    ['everyone, and a module', '2026-12-28-a.json', { everyone: true }, /who sees it/],
    ['a lending screen with no permission', '2026-12-28-a.json', { to: '/staff/lending/members', module: 'lending' }, /permission/],
    ['a field nobody reads', '2026-12-28-a.json', { need: ['x'] }, /no field "need"/],
    ['no day', 'wholesale.json', {}, /by the day/],
    ['a day that is none', '2026-02-31-a.json', {}, /by the day/],
  ])('refuses %s', (_, name, change, why) => {
    expect(faults('2026-12-28-a.json', good)).toEqual([]);
    expect(faults(name, { ...good, ...change } as EntryFile).join('\n')).toMatch(why);
  });
});

const entry = (id: string, over: Partial<NewEntry> = {}): NewEntry => ({ id, date: id.slice(0, 10), text: 'Test.', everyone: true, ...over });
const admin = { ...mockMe('admin'), modules: ['retail'] } as unknown as Me;
const wholesale: EntryFile = { text: '', to: '/staff/retail/quick-add', module: 'retail', capability: 'price_lists', needs: ['retail.pricelist.manage'] };

describe('who sees a change', () => {
  const on = { ...admin, module_capabilities: { retail: ['price_lists'] } } as Me;
  const without = (p: string): Me => ({ ...on, permissions: (on.permissions ?? []).filter((held) => held !== p) });

  it('the business has the module and the feature, and the person the right to do it and to open its screen', () => {
    expect(forPerson(wholesale, on)).toBe(true);
    expect(forPerson(wholesale, { ...on, module_capabilities: { retail: [] } })).toBe(false);
    expect(forPerson(wholesale, { ...on, modules: ['lending'] } as unknown as Me)).toBe(false);
    expect(forPerson(wholesale, without('retail.pricelist.manage'))).toBe(false);
    // The screen's own right, which the file does not name.
    expect(forPerson(wholesale, without('retail.catalogue.manage'))).toBe(false);
  });

  it('a lender sees what is of lending and a shop what is of the shop, in the files of today', () => {
    const lender = { ...admin, modules: ['lending'], module_capabilities: {}, permissions: ['lending.members.read', 'lending.loans.read', 'lending.repayments.create'] } as unknown as Me;
    expect(ENTRIES.filter((e) => forPerson(e, lender)).map((e) => e.module ?? 'all')).not.toContain('retail');
    expect(ENTRIES.filter((e) => forPerson(e, admin)).map((e) => e.module ?? 'all')).not.toContain('lending');
  });

  it('My requests reaches whoever the menu shows it to, a lender too (issue #1877)', () => {
    const mine = ENTRIES.find((e) => e.to === '/staff/my-requests');
    const lender = { ...admin, modules: ['lending'], module_capabilities: {}, permissions: ['lending.loans.read'], asks_approval: true } as unknown as Me;
    expect(mine && forPerson(mine, lender)).toBe(true);
    expect(mine && forPerson(mine, { ...lender, asks_approval: false })).toBe(false);
    expect(mine && forPerson(mine, { ...lender, permissions: ['lending.loans.read', 'core.approvals.read'] })).toBe(false);
  });
});

describe('what is news', () => {
  it('leaves the list after its days, by itself', () => {
    const list = [entry('2026-12-28-a'), entry('2026-10-30-b'), entry('2026-10-29-c')];
    expect(newsFor(admin, list, '2026-12-28').map((e) => e.id)).toEqual(['2026-12-28-a', '2026-10-30-b']);
  });

  it('is a short list', () => {
    const list = Array.from({ length: 40 }, (_, i) => entry(`2026-12-28-n${i}`));
    expect(newsFor(admin, list, '2026-12-28')).toHaveLength(LIST_MOST);
  });
});
