// How-to video: add your first item, with a new category through the picker (issue #1098, ADR-162, house style ADR-183 and ADR-252). Next to
// its article, src/help/articles/add-an-item-quickly.md. Each step has a short `caption` (above the phone, with its number), the
// words `say` (the voice and the captions file) and `run`, which really taps and types in the app while they are said. The shop is
// the fabricated new-shop seed (src/api/retail-mock-demo-shop.ts): the Demo Shop on its first day, with no item yet, so Retail
// shows the first-day card (issue #1153, ADR-180). The item, its category and its prices are made up.

const card = (page) => page.getByRole('link', { name: 'Add your first item', exact: true }).first();

export default {
  article: 'add-an-item-quickly',
  title: 'How to add your first item',
  outcome: 'Your first item is ready to sell.',
  seed: 'new-shop',
  start: '/staff/retail',
  stagingSkip: 'a first-day shop with no item; staging has no such business yet (slice 4)',
  steps: [
    {
      caption: 'Tap Add your first item',
      say: 'A new shop has no items yet. On Retail, tap Add your first item.',
      async run(d) {
        await d.pause(900);
        await d.tap(card(d.page));
      },
    },
    {
      caption: 'Type the name',
      say: 'Quick add opens. Type the name of the item.',
      async run(d) {
        await d.type(d.page.getByLabel(/^Name/).first(), 'Exercise book 96 pages');
      },
    },
    {
      caption: 'A new category: tap Category',
      say: 'The category starts as General. To make a new one, tap Category, then Add a category.',
      async run(d) {
        await d.tap(d.page.getByRole('combobox', { name: /^Category/ }).first());
        await d.tap(d.page.getByRole('button', { name: /Add a category$/ }).first(), { scroll: false });
      },
    },
    {
      caption: 'Name it, tap Add category',
      say: 'Type the name of the category, here Stationery, and tap Add category. It is chosen at once, and what you typed stays.',
      async run(d) {
        await d.type(d.page.getByLabel(/^Name of the new category/).first(), 'Stationery', { scroll: false });
        await d.tap(d.page.getByRole('button', { name: 'Add category', exact: true }).first(), { scroll: false });
      },
    },
    {
      caption: 'Type the two prices',
      say: 'Type what you paid for one piece, and the price you sell one at.',
      async run(d) {
        await d.type(d.page.getByLabel(/^Buying price per/).first(), '700');
        await d.type(d.page.getByLabel(/^Selling price per/).first(), '1000');
      },
    },
    {
      caption: 'How many you have',
      say: 'Type how many pieces you have. How is it paid starts on Stock I had before using the app, for goods already on your shelf.',
      async run(d) {
        await d.type(d.page.getByLabel(/^How many pieces/).first(), '80');
        await d.show(d.page.getByText('Stock I had before using the app', { exact: true }).first());
      },
    },
    {
      caption: 'Tap Add',
      say: 'Tap Add.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Add', exact: true }).first());
      },
    },
    {
      caption: 'Added, with its stock',
      say: 'The item is added, with its stock. Tap Add another for the next item, or Sell it to sell it.',
      async run(d) {
        await d.show(d.page.getByTestId('qa-done'), d.page.getByRole('button', { name: 'Sell it', exact: true }));
        await d.pause(1200);
      },
    },
  ],
};
