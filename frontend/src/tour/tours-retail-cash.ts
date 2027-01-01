import type { Me } from '../api/client';
import type { Tour, TourStep } from './model';

// Page tours for the retail catalogue lists, the cash book and the buyers pages (issue #337). Each is a page tour for whoever may
// open the page; a step that needs more carries its own permission or is optional. Plain words, short sentences, say what to tap.
// tours-retail-cash.test.tsx renders each page and fails if an anchor is missing.

const CATALOGUE = 'retail.catalogue.manage';
const STOCK_READ = 'retail.stock.read';
const PURCHASE = 'retail.purchase.create';
const CUSTOMER = 'retail.customer.manage';
const SALE_READ = 'retail.sale.read';
const PRICE_EDIT = 'retail.price.edit';
const BANKING = 'retail.banking.record';
const EXPENSE_RECORD = 'retail.expense.record';
const EXPENSE_MANAGE = 'retail.expense.manage';
const CASHBOOK_READ = 'retail.cashbook.read';
const TILL = 'retail.till.close';
const PROFIT = 'retail.profit.read';
const WITHDRAWAL = 'retail.withdrawal.record';
const ADVANCE_CREATE = 'retail.advance.create';
const ADVANCE_REPAY = 'retail.advance.repay';
const SAVINGS = 'retail.savings.record';
const BRANCH_ROLE = 'retail.branch_role.manage';
const PRICELIST = 'retail.pricelist.manage';
const CREDIT_MANAGE = 'retail.credit.manage';

const held = (me: Me, permission: string) => (me.permissions ?? []).includes(permission);
const capable = (me: Me, capability: string) => (me.module_capabilities?.['retail'] ?? []).includes(capability);

/** A step of the retail module. */
const step = (s: Omit<TourStep, 'module'>): TourStep => ({ module: 'retail', ...s });

export const productsPage: Tour = {
  id: 'page-products',
  // Version 5 says what an item is counted in, as the item form now does (issue #547); version 6 that the category comes first and
  // the item code is made from it (issue #493).
  // Version 7: the app always makes the item code, never typed (issue #562).
  // Version 8: the search and the category chips come first, and on a phone an item is a row that opens it (issue #690).
  // Version 9: the item's unit is its single unit (issue #709, ADR-110).
  // Version 10: the filter says Deleted only and Show deleted too, the old app's words (issue #830).
  // Version 11: on a phone the categories and Show are chips and a sheet, and the + adds (issue #1402).
  // Version 12: the quantity, the name and the price change in one sheet (issue #1472).
  // Version 13: the item's button on a laptop is Change, as everywhere else, no longer Edit (issue #1876).
  version: 13,
  audience: (me) => held(me, CATALOGUE) && held(me, STOCK_READ),
  autoStart: false,
  page: '/staff/retail/catalogue/products',
  steps: [
    step({ id: 'search', target: 'product-search', title: 'Find an item', body: 'Type a name, a code, a barcode or a category. The list narrows as you type. Tap a category under the box to see only its items. On a phone, Filter in the box has the rest. Nothing found? Tap Add it.' }),
    step({ id: 'add', target: 'product-add', title: 'Add an item', body: 'Tap here to add something you sell. On a phone it opens Quick add, and Add an item with more details is there. Pick the category first, then type the name, choose its single unit, such as piece, and type the price. The app gives it the next code of the category, such as BLB-0001: you never type one. Adding from the category\'s own page saves picking the category.' }),
    step({ id: 'sizes', target: 'product-add-sizes', title: 'Sizes and colours', body: 'Sell one design in several sizes or prints? Tap here and type the sizes and the colours once. Each one gets its own price, stock and item code.' }),
    step({ id: 'join', target: 'product-join-sizes', title: 'One item per size?', body: 'If you typed each size as its own item, tap here to join them. Each keeps its stock and history.' }),
    step({ id: 'filters', target: 'product-filters', title: 'Narrow the list', body: 'Choose Deleted only or Show deleted too to see items you no longer sell.' }),
    step({ id: 'edit', target: 'product-list', title: 'Change an item', body: 'Tap an item on a phone, or Change on a laptop, to change its name, category or single unit. Moving it to another category keeps its item code. Tap My stock to see how much of it you hold.' }),
    // Issue #412: the low-stock level is on the item's page, under Edit.
    step({ id: 'minimum', target: 'product-list', title: 'Warn me when stock is below', body: 'Open an item to set when you are told it is running low. On a phone tap the item; on a laptop tap Change. Set one level for every shop and store, or a different one for a shop. With no level, you are told when it would run out within 14 days.' }),
    step({ id: 'price', target: 'product-list', needs: [PRICE_EDIT], optional: true, title: 'Change a price', body: 'Open an item and tap Change quantity, name or price. On a laptop, Change price is also in the list. The old price stays in its history, so earlier sales keep the price they were made at.' }),
  ],
};

/** Issue #384: making an item with sizes and colours. */
export const sizesNewPage: Tour = {
  id: 'page-sizes-new',
  // Version 2 follows the glossary: Buy stock, Count stock, Customers who owe and the other plain words (issue #547).
  // Version 3: the app always makes the item code, never typed (issue #562).
  // Version 4: the item's unit is its single unit (issue #709, ADR-110).
  version: 4,
  audience: (me) => held(me, CATALOGUE) && held(me, STOCK_READ),
  autoStart: false,
  page: '/staff/retail/catalogue/products/sizes/new',
  steps: [
    step({ id: 'name', target: 'sizes-name', title: 'Name it once', body: 'Type what it is called, the category, its single unit and the price. Every size and colour starts from these, and the app gives each its item code.' }),
    step({ id: 'options', target: 'sizes-options', title: 'Sizes and colours', body: 'Type the sizes, then the colours or prints, each list separated by commas. Every size comes in every colour.' }),
    step({ id: 'preview', target: 'sizes-preview', title: 'Check the list', body: 'Each one shows its code and price. Change a price here if a bigger size costs more.' }),
    step({ id: 'save', target: 'sizes-save', title: 'Make them', body: 'Tap here. Each size and colour is then an item you can sell, buy, move and count on its own.' }),
  ],
};

