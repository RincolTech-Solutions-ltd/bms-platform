import { describe, expect, it } from 'vitest';
import type { Me } from '../../api/client';
import { mockMe } from '../../api/retail-mock';
import { router } from '../../app/router';
import { offendingWords } from '../../app/glossary';
import { ACTIONS, SYNONYMS, featureKey, featuresFor, findFeatures } from './feature-search-state';
import { staffAreas } from './menu';
import { REPORT_PERMISSIONS } from './reports/permissions';
import { CATALOGUE_LINKS, SCREENS, canUse, needsOf, screensFor, showRetail } from './retail/permissions';
import { moneyLinks } from './tabs';

// Feature search (issue #551): the list holds exactly what the menu offers the session, by the menu's own checks, and finds a
// screen by its glossary name or by the everyday words people type. Every name is invented.

const CAPABILITIES = ['branch_roles', 'transfer_receipt', 'price_lists', 'customer_accounts', 'documents', 'returns', 'purchasing', 'units'];
const LENDING = [
  'lending.loans.read', 'lending.members.read', 'lending.members.create', 'lending.collateral.read', 'lending.savings.read', 'lending.investments.read',
  'lending.insights.read', 'lending.advisor.configure', 'core.approvals.read', 'core.users.read', 'core.users.manage', 'core.settings.manage', 'core.settings.read',
  REPORT_PERMISSIONS[0] ?? '',
];

/** Everything on: both modules, every capability, every permission a screen of the menu needs. */
const everything = {
  ...mockMe('admin'),
  permissions: [...new Set([...SCREENS, ...CATALOGUE_LINKS].flatMap((s) => needsOf(s.screen)).concat(LENDING, 'retail.advance.create'))],
  permission_scopes: undefined,
  modules: ['retail', 'lending'],
  module_capabilities: { retail: CAPABILITIES },
  reports_enabled: true,
} as unknown as Me;
const admin = mockMe('admin') as Me;
const seller = mockMe('sales') as Me;
const cashier = mockMe('cashier') as Me;
const officer = { ...mockMe('admin'), permissions: ['lending.loans.read', 'lending.members.read', 'core.approvals.read'], modules: ['lending'] } as unknown as Me;

const paths = (me: Me, sells = true) => featuresFor(me, { sells }).map((f) => f.to);
const labels = (me: Me, term: string) => findFeatures(featuresFor(me, { sells: true }), term).map((f) => f.label);

/** What the menu itself offers the session: the areas, the retail screens and catalogue pages, and the Money page. */
function menuPaths(me: Me, sells = true): Set<string> {
  const retail = showRetail(me);
  return new Set([
    ...staffAreas(me, { sells }).map((a) => a.to),
    ...(retail ? screensFor(me, { sells }).map((s) => s.path) : []),
    ...(retail ? CATALOGUE_LINKS.filter((l) => canUse(me, l.screen)).map((l) => l.path) : []),
    ...moneyLinks(me).map((l) => l.to),
  ]);
}

