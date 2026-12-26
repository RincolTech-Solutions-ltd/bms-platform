import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Me } from '../../api/client';
import { coversWords, placesWord, type FiguresCover } from './covers-words';
import { ALL_SHOPS_PAGES, allPlaces, alwaysCovers } from './page-scope';

// Issue #1401 (docs/ui-rules.md rule 54): every total says which shops and which days it covers. KeyFigure asks for it by type; this
// guard holds the other ways a total is drawn, and that a page which ignores the shop chosen at the top is known to do so.

const STAFF = fileURLToPath(new URL('.', import.meta.url));

function screens(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return screens(path);
    return /\.tsx$/.test(name) && !/\.test\.tsx$/.test(name) ? [path] : [];
  });
}

// How many totals of each file are of the one record or form on screen, whose page already names it. An exact count: a new total in
// one of these files says what it covers, or raises the count here where a reviewer sees it.
const OF_ONE_RECORD: Record<string, number> = {
  'retail/account.tsx': 1, // the statement's sum with the old records, under the statement's own days
  'retail/goods-receive.tsx': 1,
  'retail/item-page.tsx': 1, // pieces, and it starts with All shops
  'retail/landed-cost-new.tsx': 1,
  'retail/order.tsx': 1,
  'retail/orders.tsx': 2, // the order being written, and what is paid as it is handed over
  'retail/purchase-order-form.tsx': 1,
  'retail/quotations.tsx': 1,
  'retail/restock.tsx': 1, // the delivery being typed; who reads no profit has the total on the button (issue #1508)
  'retail/sale-change.tsx': 1,
  'retail/sale.tsx': 1,
};

// A second group of figures under the same heading, shops and days as the labelled one above it: said once, at the head.
const SAME_HEADING: Record<string, number> = {
  'retail/dashboard.tsx': 1, // the figures under the sales chart
  'retail/own-sales.tsx': 1, // the figures under the seller's chart
};

// The classes totals are drawn with, and Savings' own total line: a label in words is the sum of all of it, a name is one of its parts.
const TOTAL = /className="(?:rt-total|an-stats|rc-total|ll-total)[ "]|<Total label="/;

const SUMS = /\.totals\b|<DrillTrail\b|<ListChain\b/;
const NO_COVERS: Record<string, string> = {
  'lending/loan.tsx': 'the schedule of the one loan on screen',
  'referrals/page.tsx': 'the commission of a referrer, of no shop',
  'retail/cash-ui.tsx': 'the cash book lists add up the rows on screen; their levels are the shop and the days',
  'retail/profit-drill.tsx': 'its heading names the shop and its path the days',
  'retail/restocks-grouped.tsx': 'list-chain.tsx draws the scope of each level from its answer',
  'retail/stock-by-location.tsx': 'every column names its shop',
  'retail/stock-grouped.tsx': 'My stock names the shop over the headings',
  'retail/usage-history.tsx': 'list-chain.tsx draws the scope of each level from its answer',
};

/** The lines that draw a total with no Covers of its own: on its line, or in the four above with no other total taking it first. */
export function bareTotals(source: string): number[] {
  const bare: number[] = [];
  let label = Number.NEGATIVE_INFINITY;
  source.split('\n').forEach((line, i) => {
    if (line.includes('<Covers')) label = i;
    if (!TOTAL.test(line)) return;
    if (i - label > 4) bare.push(i + 1);
    label = Number.NEGATIVE_INFINITY;
  });
  return bare;
}

