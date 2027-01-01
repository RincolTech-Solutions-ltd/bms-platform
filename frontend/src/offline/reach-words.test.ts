import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { PRELOAD_OFFLINE_HINT } from '../app/auto-update';
import { OFFLINE_MESSAGE } from '../app/stale-app';
import { PAID_OFFLINE } from '../areas/staff/retail/add-many';
import { REVERSE_OFFLINE_BEFORE } from '../areas/staff/retail/account';
import { ADD_ITEM_EXTRAS_OFFLINE, ADD_ITEM_KEPT, ADD_ITEM_OFFLINE, CHANGE_ITEM_OFFLINE, PRICE_NOT_ON_PHONE } from '../areas/staff/retail/catalogue-products';
import { PHONE_REVIEW_WORDS } from '../areas/staff/retail/count-save-state';
import { KEPT_NOTE, OFFLINE_BEFORE, OFFLINE_TEXT } from '../areas/staff/retail/new-item-here';
import { QUICK_ADD_EXTRAS_OFFLINE, QUICK_ADD_KEPT, QUICK_ADD_OFFLINE_BEFORE, quickAddOffline } from '../areas/staff/retail/quick-add';
import { OFFLINE_ADD } from '../areas/staff/retail/shop-setup';
import { RECEIPT_OFFLINE } from '../areas/staff/retail/receipt-photo';
import { COUNT_OFFLINE_BEFORE } from '../areas/staff/retail/stocktake';
import { reachWords } from './not-the-internet';
import { NEEDS_INTERNET, NOTHING_YET } from './nothing-here';
import { NOT_HERE, nothingSavedWords, savedWords } from './saved-report';

// Issue #1766: the sentences about a dead line, as they are said while the app's own worker is dead.

const NO_NET = /no internet|no network|no connection|you are offline|the internet (is back|dropped)|back online|you are (online|connected)|there is internet/i;

it.each([
  PRELOAD_OFFLINE_HINT, OFFLINE_MESSAGE, PAID_OFFLINE, REVERSE_OFFLINE_BEFORE, ADD_ITEM_EXTRAS_OFFLINE, ADD_ITEM_KEPT, ADD_ITEM_OFFLINE, CHANGE_ITEM_OFFLINE, PRICE_NOT_ON_PHONE,
  PHONE_REVIEW_WORDS, KEPT_NOTE, OFFLINE_BEFORE, OFFLINE_TEXT, QUICK_ADD_EXTRAS_OFFLINE, QUICK_ADD_KEPT, QUICK_ADD_OFFLINE_BEFORE, quickAddOffline(), OFFLINE_ADD, RECEIPT_OFFLINE, COUNT_OFFLINE_BEFORE, NOT_HERE,
  nothingSavedWords('report', false), nothingSavedWords('sale', true, true), nothingSavedWords('sale', true), nothingSavedWords('report', true), savedWords(0, true, 'UTC'), savedWords(0, true, 'UTC', false, true), NOTHING_YET, NEEDS_INTERNET,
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
  ['There is no connection, so what they already owe cannot be known now.', 'BMS cannot be reached, so what they already owe cannot be known now.'],
  ['No network. Add the photo once you are online.', 'BMS cannot be reached. Add the photo once BMS answers again.'],
  ['It can be put right here once the phone is online and the sale is read again.', 'It can be put right here once BMS answers again and the sale is read again.'],
  ['No items are saved on this phone yet. Items are saved while the phone is online.', 'No items are saved on this phone yet. Items are saved while BMS answers.'],
  ['Connect, then do it here.', 'When BMS answers again, do it here.'],
  ['Not saved. Connect to the internet, then save the count.', 'Not saved. When BMS answers again, save the count.'],
])('%s, said with a dead worker', (words, said) => expect(reachWords(words, true)).toBe(said));