/** Issue #384: items kept apart, one per size, joined as the sizes of one item. */
export const sizesJoinPage: Tour = {
  id: 'page-sizes-join',
  // Version 2 words the Pick step for the picker that lists items only while you type (issue #534).
  // Version 3 follows the glossary: Buy stock, Count stock, Customers who owe and the other plain words (issue #547).
  // Version 4 follows the three steps: pick the items, name the item, check the sizes (issue #707).
  version: 4,
  audience: (me) => held(me, CATALOGUE) && held(me, STOCK_READ),
  autoStart: false,
  page: '/staff/retail/catalogue/products/sizes/join',
  steps: [
    step({ id: 'pick', target: 'join-pick', title: '1. Pick the items', body: 'Type the start of a word in a name and tick each item that is one size. Tick 2 or more.' }),
    step({ id: 'name', target: 'join-name', title: '2. Name the item', body: 'The app suggests the words the items share, such as Twin cable. Change it if customers call it something else.' }),
    step({ id: 'list', target: 'join-list', title: '3. Check the sizes', body: 'Each item shows the size the app found in its name. Change any that are wrong.' }),
    step({ id: 'save', target: 'join-save', title: 'Put them together', body: 'Tap here. They now show together as one item, and sell and buy as before.' }),
  ],
};

/** Issue #384: the page of an item with sizes and colours. */
export const sizesPage: Tour = {
  id: 'page-sizes',
  // Version 3 follows the glossary: Buy stock, Count stock, Customers who owe and the other plain words (issue #547).
  // Version 4: the app always makes the item code, never typed (issue #562).
  // Version 5: several photos, a photo per colour and the full-screen view (issue #1196, ADR-184).
  version: 5,
  audience: (me) => held(me, CATALOGUE) && held(me, STOCK_READ),
  autoStart: false,
  page: '/staff/retail/catalogue/products/sizes/$familyId',
  steps: [
    step({ id: 'photo', target: 'family-photo', title: 'Photos', body: 'Add up to 8 photos, and a photo of each colour. The first shows in the item list and on Sell. Tap a photo to see it full screen.' }),
    step({ id: 'stock', target: 'family-stock', title: 'All its stock', body: 'This is the stock of every size and colour together, in each shop and store you can see.' }),
    step({ id: 'variants', target: 'family-variants', title: 'Each size and colour', body: 'Each one has its own code, price and stock. Tap Change price for one size, or Change to fix its size or colour. Codes never change.' }),
    step({ id: 'add', target: 'family-add', title: 'Add more', body: 'Type a new size or a new print. It is made in every colour or size the item has, at the price of the first one.' }),
    step({ id: 'links', target: 'family-links', title: 'Sell and buy stock', body: 'Record a sale, buy stock or move stock as usual: look for the name with the size and colour.' }),
  ],
};

export const categoriesPage: Tour = {
  id: 'page-categories',
  // Version 3: the app always makes the item code, never typed (issue #562).
  // Version 4: Delete and Show deleted, the old app's words (issue #830).
  version: 4,
  audience: (me) => held(me, CATALOGUE) && held(me, STOCK_READ),
  autoStart: false,
  page: '/staff/retail/catalogue/categories',
  steps: [
    step({ id: 'add', target: 'named-add', title: 'Add a category', body: 'Tap here and type a name, such as Bulbs. The app makes the code start from the name, such as BLB, and shows it. The category\'s page can change it.' }),
    step({ id: 'list', target: 'named-list', title: 'Open a category', body: 'Tap Open to see its items and add new ones there. Tap Rename to fix a name. Tap Delete to hide one you no longer use; old items keep it, and Show deleted brings it back.' }),
  ],
};

/** Issue #1207 (ADR-186): Tidy my names, the owner's review of duplicate categories and untidy names. */
export const tidyNamesPage: Tour = {
  id: 'page-tidy-names',
  version: 1,
  audience: (me) => held(me, CATALOGUE) && held(me, 'core.settings.manage'),
  autoStart: false,
  page: '/staff/retail/catalogue/tidy-names',
  steps: [
    step({ id: 'list', target: 'tidy-list', title: 'Suggested changes', body: 'Categories that are the same, such as Hotplate and Hotplates, and names to tidy, such as POWER BANK. Tick the ones you want.' }),
    step({ id: 'apply', target: 'tidy-apply', title: 'Apply the ticked ones', body: 'Only ticked rows change. A merged category is switched off, never deleted; its items move and keep their codes and history.' }),
  ],
};