describe('every total says what it covers', () => {
  const sources = screens(STAFF).map((path) => ({ file: relative(STAFF, path), source: readFileSync(path, 'utf8') }));

  it('has a Covers beside it, or is of the one record on screen', () => {
    const allowed: Record<string, number> = { ...OF_ONE_RECORD };
    for (const [file, n] of Object.entries(SAME_HEADING)) allowed[file] = (allowed[file] ?? 0) + n;
    const found = Object.fromEntries(sources.flatMap(({ file, source }) => (bareTotals(source).length > 0 ? [[file, bareTotals(source).length]] : [])));
    expect(found).toEqual(allowed);
  });

  // A sum can be drawn as a table, a row of a drill or a line of words, which no class name tells: a screen that reads a sum the
  // server made, or draws the levels of a report, has a Covers, or is named here with why its sum needs none.
  it('is on every screen that draws the sums of an answer or the levels of a report', () => {
    const missing = sources.filter(({ source }) => SUMS.test(source) && !source.includes('<Covers')).map(({ file }) => file);
    expect(missing.sort()).toEqual(Object.keys(NO_COVERS).sort());
  });

  // Tried on the real screens, each with its own label taken out (second review of #1416).
  it.each(['retail/margins.tsx', 'retail/cash-summary.tsx', 'retail/sales-chain.tsx', 'retail/savings.tsx'])('would catch %s without its label', (file) => {
    const source = sources.find((s) => s.file === file)?.source ?? '';
    const label = file === 'retail/savings.tsx' ? /^.*<Covers of=\{g\.covers\}.*$/m : file === 'retail/cash-summary.tsx' ? /^.*<Covers\b.*$/gm : /^.*<Covers\b.*$/m; // the Cash book labels its days, a day and its shops
    expect(source).toMatch(label);
    const without = source.replace(label, '');
    expect(bareTotals(without).length > bareTotals(source).length || (SUMS.test(without) && !without.includes('<Covers'))).toBe(true);
  });

  it('prints the scope of the answer, never one guessed from the page', () => {
    // `of` is the answer's own, `place` one shop named by the figure itself; days alone are for a figure whose heading names its shop.
    const bare = sources.flatMap(({ file, source }) => [...source.matchAll(/<Covers\b([^>]*(?:=>[^>]*)*)\/>/g)].filter(([, props]) => !/\b(?:of|place)=/.test(props ?? '')).map(() => file));
    expect(bare).toEqual(['lending/performance.tsx']);
  });

  it('finds a bare total and passes a labelled one', () => {
    expect(bareTotals('<p className="rt-total">Total {money(1)}</p>')).toEqual([1]);
    expect(bareTotals('<ul className="an-stats">')).toEqual([1]);
    expect(bareTotals('<p className="rt-total"><Covers of={c} />Total {money(1)}</p>')).toEqual([]);
    expect(bareTotals('<Covers of={c} />\n<ul className="an-stats">')).toEqual([]);
    // One label is one total's: a second close under it needs its own.
    expect(bareTotals('<Covers of={c} />\n<p className="rt-total">1</p>\n<p className="rt-total">2</p>')).toEqual([3]);
    // The seller's Savings: the sum of it all needs its label, the parts under it are named by their shop, year and month.
    expect(bareTotals('<p><Total label="Saved" minor={g.total_minor} /></p>')).toEqual([1]);
    expect(bareTotals('<h3><Total label={shopName(id)} minor={1} /></h3>')).toEqual([]);
    // Cash summary: the levels of a report through the shared list.
    expect(SUMS.test('<ListChain<CashLevel, CashGroup>')).toBe(true);
    // The class of one figure in a group is not a total of a report.
    expect(bareTotals('<strong className="an-stat-value num">')).toEqual([]);
  });
});

// The pages that show amounts, read a list, and send no shop, though no figure on them is of a shop.
const NO_SHOP_FIGURES: Record<string, string> = {
  '/staff/lending/investments/products': 'the smallest and largest amount of a product, the same in every branch',
  '/staff/lending/savings/products': 'the fees and limits of a product, the same in every branch',
  '/staff/retail/catalogue/products/sizes/join': 'an item has one selling price in every shop',
  '/staff/retail/price-lists': 'a price list is the same in every shop',
  '/staff/retail/prices-to-check': 'an item has one selling price in every shop',
  '/staff/retail/reorder/suppliers': 'the delivery days of a supplier',
  '/staff/retail/restock': 'a form whose lines name their own shops',
};

/** Every list or report page of the router with its source; one record's page and a form are not lists. */
function pages(): { path: string; source: string }[] {
  const router = readFileSync(join(STAFF, '../../app/router.tsx'), 'utf8');
  const read = (file: string) => readFileSync(join(STAFF, `${file}.tsx`), 'utf8');
  const screen = [...router.matchAll(/(retail|lending)Screen\('([^']+)'.*?import\('\.\.\/areas\/staff\/([^']+)'\)/g)].map(([, area, path, file]) => ({ path: `/staff/${area}${path}`, source: read(file as string) }));
  // Money pages outside the two trades: payments, insights and the lists of loans.
  const other = [...router.matchAll(/getParentRoute: \(\) => staffRoute, path: '(\/(?:payments|insights)[^']*)'[\s\S]{0,120}?import\('\.\.\/areas\/staff\/([^']+)'\)/g)].map(([, path, file]) => ({ path: `/staff${path}`, source: read(file as string) }));
  expect(other.length, 'payments and insights').toBeGreaterThan(3);
  return [...screen, ...other]
    .filter(({ path }) => !/\$|\/(?:new|edit|import)$/.test(path));
}

