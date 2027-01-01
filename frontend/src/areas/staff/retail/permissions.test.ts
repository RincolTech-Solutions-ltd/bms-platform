import { describe, expect, it } from 'vitest';
import { mockMe } from '../../../api/retail-mock';
import { staffMenu } from '../menu';
import { moneyLinks } from '../tabs';
import {
  HOME_GROUPS, INSIDE_A_PAGE, MONEY_SCREENS, SCREENS, WHOLESALE_SCREENS, canOpenAccount, pageOpens, canSeeProfit, canUse, holdsAt, homeGroupOf, savesAsSalesStaff, screensFor, showRetail,
  STEP_OF, VIEWS_OF, type RetailScreen,
} from './permissions';

describe('retail permission gating', () => {
  const sales = mockMe('sales');
  const admin = mockMe('admin');

  it('never offers profit to a sales user, and follows the real permission names', () => {
    expect(canSeeProfit(sales)).toBe(false);
    expect(canUse(sales, 'profit')).toBe(false);
    expect(canUse(sales, 'restock')).toBe(false);
    // Issue #1069 (ADR-158): a seller counts; the count waits for the owner.
    expect(canUse(sales, 'stocktake')).toBe(true);
    // Stock value, even at the selling price, is the owner's figure (ADR-055), so the seller has no Stock value tile.
    // Since V74 the cash book is the till's (ADR-055), so the seeded sales role has no cash book tile.
    expect(screensFor(sales).map((s) => s.screen)).toEqual(['sale', 'buyers', 'creditSales', 'salesHistory', 'orders', 'usage', 'stock', 'pricesAndStock', 'stocktake', 'transfers', 'stockHealth', 'creditControl']);
    expect(canUse(sales, 'transfer')).toBe(false);
  });

  it("offers a seller the Savings screen in Money only while the owner's switch is on (issue #799)", () => {
    expect(canUse({ ...sales, salespeople_see_savings_amount: false }, 'savings')).toBe(false);
    expect(savesAsSalesStaff({ ...sales, salespeople_see_savings_amount: true })).toBe(true);
    expect(canUse({ ...sales, salespeople_see_savings_amount: true }, 'savings')).toBe(true);
    expect(moneyLinks({ ...sales, salespeople_see_savings_amount: true }).map((l) => l.to)).toContain('/staff/retail/savings');
    expect(moneyLinks({ ...sales, salespeople_see_savings_amount: false }).map((l) => l.to)).not.toContain('/staff/retail/savings');
    // Whoever has the till keeps the till's routes; without the right to sell the switch gives nothing.
    expect(savesAsSalesStaff({ ...admin, salespeople_see_savings_amount: true })).toBe(false);
    expect(savesAsSalesStaff({ permissions: ['retail.stock.read'], salespeople_see_savings_amount: true })).toBe(false);
  });

  it('offers the evening report only where the operator opened it, to profit read over every shop (issue #1144)', () => {
    const open = { ...admin, module_capabilities: { retail: ['evening_report'] } };
    expect(canUse(admin, 'eveningReport')).toBe(false);
    expect(canUse(open, 'eveningReport')).toBe(true);
    expect(homeGroupOf('eveningReport')).toBe('money');
    const oneShop = { ...open, permission_scopes: { 'retail.profit.read': { all_branches: false, branch_ids: ['b1'] } } };
    expect(canUse(oneShop, 'eveningReport')).toBe(false);
    const everyShop = { ...open, permission_scopes: { 'retail.profit.read': { all_branches: true } } };
    expect(canUse(everyShop, 'eveningReport')).toBe(true);
    expect(canUse({ ...sales, module_capabilities: { retail: ['evening_report'] } }, 'eveningReport')).toBe(false);
  });

  it('maps each screen to the permission the API route declares', () => {
    const only = (p: string) => screensFor({ permissions: [p] }).map((s) => s.screen);
    expect(only('retail.sale.create')).toEqual(['sale']);
    expect(only('retail.purchase.create')).toEqual(['restock']);
    expect(only('retail.usage.report')).toEqual(['usage']);
    expect(only('retail.stock.read')).toEqual(['stock', 'transfers', 'stockHealth']);
    expect(only('retail.profit.read')).toEqual(['evaluation', 'profit', 'margins']);
    expect(only('retail.sale.read')).toEqual(['creditSales', 'salesHistory', 'creditControl']);
    // ADR-055: the sales analysis and the orders report add up everybody's sales, so they are the owner's.
    expect(screensFor({ permissions: ['retail.sale.read', 'retail.sale.all_sellers'] }).map((s) => s.screen)).toContain('salesAnalysis');
    // Controls name staff and rank them by a rate, so it is its own permission, never a sales read.
    expect(only('retail.controls.read')).toEqual(['controls']);
    // Customer orders (issue #385): the orders and their report are one permission; delivering also needs a sale permission.
    expect(only('retail.order.manage')).toEqual(['orders']);
  });

  it('opens Prices and stock with a stock read and any permission that shows selling prices, never to a storekeeper (issue #1384)', () => {
    const opens = (...p: string[]) => canUse({ permissions: p }, 'pricesAndStock');
    for (const p of ['retail.sale.create', 'retail.price.edit', 'retail.sale.all_sellers', 'retail.profit.read']) {
      expect(opens('retail.stock.read', p), p).toBe(true);
      expect(opens(p), p).toBe(false);
    }
    expect(opens('retail.stock.read', 'retail.stock.transfer', 'retail.stocktake.count')).toBe(false);
  });

  it('opens Prices to check only with the price and the cost permissions, and never as a tile', () => {
    // Issue #1145, ADR-171 decision 3: every row shows the cost, so a price editor who may not see profit is not offered it.
    expect(canUse({ permissions: ['retail.price.edit'] }, 'pricesToCheck')).toBe(false);
    expect(canUse({ permissions: ['retail.profit.read'] }, 'pricesToCheck')).toBe(false);
    expect(canUse({ permissions: ['retail.price.edit', 'retail.profit.read'] }, 'pricesToCheck')).toBe(true);
    expect(SCREENS.map((s) => s.screen)).not.toContain('pricesToCheck');
  });

  it('offers everything to an admin', () => {
    expect(canSeeProfit(admin)).toBe(true);
    // The one addition for the trade slices (#192) is the Retail settings tile, the administrator's way to switch
    // features on. The tile of a capability (Branch roles) is absent while the capability is off.
    expect(screensFor(admin).map((s) => s.screen)).toEqual(
      [
        'sale', 'creditSales', 'salesHistory', 'orders', 'ordersReport', 'restock', 'usage', 'stock', 'pricesAndStock', 'stocktake', 'quickAdd', 'transfer', 'transfers', 'evaluation', 'profit',
        'salesAnalysis', 'margins', 'stockHealth', 'controls', 'catalogue',
        'banking', 'savings', 'expenses', 'withdrawals', 'advances', 'closeDay', 'cashSummary', 'momoMatch', 'bankingReport', 'expensesReport', 'expenseSetup',
        // Paying suppliers and what is owed need no capability (issue #557): they pay what Buy stock bought on credit.
        'supplierPayments', 'supplierPayables',
        'settings',
      ],
    );
  });

  // Issue #1889: one row for what the stock is worth, open to whoever may use one of its views, each view keeping its own rights.
  it('lists What my stock is worth once, for whoever may use one of its views', () => {
    const rows = (...p: string[]) => screensFor({ permissions: p }).map((s) => s.screen).filter((s) => s === 'evaluation' || s === 'valuation');
    expect(rows('retail.profit.read', 'retail.stock.read')).toEqual(['evaluation']);
    expect(rows('retail.profit.read')).toEqual(['evaluation']);
    const costs = { permissions: ['retail.stock.read', 'retail.cost.read', 'retail.sale.create'] };
    expect(rows(...costs.permissions)).toEqual(['evaluation']);
    expect(canUse(costs, 'evaluation')).toBe(false);
    expect(canUse(costs, 'valuation')).toBe(true);
    expect(rows('retail.stock.read', 'retail.sale.create')).toEqual([]);
    expect(INSIDE_A_PAGE.has('valuation')).toBe(true);
    expect(pageOpens(costs, 'evaluation')).toBe(true);
  });

  it('shows each cash book tile only with its permission', () => {
    const only = (...p: string[]) => screensFor({ permissions: p }).map((s) => s.screen);
    // Savings and banking close the till (ADR-055): they need the till too.
    expect(only('retail.savings.record')).toEqual([]);
    expect(only('retail.savings.record', 'retail.till.close')).toEqual(['savings']);
    expect(only('retail.banking.record', 'retail.till.close')).toEqual(['banking']);
    expect(only('retail.expense.record')).toEqual(['expenses']);
    expect(only('retail.withdrawal.record')).toEqual(['withdrawals']);
    expect(only('retail.advance.create')).toEqual(['advances']);
    expect(only('retail.advance.repay')).toEqual(['advances']);
    // The lists and reports need the cash book read; setting up the lists needs expense.manage as well.
    expect(only('retail.cashbook.read')).toEqual(['bankingReport', 'expensesReport']);
    // Issue #1147: Check mobile money is the till's, as the Cash summary and Close the day (#1511) are.
    expect(only('retail.cashbook.read', 'retail.till.close')).toEqual(['closeDay', 'cashSummary', 'momoMatch', 'bankingReport', 'expensesReport']);
    expect(only('retail.expense.manage')).toEqual([]);
    expect(only('retail.expense.manage', 'retail.cashbook.read')).toEqual(['bankingReport', 'expensesReport', 'expenseSetup']);
    expect(only('retail.cashbook.void', 'retail.savings.overwrite', 'retail.profit.read')).toEqual(['evaluation', 'profit', 'margins']);
  });

  it('gives the cashier the cash book screens that record, and none that need profit or setup', () => {
    const cashier = mockMe('cashier');
    expect(canSeeProfit(cashier)).toBe(false);
    expect(canUse(cashier, 'savings')).toBe(true);
    expect(canUse(cashier, 'banking')).toBe(true);
    expect(canUse(cashier, 'expenses')).toBe(true);
    expect(canUse(cashier, 'withdrawals')).toBe(false);
    expect(canUse(cashier, 'advances')).toBe(false);
    expect(canUse(cashier, 'expenseSetup')).toBe(false);
  });

  it('needs stock read as well as commit for a stock-take', () => {
    expect(canUse({ permissions: ['retail.stocktake.commit'] }, 'stocktake')).toBe(false);
  });

  it('offers Move stock only with retail.stock.transfer and stock read', () => {
    expect(canUse({ permissions: ['retail.stock.transfer'] }, 'transfer')).toBe(false);
    expect(canUse({ permissions: ['retail.stock.transfer', 'retail.stock.read'] }, 'transfer')).toBe(true);
  });

  it('shows the Retail menu only with the module and a retail permission', () => {
    expect(showRetail(sales)).toBe(true);
    expect(showRetail({ permissions: ['lending.members.read'] })).toBe(false);
    expect(showRetail({ permissions: [] })).toBe(false);
    expect(showRetail({ permissions: ['retail.sale.create'], modules: ['lending'] })).toBe(false);
    expect(showRetail({ permissions: ['retail.sale.create'], modules: ['retail'] })).toBe(true);
  });
});