/** Issue #493: one category, its items and Add an item there; the item code is made from the category. */
export const categoryPage: Tour = {
  id: 'page-category',
  // Version 2: the app always makes the item code, never typed (issue #562).
  // Version 3: the item's button is Change, no longer Edit (issue #1876).
  version: 3,
  audience: (me) => held(me, CATALOGUE) && held(me, STOCK_READ),
  autoStart: false,
  page: '/staff/retail/catalogue/categories/$categoryId',
  steps: [
    step({ id: 'codes', target: 'category-codes', title: 'Item codes', body: 'Every item added here gets a code that starts with the category\'s letters, such as BLB-0001, BLB-0002. You never have to make one up.' }),
    step({ id: 'add', target: 'category-add-item', title: 'Add an item here', body: 'Tap here to add an item to this category. There is no category to pick: it goes here, and the app gives it the next number.' }),
    step({ id: 'prefix', target: 'category-prefix', title: 'Change the letters', body: 'Tap here to change the code start. New items use the new letters. Items made before keep their codes.' }),
    step({ id: 'items', target: 'category-items', title: 'Its items', body: 'These are the items in this category. Tap Change on one to change it, or to move it to another category. It keeps its code.' }),
  ],
};

export const unitsPage: Tour = {
  id: 'page-units',
  // Version 2: the page is in two parts, Single units and Packages (issue #709, ADR-110).
  // Version 3: Delete and Show deleted, the old app's words (issue #830).
  version: 3,
  audience: (me) => held(me, CATALOGUE) && held(me, STOCK_READ),
  autoStart: false,
  page: '/staff/retail/catalogue/units',
  steps: [
    step({ id: 'add', target: 'named-add', title: 'Single units and packages', body: 'Your shop already has the usual ones, such as piece, kg, dozen and box. A single unit is one thing a customer can buy on its own. A package holds single units. Add your own here and under Packages.' }),
    step({ id: 'list', target: 'named-list', title: 'Rename or delete', body: 'Tap Rename to fix a name. Tap Delete to hide one you no longer use; old items keep it, and Show deleted brings it back. Tap Items to see them.' }),
  ],
};

export const suppliersPage: Tour = {
  id: 'page-suppliers',
  // Version 2 follows the glossary: Buy stock, Count stock, Customers who owe and the other plain words (issue #547).
  // Version 3 adds the search and the supplier's own page (issue #820).
  // Version 4: each supplier is one row that opens; Call, Text and WhatsApp are on its page (issue #1513).
  version: 4,
  audience: (me) => held(me, CATALOGUE) && held(me, PURCHASE),
  autoStart: false,
  page: '/staff/retail/catalogue/suppliers',
  steps: [
    step({ id: 'add', target: 'person-add', optional: true, title: 'Add a supplier', body: 'Tap here and type the name. A phone, email, payment terms and the other details are optional. You pick a supplier when you buy stock.' }),
    step({ id: 'search', target: 'person-search', title: 'Find a supplier', body: 'Type a name, a phone number or a supplier type, such as Wholesaler. The list narrows as you type.' }),
    step({ id: 'list', target: 'person-list', title: 'Your suppliers', body: 'Each row shows the type and the last delivery. Tap a supplier to call or pay them, and to see their details and deliveries.' }),
  ],
};

// JUSTIFICATION-A3: a page tour for the new supplier page (issue #820), of the same shape as the page tours around it.
export const supplierPage: Tour = {
  id: 'page-supplier',
  // Version 2: Edit and Switch off are rows at the end of the page (issue #1513).
  version: 2,
  audience: (me) => held(me, CATALOGUE) && held(me, PURCHASE),
  autoStart: false,
  page: '/staff/retail/catalogue/suppliers/$supplierId',
  steps: [
    step({ id: 'details', target: 'supplier-details', title: 'The details', body: 'The type, phone, email, address, payment terms and notes, the day the supplier was added and the last delivery. The last delivery comes from your purchases, so you never type it.' }),
    step({ id: 'contact', target: 'supplier-contact', title: 'Reach them', body: 'Tap Call, Text or WhatsApp for the phone, Email to write, or Website to open their page.' }),
    step({ id: 'edit', target: 'supplier-edit', optional: true, title: 'Edit or switch off', body: 'Tap Edit at the end of the page to change any detail. Tap Switch off for a supplier you no longer use. Past purchases keep it.' }),
    step({ id: 'deliveries', target: 'supplier-deliveries', title: 'Deliveries', body: 'Every purchase from this supplier, the newest first. Tap one to open it.' }),
  ],
};

export const buyersPage: Tour = {
  id: 'page-buyers',
  // Version 2 follows the glossary: Buy stock, Count stock, Customers who owe and the other plain words (issue #547).
  // Version 3: on a phone a tap on a customer opens the rest, and the + adds one (issue #1402).
  // Version 4: Record payment is on the customer (issue #1510).
  version: 4,
  audience: (me) => held(me, CUSTOMER) && held(me, SALE_READ),
  autoStart: false,
  page: '/staff/retail/catalogue/buyers',
  steps: [
    step({ id: 'add', target: 'person-add', optional: true, title: 'Add a customer', body: 'Tap here and type the name and a phone number. A credit sale needs a customer from this list.' }),
    step({ id: 'search', target: 'person-search', title: 'Find a buyer', body: 'Type a name or a phone number. The list narrows as you type.' }),
    step({ id: 'list', target: 'person-list', title: 'What each buyer owes', body: 'You see what each buyer owes. On a phone, tap the buyer first. Tap Record payment when they pay you, or Edit to fix a name or phone. If customer accounts are on, Open account shows their limit and their statement.' }),
  ],
};

