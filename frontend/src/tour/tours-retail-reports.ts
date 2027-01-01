import type { Me } from '../api/client';
import { capabilityEnabled, type Tour, type TourStep } from './model';
import { canUse, profitInEveryShop } from '../areas/staff/retail/permissions';

// Page tours for retail home, stock moves, usage, restock and the report screens (issue #337). Plain words, short
// sentences, say what to tap. tours-retail-reports.test.tsx renders each page and fails if an anchor is missing.

const SELL = 'retail.sale.create';
const SALES_READ = 'retail.sale.read';
const STOCK_READ = 'retail.stock.read';
const RESTOCK = 'retail.purchase.create';
const USAGE = 'retail.usage.report';
const TRANSFER = 'retail.stock.transfer';
const PROFIT = 'retail.profit.read';
const PRICE_EDIT = 'retail.price.edit';

const held = (me: Me, permission: string) => (me.permissions ?? []).includes(permission);

const retail = (step: Omit<TourStep, 'module'>): TourStep => ({ module: 'retail', ...step });

const rangeStep = (target: string, what: string): TourStep =>
  retail({ id: 'range', target, title: 'Pick the days', body: `Tap here to choose the days, such as This week or Last month. ${what}` });

export const retailHomePage: Tour = {
  id: 'page-retail-home',
  // Version 4 follows the glossary: Buy stock, Count stock, Customers who owe and the other plain words (issue #547).
  // Version 5 says buying price for cost (issue #680).
  // Version 6 words the first step for the grouped list, not a grid of buttons (issue #1026).
  version: 6,
  audience: (me) => (me.permissions ?? []).some((p) => p.startsWith('retail.')),
  autoStart: false,
  page: '/staff/retail',
  steps: [
    retail({ id: 'tiles', target: 'retail-tiles', title: 'Every page in one list', body: 'Tap a row to open that page. You only see the pages you may use, grouped the way your shop works.' }),
    retail({ id: 'sale', target: 'retail-sale', needs: [SELL], optional: true, title: 'Sell', body: 'Tap here when a customer pays. Pick the items, then save the sale.' }),
    retail({ id: 'restock', target: 'retail-restock', needs: [RESTOCK], optional: true, title: 'Buy stock', body: 'Tap here when new goods arrive. Stock goes up and the buying price is saved.' }),
    retail({ id: 'stock', target: 'retail-stock', needs: [STOCK_READ], optional: true, title: 'Check your stock', body: 'Tap here to see how much of each item you hold, shop by shop.' }),
    // ADR-055: a seller sees their own figures; everybody's sales, profit and the value of the stock are the owner's.
    // Issue #428: every figure on the page follows the days picked here, set against the days before.
    retail({ id: 'range', target: 'home-range', needs: [SALES_READ], optional: true, title: 'Pick the days', body: 'Tap Today, 7 days, 30 days, This year, 1 year or All, or Choose days for your own first and last day. Every figure and the chart follow it and are set against the days before. Tap or point at the chart to read one day. Your choice is kept on this phone.' }),
    retail({ id: 'own-sales', target: 'own-sales', needs: [SALES_READ], unless: ['retail.sale.all_sellers'], optional: true, title: 'Your sales', body: 'What you sold in the days you picked, against the days before. Only your own sales are counted. All sales lists them one by one.' }),
  ],
};

