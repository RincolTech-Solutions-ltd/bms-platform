import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Me } from '../../api/client';
import { ALL_BRANCHES } from '../../auth/branch';
import { ALL_SHOPS_PAGES, allPlaces, alwaysCovers, placeOf } from './page-scope';

// Issue #1401 (docs/ui-rules.md rule 53): every total says which shops and which days it covers. KeyFigure asks for it by type; this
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
  'retail/restock.tsx': 2,
  'retail/sale-change.tsx': 1,
  'retail/sale.tsx': 2,
};

const TOTAL = /className="(?:rt-total|an-stats|rc-total)[ "]/;

/** The lines that draw a total with no Covers on them or in the few lines above. */
export function bareTotals(source: string): number[] {
  const lines = source.split('\n');
  return lines.flatMap((line, i) => (TOTAL.test(line) && !lines.slice(Math.max(0, i - 4), i + 1).some((l) => l.includes('<Covers')) ? [i + 1] : []));
}

describe('every total says what it covers', () => {
  it('has a Covers beside it, or is of the one record on screen', () => {
    const found = Object.fromEntries(
      screens(STAFF).flatMap((path) => {
        const bare = bareTotals(readFileSync(path, 'utf8'));
        return bare.length > 0 ? [[relative(STAFF, path), bare.length]] : [];
      }),
    );
    expect(found).toEqual(OF_ONE_RECORD);
  });

  it('finds a bare total and passes a labelled one', () => {
    expect(bareTotals('<p className="rt-total">Total {money(1)}</p>')).toEqual([1]);
    expect(bareTotals('<ul className="an-stats">')).toEqual([1]);
    expect(bareTotals('<p className="rt-total"><Covers days="today" />Total {money(1)}</p>')).toEqual([]);
    expect(bareTotals('<Covers days="today" />\n<ul className="an-stats">')).toEqual([]);
    // A form's fixed bar and the class of one figure in a group are not totals of a report.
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
  const found = [...router.matchAll(/(retail|lending)Screen\('([^']+)'.*?import\('\.\.\/areas\/staff\/([^']+)'\)/g)];
  return found
    .map(([, area, path, file]) => ({ path: `/staff/${area}${path}`, source: readFileSync(join(STAFF, `${file}.tsx`), 'utf8') }))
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
const owner = { all_branches: true, branches: [shop('b-1', 'Test Shop One'), shop('b-2', 'Test Shop Two')] } as unknown as Me;

describe('what a page covers', () => {
  it('follows the chosen shop, in the words of the page', () => {
    expect(placeOf(owner, 'b-1', '/staff/retail/credit-control')).toBe('Test Shop One');
    expect(placeOf(owner, ALL_BRANCHES, '/staff/retail/credit-control')).toBe('All shops');
    expect(placeOf(owner, ALL_BRANCHES, '/staff/insights')).toBe('All branches');
    expect(placeOf(owner, ALL_BRANCHES, '/staff', 'branches')).toBe('All branches');
  });

  it('says All shops where the page counts them all, whatever is chosen', () => {
    for (const path of ['evening-report', 'credit-collector', 'evaluation', 'supplier-payables', 'returns']) {
      expect(placeOf(owner, 'b-1', `/staff/retail/${path}`)).toBe('All shops');
    }
    expect(alwaysCovers(owner, '/staff/lending/performance')).toBe('All branches');
    // A form under the list, and one record of a shop, keep the picker.
    expect(alwaysCovers(owner, '/staff/retail/supplier-payments/new')).toBeNull();
    expect(alwaysCovers(owner, '/staff/retail/returns/r-1')).toBeNull();
  });

  it('never says All to a person kept to some shops', () => {
    const kept = { ...owner, all_branches: false } as unknown as Me;
    expect(allPlaces(kept)).toBe('Your shops');
    const one = { ...owner, permission_scopes: { 'retail.profit.read': { all_branches: false, branch_ids: ['b-2'] } } } as unknown as Me;
    expect(alwaysCovers(one, '/staff/retail/evaluation')).toBe('Test Shop Two');
    expect(alwaysCovers({ ...owner, branches: [shop('b-1', 'Test Shop One')] } as unknown as Me, '/staff/retail/evaluation')).toBeNull();
  });
});
