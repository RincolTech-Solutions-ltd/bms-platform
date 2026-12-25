// How-to video: close the day (issue #1098, ADR-162, house style ADR-183). Next to its article,
// src/help/articles/close-the-day.md. Each step has a short `caption` (the bar at the top, with its number), the words `say` (the
// voice and the captions file) and `run`, which really taps and types in the app while they are said; `after` runs between steps
// and is cut out of the video. The shop, its items and the day's cash sales are the fabricated Demo Shop seed
// (src/api/retail-mock-demo-shop.ts, and `setup`). Issue #1142 (ADR-169): Savings and Banking are lists; each form opens from the
// button at the bottom, and its done screen's Done goes back to the list, as the article says.

export default {
  article: 'close-the-day',
  title: 'How to close the day',
  start: '/staff/retail/stock',
  stagingSkip: 'its setup uses the mock API (seed); slice 4 makes it through the screens',
  async setup(d) {
    // A day of made-up cash sales at the Demo Shop, so the cash book, savings and banking have figures.
    await d.seed(async (retail) => {
      const branch = '00000000-0000-4000-8000-0000000000a1';
      const items = await retail.listProducts({ branchId: branch });
      const id = (name) => items.find((p) => p.description === name)?.id ?? '';
      const sales = [['Rice 5kg bag', '2'], ['Soda 500ml', '6'], ['Cooking oil 1 litre', '3'], ['Sugar 1kg packet', '4']];
      for (const [i, [name, qty]] of sales.entries()) {
        await retail.createSale({ branch_id: branch, payment_method: 'cash', lines: [{ product_id: id(name), qty }] }, `demo-close-${i}`);
      }
    });
  },
  steps: [
    {
      caption: 'Open Cash book',
      say: 'At the end of the day, check the cash, set aside the savings, and record the cash you bank. Open the menu, and tap Cash book, under Money.',
      async run(d) {
        await d.pause(900);
        await d.tap(d.page.getByRole('button', { name: 'Menu', exact: true }), { scroll: false });
        await d.tap(d.page.locator('.side-menu-drawer, .side-menu').getByRole('link', { name: 'Cash book', exact: true }).first());
      },
      async after(d) {
        // Issue #1164: `?day=` today, so a freshly opened summary shows only today (the business day in the app's zone, as
        // businessToday works it); the next step taps down to the day's card in any case.
        const today = await d.page.evaluate(() => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Kampala', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()));
        await d.go(`/staff/retail/cash-summary?day=${today}`);
      },
    },
    {
      caption: 'The cash summary',
      say: 'The cash summary goes shop, year, month, then day, each row with its cash in, cash out and closing cash. The day opens onto every line, from the opening cash to the closing cash.',
      async run(d) {
        // The day's card is the lines level of the drill-down (#1164 after #1162), so tap down from whatever level the page opens
        // on (a `?day=` the open page never read leaves it on the newest month's days): the first row below All, at most shop,
        // year, month and day, until the card shows.
        const days = d.page.locator('[data-tour="cash-days"]');
        const card = days.locator('.rt-card').first();
        const row = days.locator('.rt-drill-list > li > .list-row').filter({ hasNotText: /^\s*All\b/ }).first();
        await card.or(row).first().waitFor({ state: 'visible' });
        for (let step = 0; step < 4 && !(await card.isVisible()); step++) await d.tap(row);
        await d.scrollTo(card);
        await d.hide();
        await d.pause(900);
      },
      async after(d) {
        await d.go('/staff/retail/savings');
      },
    },
    {
      caption: 'Set aside the savings',
      say: 'On Savings, tap Add savings at the bottom. Check the amount to set aside for the day. Then tap Save savings.',
      async run(d) {
        await d.tap(d.page.getByRole('link', { name: 'Add savings' }));
        await d.scrollTo(d.page.getByText(/^Suggested savings/).first());
        await d.pause(600);
        await d.tap(d.page.getByRole('button', { name: 'Save savings' }));
        await d.hide();
      },
      async after(d) {
        await d.go('/staff/retail/banking');
      },
    },
    {
      caption: 'Open Banking',
      say: 'On Banking, tap Add banking at the bottom, and look at the cash expected.',
      async run(d) {
        await d.tap(d.page.getByRole('link', { name: 'Add banking' }));
        await d.scrollTo(d.page.getByText(/^Expected to bank/).first());
        await d.pause(600);
      },
    },
    {
      caption: 'Type the amount banked',
      say: 'Type the amount you took to the bank, and tap Save banking.',
      async run(d) {
        await d.type(d.page.getByLabel(/^Amount banked/).first(), '90750');
        await d.tap(d.page.getByRole('button', { name: 'Save banking' }));
        await d.hide();
      },
    },
    {
      caption: 'Banking saved',
      say: 'The banking is saved, and it says it matches what was expected. Tap Done to go back to the list.',
      async run(d) {
        await d.scrollTo(d.page.getByText('Banking recorded').first());
        await d.pause(900);
        await d.tap(d.page.getByRole('button', { name: 'Done', exact: true }));
        await d.page.getByRole('region', { name: 'Banking records' }).waitFor({ state: 'visible' });
        await d.pause(900);
      },
    },
  ],
};
