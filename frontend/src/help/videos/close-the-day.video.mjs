// How-to video: close the day (issue #1098, ADR-162, house style ADR-183). Next to its article,
// src/help/articles/close-the-day.md. Each step has a short `caption` (the bar at the top, with its number), the words `say` (the
// voice and the captions file) and `run`, which really taps and types in the app while they are said; `after` runs between steps
// and is cut out of the video. The shop, its items and the day's cash sales are the fabricated Demo Shop seed
// (src/api/retail-mock-demo-shop.ts, and `setup`). Issue #1511 (ADR-236): the day is closed from one page, Close
// the day; each form opens from the button at its bottom, and its done screen's Done goes to the form's own list.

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
      caption: 'Open Close the day',
      say: 'At the end of the day, one page says what is left to do. Open the menu, and tap Close the day, under Money.',
      async run(d) {
        await d.pause(900);
        await d.tap(d.page.getByRole('button', { name: 'Menu', exact: true }), { scroll: false });
        await d.tap(d.page.locator('.side-menu-drawer, .side-menu').getByRole('link', { name: 'Close the day', exact: true }).first());
      },
    },
    {
      caption: 'What is left to do',
      say: 'The top says how many things are left today. Each one is a row you can tap.',
      async run(d) {
        await d.scrollTo(d.page.locator('[data-tour="close-day-left"]'));
        await d.hide();
        await d.pause(900);
      },
    },
    {
      caption: 'Set aside the savings',
      say: 'Tap Add savings at the bottom. Check the amount to set aside for the day. Then tap Save savings.',
      async run(d) {
        await d.tap(d.page.getByRole('link', { name: 'Add savings' }));
        await d.scrollTo(d.page.getByText(/^Suggested savings/).first());
        await d.pause(600);
        await d.tap(d.page.getByRole('button', { name: 'Save savings' }));
        await d.hide();
      },
      async after(d) {
        await d.go('/staff/retail/close-day');
      },
    },
    {
      caption: 'Bank the cash',
      say: 'Back on Close the day, the savings are done and the banking is next. Tap Add banking at the bottom, and look at the cash expected.',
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
      say: 'The banking is saved, and it says it matches what was expected. Tap Done.',
      async run(d) {
        await d.scrollTo(d.page.getByText('Banking recorded').first());
        await d.pause(900);
        await d.tap(d.page.getByRole('button', { name: 'Done', exact: true }));
        await d.page.getByRole('region', { name: 'Banking records' }).waitFor({ state: 'visible' });
        await d.pause(900);
      },
      async after(d) {
        await d.go('/staff/retail/cash-summary');
      },
    },
    {
      caption: 'Count the cash',
      say: 'Last, open the Cash book. It opens on today. The big figure is the cash that should be in the shop. Count the cash and see that it agrees.',
      async run(d) {
        const day = d.page.locator('[data-tour="cash-day-answer"]').first();
        await day.waitFor({ state: 'visible' });
        await d.scrollTo(day);
        await d.hide();
        await d.pause(900);
      },
    },
  ],
};
