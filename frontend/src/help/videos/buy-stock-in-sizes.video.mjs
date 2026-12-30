// How-to video and walkthrough test: buy stock in sizes (walkthrough suite slice 1, issue #1198, house style ADR-183 and ADR-252, test
// ADR-185). Next to its article, src/help/articles/buy-stock-in-sizes.md. Each step has a short `caption` (the bar at the top, with
// its number), the words `say` (the voice and the captions file) and `run`, which really taps and types in the app while they are
// said; `d.see` checks what must show. The shop, its T-shirts in sizes and colours, its suppliers and prices are the fabricated
// clothes and bedding shop (src/api/retail-mock-clothes-shop.ts). Buy stock takes each size and colour as its own line.

const picker = (page) => page.getByRole('button', { name: /by name, code or category/ }).first();
const search = (page) => page.locator('.ip-box input');
const option = (page, name) => page.locator('.ip-screen [role=option]').filter({ hasText: name }).first();

export default {
  article: 'buy-stock-in-sizes',
  title: 'How to buy stock in sizes',
  outcome: 'Each size you bought is in stock.',
  seed: 'clothes-shop',
  start: '/staff/retail/stock',
  stagingSkip: 'needs the clothes items on retaildemo; slice 4 makes them through the screens first',
  steps: [
    {
      caption: 'Open Buy stock',
      say: 'New T-shirts arrived from the supplier, in two sizes. Open the menu, and tap Buy stock.',
      async run(d) {
        await d.pause(900);
        await d.tap(d.page.getByRole('button', { name: 'Menu', exact: true }), { scroll: false });
        await d.tap(d.page.locator('.side-menu-drawer, .side-menu').getByRole('link', { name: 'Buy stock', exact: true }).first(), { scroll: false });
      },
    },
    {
      caption: 'Find the first size',
      say: 'Each size and colour is a line of its own. Tap the search box, type the name and the size, and tap the colour. Here, T-shirt, M, black.',
      async run(d) {
        await d.tap(picker(d.page));
        await d.type(search(d.page), 't-shirt m', { clear: false });
        await d.tap(option(d.page, 'T-shirt (M, Black)'), { scroll: false });
      },
    },
    {
      caption: 'How many of this size',
      say: 'The prices come from the item. Type how many you bought for the shop. Here, 12.',
      async run(d) {
        await d.type(d.page.getByLabel('Main Shop (MS)', { exact: true }).last(), '12');
        await d.leave();
        await d.pause(600);
      },
    },
    {
      caption: 'Add the next size',
      say: 'Add the next size the same way. T-shirt, extra large, red. There are none left at all, so buy 12 of these too.',
      async run(d) {
        await d.tap(picker(d.page));
        await d.type(search(d.page), 't-shirt xl', { clear: false });
        await d.tap(option(d.page, 'T-shirt (XL, Red)'), { scroll: false });
        await d.type(d.page.getByLabel('Main Shop (MS)', { exact: true }).last(), '12');
        await d.leave();
        await d.pause(600);
      },
    },
    {
      caption: 'How it is paid, and the supplier',
      say: 'Tap how it is paid, here cash. Tap Choose the supplier, type to find it, and tap it.',
      async run(d) {
        await d.tap(d.page.getByLabel('Cash', { exact: true }));
        await d.tap(d.page.getByRole('button', { name: /Choose the supplier/ }).first());
        await d.type(d.page.locator('.ip-box input'), 'blue', { clear: false });
        await d.tap(d.page.locator('.ip-screen [role=option]').filter({ hasText: 'Bluebird Textiles' }).first(), { scroll: false });
      },
    },
    {
      caption: 'Tap Save the purchase',
      say: 'Check the two lines, and tap Save the purchase.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: /^Save the purchase/ }).first(), { scroll: false });
        await d.hide();
        await d.pause(900);
      },
    },
    {
      caption: 'Each size went up',
      say: 'Tap My stock. The black T-shirt in M went from 3 to 15, and the red one in extra large from none to 12.',
      async run(d) {
        await d.tap(d.page.locator('main').getByRole('button', { name: 'My stock', exact: true }).or(d.page.locator('main').getByRole('link', { name: 'My stock', exact: true })).first());
        await d.hide();
        const row = d.page.locator('main').getByText('T-shirt (M, Black)').first();
        await d.scrollTo(row);
        await d.see(d.page.locator('main').locator('article, li, .rt-card, section').filter({ hasText: 'T-shirt (M, Black)' }).filter({ hasText: /15 pieces/ }).first(), 'the black T-shirt in M now has 15');
        await d.show(d.page.locator('main button.stock-row').filter({ hasText: 'T-shirt (M, Black)' }).or(row).first());
      },
    },
  ],
};
