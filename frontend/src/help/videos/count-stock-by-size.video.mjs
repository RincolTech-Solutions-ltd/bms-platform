// How-to video and walkthrough test: count stock by size (walkthrough suite slice 1, issue #1198, house style ADR-183 and ADR-252, test
// ADR-185). Next to its article, src/help/articles/count-stock-by-size.md. Each step has a short `caption` (the bar at the top, with
// its number), the words `say` (the voice and the captions file) and `run`, which really taps and types in the app while they are
// said; `d.see` checks what must show. The shop, its bodysuits in sizes and colours and their stock are the fabricated clothes and
// bedding shop (src/api/retail-mock-clothes-shop.ts).

const option = (page, name) => page.locator('.ip-screen [role=option]').filter({ hasText: name }).first();

export default {
  article: 'count-stock-by-size',
  title: 'How to count stock by size',
  outcome: 'The stock of each size now matches the shelf.',
  seed: 'clothes-shop',
  start: '/staff/retail/stock',
  stagingSkip: 'needs the clothes items on retaildemo; slice 4 makes them through the screens first',
  steps: [
    {
      caption: 'Open Count stock',
      say: 'Count each size and colour on its own, the way they sit on the shelf. Open the menu, and tap Count stock.',
      async run(d) {
        await d.pause(900);
        await d.tap(d.page.getByRole('button', { name: 'Menu', exact: true }), { scroll: false });
        await d.tap(d.page.locator('.side-menu-drawer, .side-menu').getByRole('link', { name: 'Count stock', exact: true }).first());
      },
    },
    {
      caption: 'Find the size and colour',
      say: 'Tap the search box, and type the name and the size. Here, bodysuit 0 to 3 months. Tap the white one.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: /by name, code or category/ }).first());
        await d.type(d.page.locator('.ip-box input'), 'bodysuit 0-3m', { clear: false });
        await d.tap(option(d.page, 'Baby bodysuit (0-3m, White)'), { scroll: false });
      },
    },
    {
      caption: 'Type how many you counted',
      say: 'Type how many you counted of that size and colour. There are 10 on the shelf.',
      async run(d) {
        await d.type(d.page.getByLabel('Baby bodysuit (0-3m, White) (piece)', { exact: true }), '10');
        await d.page.keyboard.press('Tab');
        await d.pause(600);
      },
    },
    {
      caption: 'Use my count',
      say: 'The app holds 12, so it says 2 fewer than the app. Tap Use my count.',
      async run(d) {
        await d.see(d.page.getByText(/2 fewer than the app/).first(), 'the count shows 2 fewer than the app');
        await d.scrollTo(d.page.getByText(/fewer than the app/).first());
        await d.tap(d.page.getByRole('radio', { name: 'Use my count' }).first());
      },
    },
    {
      caption: 'The next colour',
      say: 'Go back to the list, and count the next colour of the same size. The pink one: 2 on the shelf, the same as the app.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Back to the list', exact: true }));
        await d.tap(d.page.getByRole('button', { name: /by name, code or category/ }).first());
        await d.type(d.page.locator('.ip-box input'), 'bodysuit 0-3m', { clear: false });
        await d.tap(option(d.page, 'Baby bodysuit (0-3m, Pink)'), { scroll: false });
        await d.type(d.page.getByLabel('Baby bodysuit (0-3m, Pink) (piece)', { exact: true }), '2');
        await d.page.keyboard.press('Tab');
        await d.see(d.page.getByText('Matches the app').first(), 'the pink count matches the app');
      },
    },
    {
      caption: 'Tap Review the count',
      say: 'Go back to the list, and tap Review the count. The sizes you did not count stay as they are. Tap Review the count anyway.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Back to the list', exact: true }));
        await d.tap(d.page.getByRole('button', { name: /^Review the count/ }).first(), { scroll: false });
        await d.tap(d.page.getByRole('button', { name: 'Review the count anyway' }).first());
      },
    },
    {
      caption: 'Tap Save the count',
      say: 'You see the size and colour that differs. Tap Save the count.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: /^Save the count/ }).first());
      },
    },
    {
      caption: 'Stock updated',
      say: 'Stock updated. The white bodysuit in 0 to 3 months went down by 2, to your count.',
      async run(d) {
        await d.hide();
        await d.see('Stock updated', 'the count is saved');
        await d.pause(1200);
      },
    },
  ],
};
