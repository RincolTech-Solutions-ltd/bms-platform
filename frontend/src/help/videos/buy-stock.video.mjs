// How-to video: buy stock (issue #1098, ADR-162). Next to its article, src/help/articles/buy-stock.md. Each scene's `say` is the
// voice-over and the captions; `run` uses the real app while it is said; `after` runs between scenes, hidden by the crossfade.
// The shop, its items, its suppliers and its prices are the fabricated Demo Shop seed (src/api/retail-mock-demo-shop.ts).

export default {
  article: 'buy-stock',
  title: 'How to record stock you bought',
  start: '/staff/retail/stock',
  scenes: [
    {
      say: 'When goods arrive from a supplier, record them on Buy stock. Open the menu, and tap Buy stock.',
      async run(d) {
        await d.pause(900);
        await d.tap(d.page.getByRole('button', { name: 'Menu', exact: true }), { scroll: false });
        await d.tap(d.page.locator('.side-menu-drawer, .side-menu').getByRole('link', { name: 'Buy stock', exact: true }).first(), { scroll: false });
      },
    },
    {
      say: 'Tap Find an item. Type part of its name, and tap it.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: /by name, code or category/ }).first());
        await d.type(d.page.locator('.ip-box input'), 'cooking', { clear: false });
        await d.tap(d.page.locator('.ip-screen [role=option]').filter({ hasText: 'Cooking oil' }).first(), { scroll: false });
      },
    },
    {
      say: 'Type the buying price of one piece, and the selling price.',
      async run(d) {
        await d.type(d.page.getByLabel(/^Buying price each/).first(), '6800');
        await d.type(d.page.getByLabel(/^Selling price each/).first(), '8500');
      },
    },
    {
      say: 'Type how many you bought for each branch. Here, 24 for the shop. Under it you see the stock now, and after this purchase.',
      async run(d) {
        await d.type(d.page.getByLabel('Demo Shop (DS)', { exact: true }), '24');
        await d.page.keyboard.press('Tab');
        await d.pause(600);
      },
    },
    {
      say: 'Choose Paid how. This supplier was paid in cash.',
      async run(d) {
        await d.tap(d.page.getByLabel('Cash', { exact: true }));
      },
    },
    {
      say: 'Now tap Save the purchase. Every purchase needs a supplier, so the app asks you to choose one.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: /^Save the purchase/ }).first(), { scroll: false });
        await d.pause(900);
      },
    },
    {
      say: 'Tap Choose the supplier. Type to find it, and tap it.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: /Choose the supplier/ }).first());
        const box = d.page.locator('.ip-box input');
        await d.type(box, 'whole', { clear: false });
        await d.tap(d.page.locator('.ip-screen [role=option]').filter({ hasText: 'Demo Wholesaler' }).first(), { scroll: false });
      },
    },
    {
      say: 'Tap Save the purchase. The purchase is saved, with what you paid.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: /^Save the purchase/ }).first(), { scroll: false });
        await d.hide();
        await d.pause(900);
      },
    },
    {
      say: 'Tap My stock. The cooking oil is now 48 pieces, 24 more than before.',
      async run(d) {
        await d.tap(d.page.locator('main').getByRole('button', { name: 'My stock', exact: true }).or(d.page.locator('main').getByRole('link', { name: 'My stock', exact: true })).first());
        await d.hide();
        await d.scrollTo(d.page.getByText('Cooking oil 1 litre').first());
        await d.pause(1500);
      },
    },
  ],
};