export const restockPage: Tour = {
  id: 'page-restock',
  // Version 2 adds the Scan here step (issue #345, ADR-070).
  // Version 3 words the Add the items step for the picker that lists items only while you type (issue #534).
  // Version 4 follows the glossary: Buy stock, Count stock, Customers who owe and the other plain words (issue #547).
  // Version 5 says a line unusual for the item is asked about before saving (issue #353, ADR-093).
  // Version 6 says buying price and selling price (issue #680).
  // Version 7 asks for the supplier last, after the items and before Save, and needed on every purchase, and names Mobile money
  // in How you paid (issue #1045).
  version: 7,
  audience: (me) => held(me, RESTOCK),
  autoStart: false,
  page: '/staff/retail/restock',
  steps: [
    retail({ id: 'search', target: 'restock-search', title: 'Add the items', body: 'Type the start of a word in the name, or the code. Tap each item you bought in the list under the box. Then fill in the buying price, the selling price and how many went to each branch.' }),
    retail({ id: 'scan', target: 'scan-bar', title: 'Scan here', body: 'Or scan each item: with the barcode button in the search on a phone, or in the Scan box. It is added for the branch at the top, and a second scan adds one more.' }),
    retail({ id: 'paid', target: 'restock-paid', title: 'How you paid', body: 'Choose Cash, Mobile money, Bank or On credit. On credit means you pay the supplier later.' }),
    retail({ id: 'supplier', target: 'restock-supplier', title: 'Who supplied it', body: 'Last, pick the supplier you bought from, or add a new one with + Add a supplier. Every purchase needs one.' }),
    retail({ id: 'save', target: 'restock-save', title: 'Save the purchase', body: 'Tap Save the purchase. Stock goes up, and the buying and selling price of each item change to what you typed. If a quantity or unit is unusual for an item, a note beside it asks you to Confirm or Change it first.' }),
  ],
};

export const usagePage: Tour = {
  id: 'page-usage',
  // Version 2 words the Add the items step for the picker that lists items only while you type (issue #534).
  // Version 3 adds the link to Past usage and damage (issue #145).
  // Version 4 adds the items before the reason, adds Scan here and names the button for what it records (issue #1508).
  version: 4,
  audience: (me) => held(me, USAGE),
  autoStart: false,
  page: '/staff/retail/usage',
  steps: [
    retail({ id: 'past', target: 'usage-past', needs: [STOCK_READ], optional: true, title: 'What was used before', body: 'Tap Past usage and damage to see what was used or damaged, by day, branch and item.' }),
    retail({ id: 'kind', target: 'usage-kind', title: 'What happened', body: 'Choose Used in the shop, or Damaged or lost.' }),
    retail({ id: 'search', target: 'usage-search', title: 'Add the items', body: 'Type the start of a word in the name, or the code. Tap the item in the list under the box. It says the price and what is left. Then set the quantity for each item.' }),
    retail({ id: 'scan', target: 'scan-bar', title: 'Scan here', body: 'Or scan each item: with the barcode button in the search on a phone, or in the Scan box. A second scan adds one more.' }),
    retail({ id: 'reason', target: 'usage-reason', title: 'Say why', body: 'Type a short reason. It is kept with the record.' }),
    retail({ id: 'save', target: 'usage-save', title: 'Record it', body: 'Tap Record usage, or Record damage. The items leave your stock.' }),
  ],
};

export const usageHistoryPage: Tour = {
  id: 'page-usage-history',
  // Version 2: opens grouped by year, month and day (issue #1139). Version 3: the days are Today, Week, Month or Custom
  // (issue #1159, review of #1162). Version 4: the branch is chosen in the one place every page has it (issue #1505).
  // Version 5: the days are one button beside the title (issue #1507).
  // Version 6: up to 31 days are listed themselves, with no year and month first (issue #1837).
  // Version 7: says no days it opens on, since the business chooses how its reports open (issue #1861).
  version: 7,
  audience: (me) => held(me, STOCK_READ),
  autoStart: false,
  page: '/staff/retail/usage-history',
  steps: [
    retail({ id: 'days', target: 'usage-history-days', title: 'Pick the days', body: 'Tap here to choose the days.' }),
    retail({ id: 'filters', target: 'usage-history-filters', title: 'Find the record', body: 'Type the start of a word in an item name to see only that item. The branch at the top picks the shop.' }),
    retail({ id: 'list', target: 'usage-history-list', title: 'What was taken out', body: 'Tap a day, then the category and the item. With more than 31 days you choose the year and the month first. Each line says the item, how many, the day and the reason. Choose Flat list to see every line, newest first.' }),
  ],
};

export const pricesAndStockPage: Tour = {
  id: 'page-prices-and-stock',
  version: 1,
  audience: (me) => canUse(me, 'pricesAndStock'),
  autoStart: false,
  page: '/staff/retail/prices-and-stock',
  steps: [
    retail({ id: 'search', target: 'prices-stock-search', title: 'Find an item', body: 'Type the start of a word in the name, the code or the barcode. The list gets shorter as you type.' }),
    retail({ id: 'list', target: 'prices-stock-list', title: 'Quantity and prices', body: 'Each line is one item: how many you have and its prices. Tap it to open the item. With all shops chosen, tap it to see each shop.' }),
  ],
};