export const importPage: Tour = {
  id: 'page-import',
  // Version 3 shows Let the app make the codes (owner decision D45, issue #562); version 4 the setup helper's box (issue #626);
  // version 5 Add many items, the rows typed or pasted, for an owner too (issue #870). The file's steps show once From a file
  // is chosen, so they are optional.
  version: 5,
  audience: (me) => held(me, CATALOGUE) && held(me, STOCK_READ),
  autoStart: false,
  page: '/staff/retail/catalogue/import',
  steps: [
    step({ id: 'mode', target: 'import-mode', title: 'Type, paste or a file', body: 'Type or paste your items as a list, or choose From a file for a CSV file.' }),
    step({ id: 'paste-list', target: 'add-many-paste', title: 'Paste a list', body: 'Copied a list from Excel, Google Sheets or WhatsApp? Tap Paste a list, paste it, then tap Fill the rows.' }),
    step({ id: 'rows', target: 'add-many-rows', title: 'One item on each row', body: 'Type the name, the prices and how many you have now. Enter takes you to the next box. A row with a problem says what to fix.' }),
    step({ id: 'save', target: 'add-many-save', title: 'Save them all', body: 'Tap Save the list. Every good row is saved at once, with its stock at the shop at the top. Rows that need a look stay here.' }),
    step({ id: 'format', target: 'import-note', optional: true, title: 'Get the file ready', body: 'The first row names the columns. Then put one item on each row. Leave a code empty and the app gives the next code of its category. Nothing is saved until you add the items.' }),
    step({ id: 'helper', target: 'import-helper', optional: true, title: 'Let the app read your list', body: 'Type your items, take a photo of your stock book or choose a file. The app fills in the rows for you to check. Nothing is added until you tap Add.' }),
    step({ id: 'file', target: 'import-file', optional: true, title: 'Choose your file', body: 'Tap here and pick a CSV file saved as UTF-8.' }),
    step({ id: 'paste', target: 'import-text', optional: true, title: 'Or paste the rows', body: 'You can also paste the rows straight into this box.' }),
    step({ id: 'make-codes', target: 'import-make-codes', optional: true, title: 'Let the app make the codes', body: 'Tick this to give every item the next code of its category. Without the tick, the codes in your file are kept.' }),
    step({ id: 'check', target: 'import-check', optional: true, title: 'Check it first', body: 'Tap Check the file. You see what would be added and which rows have a problem. When all is well, an Add button appears.' }),
  ],
};

export const shopSetupPage: Tour = {
  id: 'page-shop-setup',
  version: 1,
  audience: (me) => held(me, CATALOGUE) && held(me, STOCK_READ),
  autoStart: false,
  page: '/staff/retail/catalogue/set-up',
  // The list and Add these show only once a kind of shop is chosen, so those two steps point at no part of the page.
  steps: [
    step({ id: 'type', target: 'setup-type', title: 'What kind of shop is it?', body: 'Tap the kind of shop closest to yours. Something else gives just the common units.' }),
    step({ id: 'list', title: 'Untick what you do not sell', body: 'Each category, unit and pack is ticked. Untick what you do not want. For a pack, change the usual size and say if you buy it, sell it or both.' }),
    step({ id: 'add', title: 'Add these', body: 'Tap Add these. Names your shop has already are left as they are, so you can run it again safely.' }),
  ],
};

export const labelsPage: Tour = {
  id: 'page-labels',
  // Version 2 words the Choose step for the picker that lists items only while you type (issue #534).
  version: 2,
  audience: (me) => held(me, CATALOGUE) && held(me, STOCK_READ),
  autoStart: false,
  page: '/staff/retail/catalogue/labels',
  steps: [
    step({ id: 'pick', target: 'labels-pick', title: 'Choose the items', body: 'Type the start of a word in the name of each item and tap it in the list under the box. Set how many labels you want of each.' }),
    step({ id: 'make', target: 'labels-make', title: 'Items without a barcode', body: 'An item with no barcode gets one made for it when you tap Make the labels. A scan then finds it.' }),
    step({ id: 'print', target: 'labels-print', title: 'Print', body: 'Tap Print and choose A4. The sheet has 24 labels, each with the name, the price and the barcode.' }),
  ],
};

export const bankingPage: Tour = {
  id: 'page-banking',
  // Version 2: the list alone; the form is on its own page behind the round + (issue #1142). Version 3: Group by is a small
  // icon at the right of the dates (issue #1159, review of #1162).
  // Version 4: on a phone Group by is one tap, with More choices for the rest (issue #1444).
  // Version 5: the button says its name in the bar at the bottom, no round + any more (issue #1506).
  // Version 6: the days are one button beside the title (issue #1507).
  // Version 7: the total and the newest day first, and Void inside the record (issue #1513). Version 8: says nothing of what the list
  // opens on, since the business chooses it (issue #1868).
  version: 8,
  audience: (me) => held(me, BANKING),
  autoStart: false,
  page: '/staff/retail/banking',
  steps: [
    step({ id: 'records', target: 'banking-records', needs: [CASHBOOK_READ], optional: true, title: 'Banking records', body: 'Each row is a record, a day, a shop, a year or a month, with what was banked. Tap a row to open it. Tap the Group by icon at the right for day by day, or to go by shop, year and month. For a mistake, open the record, tap Void at its end and give the reason.' }),
    step({ id: 'add', target: 'banking-add-link', title: 'Add banking', body: 'Tap Add banking at the bottom to record cash you took to the bank.' }),
    step({ id: 'report', target: 'banking-report-link', optional: true, title: 'See it by day', body: 'Tap Banking report to compare, day by day, what was expected with what was banked.' }),
  ],
};

