// How-to video: count stock (issue #1098, ADR-162, house style ADR-183 and ADR-252). Next to its article, src/help/articles/count-stock.md.
// Each step has a short `caption` (above the phone, with its number), the words `say` (the voice and the captions file) and
// `run`, which really taps and types in the app while they are said; `after` runs between steps and is cut out of the video. The
// shop, its items and their stock are the fabricated Demo Shop seed (src/api/retail-mock-demo-shop.ts).

export default {
  article: 'count-stock',
  title: 'How to count stock',
  outcome: 'The stock now matches the shelf.',
  start: '/staff/retail/stock',
  // Not on staging yet (walkthrough slice 4): demoshop's import writes the names in title case (Rice 5kg Bag) and calls its
  // branch Demo Shop (DS), so this script's labels do not match there.
  stagingSkip: 'demoshop names differ (title case, Demo Shop (DS)); slice 4',
  steps: [
    {
      caption: 'Open Count stock',
      say: 'Count what is on the shelf, and enter it. Open the menu, and tap Count stock, under Stock.',
      async run(d) {
        await d.pause(900);
        await d.tap(d.page.getByRole('button', { name: 'Menu', exact: true }), { scroll: false });
        await d.tap(d.page.locator('.side-menu-drawer, .side-menu').getByRole('link', { name: 'Count stock', exact: true }).first());
      },
    },
    {
      caption: 'Find the item',
      say: 'Find each item by typing part of its name, and tap it. Here, rice.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: /by name, code or category/ }).first());
        await d.type(d.page.locator('.ip-box input'), 'rice', { clear: false });
        await d.tap(d.page.locator('.ip-screen [role=option]').filter({ hasText: 'Rice 5kg bag' }).first(), { scroll: false });
      },
    },
    {
      caption: 'Type how many you counted',
      say: 'Type how many you counted. There are 10 bags on the shelf.',
      async run(d) {
        await d.type(d.page.getByLabel('Rice 5kg bag (piece)', { exact: true }), '10');
        await d.leave();
        await d.pause(600);
      },
    },
    {
      caption: 'Use my count',
      say: 'The app holds 12, so it says 2 fewer than the app. Use my count corrects the stock to your count when you save.',
      async run(d) {
        await d.scrollTo(d.page.getByText(/fewer than the app/).first());
        await d.tap(d.page.getByRole('radio', { name: 'Use my count' }).first());
      },
    },
    {
      caption: 'Tap Review the count',
      say: 'Go back to the list. Counted only some items today? Tap Review the count.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Back to the list', exact: true }));
        await d.tap(d.page.getByRole('button', { name: /^Review the count/ }).first(), { scroll: false });
      },
    },
    {
      caption: 'Items you did not count',
      say: 'The app asks about the items you did not count. They stay as they are. Tap Review the count anyway.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Review the count anyway' }).first());
      },
    },
    {
      caption: 'Tap Save the count',
      say: 'You see each item where the count and the records differ. Nothing changes until you tap Save the count.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: /^Save the count/ }).first());
      },
    },
    {
      caption: 'Stock updated',
      say: 'Stock updated. The rice went down by 2 pieces, to the count.',
      async run(d) {
        await d.hide();
        await d.see('Stock updated', 'the count is saved');
        await d.show(d.page.getByText(/^Stock updated/).first());
      },
    },
  ],
};