describe('feature search: what it lists (issue #551)', () => {
  it.each([
    ['everything on', everything],
    ['an administrator', admin],
    ['a seller', seller],
    ['a cashier', cashier],
    ['a loan officer', officer],
  ])('lists for %s only what the menu offers, plus the actions of screens it may open', (_, me) => {
    const menu = menuPaths(me);
    const actions: Record<string, string> = {
      '/staff/users/new': '/staff/users',
      '/staff/lending/members/new': '/staff/lending/members',
      '/staff/retail/catalogue/categories': '/staff/retail/catalogue/categories',
      // Issue #1142: each money form's page, opened from its list.
      '/staff/retail/expenses/new': '/staff/retail/expenses',
      '/staff/retail/banking/new': '/staff/retail/banking',
      '/staff/retail/savings/new': '/staff/retail/savings',
      '/staff/retail/withdrawals/new': '/staff/retail/withdrawals',
      '/staff/retail/advances/new': '/staff/retail/advances',
      '/staff/retail/advances/repay': '/staff/retail/advances',
      // Issue #1145: Prices to check, opened from its link row on Margins.
      '/staff/retail/prices-to-check': '/staff/retail/margins',
      // Issue #1150: Running out, opened from its link row on Purchase orders.
      '/staff/retail/reorder': '/staff/retail/purchase-orders',
      // Issue #1151: Collect credit, opened from its link row on Credit control, since issue #1889 By how late of Customers who owe.
      '/staff/retail/credit-collector': '/staff/retail/credit-sales',
      // Issue #1889: the pages kept whole beside the views of Customers who owe, opened from its link rows.
      '/staff/retail/catalogue/buyers': '/staff/retail/credit-sales',
      '/staff/retail/accounts': '/staff/retail/credit-sales',
      '/staff/retail/customer-ageing': '/staff/retail/credit-sales',
      // Issue #1207: Tidy my names, opened from its link row on Categories.
      '/staff/retail/catalogue/tidy-names': '/staff/retail/catalogue/categories',
      // Issue #1256: How my lending is doing, opened from Home's Lending card and the Reports tile.
      '/staff/lending/performance': '/staff/reports',
    };
    for (const to of paths(me)) expect(menu.has(to) || menu.has(actions[to] ?? to), to).toBe(true);
  });

  it('lists every screen of the menu', () => {
    for (const me of [everything, admin, seller, cashier, officer]) {
      const listed = new Set(paths(me));
      for (const to of menuPaths(me)) expect(listed.has(to), to).toBe(true);
    }
  });

  it('leaves out the screens a seller may not open, whatever is typed', () => {
    for (const term of ['expense', 'spend', 'profit', 'amagoba', 'users', 'staff', 'abakozi', 'settings', 'invite', 'bank', 'add an item']) {
      expect(labels(seller, term), term).toEqual([]);
    }
    expect(paths(seller)).not.toContain('/staff/retail/expenses');
    expect(paths(seller)).not.toContain('/staff/users');
  });

  it('finds Prices and stock first by the words an owner types, and is the only price list a seller is offered (issue #1384)', () => {
    for (const term of ['cost price', 'buying price', 'selling price', 'quantity available']) expect(labels(admin, term)[0], term).toBe('Prices and stock');
    expect(labels(admin, 'price list')).toContain('Prices and stock');
    expect(labels(seller, 'price list')).toEqual(['Prices and stock']);
  });

  it('follows the modules: no retail screen without retail, no lending screen without lending', () => {
    expect(paths(officer).filter((p) => p.startsWith('/staff/retail'))).toEqual([]);
    expect(paths({ ...everything, modules: ['retail'] } as Me).filter((p) => p.startsWith('/staff/lending'))).toEqual([]);
    expect(paths({ ...everything, modules: ['lending'] } as Me).filter((p) => p.startsWith('/staff/retail'))).toEqual([]);
  });

  it('follows the capabilities: a screen of one that is off never shows', () => {
    const off = { ...everything, module_capabilities: { retail: [] } } as unknown as Me;
    for (const to of ['/staff/retail/purchase-orders', '/staff/retail/returns', '/staff/retail/documents', '/staff/retail/price-lists', '/staff/retail/in-transit']) {
      expect(paths(everything)).toContain(to);
      expect(paths(off)).not.toContain(to);
    }
    expect(labels(off, 'quote')).toEqual([]);
    expect(labels(everything, 'quote')).toContain('Quotations');
  });

  it('leaves out Record a sale where the session sells nowhere, as the menu does', () => {
    expect(paths(seller, true)).toContain('/staff/retail/sale');
    expect(paths(seller, false)).not.toContain('/staff/retail/sale');
  });

  it('lists each screen once', () => {
    const keys = featuresFor(everything, { sells: true }).map((f) => `${featureKey(f)} ${f.label}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  // Issue #1083: Cartons and boxes opens the same page as Items, with packs=yes, so it is kept as its own entry with its search and
  // the menu's line, found by the words of a pack; Items stays as it was.
  it('keeps Cartons and boxes beside Items, opening Items with packs=yes, for someone who may add a pack', () => {
    const features = featuresFor(everything, { sells: true });
    const packs = features.find((f) => f.label === 'Cartons and boxes');
    expect(packs).toEqual(expect.objectContaining({ to: '/staff/retail/catalogue/products', search: { packs: 'yes' }, hint: 'Pieces, kg or metres in each pack' }));
    expect(features.find((f) => f.label === 'Items')?.search).toBeUndefined();
    for (const term of ['cartons', 'box', 'bale', 'roll', 'pack']) expect(labels(everything, term), term).toContain('Cartons and boxes');
    const noPacks = { ...everything, module_capabilities: { retail: CAPABILITIES.filter((c) => c !== 'units') } } as unknown as Me;
    expect(featuresFor(noPacks, { sells: true }).map((f) => f.label)).not.toContain('Cartons and boxes');
  });

  // Issue #1083: the Prices and packs row has a short line, but search keeps what a price list does, so quantity discounts and
  // customer groups still find it.
  it('describes Price lists by what they do, and finds them by quantity discount', () => {
    const lists = featuresFor(everything, { sells: true }).find((f) => f.to === '/staff/retail/price-lists');
    expect(lists?.hint).toBe('Different prices for different customers, with quantity discounts');
    expect(labels(everything, 'quantity discount')).toContain('Price lists');
  });
});

describe('feature search: how it matches (issue #551)', () => {
  it('finds the main jobs by their glossary names', () => {
    expect(labels(admin, 'record a sale')[0]).toBe('Sell');
    expect(labels(admin, 'buy stock')[0]).toBe('Buy stock');
    expect(labels(admin, 'count stock')[0]).toBe('Count stock');
    expect(labels(admin, 'customers who owe')[0]).toBe('Customers who owe');
    expect(labels(admin, 'move stock')[0]).toBe('Move stock');
    expect(labels(cashier, 'expenses')[0]).toBe('Expenses');
    expect(labels(cashier, 'savings')[0]).toBe('Shop savings');
    expect(labels(everything, 'users')[0]).toBe('Staff');
    expect(labels(admin, 'add an item')[0]).toBe('Add an item');
  });

  it('finds them by the everyday words people type, in English and Luganda', () => {
    expect(labels(seller, 'sell')).toContain('Sell');
    expect(labels(admin, 'restock')).toContain('Buy stock');
    expect(labels(admin, 'purchase')).toContain('Buy stock');
    expect(labels(cashier, 'spend')).toContain('Expenses');
    expect(labels(cashier, 'save')).toContain('Shop savings');
    expect(labels(admin, 'stock take')).toContain('Count stock');
    expect(labels(admin, 'stocktake')).toContain('Count stock');
    expect(labels(admin, 'debt')).toContain('Customers who owe');
    expect(labels(admin, 'transfer')).toContain('Move stock');
    expect(labels(admin, 'product')).toContain('Items');
    expect(labels(everything, 'staff')).toContain('Staff');
    expect(labels(everything, 'abakozi')).toContain('Staff');
    expect(labels(seller, 'okutunda')).toContain('Sell');
    expect(labels(admin, 'okugula')).toContain('Buy stock');
    expect(labels(admin, 'bbanja')).toContain('Customers who owe');
  });

  it('ignores case, accents and stray signs, matches word starts, and finds nothing for nothing', () => {
    expect(labels(admin, 'RESTOCK')).toContain('Buy stock');
    expect(labels(admin, '  Bùy   stóck ')[0]).toBe('Buy stock');
    expect(labels(admin, 'stock-take')).toContain('Count stock');
    expect(labels(admin, 'tock')).toEqual([]);
    expect(labels(admin, '')).toEqual([]);
    expect(labels(admin, ' - ')).toEqual([]);
    expect(labels(admin, 'zzzz')).toEqual([]);
  });

  it('puts a name that starts with the words before one found by a synonym or a hint', () => {
    const found = labels(admin, 'stock');
    expect(found[0]).toBe('My stock');
    expect(found.indexOf('Stock value')).toBeLessThan(found.indexOf(found.find((l) => !/stock/i.test(l)) ?? 'none'));
  });

  it('shows only glossary names and menu hints: a banned word typed never comes back', () => {
    for (const term of ['restock', 'stocktake', 'stock take', 'variance', 'credit']) {
      for (const f of findFeatures(featuresFor(everything, { sells: true }), term)) {
        expect(offendingWords(`${f.label} ${f.hint ?? ''}`), `${term}: ${f.label}`).toEqual([]);
      }
    }
  });
});

describe('feature search: the synonym table (issue #551)', () => {
  const routes = Object.keys(router.routesByPath).map((p) => (p.length > 1 ? p.replace(/\/$/, '') : p));

  it('names only real screens', () => {
    for (const to of Object.keys(SYNONYMS)) expect(routes, to).toContain(to.split(/[?#]/)[0]);
  });

  it('opens only real routes: every action, and everything listed with everything on', () => {
    expect(ACTIONS.map((a) => a.to)).toEqual([
      '/staff/retail/catalogue/categories',
      '/staff/retail/expenses/new', '/staff/retail/banking/new', '/staff/retail/savings/new', '/staff/retail/withdrawals/new',
      '/staff/retail/advances/new', '/staff/retail/advances/repay',
      '/staff/retail/settings', // the minimum profit (#1865)
      '/staff/retail/settings', // the low stock number (#1866)
      '/staff/retail/prices-to-check',
      '/staff/retail/reorder',
      '/staff/retail/credit-collector',
      '/staff/retail/catalogue/tidy-names',
      '/staff/users/new', '/staff/lending/members/new', '/staff/lending/applications/new',
      '/staff/lending/performance',
    ]);
    for (const a of ACTIONS) expect(routes, a.to).toContain(a.to);
    for (const f of featuresFor(everything, { sells: true })) expect(routes, f.to).toContain(f.to);
  });

  // Issue #1865: the owner looked for it and did not find it. It is a part of Retail settings, so the entry opens that part.
  it('finds the minimum profit by the words people type for it, for whoever may set it', () => {
    const owner = { ...everything, permissions: [...new Set([...(everything.permissions ?? []), 'retail.price.edit', 'core.settings.manage'])] } as Me;
    for (const term of ['minimum price', 'minimum profit', 'lowest price']) expect(labels(owner, term)[0], term).toBe('Minimum profit by cost');
    const found = findFeatures(featuresFor(owner, { sells: true }), 'minimum profit')[0];
    expect(found && featureKey(found)).toBe('/staff/retail/settings#minimum-profit');
    const noPrices = { ...owner, permissions: (owner.permissions ?? []).filter((p) => p !== 'retail.price.edit') } as Me;
    const noSettings = { ...owner, permissions: (owner.permissions ?? []).filter((p) => p !== 'core.settings.manage') } as Me;
    for (const me of [noPrices, noSettings]) expect(labels(me, 'minimum profit')).not.toContain('Minimum profit by cost');
  });

  it('finds the low stock number by the words people type for it, for whoever may change settings (issue #1866)', () => {
    const owner = { ...everything, permissions: [...new Set([...(everything.permissions ?? []), 'core.settings.manage'])] } as Me;
    const keys = (me: Me, term: string) => findFeatures(featuresFor(me, { sells: true }), term).map(featureKey);
    for (const term of ['low stock', 'running out', 'reorder level']) expect(keys(owner, term), term).toContain('/staff/retail/settings#low-stock');
    const noSettings = { ...owner, permissions: (owner.permissions ?? []).filter((p) => p !== 'core.settings.manage') } as Me;
    expect(keys(noSettings, 'low stock')).not.toContain('/staff/retail/settings#low-stock');
  });

  it('finds each money form on its own page by what people type (issue #1142)', () => {
    expect(labels(everything, 'add expense')).toContain('Add expense');
    expect(labels(everything, 'record expense')).toContain('Add expense');
    expect(labels(everything, 'add banking')).toContain('Add banking');
    expect(labels(everything, 'add savings')).toContain('Add savings');
    expect(labels(everything, 'add withdrawal')).toContain('Add withdrawal');
    expect(labels(everything, 'new advance')).toContain('New advance');
    const repays = { ...everything, permissions: [...(everything.permissions ?? []), 'retail.advance.repay'] } as Me;
    expect(labels(repays, 'repay')).toContain('Repay an advance');
    expect(labels(everything, 'repay')).not.toContain('Repay an advance');
    const noExpense = { ...everything, permissions: (everything.permissions ?? []).filter((p) => p !== 'retail.expense.record') } as Me;
    expect(labels(noExpense, 'add expense')).not.toContain('Add expense');
  });

  it('offers Add an item only with the catalogue permission the Add an item button asks for', () => {
    const withoutManage = { ...everything, permissions: (everything.permissions ?? []).filter((p) => p !== 'retail.catalogue.manage') } as Me;
    expect(labels(everything, 'add an item')).toContain('Add an item');
    expect(labels(withoutManage, 'add an item')).not.toContain('Add an item');
    expect(labels(seller, 'add an item')).not.toContain('Add an item');
  });

  // Issue #1145 (review of #1156): no menu row, so an action of Margins, offered only with the price and the cost permissions.
  it('offers Prices to check as a step of Margins, only with both its permissions', () => {
    expect(labels(admin, 'prices to check')[0]).toBe('Prices to check');
    expect(labels(admin, 'below cost')).toContain('Prices to check');
    expect(paths(admin)).toContain('/staff/retail/margins');
    const without = (p: string) => ({ ...admin, permissions: (admin.permissions ?? []).filter((q) => q !== p) }) as Me;
    expect(labels(without('retail.price.edit'), 'below cost')).not.toContain('Prices to check');
    expect(labels(without('retail.profit.read'), 'below cost')).not.toContain('Prices to check');
    expect(labels(seller, 'prices to check')).not.toContain('Prices to check');
  });

  it('gives every screen of the menu its own everyday words, in lower case', () => {
    for (const f of featuresFor(everything, { sells: true })) expect(f.synonyms.length, f.to).toBeGreaterThan(0);
    for (const words of Object.values(SYNONYMS)) for (const w of words) expect(w).toBe(w.toLowerCase());
    expect(featuresFor(everything, { sells: true }).length).toBeGreaterThan(60);
  });
});