/** Issue #1142: the banking form on its own page. */
export const bankingAddPage: Tour = {
  id: 'page-banking-add',
  version: 1,
  audience: (me) => held(me, BANKING),
  autoStart: false,
  page: '/staff/retail/banking/new',
  steps: [
    step({ id: 'form', target: 'banking-form', title: 'Record cash you banked', body: 'Pick the date and look at the cash expected. Type the amount you took to the bank.' }),
    step({ id: 'save', target: 'banking-form', title: 'Save, then go back', body: 'Tap Save banking. Then tap Done to go back to the list, where it shows, or record another deposit.' }),
  ],
};

export const bankingReportPage: Tour = {
  id: 'page-banking-report',
  // Version 2: Add banking is the round + at the bottom (issue #1142). Version 3: the + has its own anchor (review of #1143).
  // Version 4: the button says its name in the bar at the bottom, no round + any more (issue #1506).
  // Version 5: the days are one button beside the title (issue #1507). Version 6: one line for each day (issue #1511).
  version: 6,
  audience: (me) => held(me, CASHBOOK_READ),
  autoStart: false,
  page: '/staff/retail/banking-report',
  steps: [
    step({ id: 'window', target: 'banking-report-window', title: 'Choose the days', body: 'It opens on the last 30 days. Tap here to choose other days.' }),
    step({ id: 'days', target: 'banking-report-days', title: 'One line for each day', body: 'Each line says the cash to bank, what was banked and, in words, a shortfall. The last day says what is still to bank; an earlier day says what was unbanked by then. Tap a day to see its records.' }),
    step({ id: 'record', target: 'banking-report-add', needs: [BANKING], optional: true, title: 'Add banking', body: 'Tap Add banking when you have banked more cash.' }),
  ],
};

export const expensesPage: Tour = {
  id: 'page-expenses',
  // Version 2: Edit and Delete on each expense, the old app's words (issue #830). Version 3: the date is any of the last 7 days and
  // the category and item are typed (issue #1007). Version 4: the report opens by year, month and day (issue #1139). Version 5:
  // the list alone, by shop, year, month, category and day in the owner's Group by order; the form behind the round + (issue #1142).
  // Version 6: Group by is a small icon at the right of the dates (issue #1159, review of #1162).
  // Version 7: on a phone Group by is one tap, with More choices for the rest (issue #1444).
  // Version 8: the button says its name in the bar at the bottom, no round + any more (issue #1506).
  // Version 9: the days are one button beside the title (issue #1507).
  // Version 10: the total and the newest day first, and Edit and Delete inside the expense (issue #1513). Version 11: says nothing of
  // what the list opens on, since the business chooses it (issue #1868).
  version: 11,
  audience: (me) => held(me, EXPENSE_RECORD),
  autoStart: false,
  page: '/staff/retail/expenses',
  steps: [
    step({ id: 'records', target: 'expense-records', needs: [CASHBOOK_READ], optional: true, title: 'Expense records', body: 'Each row is an expense, a day, a shop, a year, a month or a category, with what was spent. Tap a row to open it. Tap the Group by icon at the right for day by day, or to go by shop, year, month and category. For a mistake, open the expense and tap Edit or Delete at its end.' }),
    step({ id: 'add', target: 'expense-add-link', title: 'Add expense', body: 'Tap Add expense at the bottom to record money spent. The form opens on its own page.' }),
    step({ id: 'report', target: 'expenses-report-link', optional: true, title: 'The report', body: 'Tap Expenses report to see what was spent in the order you choose, or the totals by category, item, shop or month.' }),
    step({ id: 'lists', target: 'expenses-lists-link', needs: [EXPENSE_MANAGE, CASHBOOK_READ], optional: true, title: 'Change what you can pick', body: 'Tap Expense lists to add a category or an item.' }),
  ],
};

/** Issue #1142: the expense form on its own page, reached by the round + of Expenses and the Expenses report. */
export const expenseAddPage: Tour = {
  id: 'page-expense-add',
  version: 1,
  audience: (me) => held(me, EXPENSE_RECORD),
  autoStart: false,
  page: '/staff/retail/expenses/new',
  steps: [
    step({ id: 'form', target: 'expense-form', title: 'Record an expense', body: 'Pick the day the expense is for: today, or yesterday if you are entering it the next morning. Tap Category and type its first letters, then tap the name. Do the same for the item. Type the amount. Some items ask you to explain.' }),
    step({ id: 'save', target: 'expense-form', title: 'Save, then go back', body: 'Tap Save expense. Then tap Done to go back to the list, where it shows, or record another expense.' }),
  ],
};

export const expensesReportPage: Tour = {
  id: 'page-expenses-report',
  // Version 2: opens by year, month and day down to each day's expenses, the totals a second view (issue #1139).
  // Version 3: only the report; the owner's Group by order (shop, year, month, category, day by default), Totals behind one small
  // button and Add expense the round + at the bottom (issue #1142).
  // Version 4: Totals keeps its label and says it is on by being pressed; the + has its own anchor (review of #1143).
  // Version 5: the compact header (issue #1159): Totals and Group by are small icons at the right of the dates, All the first crumb.
  // Version 6: on a phone Group by is one tap, with More choices for the rest (issue #1444).
  // Version 7: the button says its name in the bar at the bottom, no round + any more (issue #1506).
  // Version 8: the days are one button beside the title (issue #1507).
  // Version 9: up to 31 days are listed themselves, with no year and month first (issue #1837). Version 10: says nothing of what the
  // report opens on, and passes over the days button where there is none, since the business chooses how it opens (issue #1868).
  version: 10,
  audience: (me) => held(me, CASHBOOK_READ),
  autoStart: false,
  page: '/staff/retail/expenses-report',
  steps: [
    step({ id: 'window', target: 'expenses-report-window', optional: true, title: 'Choose the days', body: 'Tap here to choose the days. Only the expenses of those days show below.' }),
    step({ id: 'view', target: 'expenses-report-view', title: 'Totals', body: 'Tap the Totals icon (the sum sign) for the totals by category, item, shop or month. Tap it again to come back to the records.' }),
    step({ id: 'rows', target: 'expenses-report-rows', title: 'The expenses', body: 'Tap a row to go one step down, a shop, a year, a month, a category or a day, to those expenses. All shows everything at that step. Tap a name in the line at the top, or All, to go back up. Tap the Group by icon beside Totals to choose what comes first. On a laptop, or under More choices, move a level up or down, take one out or put it back.' }),
    step({ id: 'record', target: 'expenses-report-add', needs: [EXPENSE_RECORD], optional: true, title: 'Add expense', body: 'Tap Add expense at the bottom to record a new expense.' }),
  ],
};

