// How-to video: sell packs at their own price (issue #1098, ADR-162, house style ADR-183 and ADR-252). Next to its article,
// src/help/articles/sell-packs-at-their-own-price.md. Each step has a short `caption` (above the phone, with its number), the
// words `say` (the voice and the captions file) and `run`, which really taps and types in the app while they are said; `after`
// runs between steps and is cut out of the video. The shop, its items and prices, its carton unit and the owner's minimum profit
// are the fabricated Demo Shop seed (src/api/retail-mock-demo-shop.ts, and `setup` below).

export default {
  article: 'sell-packs-at-their-own-price',
  title: 'How to sell a carton at its own price',
  outcome: 'The carton is sold at its own price.',
  start: '/staff/retail/stock',
  stagingSkip: 'its setup uses the mock API (seed); slice 4 makes it through the screens',
  async setup(d) {
    // The Demo Shop has a carton unit, and its owner asks for a minimum profit of UGX 300 on every piece.
    await d.seed(async (retail) => {
      await retail.createUnit('carton');
      const bands = await retail.profitBands();
      await retail.changeProfitBands(bands.version, { bands: [{ from_cost_minor: 0, min_profit_minor: 300 }] });
    });
  },
  steps: [
    {
      caption: 'Open Cartons and boxes',
      say: 'A carton or a box can have its own price. Open the menu, and tap Cartons and boxes, under Prices and packs.',
      async run(d) {
        await d.pause(900);
        await d.tap(d.page.getByRole('button', { name: 'Menu', exact: true }), { scroll: false });
        const menu = d.page.locator('.side-menu-drawer, .side-menu');
        await d.tap(menu.getByRole('link', { name: /^Cartons and boxes/ }).first());
      },
    },
    {
      caption: 'Open the item',
      say: 'Tap the item. Here, bar soap.',
      async run(d) {
        await d.tap(d.page.getByText('Bar soap 800g').first());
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
      caption: 'A carton of 25',
      say: 'Choose the pack, a carton, and type how many pieces it holds. This carton holds 25.',
      async run(d) {
        await d.choose(d.page.getByLabel('The bigger package'), 'carton');
        await d.type(d.page.getByLabel(/^How many .* in one/), '25');
      },
    },
    {
      caption: 'The carton price',
      say: 'Type the selling price of one carton. Here, 115,000: a little less than 25 pieces sold one by one. Then tap Add it.',
      async run(d) {
        await d.type(d.page.getByLabel(/^Selling price of one/), '115000');
        await d.tap(d.page.getByRole('button', { name: 'Add it' }));
      },
    },
    {
      caption: 'The carton and its price',
      say: 'The table shows the carton, with its size and its own price.',
      async run(d) {
        await d.hide();
        await d.scrollTo(d.page.getByRole('button', { name: 'Change the carton pack' }).first());
        await d.pause(900);
      },
      async after(d) {
        await d.go('/staff/retail/sale');
      },
    },
    {
      caption: 'Sell by the carton',
      say: 'Now sell it. On Sell, find the item, and tap By the carton. The sale takes the carton price.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: /by name, code or category/ }).first());
        await d.type(d.page.locator('.ip-box input'), 'soap', { clear: false });
        await d.tap(d.page.locator('.ip-screen [role=option]').filter({ hasText: 'Bar soap 800g' }).first(), { scroll: false });
        await d.tap(d.page.locator('#unit-0').getByRole('radio', { name: /^By the carton \(25 pieces\)/ }));
      },
    },
    {
      caption: 'Too low: refused',
      meant: /below the minimum profit/,
      say: 'A common mistake is a carton price that is too low. Tap the amount to open the price. If you type 90,000, the app says no. It is below the minimum profit set by the owner.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: /edit price$/ }).first());
        await d.type(d.page.getByLabel(/^Selling price/).first(), '90000');
        await d.page.keyboard.press('Tab');
        await d.pause(500);
        await d.scrollTo(d.page.getByText(/below the minimum profit/).first());
        await d.hide();
      },
    },
    {
      caption: 'Type it again, then save',
      meant: /below the minimum profit/,
      say: 'Type the carton price again, 115,000. Then tap Record sale.',
      async run(d) {
        await d.type(d.page.getByLabel(/^Selling price/).first(), '115000');
        await d.page.keyboard.press('Tab');
        await d.pause(600);
        await d.tap(d.page.locator('[data-tour="sale-save"]'), { scroll: false });
        await d.page.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' }));
        await d.pause(900);
      },
    },
    {
      caption: 'Sold at its own price',
      say: 'The carton is sold at its own price, 115,000.',
      async run(d) {
        await d.pause(1500);
      },
    },
  ],
};
