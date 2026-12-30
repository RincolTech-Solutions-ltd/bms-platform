// How-to video and walkthrough test: see what sizes are running out (walkthrough suite slice 1, issue #1198, house style ADR-183 and ADR-252,
// test ADR-185). Next to its article, src/help/articles/sizes-running-out.md. Each step has a short `caption` (the bar at the top,
// with its number), the words `say` (the voice and the captions file) and `run`, which really taps and types in the app while they
// are said; `d.see` checks what must show. The shop, its items in sizes and colours and their stock are the fabricated clothes and
// bedding shop (src/api/retail-mock-clothes-shop.ts): a few sizes are low or out on purpose.

export default {
  article: 'sizes-running-out',
  title: 'How to see what sizes are running out',
  outcome: 'You know which sizes to buy next.',
  seed: 'clothes-shop',
  start: '/staff/retail/stock',
  stagingSkip: 'needs the clothes items on retaildemo; slice 4 makes them through the screens first',
  steps: [
    {
      caption: 'On My stock, tap Low',
      say: 'Every size and colour has its own stock, so you see which ones are running out. On My stock, tap Low. The number says how many.',
      async run(d) {
        await d.pause(900);
        await d.tap(d.page.getByRole('radio', { name: /^Low/ }).first());
        await d.see(d.page.locator('main').getByText('Baby bodysuit (0-3m, Pink)').first(), 'the low sizes are listed');
      },
    },
    {
      caption: 'Each low size and colour',
      say: 'The list shows each size and colour with 10 or fewer left, here or at the store, and the ones that are out.',
      async run(d) {
        await d.show(d.page.locator('main').getByText('Baby bodysuit (0-3m, Pink)').first());
        await d.pause(600);
      },
    },
    {
      caption: 'Type a name to see one item',
      say: 'To see one item, type its name. Here, T-shirt. The black one in M has 3 left, and the red one in extra large has none.',
      async run(d) {
        await d.type(d.page.getByLabel('Search by name, code, barcode or category').first(), 't-shirt');
        await d.see(d.page.locator('main').getByText('T-shirt (XL, Red)').first(), 'the red T-shirt in XL is listed');
        await d.show(d.page.locator('main').getByText('T-shirt (M, Black)').first(), d.page.locator('main').getByText('T-shirt (XL, Red)').first());
      },
    },
    {
      caption: 'Tap Out',
      say: 'Tap Out to see only the sizes you have none of at all.',
      async run(d) {
        await d.tap(d.page.getByRole('radio', { name: /^Out/ }).first());
        await d.see(d.page.locator('main').getByText('T-shirt (XL, Red)').first(), 'the red T-shirt in XL is out');
        await d.pause(900);
      },
    },
    {
      caption: 'Buy them on Buy stock',
      say: 'Write these sizes down for your supplier, and when they come, record them on Buy stock, in the menu.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Menu', exact: true }), { scroll: false });
        await d.show(d.page.locator('.side-menu-drawer, .side-menu').getByRole('link', { name: 'Buy stock', exact: true }).first());
      },
    },
  ],
};
