// How-to video: move stock from a store to a shop (issue #1098, ADR-162, house style ADR-183 and ADR-252). Next to its article,
// src/help/articles/move-stock-store-to-shop.md. Each step has a short `caption` (above the phone, with its number), the words
// `say` (the voice and the captions file) and `run`, which really taps and types in the app while they are said; `after` runs
// between steps and is cut out of the video. The shop, the store, the items and their stock are the fabricated Demo Shop seed
// (src/api/retail-mock-demo-shop.ts).

export default {
  article: 'move-stock-store-to-shop',
  title: 'How to move stock from the store to the shop',
  outcome: 'The stock left the store and is in the shop.',
  start: '/staff/retail/stock',
  // Not on staging yet (walkthrough slice 4): demoshop's import writes the names in title case (Rice 5kg Bag) and calls its
  // branch Demo Shop (DS), so this script's labels do not match there.
  stagingSkip: 'demoshop names differ (title case, Demo Shop (DS)); slice 4',
  steps: [
    {
      caption: 'Switch to the store',
      say: 'Stock leaves from the branch you are working in. So first open the menu, and use Switch branch to choose the store.',
      async run(d) {
        await d.pause(900);
        await d.tap(d.page.getByRole('button', { name: 'Menu', exact: true }), { scroll: false });
        await d.choose(d.page.getByLabel('Switch branch'), 'Back Store (ST) (store)');
      },
    },
    {
      caption: 'Tap Move stock',
      say: 'Then tap Move stock, under Stock.',
      async run(d) {
        const menu = d.page.locator('.side-menu-drawer, .side-menu');
        if (!(await menu.getByRole('link', { name: 'Move stock', exact: true }).first().isVisible())) {
          await d.tap(d.page.getByRole('button', { name: 'Menu', exact: true }), { scroll: false });
        }
        await d.tap(menu.getByRole('link', { name: 'Move stock', exact: true }).first());
      },
    },
    {
      caption: 'To branch: the shop',
      say: 'From shows the store. In To branch, pick the shop.',
      async run(d) {
        await d.choose(d.page.getByLabel('To branch'), 'Main Shop (MS)');
      },
    },
    {
      caption: 'Find the item',
      say: 'Type part of the item name, and tap it. Here, soda.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: /by name, code or category/ }).first());
        await d.type(d.page.locator('.ip-box input'), 'soda', { clear: false });
        await d.tap(d.page.locator('.ip-screen [role=option]').filter({ hasText: 'Soda 500ml' }).first(), { scroll: false });
      },
    },
    {
      caption: 'More than the store holds',
      meant: /96|in stock|more than/i,
      say: 'Type how many you are moving. You cannot move more than the store holds. Type 200, and the app says only 96 are there.',
      async run(d) {
        await d.type(d.page.getByLabel(/^Quantity/).first(), '200');
        await d.tap(d.page.getByRole('button', { name: 'Move stock', exact: true }));
        await d.show(d.page.getByText(/Only 96 pieces in stock/).first());
      },
    },
    {
      caption: 'Type 24',
      meant: /96|in stock|more than/i,
      say: 'The shop needs 24, so type 24.',
      async run(d) {
        await d.type(d.page.getByLabel(/^Quantity/).first(), '24');
        await d.leave();
        await d.pause(500);
      },
    },
    {
      caption: 'Tap Move stock',
      say: 'Tap Move stock. The page says Stock moved, from the store to the shop, and how many.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Move stock', exact: true }));
        await d.show(d.page.getByRole('heading', { name: 'Stock moved' }).first());
      },
    },
  ],
};