export const itemPage: Tour = {
  id: 'page-item',
  // Version 2: Change, and the shop in use first (issue #1472).
  // Version 3: the days are one button (issue #1507).
  // Version 4: how many is the first thing, and Change is at the bottom (issue #1512).
  version: 4,
  audience: (me) => held(me, STOCK_READ),
  autoStart: false,
  page: '/staff/retail/items/$productId',
  steps: [
    retail({ id: 'change', target: 'item-change', needs: ['retail.catalogue.manage'], optional: true, title: 'Change it here', body: 'Tap Change for the quantity at your shop, the name or the selling price.' }),
    retail({ id: 'shops', target: 'item-page-shops', title: 'How many there are', body: 'The large number is what your shop has. The other shops are under it, one line each.' }),
    retail({ id: 'filters', target: 'item-page-filters', title: 'Narrow the list', body: 'Choose one shop, or tap Every day to choose the days, to see only those movements.' }),
    retail({ id: 'moves', target: 'item-page-moves', title: 'Check the count', body: 'Every delivery, sale, move, use, damage and count, newest first. Each line shows what the shop held just after it.' }),
  ],
};

// One sale and one branch at their own address (issue #336).
export const salePage: Tour = {
  id: 'page-sale-record', version: 2, audience: (me) => held(me, SALES_READ), autoStart: false, page: '/staff/retail/sales/$saleId',
  steps: [
    retail({ id: 'record', target: 'sale-page-record', title: 'The sale', body: 'See what was sold, what was paid and what is still owed. Record a payment, share the receipt or take goods back here.' }),
    retail({ id: 'back', target: 'sale-page-back', optional: true, title: 'Every sale', body: 'You came here by a link? Tap See all sales for the list. From the list, Back goes to it.' }),
  ],
};

export const branchPage: Tour = {
  id: 'page-branch', version: 1, audience: (me) => held(me, STOCK_READ), autoStart: false, page: '/staff/retail/branches/$branchId',
  steps: [
    retail({ id: 'kind', target: 'branch-page-kind', title: 'What it is', body: 'Says if the branch is a shop that sells, a store that only holds stock, or keeps no goods.' }),
    retail({ id: 'stock', target: 'branch-page-stock', title: 'Its stock', body: 'Tap See its stock to see what this branch holds now.' }),
    retail({ id: 'links', target: 'branch-page-links', title: 'More about it', body: 'Open what was used or damaged here, or every store and shop side by side.' }),
  ],
};

export const transferPage: Tour = {
  id: 'page-transfer',
  // Version 2 adds the Scan here step (issue #345, ADR-070).
  // Version 3 words the Add the items step for the picker that lists items only while you type (issue #534).
  // Version 4 says a quantity unusual for the item is asked about before saving (issue #353, ADR-093).
  // Version 5 says the branch is chosen at the top, in the one place every page has it (issue #1505).
  version: 5,
  audience: (me) => held(me, TRANSFER) && held(me, STOCK_READ),
  autoStart: false,
  page: '/staff/retail/transfer',
  steps: [
    retail({ id: 'to', target: 'transfer-to', title: 'Where it goes', body: 'The branch chosen at the top is where the stock leaves from. Pick the branch it goes to.' }),
    retail({ id: 'search', target: 'transfer-search', title: 'Add the items', body: 'Type the start of a word in the name, or the code. Tap each item to move in the list under the box.' }),
    retail({ id: 'scan', target: 'scan-bar', title: 'Scan here', body: 'Or scan each item: with the barcode button in the search on a phone, or in the Scan box. It is added, and a second scan adds one more.' }),
    retail({ id: 'items', target: 'transfer-items', title: 'How many', body: 'Type the quantity for each item. You cannot move more than the branch holds.' }),
    retail({ id: 'save', target: 'transfer-save', title: 'Save the move', body: 'Tap Move stock, or Send stock if the other branch must receive it first. If a quantity is unusual for an item, a note beside it asks you to Confirm or Change it first.' }),
  ],
};

