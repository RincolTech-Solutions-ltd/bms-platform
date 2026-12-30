import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { PRELOAD_OFFLINE_HINT } from '../app/auto-update';
import { OFFLINE_MESSAGE } from '../app/stale-app';
import { PAID_OFFLINE } from '../areas/staff/retail/add-many';
import { REVERSE_OFFLINE_BEFORE } from '../areas/staff/retail/account';
import { ADD_ITEM_EXTRAS_OFFLINE, ADD_ITEM_KEPT, ADD_ITEM_OFFLINE, CHANGE_ITEM_OFFLINE, PRICE_NOT_ON_PHONE } from '../areas/staff/retail/catalogue-products';
import { PHONE_REVIEW_WORDS } from '../areas/staff/retail/count-save-state';
import { KEPT_NOTE, OFFLINE_BEFORE, OFFLINE_TEXT } from '../areas/staff/retail/new-item-here';
import { QUICK_ADD_EXTRAS_OFFLINE, QUICK_ADD_KEPT, QUICK_ADD_OFFLINE_BEFORE, quickAddOffline } from '../areas/staff/retail/quick-add';
import { OFFLINE_ADD } from '../areas/staff/retail/shop-setup';
import { COUNT_OFFLINE_BEFORE } from '../areas/staff/retail/stocktake';
import { reachWords } from './not-the-internet';
import { NOT_HERE, nothingSavedWords, savedWords } from './saved-report';

// Issue #1766: the sentences about a dead line, as they are said while the app's own worker is dead.

const NO_NET = /no internet|you are offline|the internet (is back|dropped)|back online|when you are (online|connected)|there is internet/i;

it.each([
  PRELOAD_OFFLINE_HINT, OFFLINE_MESSAGE, PAID_OFFLINE, REVERSE_OFFLINE_BEFORE, ADD_ITEM_EXTRAS_OFFLINE, ADD_ITEM_KEPT, ADD_ITEM_OFFLINE, CHANGE_ITEM_OFFLINE, PRICE_NOT_ON_PHONE,
  PHONE_REVIEW_WORDS, KEPT_NOTE, OFFLINE_BEFORE, OFFLINE_TEXT, QUICK_ADD_EXTRAS_OFFLINE, QUICK_ADD_KEPT, QUICK_ADD_OFFLINE_BEFORE, quickAddOffline(), OFFLINE_ADD, COUNT_OFFLINE_BEFORE, NOT_HERE,
  nothingSavedWords('report', false), nothingSavedWords('sale', true, true), nothingSavedWords('sale', true), nothingSavedWords('report', true), savedWords(0, true, 'UTC'),
])('%s', (words) => {
  expect(reachWords(words, false)).toBe(words);
  expect(reachWords(words, true)).not.toMatch(NO_NET);
  expect(reachWords(words, true)).toMatch(/BMS (cannot be reached|answers again)/);
});

it.each([
  ['You are offline. Connect to the internet to add these.', 'BMS cannot be reached. Wait until it answers to add these.'],
  ['Saved at 10:00, you are offline.', 'Saved at 10:00, BMS cannot be reached.'],
  ['With no internet this sale uses the normal prices, not a price list.', 'While BMS cannot be reached this sale uses the normal prices, not a price list.'],
  ['A credit sale needs the internet: tap Try again when you are online, and it is saved once.', 'A credit sale needs the internet: tap Try again when BMS answers again, and it is saved once.'],
  ['The internet dropped before the answer came. Tap Save to check.', 'BMS did not answer. Tap Save to check.'],
  ['Not saved. Connect to the internet, then save the count.', 'Not saved. When BMS answers again, save the count.'],
])('%s, said with a dead worker', (words, said) => expect(reachWords(words, true)).toBe(said));

/** Words that have their other half beside them, words of a phone that itself says it has no network, and help that describes the app. */
const OWN = ['app/refresh-button.tsx', 'app/updating-screen.tsx', 'app/ui/EmptyChoice.tsx', 'areas/staff/top-bar.tsx', 'areas/staff/retail/phone-items.tsx', 'offline/not-the-internet.ts', 'tour/', 'whats-new/', 'help/'];
const OWN_NAMES = ['ASK_OFFLINE', 'NOT_SAVED_WORDS', 'PATIENT_LOADING_LABEL'];

it('every such sentence of the app is put through reachWords where it is shown', () => {
  const src = join(__dirname, '..');
  const files = (readdirSync(src, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f) && !OWN.some((own) => f.startsWith(own)));
  const code = files.map((f) => [f, readFileSync(join(src, f), 'utf8').split('\n').map((l) => (/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(l) ? '' : l.replace(/ \/\/ .*$/, '')))] as const);
  const PLAIN = /No internet|You are offline|you are offline|internet is back|internet dropped|back online/;
  // The last two only hand the words on: the notice of the update and the list of Add many put them through it.
  const SAID = /[Rr]each|flashHint\(|setResult\(/;
  const missed: string[] = [];
  let seen = 0;
  for (const [f, lines] of code) {
    lines.forEach((line, i) => {
      if (!PLAIN.test(line)) return;
      seen += 1;
      if (SAID.test(line)) return;
      // A sentence with a name: each place that uses the name.
      const name = lines.slice(0, i + 1).reverse().map((l) => /^(?:export )?(?:const|function) (\w+)/.exec(l)?.[1]).find(Boolean) ?? '';
      if (OWN_NAMES.includes(name)) return;
      const uses = code.filter(([g, all]) => g === f || new RegExp(`import[^;]*\\b${name}\\b`).test(all.join('\n'))).flatMap(([g, all]) => all.filter((l) => new RegExp(`\\b${name}\\b`).test(l) && !/^(import|export|const|function|\} from)/.test(l)).map((l) => `${g}: ${l.trim()}`));
      if (uses.length === 0) missed.push(`${f}: ${line.trim()}`);
      missed.push(...uses.filter((l) => !SAID.test(l)));
    });
  }
  expect(seen).toBeGreaterThan(40);
  expect([...new Set(missed)]).toEqual([]);
});
