// How-to video: add an item (issue #1098, ADR-162, house style ADR-183 and ADR-252). Next to its article, src/help/articles/add-an-item.md.
// Each step has a short `caption` (above the phone, with its number), the words `say` (the voice and the captions file) and
// `run`, which really taps and types in the app while they are said; `after` runs between steps and is cut out of the video. The
// shop, its categories and items are the fabricated Demo Shop seed (src/api/retail-mock-demo-shop.ts); the new item is made up.

export default {
  article: 'add-an-item',
  title: 'How to add an item',
  outcome: 'The item is added, with its own code.',
  start: '/staff/retail/stock',
  // Not on staging yet (walkthrough slice 4): demoshop's import writes the names in title case (Rice 5kg Bag) and calls its
  // branch Demo Shop (DS), so this script's labels do not match there.
  stagingSkip: 'demoshop names differ (title case, Demo Shop (DS)); slice 4',
  steps: [
    {
      caption: 'Open Items and categories',
      say: 'Add an item inside its category. Open the menu, and tap Items and categories.',
      async run(d) {
        await d.pause(900);
        await d.tap(d.page.getByRole('button', { name: 'Menu', exact: true }), { scroll: false });
        await d.tap(d.page.locator('.side-menu-drawer, .side-menu').getByRole('link', { name: 'Items and categories', exact: true }).first());
      },
    },
    {
      caption: 'Open the category',
      say: 'Tap Categories, then Open on the category. Here, Stationery.',
      async run(d) {
        await d.tap(d.page.locator('main').getByRole('link', { name: /^Categories/ }).first());
        await d.tap(d.page.getByRole('link', { name: 'Open Stationery and its items' }));
      },
    },
    {
      caption: 'Tap Add an item',
      say: 'Tap Add an item. The category is chosen, and you see the item code the app will give it. You never type a code.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Add an item', exact: true }));
        await d.pause(600);
        await d.scrollTo(d.page.getByText(/^Item code/).first());
      },
    },
    {
      caption: 'Type the description',
      say: 'Type the description.',
      async run(d) {
        await d.type(d.page.getByLabel(/^Description/).first(), 'Pencil HB');
      },
    },
    {
      caption: 'Choose the single unit',
      say: 'Choose the single unit, such as piece. Never box or carton.',
      async run(d) {
        await d.choose(d.page.getByLabel(/^Single unit/).first(), 'piece');
      },
    },
    {
      caption: 'Type the two prices',
      say: 'Type what you pay for one, and the selling price of one.',
      async run(d) {
        await d.type(d.page.getByLabel(/^Buying price of one/).first(), '200');
        await d.type(d.page.getByLabel(/^Selling price of one/).first(), '300');
      },
    },
    {
      caption: 'Tap Add item',
      say: 'Tap Add item.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Add item', exact: true }));
        await d.hide();
      },
    },
    {
      caption: 'Added, with its code',
      say: 'The app says it is added as STT-0001. The item is in the category list, with its code, and the code never changes.',
      async run(d) {
        await d.pause(600);
        await d.scrollTo(d.page.getByText(/^STT-0001,/).first());
        await d.pause(1200);
      },
    },
  ],
};