export const transfersPage: Tour = {
  id: 'page-transfers',
  version: 1,
  audience: (me) => held(me, STOCK_READ),
  autoStart: false,
  page: '/staff/retail/transfers',
  steps: [
    retail({ id: 'list', target: 'transfers-list', title: 'Every move, newest first', body: 'Tap a move to see its items. Where you may, you can cancel it from there.' }),
    retail({ id: 'new', target: 'transfers-new', needs: [TRANSFER], optional: true, title: 'Move stock', body: 'Tap here to move stock from one branch to another.' }),
  ],
};

export const valuationPage: Tour = {
  id: 'page-valuation',
  // Version 2 trades the Which branch step, now the title of the top bar, for the stock at price in large figures (issue #526).
  // Version 3 says buying price and selling price (issue #680).
  // Version 4 says the branch is chosen at the top, in the one place every page has it (issue #1505).
  // Version 5 also fits someone who sees buying prices and no profit (issue #1652).
  // Version 6: the By item view of What my stock is worth, at its address, with the control of the views (issue #1889).
  version: 6,
  audience: (me) => held(me, STOCK_READ),
  autoStart: false,
  page: '/staff/retail/evaluation/items',
  steps: [
    retail({ id: 'views', target: 'page-views', optional: true, title: 'Choose a view', body: 'See your stock by shop or kind, or item by item.' }),
    retail({ id: 'total', target: 'valuation-total', title: 'What your stock is worth', body: 'The large figure is your stock at the price you sell it, for the branch at the top. If you do not see profit, it is what the stock cost.' }),
    retail({ id: 'figures', target: 'valuation-figures', title: 'By category and item', body: 'See the value at buying price, by category and by item. If you may see profit, you also see the value at selling price and the profit you expect. Tap an item to open it in Stock.' }),
  ],
};

export const profitPage: Tour = {
  id: 'page-profit',
  // Version 2 follows the glossary: Buy stock, Count stock, Customers who owe and the other plain words (issue #547).
  // Version 3: the days are one button beside the title (issue #1507).
  version: 3,
  audience: (me) => held(me, PROFIT),
  autoStart: false,
  page: '/staff/retail/profit',
  steps: [
    rangeStep('profit-range', 'The report shows each day in between.'),
    retail({ id: 'figures', target: 'profit-figures', title: 'Profit for the period', body: 'See sales, cost, usage and the stock count difference for each day. The total is at the top. Tap the link under it to see the sales.' }),
  ],
};

export const eveningReportPage: Tour = {
  id: 'page-evening-report',
  version: 1,
  // Only where the page opens: a business the operator opened it for, and profit read over every shop (issue #1144).
  audience: (me) => held(me, PROFIT) && capabilityEnabled(me, { module: 'retail', key: 'evening_report' }) && profitInEveryShop(me),
  autoStart: false,
  page: '/staff/retail/evening-report',
  steps: [
    retail({ id: 'day', target: 'evening-day', title: 'Pick the day', body: 'Today is shown first. Pick an earlier day to see how it closed.' }),
    retail({ id: 'total', target: 'evening-total', title: 'The day in one look', body: 'Sales of every shop together, how they were paid and the profit. Each is set against the day before and last week.' }),
    retail({ id: 'shops', target: 'evening-shops', title: 'Each shop', body: 'Each shop has its own card: expenses, savings, the cash that should be in the drawer and what was banked.' }),
    retail({ id: 'picture', target: 'evening-picture', title: 'Share it', body: 'Tap Share picture to send this day as one picture on WhatsApp, or Save PDF to keep it.' }),
  ],
};

export const salesAnalysisPage: Tour = {
  id: 'page-sales-analysis',
  // Version 2: the days are one button beside the title (issue #1507).
  version: 2,
  audience: (me) => held(me, SALES_READ),
  autoStart: false,
  page: '/staff/retail/sales-analysis',
  steps: [
    rangeStep('analysis-range', 'Everything below is for these days.'),
    retail({ id: 'options', target: 'analysis-options', title: 'Group and trim', body: 'Group the days by day, week or month. Choose how many rows to show, and what counts as a slow mover.' }),
    retail({ id: 'results', target: 'analysis-results', title: 'Read the results', body: 'See sales over time, best sellers, and sales by branch, category and seller. Tap the sales total to open All sales, or an item to open it in Stock.' }),
  ],
};