// Review of #1082: Cartons and boxes leads to the item's pack section, drawn only for retail.catalogue.manage; Items itself needs
// that permission with retail.stock.read, so someone who only reads stock is offered neither the row nor the Items screen.
describe('who is offered Cartons and boxes (issue #1080)', () => {
  const packsOn = (permissions: string[]) => ({ ...mockMe('admin'), permissions, module_capabilities: { retail: ['units'] } });
  const packsRow = (me: ReturnType<typeof mockMe>) => staffMenu(me, { sells: true }).find((g) => g.id === 'prices')?.links.map((l) => l.label) ?? [];

  it('offers it to someone who may add a pack, and not to someone who only reads stock', () => {
    expect(packsRow(packsOn(['retail.stock.read', 'retail.catalogue.manage']))).toEqual(['Cartons and boxes']);
    const reader = packsOn(['retail.stock.read']);
    expect(canUse(reader, 'products')).toBe(false);
    expect(packsRow(reader)).toEqual([]);
  });
});

// The shop rows of the staff menu (issue #564): every page the session may use, by the same rules as the screens, with no cap.
describe('the shop rows of the staff menu', () => {
  const rows = (me: ReturnType<typeof mockMe>) => staffMenu(me, { sells: true }).map((g) => [g.id, g.links.map((l) => l.label)]);

  it('gives an administrator every row of Today, Stock and Money', () => {
    expect(rows(mockMe('admin'))).toEqual([
      ['home', ['Home', 'How do I...?']],
      ['today', ['Sell', 'Orders']],
      ['stock', ['My stock', 'Prices and stock', 'Buy stock', 'Count stock', 'Quick add', 'Move stock', 'Items and categories']],
      ['money', ['Cash book', 'Expenses', 'Customers who owe', 'Credit sales', 'What I owe suppliers', 'Shop savings', 'Advances']],
      ['prices', []],
      ['wholesale', []],
      ['lending', []],
      ['business', ['Retail', 'Controls', 'Business set-up']],
    ]);
  });

  it('gives a cashier the cash book rows their permissions allow', () => {
    expect(rows(mockMe('cashier'))).toEqual([
      ['home', ['Home', 'How do I...?']],
      ['today', ['Sell', 'Orders']],
      ['stock', ['My stock', 'Prices and stock', 'Count stock']],
      ['money', ['Cash book', 'Expenses', 'Customers who owe', 'Credit sales', 'Shop savings']],
      ['prices', []],
      ['wholesale', []],
      ['lending', []],
      ['business', ['Retail']],
    ]);
  });

  // Pages without a row of their own (Usage, Banking, Withdrawals, Advances, Customer accounts and the rest) stay one tap from the
  // menu: Retail opens the Retail page, whose grouped rows are every shop page the session may use (ADR-086 decision 3, issue #1026).
  it.each(['admin', 'cashier', 'sales'])('leaves no shop page out of reach for %s: a row of its own, or a row behind Retail', (role) => {
    const me = mockMe(role);
    const rows = staffMenu(me, { sells: true }).flatMap((g) => g.links.map((l) => l.to));
    expect(rows).toContain('/staff/retail');
    const homeRows = screensFor(me, { sells: true }).map((s) => s.path);
    const allowed = SCREENS.filter((s) => canUse(me, s.screen));
    // Issue #1889: a view is reached through the row of its page.
    const pageOf = (screen: RetailScreen) => SCREENS.find((p) => p.screen === (STEP_OF[screen] ?? Object.entries(VIEWS_OF).find(([, views]) => views?.includes(screen))?.[0] ?? screen))?.path ?? '';
    for (const s of allowed) expect(rows.includes(pageOf(s.screen)) || homeRows.includes(pageOf(s.screen)), s.screen).toBe(true);
    for (const screen of ['usage', 'banking', 'withdrawals', 'advances', 'customerAccounts'] as const) {
      if (canUse(me, screen)) expect(homeRows, screen).toContain(SCREENS.find((s) => s.screen === screen)?.path);
    }
  });

  it('gives a seller without the cash book only the rows they may open', () => {
    // ADR-055: the seeded sales role has no cash book.
    expect(rows(mockMe('sales'))).toEqual([
      ['home', ['Home', 'How do I...?']],
      ['today', ['Sell', 'Orders']],
      ['stock', ['My stock', 'Prices and stock', 'Count stock']],
      ['money', ['Customers who owe', 'Credit sales']],
      ['prices', []],
      ['wholesale', []],
      ['lending', []],
      ['business', ['Retail']],
    ]);
  });
});