export const expenseListsPage: Tour = {
  id: 'page-expense-lists',
  version: 2,
  audience: (me) => held(me, EXPENSE_MANAGE) && held(me, CASHBOOK_READ),
  autoStart: false,
  page: '/staff/retail/expense-lists',
  steps: [
    step({ id: 'help', target: 'expense-lists-help', title: 'What these lists are', body: 'The expense form offers these categories and the items inside them. Nothing is deleted. A switched off one stays on old records.' }),
    step({ id: 'body', target: 'expense-lists-body', title: 'Add and change', body: 'Type a new category and tap Add category. Tap a category to open it. Inside it you can add items, rename them or switch them off.' }),
  ],
};

export const withdrawalsPage: Tour = {
  id: 'page-withdrawals',
  // Version 2: the list alone; the form is on its own page behind the round + (issue #1142). Version 3: Group by is a small
  // icon at the right of the dates (issue #1159, review of #1162).
  // Version 4: on a phone Group by is one tap, with More choices for the rest (issue #1444).
  // Version 5: the button says its name in the bar at the bottom, no round + any more (issue #1506).
  // Version 6: the days are one button beside the title (issue #1507).
  // Version 7: the total and the newest day first, and Void inside the record (issue #1513). Version 8: says nothing of what the list
  // opens on, since the business chooses it (issue #1868).
  version: 8,
  audience: (me) => held(me, WITHDRAWAL),
  autoStart: false,
  page: '/staff/retail/withdrawals',
  steps: [
    step({ id: 'records', target: 'withdrawal-records', needs: [CASHBOOK_READ], optional: true, title: 'Withdrawal records', body: 'Each row is a record, a day, a shop, a year or a month, with what was taken out. Tap a row to open it. Tap the Group by icon at the right for day by day, or to go by shop, year and month. For a mistake, open the record, tap Void at its end and give the reason.' }),
    step({ id: 'add', target: 'withdrawal-add-link', title: 'Add withdrawal', body: 'Tap Add withdrawal at the bottom to record cash taken from the bank.' }),
  ],
};

/** Issue #1142: the withdrawal form on its own page. */
export const withdrawalAddPage: Tour = {
  id: 'page-withdrawal-add',
  version: 1,
  audience: (me) => held(me, WITHDRAWAL),
  autoStart: false,
  page: '/staff/retail/withdrawals/new',
  steps: [
    step({ id: 'form', target: 'withdrawal-form', title: 'Record cash taken from the bank', body: 'Pick the date, type the amount and what it is for. The cash goes into the till.' }),
    step({ id: 'save', target: 'withdrawal-form', title: 'Save, then go back', body: 'Tap save. Then tap Done to go back to the list, where it shows, or record another withdrawal.' }),
  ],
};

export const advancesPage: Tour = {
  id: 'page-advances',
  // Version 2: the list alone; New advance is the round + and Repay is on an advance's own page (issue #1142, review of #1143).
  // Version 3: Repay an advance as a row under the list for whoever cannot start it from an advance (re-review of #1143).
  // Version 4: the list step says how to open a year, a month and a day, and that Group by is a small icon at the right of the
  // dates (issue #1159, review of #1162).
  // Version 5: Show offers Repayments, every repayment of the dates by person, year and month (issue #1277).
  // Version 6: on a phone Group by is one tap, with More choices for the rest (issue #1444).
  // Version 7: the button says its name in the bar at the bottom, no round + any more (issue #1506).
  // Version 8: the days are one button beside the title (issue #1507).
  // Version 9: opens on who owes, a row for each person (issue #1513). Version 10: says nothing of what the page opens on, since the
  // business chooses it (issue #1868).
  version: 10,
  audience: (me) => held(me, ADVANCE_CREATE) || held(me, ADVANCE_REPAY),
  autoStart: false,
  page: '/staff/retail/advances',
  steps: [
    step({ id: 'show', target: 'advance-show', needs: [CASHBOOK_READ], optional: true, title: 'Show', body: 'Who owes lists each person with what they owe. Still owing lists every advance with a balance. All advances and Repayments go by shop, year, month and day, or day by day.' }),
    step({ id: 'body', target: 'advance-body', title: 'The advances', body: 'Each row is a person, an advance, or a shop, year, month or day with what it comes to. Tap a person to call them or to see their advances. Tap an advance to see its repayments, then tap Repay at the bottom when money comes back.' }),
    step({ id: 'add', target: 'advance-add-link', needs: [ADVANCE_CREATE], optional: true, title: 'New advance', body: 'Tap New advance at the bottom to pay out a new advance.' }),
    step({ id: 'repay', target: 'advance-repay-row', needs: [ADVANCE_REPAY], unless: [ADVANCE_CREATE], optional: true, title: 'Repay an advance', body: 'Tap Repay an advance when money comes back on an advance.' }),
  ],
};

