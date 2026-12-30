// How-to video: close the day (issue #1098, ADR-162, house style ADR-183 and ADR-252). Next to its article,
// src/help/articles/close-the-day.md. Each step has a short `caption` (above the phone, with its number), the words `say` (the
// voice and the captions file) and `run`, which really taps and types in the app while they are said; `after` runs between steps
// and is cut out of the video. The shop, its items and the day's cash sales are the fabricated Demo Shop seed
// (src/api/retail-mock-demo-shop.ts, and `setup`). Issue #1511 (ADR-236): the day is closed from one page, Close
// the day; each form opens from its row there, and Done on the form's done screen comes back to Close the day. The way between the
// pages is always a tap, never an address, so the recording proves the way back too.

import { home } from './practice.mjs';

// What `setup` sells: Home says the same as the cash book.
const SOLD = { sales_minor: 102_000, sale_count: 4, top: [['Rice 5kg bag', 'piece', 23_000, 2], ['Cooking oil 1 litre', 'piece', 8_000, 3], ['Sugar 1kg packet', 'piece', 5_000, 4], ['Soda 500ml', 'piece', 2_000, 6]] };

export default {
  article: 'close-the-day',
  title: 'How to close the day',
  outcome: 'The day is closed and the cash agrees.',
  start: '/staff',
  stagingSkip: 'its setup uses the mock API (seed); slice 4 makes it through the screens',
  routes: (context) => context.route(/\/api\/v1\/retail\/reports\/home/, (route) => route.fulfill({ json: home('demo-shop', SOLD) })),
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
      say: 'At the end of the day, one page says what is left to do. On Home, tap Close the day.',
      async run(d) {
        await d.pause(900);
        await d.tap(d.page.locator('[data-tour="home-needs"]').getByRole('link', { name: /^Close the day/ }));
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
      say: 'Tap Set the savings aside. Check the amount to set aside for the day. Then tap Save savings, and Done.',
      async run(d) {
        await d.tap(d.page.getByRole('link', { name: /^Set the savings aside/ }));
        await d.scrollTo(d.page.getByText(/^Suggested savings/).first());
        await d.pause(600);
        await d.tap(d.page.getByRole('button', { name: 'Save savings' }));
        await d.tap(d.page.getByRole('button', { name: 'Done', exact: true }));
        await d.hide();
      },
    },
    {
      caption: 'Bank the cash',
      say: 'Back on Close the day, the savings are done and the banking is next. Tap Bank the cash, and look at the cash expected.',
      async run(d) {
        await d.tap(d.page.getByRole('link', { name: /^Bank the cash/ }));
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
      say: 'The banking is saved, and it says it matches what was expected. Tap Done, and you are back on Close the day.',
      async run(d) {
        await d.scrollTo(d.page.getByText('Banking recorded').first());
        await d.pause(900);
        await d.tap(d.page.getByRole('button', { name: 'Done', exact: true }));
        await d.page.locator('[data-tour="close-day-left"]').waitFor({ state: 'visible' });
        await d.pause(900);
      },
    },
    {
      caption: 'Count the cash',
      say: 'Last, tap Count the cash. The Cash book opens on today. The big figure is the cash that should be in the shop. Count the cash and see that it agrees.',
      async run(d) {
        await d.tap(d.page.getByRole('link', { name: /^Count the cash/ }));
        const day = d.page.locator('[data-tour="cash-day-answer"]').first();
        await day.waitFor({ state: 'visible' });
        await d.scrollTo(day);
        await d.hide();
        await d.pause(900);
      },
    },
  ],
};
