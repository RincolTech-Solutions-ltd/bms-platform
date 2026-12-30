// How-to video: buy stock (issue #1098, ADR-162, house style ADR-183 and ADR-252). Next to its article, src/help/articles/buy-stock.md. Each
// step has a short `caption` (above the phone, with its number), the words `say` (the voice and the captions file) and `run`,
// which really taps and types in the app while they are said; `after` runs between steps and is cut out of the video. The shop,
// its items, its suppliers and its prices are the fabricated Demo Shop seed (src/api/retail-mock-demo-shop.ts).

export default {
  article: 'buy-stock',
  title: 'How to record stock you bought',
  outcome: 'The purchase is saved and the stock went up.',
  start: '/staff/retail/stock',
  // Not on staging yet (walkthrough slice 4): demoshop's import writes the names in title case (Rice 5kg Bag) and calls its
  // branch Demo Shop (DS), so this script's labels do not match there.
  stagingSkip: 'demoshop names differ (title case, Demo Shop (DS)); slice 4',
  steps: [
    {
      caption: 'Open Buy stock',
      say: 'When goods arrive from a supplier, record them on Buy stock. Open the menu, and tap Buy stock.',
      async run(d) {
        await d.pause(900);
        await d.tap(d.page.getByRole('button', { name: 'Menu', exact: true }), { scroll: false });
        await d.tap(d.page.locator('.side-menu-drawer, .side-menu').getByRole('link', { name: 'Buy stock', exact: true }).first(), { scroll: false });
      },
    },
    {
      caption: 'Find the item',
      say: 'Tap the search box. Type part of its name, and tap it.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: /by name, code or category/ }).first());
        await d.type(d.page.locator('.ip-box input'), 'cooking', { clear: false });
        await d.tap(d.page.locator('.ip-screen [role=option]').filter({ hasText: 'Cooking oil' }).first(), { scroll: false });
      },
    },
    {
      caption: 'Type the two prices',
      say: 'Type the buying price of one piece, and the selling price.',
      async run(d) {
        await d.type(d.page.getByLabel(/^Buying price each/).first(), '6800');
        await d.type(d.page.getByLabel(/^Selling price each/).first(), '8500');
      },
    },
    {
      caption: 'How many for each branch',
      say: 'Type how many you bought for each branch. Here, 24 for the shop. Under it you see the stock now, and after this purchase.',
      async run(d) {
        await d.type(d.page.getByLabel('Main Shop (MS)', { exact: true }), '24');
        await d.leave();
        await d.pause(600);
      },
    },
    {
      caption: 'How is it paid?',
      say: 'Tap how it is paid. This supplier was paid in cash.',
      async run(d) {
        await d.tap(d.page.getByLabel('Cash', { exact: true }));
      },
    },
    {
      caption: 'Save: it asks a supplier',
      meant: /supplier/i,
      say: 'Now tap Save the purchase. Every purchase needs a supplier, so the app asks you to choose one.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: /^Save the purchase/ }).first(), { scroll: false });
        await d.show(d.page.getByRole('button', { name: /Choose the supplier/ }).first());
      },
    },
    {
      caption: 'Choose the supplier',
      meant: /supplier/i,
      say: 'Tap Choose the supplier. Type to find it, and tap it.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: /Choose the supplier/ }).first());
        const box = d.page.locator('.ip-box input');
        await d.type(box, 'whole', { clear: false });
        await d.tap(d.page.locator('.ip-screen [role=option]').filter({ hasText: 'Bluebird Wholesalers' }).first(), { scroll: false });
      },
    },
    {
      caption: 'Tap Save the purchase',
      say: 'Tap Save the purchase. The purchase is saved, with what you paid.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: /^Save the purchase/ }).first(), { scroll: false });
        await d.hide();
        await d.pause(900);
      },
    },
    {
      caption: 'The stock went up',
      say: 'Tap My stock. The cooking oil is now 48 pieces, 24 more than before.',
      async run(d) {
        await d.tap(d.page.locator('main').getByRole('button', { name: 'My stock', exact: true }).or(d.page.locator('main').getByRole('link', { name: 'My stock', exact: true })).first());
        await d.hide();
        await d.see(d.page.getByText('Cooking oil 1 litre').first(), 'the cooking oil is on My stock');
        await d.show(d.page.locator('main button.stock-row').filter({ hasText: 'Cooking oil 1 litre' }).first());
      },
    },
  ],
};
