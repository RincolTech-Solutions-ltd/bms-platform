// How-to video: sell or buy in cartons (issue #1098, ADR-162, house style ADR-183 and ADR-252). Next to its article,
// src/help/articles/sell-or-buy-in-cartons.md. Each step has a short `caption` (above the phone, with its number), the words
// `say` (the voice and the captions file) and `run`, which really taps and types in the app while they are said; `after` runs
// between steps and is cut out of the video. The shop, its items, its supplier and its carton unit are the fabricated Demo Shop
// seed (src/api/retail-mock-demo-shop.ts, and `setup` below).

export default {
  article: 'sell-or-buy-in-cartons',
  title: 'How to add a carton to an item and buy by the carton',
  outcome: 'Buy in cartons, and the stock still counts in pieces.',
  start: '/staff/retail/catalogue/products',
  stagingSkip: 'its setup uses the mock API (seed); slice 4 makes it through the screens',
  async setup(d) {
    // The Demo Shop has a carton unit.
    await d.seed(async (retail) => {
      await retail.createUnit('carton');
    });
  },
  steps: [
    {
      caption: 'Open the item',
      say: 'An item can be bought or sold in cartons, while its stock is kept in pieces. On Items, tap the item. Here, washing powder.',
      async run(d) {
        await d.pause(900);
        await d.tap(d.page.getByText('Washing powder 500g').first());
      },
    },
    {
      caption: 'Add a bigger package',
      say: 'Under Cartons and boxes, tap Add a bigger package.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Add a bigger package' }));
      },
    },
    {
      caption: 'A carton of 20',
      say: 'Choose the package, a carton, and type how many pieces one holds. This carton holds 20. Then tap Add it.',
      async run(d) {
        await d.choose(d.page.getByLabel('The bigger package'), 'carton');
        await d.type(d.page.getByLabel(/^How many .* in one/), '20');
        await d.tap(d.page.getByRole('button', { name: 'Add it' }));
      },
    },
    {
      caption: 'The carton is on the item',
      say: 'The carton is on the item.',
      async run(d) {
        await d.hide();
        await d.scrollTo(d.page.getByRole('button', { name: 'Change the carton pack' }).first());
        await d.pause(900);
      },
      async after(d) {
        await d.go('/staff/retail/restock');
      },
    },
    {
      caption: 'Buy it by the carton',
      say: 'Now buy it by the carton. On Buy stock, find the item, and choose carton.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: /by name, code or category/ }).first());
        await d.type(d.page.locator('.ip-box input'), 'washing', { clear: false });
        await d.tap(d.page.locator('.ip-screen [role=option]').filter({ hasText: 'Washing powder 500g' }).first(), { scroll: false });
        await d.tap(d.page.getByRole('radiogroup', { name: /^Bought by/ }).first().getByRole('radio', { name: /^By the carton/ }));
      },
    },
    {
      caption: 'How many cartons',
      say: 'Type how many cartons you bought for the shop. Here, 5.',
      async run(d) {
        await d.type(d.page.getByLabel('Main Shop (MS)', { exact: true }), '5');
        await d.page.keyboard.press('Tab');
        await d.pause(600);
      },
    },
    {
      caption: 'Stock is still in pieces',
      say: 'Under it you see the stock after this purchase. 5 cartons of 20 are 100 more pieces, so 36 become 136. Stock is still kept in pieces.',
      async run(d) {
        await d.hide();
        await d.scrollTo(d.page.getByText(/after this 136/).first());
        await d.pause(900);
      },
    },
  ],
};