export const marginsPage: Tour = {
  id: 'page-margins',
  // Version 2: the days are one button beside the title (issue #1507).
  // Version 3: one part at a time by the chips (issue #1512).
  version: 3,
  audience: (me) => held(me, PROFIT),
  autoStart: false,
  page: '/staff/retail/margins',
  steps: [
    rangeStep('margins-range', 'The margins are for what sold in these days.'),
    retail({ id: 'target', target: 'margins-target', title: 'Your margin target', body: 'Pick the margin you want. Items that sold below it are listed first.' }),
    retail({ id: 'results', target: 'margins-results', title: 'Read the results', body: 'The profit is first. Tap a button under it to see one part: what sold below your target, price changes, by item or by category.' }),
  ],
};

export const stockHealthPage: Tour = {
  id: 'page-stock-health',
  // Version 2 added the slow movers step (issue #414), version 3 the why-low step (issue #412), version 4 the damage and use
  // share for owners (issue #822).
  // Version 5: the days are one button, beside the part they are for (issue #1507).
  // Version 6: one part at a time by the chips (issue #1512).
  version: 6,
  audience: (me) => held(me, STOCK_READ),
  autoStart: false,
  page: '/staff/retail/stock-health',
  steps: [
    rangeStep('health-range', 'It sets the days for used, damaged and missing stock.'),
    retail({ id: 'buy', target: 'health-buy', title: 'When to buy', body: 'Choose how many days of stock is too low, and how many days you want to buy for.' }),
    retail({ id: 'results', target: 'health-results', title: 'What to buy and what is stuck', body: 'See what to reorder, how long each item lasts, and what has not sold for 90 days. Tap a button at the top to see one part. Tap an item to open it in Stock.' }),
    // Issue #412: why a row is on the reorder list, and where its level is set.
    retail({ id: 'why-low', target: 'health-results', title: 'Why it needs buying', body: 'Each item to reorder says why. It is below the minimum you set, or it runs out soon at the pace it sells. Tap Set a level to choose "Warn me when stock is below" for it.' }),
    retail({ id: 'slow', target: 'health-slow', title: 'Slow movers', body: 'Items that sell, but slowly: the months it takes to sell what you hold. If it sells better at another branch, tap Move to send some there. People who may see profit also see the money tied up.' }),
    // Issue #822, ADR-127: only a person who may see profit gets the section, so only they get the step.
    retail({ id: 'damage-share', target: 'health-damage-share', needs: ['retail.profit.read'], optional: true, title: 'Damage and use as a share', body: 'See how much of each item was damaged or used. Each share is out of the stock at the start plus what came in. The highest come first.' }),
  ],
};

export const creditControlPage: Tour = {
  id: 'page-credit-control',
  // Version 2 follows the glossary: Buy stock, Count stock, Customers who owe and the other plain words (issue #547).
  // Version 3: the days are one button, beside the part they are for (issue #1507).
  // Version 4: the By how late view of Customers who owe, at its address, with the control of the views (issue #1889).
  version: 4,
  audience: (me) => held(me, SALES_READ),
  autoStart: false,
  page: '/staff/retail/credit-sales/late',
  steps: [
    retail({ id: 'views', target: 'page-views', optional: true, title: 'Choose a view', body: 'See who owes by customer, by sale or by how late.' }),
    rangeStep('credit-range', 'It chooses which payments are listed. What is owed is always as of today.'),
    retail({ id: 'sort', target: 'credit-sort', title: 'Order the overdue list', body: 'Show the biggest amounts first, or the oldest first.' }),
    retail({ id: 'results', target: 'credit-results', title: 'Who owes you', body: 'See what customers who owe have to pay and how late it is. Tap a buyer to open their account, or the link under the total to see the credit sales.' }),
  ],
};