/** Words that have their other half beside them, words of a phone that itself says it has no network, and help that describes the app. */
const OWN = ['app/refresh-button.tsx', 'app/updating-screen.tsx', 'app/ui/EmptyChoice.tsx', 'areas/staff/top-bar.tsx', 'areas/staff/retail/phone-items.tsx', 'offline/not-the-internet.ts', 'tour/', 'whats-new/', 'help/'];
const OWN_NAMES = ['ASK_OFFLINE', 'NOT_SAVED_WORDS', 'PATIENT_LOADING_LABEL', 'WHY_SELLS'];
/** These only hand the words on, to a place that puts them through the helper: the notice of the update and the list of Add many. */
const HANDS_ON: Record<string, string> = { 'app/auto-update.tsx': 'flashHint', 'areas/staff/retail/add-many.tsx': 'setResult' };
const BLAMES = /\b(no|without( the)?) (internet|network)\b(?! too)|\bwithout a connection\b|\b(this|the|your) phone is (not )?(offline|online|connected)\b|\byou are not (online|connected)\b|\bnot connected to the internet\b|\bconnection (was|is) (lost|gone)\b|\bno connection\b(?! to the server)|\byou are (offline|online|connected)\b|\bthere is internet\b|\binternet (is (back|off|down|gone|not )|dropped)\b|\bback online\b|\bconnect, then\b/i;

/** The words of a text as a person reads them: over lines, in a template and in pieces joined with +. A value in between counts as nothing. */
function wordsOf(n: ts.Node): string | null {
  if (ts.isStringLiteralLike(n) || ts.isJsxText(n)) return n.text;
  if (ts.isTemplateExpression(n)) return n.head.text + n.templateSpans.map((s) => (wordsOf(s.expression) ?? '') + s.literal.text).join('');
  if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) return (wordsOf(n.left) ?? '') + (wordsOf(n.right) ?? '');
  if (ts.isJsxExpression(n) && n.expression) return wordsOf(n.expression);
  if (ts.isJsxElement(n) || ts.isJsxFragment(n)) return n.children.map((c) => (ts.isJsxText(c) || ts.isJsxExpression(c) ? (wordsOf(c) ?? '') : ' | ')).join('');
  return null;
}

/** Every such sentence that is shown without the helper around the sentence itself, or around the name it has. */
function missed(sources: Record<string, string>): { seen: number; bare: string[] } {
  const files = Object.entries(sources).map(([f, text]) => [f, ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true, f.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)] as const);
  const wrapped = (f: string, n: ts.Node): boolean => {
    for (let at = n; at.parent; at = at.parent) {
      const by = at.parent;
      if (ts.isJsxElement(by) && by.openingElement.tagName.getText() === 'Reach') return true;
      if (ts.isCallExpression(by) && by.expression !== at && ['reach', 'reachWords', HANDS_ON[f]].includes(by.expression.getText())) return true;
      if (ts.isFunctionLike(by)) return false;
    }
    return false;
  };
  /** The nearest thing with a name that the text is a value of. */
  const nameOf = (n: ts.Node): string => {
    for (let at = n.parent; at; at = at.parent) {
      if ((ts.isVariableDeclaration(at) || ts.isFunctionDeclaration(at)) && at.name && ts.isIdentifier(at.name)) return at.name.text;
    }
    return '';
  };
  const bare = new Set<string>();
  const done = new Set<string>();
  const uses = (f: string, name: string, words: string) => {
    if (OWN_NAMES.includes(name) || done.has(`${f} ${name} ${words}`)) return;
    done.add(`${f} ${name} ${words}`);
    let used = 0;
    for (const [g, file] of files) {
      if (g !== f && !new RegExp(`import[^;]*\\b${name}\\b`).test(file.text)) continue;
      const look = (n: ts.Node): void => {
        if (ts.isImportDeclaration(n)) return;
        const by = n.parent;
        if (ts.isIdentifier(n) && n.text === name && !((ts.isVariableDeclaration(by) || ts.isFunctionDeclaration(by) || ts.isPropertyAccessExpression(by) || ts.isPropertyAssignment(by)) && by.name === n)) {
          used += 1;
          if (!wrapped(g, n)) bare.add(`${g}: ${name}, ${words}`);
        }
        ts.forEachChild(n, look);
      };
      look(file);
    }
    if (used === 0) bare.add(`${f}: ${words}`);
  };
  let seen = 0;
  for (const [f, file] of files) {
    if (!/internet|network|connect|online|offline/i.test(file.text)) continue;
    const look = (n: ts.Node, whole = false): void => {
      if (ts.isImportDeclaration(n)) return;
      const words = whole ? null : wordsOf(n)?.replace(/\s+/g, ' ').trim();
      const here = Boolean(words && BLAMES.test(words));
      // Of an element with other elements in it each part is looked at by itself, so one sentence with the helper does not speak for the next.
      const parts = here && (ts.isJsxElement(n) || ts.isJsxFragment(n)) && n.children.some((c) => BLAMES.test(wordsOf(c) ?? ''));
      if (here && !parts) {
        seen += 1;
        if (!wrapped(f, n) && !(ts.isJsxElement(n) && n.openingElement.tagName.getText() === 'Reach')) {
          const name = nameOf(n);
          if (ts.isJsxElement(n) || ts.isJsxText(n) || !name) bare.add(`${f}: ${words}`);
          else uses(f, name, words!);
        }
      }
      ts.forEachChild(n, (c) => look(c, here && !parts));
    };
    look(file);
  }
  return { seen, bare: [...bare] };
}

