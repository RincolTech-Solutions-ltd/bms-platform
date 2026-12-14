// How-to video: count stock (issue #1098, ADR-162). Next to its article, src/help/articles/count-stock.md. Each scene's `say` is the
// voice-over and the captions; `run` uses the real app while it is said; `after` runs between scenes, hidden by the crossfade.
// The shop, its items and their stock are the fabricated Demo Shop seed (src/api/retail-mock-demo-shop.ts).

export default {
  article: 'count-stock',
  title: 'How to count stock',
  start: '/staff/retail/stock',
  scenes: [
    {
      say: 'Count what is on the shelf, and enter it. Open the menu, and tap Count stock, under Stock.',
      async run(d) {
        await d.pause(900);
        await d.tap(d.page.getByRole('button', { name: 'Menu', exact: true }), { scroll: false });
        await d.tap(d.page.locator('.side-menu-drawer, .side-menu').getByRole('link', { name: 'Count stock', exact: true }).first());
      },
    },
    {
      say: 'Find each item by typing part of its name, and tap it. Here, rice.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: /by name, code or category/ }).first());
        await d.type(d.page.locator('.ip-box input'), 'rice', { clear: false });
        await d.tap(d.page.locator('.ip-screen [role=option]').filter({ hasText: 'Rice 5kg bag' }).first(), { scroll: false });
      },
    },
    {
      say: 'Type how many you counted. There are 10 bags on the shelf.',
      async run(d) {
        await d.type(d.page.getByLabel('Rice 5kg bag (piece)', { exact: true }), '10');
        await d.page.keyboard.press('Tab');
        await d.pause(600);
      },
    },
    {
      say: 'The app holds 12, so it says 2 fewer than the app. Use my count corrects the stock to your count when you save.',
      async run(d) {
        await d.scrollTo(d.page.getByText(/fewer than the app/).first());
        await d.tap(d.page.getByRole('radio', { name: 'Use my count' }).first());
      },
    },
    {
      say: 'Counted only some items today? Tap Review the count.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: /^Review the count/ }).first(), { scroll: false });
      },
    },
    {
      say: 'The app asks about the items you did not count. They stay as they are. Tap Review the count anyway.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Review the count anyway' }).first());
      },
    },
    {
      say: 'You see each item where the count and the records differ. Nothing changes until you tap Save the count.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: /^Save the count/ }).first());
      },
    },
    {
      say: 'Stock updated. The rice went down by 2 pieces, to the count.',
      async run(d) {
        await d.hide();
        await d.pause(1200);
      },
    },
  ],
};