describe('a permission held at a branch (issue #195)', () => {
  const me = {
    permissions: ['retail.price.override'],
    permission_scopes: { 'retail.price.override': { all_branches: false, branch_ids: ['b1'] } },
    branches: [{ id: 'b1' }, { id: 'b2' }],
  };
  it('is held at the branches of its scope and not at the others, as the server decides', () => {
    expect(holdsAt(me, 'retail.price.override', 'b1')).toBe(true);
    expect(holdsAt(me, 'retail.price.override', 'b2')).toBe(false);
    expect(holdsAt(me, 'retail.price.override', undefined)).toBe(true);
    expect(holdsAt(me, 'retail.pricelist.use', 'b1')).toBe(false);
  });
});

describe('customer accounts (issue #196)', () => {
  const caps = (me: ReturnType<typeof mockMe>, on: boolean) => ({ ...me, module_capabilities: { retail: on ? ['customer_accounts'] : [] } });

  it('shows the Customer accounts tile to the administrator who sets limits, and only while the feature is on', () => {
    expect(canUse(caps(mockMe('admin'), true), 'customerAccounts')).toBe(true);
    expect(canUse(caps(mockMe('admin'), false), 'customerAccounts')).toBe(false);
    expect(canUse(caps(mockMe('sales'), true), 'customerAccounts')).toBe(false);
    expect(screensFor(caps(mockMe('sales'), true)).map((s) => s.screen)).toEqual(screensFor(caps(mockMe('sales'), false)).map((s) => s.screen));
  });

  it('opens a buyer\'s account to whoever reads sales, while the feature is on', () => {
    expect(canOpenAccount(caps(mockMe('sales'), true))).toBe(true);
    expect(canOpenAccount(caps(mockMe('sales'), false))).toBe(false);
    expect(canOpenAccount({ permissions: ['retail.stock.read'], module_capabilities: { retail: ['customer_accounts'] } })).toBe(false);
  });
});