export const advanceAddPage: Tour = {
  id: 'page-advance-add',
  version: 1,
  audience: (me) => held(me, ADVANCE_CREATE),
  autoStart: false,
  page: '/staff/retail/advances/new',
  steps: [
    step({ id: 'form', target: 'advance-form', title: 'Pay out an advance', body: 'Choose who it is for, type the amount and what it is for. The money is taken out of the till.' }),
    step({ id: 'save', target: 'advance-form', title: 'Save, then go back', body: 'Tap save. Then tap Done to go back to the list, where it shows, or record another advance.' }),
  ],
};

export const advanceRepayPage: Tour = {
  id: 'page-advance-repay',
  version: 1,
  audience: (me) => held(me, ADVANCE_REPAY),
  autoStart: false,
  page: '/staff/retail/advances/repay',
  steps: [
    step({ id: 'form', target: 'repay-form', title: 'Take money back', body: 'Choose the advance, how it was repaid and the amount. You see what is still owed on it.' }),
    step({ id: 'save', target: 'repay-form', title: 'Save, then go back', body: 'Tap save. Then tap Done to go back to the list, or record another repayment.' }),
  ],
};

export const cashSummaryPage: Tour = {
  id: 'page-cash-summary',
  // Version 3: a day that looks wrong has one small Why? beside its name (issue #1146). Version 4: shop, year, month and day,
  // each row with its totals, a day opening onto its lines (issue #1164), the Why? kept on the day's card.
  // Version 5: the days are one button beside the title (issue #1507). Version 6: it opens on today, and Close the day is at the
  // bottom (issue #1511). Version 7: says no days it opens on, since the business chooses how its reports open (issue #1861).
  version: 7,
  audience: (me) => held(me, CASHBOOK_READ),
  autoStart: false,
  page: '/staff/retail/cash-summary',
  steps: [
    step({ id: 'window', target: 'cash-window', title: 'Choose the days', body: 'Tap here for today, yesterday, the last 7 days or any other days.' }),
    step({ id: 'days', target: 'cash-days', title: 'The cash of the day', body: 'The big figure is the cash that should be in the shop. Under it are the money in and the money out, line by line. With more days or shops each is one row: tap it to open it, and Back goes up one level. A day that looks wrong says so and has Why? to show the likely causes.' }),
    step({ id: 'close', target: 'cash-close-day', needs: [TILL], optional: true, title: 'Close the day', body: 'In the evening, tap Close the day to see what is left to do.' }),
  ],
};

/** Issue #1146 (ADR-172): why a day's cash looks wrong, opened by the small Why? of a day or a banking. */
export const cashWhyPage: Tour = {
  id: 'page-cash-why',
  version: 1,
  audience: (me) => held(me, CASHBOOK_READ) && held(me, TILL) && held(me, PROFIT),
  autoStart: false,
  page: '/staff/retail/cash-summary/why',
  steps: [
    step({ id: 'day', target: 'cash-why-day', title: 'The shop and the day', body: 'This is the day you tapped Why? on.' }),
    step({ id: 'causes', target: 'cash-why-result', title: 'What looks wrong and why', body: 'The note says what does not add up: the opening cash, the banking, or cash not banked for days. Below it, the most likely cause is first. Tap one to open the record and fix it, for example to say an expense was paid from savings.' }),
  ],
};

/** Issue #1511 (ADR-236): one page that says what is left to do before the day is closed. */
export const closeDayPage: Tour = {
  id: 'page-close-day',
  version: 1,
  audience: (me) => held(me, CASHBOOK_READ) && held(me, TILL),
  autoStart: false,
  page: '/staff/retail/close-day',
  steps: [
    step({ id: 'left', target: 'close-day-left', title: 'What is left to do today', body: 'It counts what is still to do in this shop today: savings to set aside and cash to bank. Cash left from an earlier day counts too. Each thing is a row under it: tap it to do it. It says Nothing only when it could check everything you may see.' }),
    step({ id: 'next', target: 'close-day-next', optional: true, title: 'Start with the next one', body: 'This button opens the form for the next thing. Tap Done after saving and you are back here for the rest.' }),
  ],
};

/** Issue #1147 (ADR-175): Check mobile money, a pasted statement matched to the shop's sales. */
export const momoMatchPage: Tour = {
  id: 'page-momo-match',
  version: 1,
  audience: (me) => held(me, CASHBOOK_READ) && held(me, TILL),
  autoStart: false,
  page: '/staff/retail/cash-summary/momo',
  steps: [
    step({ id: 'shop', target: 'momo-shop', title: 'The shop', body: 'The statement is checked against this shop\'s sales.' }),
    step({ id: 'paste', target: 'momo-paste', title: 'Paste the statement', body: 'Paste the MoMo or Airtel Money statement, or copy the payment messages from the phone, then tap Check. Nothing is kept.' }),
    step({ id: 'result', target: 'momo-result', title: 'What each payment matched', body: 'In the books means a sale or payment matches it. Maybe saved as cash means a cash sale has the same amount and phone, or was saved within 15 minutes. Check with the seller, then open the sale if it was mobile money. Not found means nothing matches.' }),
  ],
};