export const evaluationPage: Tour = {
  id: 'page-evaluation',
  // Version 2: the cards first, the detail closed under them (issue #1248). Version 3: the profit drill under the cards (issue #1255).
  // Version 4: Explain this and Where money is leaking (issue #1152, ADR-195).
  // Version 5: the days are one button beside the title (issue #1507).
  // Version 6: the control of the views, By shop or kind and By item (issue #1889).
  version: 6,
  audience: (me) => held(me, PROFIT),
  autoStart: false,
  page: '/staff/retail/evaluation',
  steps: [
    retail({ id: 'views', target: 'page-views', optional: true, title: 'Choose a view', body: 'See your stock by shop or kind, or item by item.' }),
    rangeStep('evaluation-range', 'It sets the period for the profit made so far.'),
    retail({ id: 'results', target: 'evaluation-results', title: 'Where you stand', body: 'Each shop has a card, and the last card adds them up. First the profit made so far, then what your stock is worth. It is an estimate, not a promise.' }),
    // Issue #1152 (ADR-195): Explain this and Where money is leaking.
    retail({ id: 'explain', target: 'evaluation-explain', optional: true, title: 'Why profit moved', body: 'Tap Explain this to see why profit went up or down against the days before, in a few plain sentences.' }),
    retail({ id: 'leakage', target: 'evaluation-leakage', optional: true, title: 'Where money is leaking', body: 'Things in your own records worth a look, largest money first. Tap one to see the records behind it.' }),
    // Optional: a business with no stock and no sales draws neither the profit drill nor the detail (issues #1248, #1255).
    retail({ id: 'drill', target: 'evaluation-drill', optional: true, title: 'Profit by year, month and day', body: 'Tap a bar or a row to go down from a year to a month, a week and a day. The statement under the chart shows what you made after costs.' }),
    retail({ id: 'basis', target: 'evaluation-basis', optional: true, title: 'Gross or net', body: 'Gross is sales less what the goods cost you. Net also takes off own use and damage, bad debts and expenses.' }),
    retail({ id: 'top', target: 'evaluation-top', optional: true, title: 'Categories and items', body: 'Open a shop under the cards to see its categories, then a category to see its items. Choose how many items to list.' }),
  ],
};

// Issue #1145 (ADR-171): the items whose price fell below cost or the minimum profit, and the one tap that changes them. The page
// is the list alone (ADR-169), so the tour starts on the list.
export const pricesToCheckPage: Tour = {
  id: 'page-prices-to-check',
  version: 1,
  audience: (me) => held(me, PRICE_EDIT) && held(me, PROFIT),
  autoStart: false,
  page: '/staff/retail/prices-to-check',
  steps: [
    retail({ id: 'choose', target: 'prices-check-list', title: 'Prices that are too low', body: 'These items sell below their cost or the minimum profit. Each new price keeps the profit you made before. Untick any to leave.' }),
    retail({ id: 'update', target: 'prices-check-update', title: 'Update the prices', body: 'Tap Update prices. Each item gets its new price. Its price history keeps the change and your name, as for any price change.' }),
  ],
};

// Issue #1151 (ADR-179): who to chase for credit. The page is the list alone (ADR-169); a row opens the reminder and the promise.
export const creditCollectorPage: Tour = {
  id: 'page-credit-collector',
  // Version 2: Record payment is on the buyer (issue #1510).
  version: 2,
  audience: (me) => held(me, 'retail.credit.manage'),
  autoStart: false,
  page: '/staff/retail/credit-collector',
  steps: [
    retail({ id: 'list', target: 'collector-list', title: 'Who to remind first', body: 'The buyer owing most for longest is at the top. Tap a buyer to record a payment. There you also say that they agreed to reminders, write one, or save the day they promised to pay.' }),
    retail({ id: 'send', target: 'collector-rules', title: 'Sent from your phone', body: 'The reminder uses their real balance and goes from your own WhatsApp or texts. Each buyer gets at most one in 3 days, and never after they say stop.' }),
  ],
};

export const RETAIL_REPORT_TOURS: readonly Tour[] = [
  retailHomePage, restockPage, usagePage, usageHistoryPage, pricesAndStockPage, itemPage, salePage, branchPage, transferPage, transfersPage, valuationPage, profitPage, eveningReportPage,
  salesAnalysisPage, marginsPage, stockHealthPage, creditControlPage, evaluationPage, pricesToCheckPage, creditCollectorPage,
];