const FOLLOWS_THE_CHOICE = /\b(?:useBranchView|useReadScope|useSingleBranch|useStockingBranch|branchFilter)\(/;
const isMoneyList = (source: string) => /\b(?:useQuery|useInfiniteQuery|useCursorList)\(/.test(source) && /\bmoney\(|<Money\b|formatMinor\(/.test(source);

describe('a page that ignores the chosen shop', () => {
  it('is on the list, so the picker says All shops there', () => {
    const all = pages();
    expect(all.length).toBeGreaterThan(50);
    const missing = all
      .filter(({ source }) => isMoneyList(source) && !FOLLOWS_THE_CHOICE.test(source))
      .map(({ path }) => path)
      .filter((path) => !ALL_SHOPS_PAGES.some((p) => p.path.test(path)));
    expect(missing.sort()).toEqual(Object.keys(NO_SHOP_FIGURES).sort());
  });
});

const shop = (id: string, name: string) => ({ id, code: name, name });
const owner = { all_branches: true, branches: [shop('b-1', 'Test Shop One'), shop('b-2', 'Test Shop Two')], modules: ['retail'] } as unknown as Me;
const cover = (c: Partial<FiguresCover>): FiguresCover => ({ count: 2, of: 2, every: true, open_only: false, branch_closed: false, people: 'everyone', ...c });

describe('the words of an answer', () => {
  it('says All only when every shop was counted, and names one or counts some', () => {
    expect(coversWords(cover({}), 'shops')).toBe('All shops');
    expect(coversWords(cover({}), 'branches')).toBe('All branches');
    expect(coversWords(cover({ count: 1, of: 3, every: false, branch: 'Town Shop' }), 'shops')).toBe('Town Shop');
    expect(coversWords(cover({ count: 2, of: 3, every: false }), 'shops')).toBe('2 of 3 shops');
    expect(coversWords(cover({ open_only: true }), 'shops')).toBe('All open shops');
    expect(coversWords(cover({ count: 1, of: 2, every: false, branch: 'Old Shop', branch_closed: true }), 'shops')).toBe('Old Shop (closed)');
    expect(coversWords(cover({ count: 0, of: 2, every: false }), 'branches')).toBe('No branch');
  });

  it("says whose records they are, and nothing at all when the answer doesn't", () => {
    expect(coversWords(cover({ people: 'own' }), 'branches', 'loans')).toBe('Your own loans, all branches');
    expect(coversWords(cover({ people: 'own', count: 1, every: false, branch: 'Town Shop' }), 'shops')).toBe('Your own sales, Town Shop');
    expect(coversWords(cover({ people: 'some' }), 'branches', 'loans')).toBe('The loans you may see, all branches');
    expect(coversWords(undefined, 'shops')).toBe('');
  });

  it('uses one word for a business: shops where it keeps one, branches where it only lends', () => {
    expect(placesWord(owner)).toBe('shops');
    expect(placesWord({ ...owner, modules: ['lending'] })).toBe('branches');
    expect(placesWord({ ...owner, modules: ['lending', 'retail'] })).toBe('shops');
  });
});

describe('what the picker says on a page that always counts every shop', () => {
  it('says All shops, or what the answer of the page covers once it is in', () => {
    for (const path of ['credit-collector', 'evaluation', 'supplier-payables', 'returns']) expect(alwaysCovers(owner, `/staff/retail/${path}`)).toBe('All shops');
    expect(alwaysCovers(owner, '/staff/retail/evaluation', '2 of 3 shops')).toBe('2 of 3 shops');
    // The Evening report's shops are chosen in its settings: nothing is claimed before its answer.
    expect(alwaysCovers(owner, '/staff/retail/evening-report')).toBe('The shops of this report');
    expect(alwaysCovers({ ...owner, modules: ['lending'] }, '/staff/lending/performance')).toBe('All branches');
    // A form under the list, one record of a shop, and a page that follows the choice keep the picker.
    for (const path of ['supplier-payments/new', 'returns/r-1', 'credit-control']) expect(alwaysCovers(owner, `/staff/retail/${path}`)).toBeNull();
  });

  it('never says All to a person kept to some shops', () => {
    expect(allPlaces({ ...owner, all_branches: false })).toBe('Your shops');
    const one = { ...owner, permission_scopes: { 'retail.profit.read': { all_branches: false, branch_ids: ['b-2'] } } };
    expect(alwaysCovers(one, '/staff/retail/evaluation')).toBe('Test Shop Two');
  });

  it('never names the one open shop over a closed one whose money is in the figures', () => {
    const open = { ...owner, branches: [shop('b-1', 'Test Shop One')] };
    expect(alwaysCovers(open, '/staff/retail/credit-collector')).toBe('Test Shop One');
    expect(alwaysCovers({ ...open, closed_branches: 1 }, '/staff/retail/credit-collector')).toBe('All shops');
    // A person whose right is kept to the open shop and a closed one: neither name alone is true.
    const kept = { ...open, all_branches: false, permission_scopes: { 'retail.credit.manage': { all_branches: false, branch_ids: ['b-1', 'b-9'] } } };
    expect(alwaysCovers(kept, '/staff/retail/credit-collector')).toBe('Your shops');
    // Nothing to choose: the picker says what the page's answer covers.
    expect(alwaysCovers(open, '/staff/retail/credit-control', 'All shops')).toBe('All shops');
  });
});