export const savingsPage: Tour = {
  id: 'page-savings',
  // Version 2: the date is any of the last 7 days, and the day it is for is shown (issue #1007). Version 3: the list alone; the
  // form is on its own page behind the round + (issue #1142). Version 4: Group by is a small icon at the right of the dates
  // (issue #1159, review of #1162).
  // Version 5: on a phone Group by is one tap, with More choices for the rest (issue #1444).
  // Version 6: the button says its name in the bar at the bottom, no round + any more (issue #1506).
  // Version 7: the days are one button beside the title (issue #1507).
  // Version 8: the total and the newest day first, and Void inside the record (issue #1513). Version 9: says nothing of what the list
  // opens on, since the business chooses it (issue #1868).
  version: 9,
  audience: (me) => held(me, SAVINGS),
  autoStart: false,
  page: '/staff/retail/savings',
  steps: [
    step({ id: 'records', target: 'savings-records', needs: [CASHBOOK_READ], optional: true, title: 'Savings records', body: 'Each row is a record, a day, a shop, a year or a month, with what was set aside. Tap a row to open it. Tap the Group by icon at the right for day by day, or to go by shop, year and month. For a mistake, open the record, tap Void at its end and give the reason.' }),
    step({ id: 'add', target: 'savings-add-link', title: 'Add savings', body: 'Tap Add savings at the bottom to set money aside for a day.' }),
  ],
};

/** Issue #1142: the savings form on its own page. */
export const savingsAddPage: Tour = {
  id: 'page-savings-add',
  version: 1,
  audience: (me) => held(me, SAVINGS),
  autoStart: false,
  page: '/staff/retail/savings/new',
  steps: [
    step({ id: 'form', target: 'savings-form', title: 'Set money aside for the day', body: 'Pick the day the savings are for: today, or yesterday if you are entering them the next morning. You see what was sold that day and the amount to set aside. Check it.' }),
    step({ id: 'save', target: 'savings-form', title: 'Save, then go back', body: 'Tap save. Then tap Done to go back to the list, where it shows, or record another day.' }),
  ],
};

// Version 2: a store is shown, and marked on Branches, not picked here (issue #371, ADR-104).
export const branchRolesPage: Tour = {
  id: 'page-branch-roles',
  version: 2,
  audience: (me) => held(me, BRANCH_ROLE) && held(me, STOCK_READ) && capable(me, 'branch_roles'),
  autoStart: false,
  page: '/staff/retail/branch-roles',
  steps: [
    step({ id: 'help', target: 'branch-roles-help', title: 'Stores and shops', body: 'A store keeps stock and feeds the shop. Only a shop sells to customers. A branch can be both.' }),
    step({ id: 'roles', target: 'retail-roles', title: 'Pick a role for each branch', body: 'Choose Shop or Both under the branch name. It saves at once. A store is marked on Branches. Tap My stock to see what each branch holds.' }),
  ],
};

export const customerGroupsPage: Tour = {
  id: 'page-customer-groups',
  // Version 2 follows the glossary: Buy stock, Count stock, Customers who owe and the other plain words (issue #547).
  version: 2,
  audience: (me) => held(me, PRICELIST) && capable(me, 'price_lists'),
  autoStart: false,
  page: '/staff/retail/customer-groups',
  steps: [
    step({ id: 'help', target: 'customer-groups-help', title: 'Why groups', body: 'Customers in one group share a price list. A customer\'s own price list wins over the group\'s.' }),
    step({ id: 'add', target: 'customer-groups-add', title: 'Add a group', body: 'Tap here, type a name and pick a price list. You can pick none, and then the retail price applies.' }),
    step({ id: 'list', target: 'customer-groups-list', title: 'Change a group', body: 'Tap Edit to rename it or pick another price list. Tap Customers who owe to put a customer in a group.' }),
  ],
};

export const customerAgeingPage: Tour = {
  id: 'page-customer-ageing',
  // Version 2 follows the glossary: Buy stock, Count stock, Customers who owe and the other plain words (issue #547).
  version: 2,
  audience: (me) => held(me, CREDIT_MANAGE) && held(me, SALE_READ) && capable(me, 'customer_accounts'),
  autoStart: false,
  page: '/staff/retail/customer-ageing',
  steps: [
    step({ id: 'help', target: 'ageing-help', title: 'Who owes and how late', body: 'Every customer who owes money, by how many days late. Tap Credit sales to see the sales behind it.' }),
    step({ id: 'top', target: 'ageing-top', title: 'How many rows', body: 'Choose Top 10, 20, 50 or 100 buyers, the ones who owe the most first.' }),
    step({ id: 'search', target: 'ageing-search', title: 'Find a buyer', body: 'Type a name to narrow the rows already on the page.' }),
    step({ id: 'report', target: 'ageing-report', title: 'Read the table', body: 'The total is at the top. Tap a buyer\'s name to open their account and take a payment.' }),
  ],
};

export const RETAIL_CASH_TOURS: readonly Tour[] = [
  productsPage, sizesNewPage, sizesJoinPage, sizesPage, categoriesPage, categoryPage, tidyNamesPage, unitsPage, suppliersPage, supplierPage, buyersPage, importPage, shopSetupPage, labelsPage,
  bankingPage, bankingAddPage, bankingReportPage, expensesPage, expenseAddPage, expensesReportPage, expenseListsPage, withdrawalsPage, withdrawalAddPage, advancesPage, advanceAddPage, advanceRepayPage, cashSummaryPage, closeDayPage, cashWhyPage, momoMatchPage,
  savingsPage, savingsAddPage,
  branchRolesPage, customerGroupsPage, customerAgeingPage,
];