it('every such sentence of the app is put through reachWords where it is shown', () => {
  const src = join(__dirname, '..');
  const files = (readdirSync(src, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f) && !OWN.some((own) => f.startsWith(own)));
  const { seen, bare } = missed(Object.fromEntries(files.map((f) => [f, readFileSync(join(src, f), 'utf8')])));
  expect(bare).toEqual([]);
  expect(seen).toBeGreaterThan(50);
  // It reads every file of the app.
}, 60_000);

describe('the test above hears a sentence without the helper', () => {
  it.each([
    '<p>You are offline.</p>',
    '<p>{`You are offline, ${n} left.`}</p>',
    '<p>No network. Try later.</p>',
    '<p>With no internet this is old.</p>',
    '<p>There is no internet.</p>',
    '<p>It shows when you are online.</p>',
    "<p>{n ? 'Sent when there is internet.' : ''}</p>",
    '<p>The internet is off.</p>',
    '<p>This phone is offline.</p>',
    '<p>Your phone is not online.</p>',
    '<p>It is sent once the phone is online.</p>',
    '<p>Without internet this is old.</p>',
    '<p>Nothing can be paid without the internet.</p>',
    '<p>Without a connection this is old.</p>',
    '<p>The internet is not working.</p>',
    '<p>You are not online.</p>',
    '<p>Not connected to the internet.</p>',
    '<p>The connection was lost.</p>',
    '<p>You are offline, so BMS cannot be reached.</p>',
    '<p><Reach>You are offline.</Reach> It is sent when you are back online.</p>',
    '<p>\n  You are\n  offline.\n</p>',
    "<p>{'You are ' + 'offline.'}</p>",
    '<p>{`You are ${n} offline.`}</p>',
    "<p>You are{' '}offline.</p>",
    '<p title="You are offline.">A</p>',
    '<p>{WORDS}</p>',
    '<p>{NAMED}</p>',
  ])('%s', (shown) => {
    const page = (jsx: string) => ({ 'a.tsx': `const WORDS = 'You are offline.';\nexport const Page = ({ n }: { n: number }) => <div>{n}<Reach>{WORDS}</Reach>${jsx}</div>;`, 'b.ts': "export const NAMED = 'The internet dropped.';", 'c.tsx': "import { NAMED } from './b';\nexport const C = () => <Reach>{NAMED}</Reach>;" });
    expect(missed(page('')).bare).toEqual([]);
    const source = page(shown);
    source['a.tsx'] = `import { NAMED } from './b';\n${source['a.tsx']}`;
    expect(missed(source).bare).toHaveLength(1);
  });

  it.each(['<p><Reach>You are offline.</Reach></p>', "<p>{reach('You are offline.')}</p>", '<p>This needs the internet.</p>', '<p>No connection to the server.</p>', '<p>It works without the internet too.</p>'])('and leaves alone %s', (shown) => {
    expect(missed({ 'a.tsx': `export const Page = () => <div>${shown}</div>;` }).bare).toEqual([]);
  });
});