// JUSTIFICATION-A3: issue #1026's new grouping (homeGroupOf) is untested without this; no existing describe block covers it.
// The Retail page's groups: every screen falls in exactly one group, or none for a wholesale screen (its own Wholesale
// heading instead), and the Money group is always the same screens as MONEY_SCREENS, so the two stay in step.
describe('the Retail home groups', () => {
  it('gives every non-wholesale screen one of the named groups, and no group to a wholesale screen', () => {
    for (const s of SCREENS) {
      if (WHOLESALE_SCREENS.includes(s.screen)) {
        expect(homeGroupOf(s.screen), s.screen).toBeUndefined();
      } else {
        expect(HOME_GROUPS.map((g) => g.id), s.screen).toContain(homeGroupOf(s.screen));
      }
    }
  });

  it('puts the same screens under Money here as the phone\'s Money tab lists, and no others', () => {
    for (const screen of MONEY_SCREENS) {
      if (!WHOLESALE_SCREENS.includes(screen)) expect(homeGroupOf(screen), screen).toBe('money');
    }
    // The other direction: nothing lands under Money that MONEY_SCREENS does not also list (a review of issue #1026
    // caught a HOME_GROUP entry that claimed Money for a screen MONEY_SCREENS never names).
    for (const s of SCREENS) {
      if (homeGroupOf(s.screen) === 'money') expect(MONEY_SCREENS, s.screen).toContain(s.screen);
    }
  });
});
