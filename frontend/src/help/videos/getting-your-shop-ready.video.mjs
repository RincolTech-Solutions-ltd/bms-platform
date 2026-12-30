// How-to video: record your first sale (issue #1098, ADR-162, house style ADR-183 and ADR-252). Next to its article,
// src/help/articles/getting-your-shop-ready.md: a new shop adds its first item, then sells it. Each step has a short `caption` (the
// bar at the top, with its number), the words `say` (the voice and the captions file) and `run`, which really taps and types in the
// app while they are said. The shop is the fabricated new-shop seed (src/api/retail-mock-demo-shop.ts): the Demo Shop on its first
// day, with no item yet (issue #1153, ADR-180, ADR-181). The item and its prices are made up.

export default {
  article: 'getting-your-shop-ready',
  title: 'How to get your shop ready: your first item and your first sale',
  outcome: 'Your first item is added and your first sale is saved.',
  seed: 'new-shop',
  start: '/staff/retail',
  stagingSkip: 'a first-day shop with no item; staging has no such business yet (slice 4)',
  steps: [
    {
      caption: 'Tap Add your first item',
      say: 'A new shop has no items, so Sell finds nothing. Add your first item, then sell it. Tap Add your first item.',
      async run(d) {
        await d.pause(900);
        await d.tap(d.page.getByRole('link', { name: 'Add your first item', exact: true }).first());
      },
    },
    {
      caption: 'Name and two prices',
      say: 'Type the name. Leave the category as General. Type what you paid for one, and the price you sell one at.',
      async run(d) {
        await d.type(d.page.getByLabel(/^Name/).first(), 'Soda 500ml');
        await d.type(d.page.getByLabel(/^Buying price per/).first(), '1200');
        await d.type(d.page.getByLabel(/^Selling price per/).first(), '2000');
      },
    },
    {
      caption: 'How many, then Add',
      say: 'Type how many you have, and tap Add.',
      async run(d) {
        await d.type(d.page.getByLabel(/^How many pieces/).first(), '48');
        await d.tap(d.page.getByRole('button', { name: 'Add', exact: true }).first());
      },
    },
    {
      caption: 'Tap Sell it',
      say: 'The item is added. Tap Sell it.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Sell it', exact: true }).first());
      },
    },
    {
      caption: 'The item is on the sale',
      say: 'The sale opens with the item on it, one piece at its price.',
      async run(d) {
        // The sale's own line card, not just the words (issue #1231): Sell it opens the sale at once, but the line goes on only
        // after the sale has read the item at this branch. Until then the only "Soda 500ml" on the screen is Quick add's toast
        // ("Item Soda 500ml added"), which the sale's own toast replaces as the line goes on, so ringing the words could find
        // the toast and lose it a moment later.
        const line = d.page.locator('main .line-card').filter({ hasText: 'Soda 500ml' });
        await d.see(line, 'Soda 500ml is on the sale');
        await d.show(line);
      },
    },
    {
      caption: 'Cash: type what you got',
      say: 'Tap Cash, then Work out the change, and type the money the customer gave you. The change shows in large figures.',
      async run(d) {
        await d.tap(d.page.getByLabel('Cash', { exact: true }));
        await d.tap(d.page.getByRole('button', { name: /^Work out the change/ }));
        await d.type(d.page.getByLabel('Amount received (UGX)'), '5000');
        await d.show(d.page.getByText('Change to give').first());
      },
    },
    {
      caption: 'Tap Record sale',
      say: 'Tap Record sale.',
      async run(d) {
        await d.tap(d.page.locator('[data-tour="sale-save"]'), { scroll: false });
        await d.page.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' }));
        await d.pause(900);
      },
    },
    {
      caption: 'Your first sale is saved',
      say: 'Your first sale is saved, with the change to give. It shows in your figures.',
      async run(d) {
        await d.show(d.page.getByText(/^Sale saved/).first());
        await d.pause(1200);
      },
    },
  ],
};
