// How-to video and walkthrough test: sell a size and colour (walkthrough suite slice 1, issue #1198, house style ADR-183, test
// ADR-184). Next to its article, src/help/articles/sell-a-size-and-colour.md. Each step has a short `caption` (the bar at the top,
// with its number), the words `say` (the voice and the captions file) and `run`, which really taps and types in the app while they
// are said; `d.see` checks what must show. The shop, its T-shirts and bodysuits in sizes and colours, their prices and stock are the
// fabricated clothes and bedding shop (src/api/retail-mock-clothes-shop.ts). Sell shows no item photo on a phone today (the
// full-screen picker of #996 has none); the photos come with #1196, and the video is recorded again then.

const picker = (page) => page.getByRole('button', { name: /by name, code or category/ }).first();
const search = (page) => page.locator('.ip-box input');
const option = (page, name) => page.locator('.ip-screen [role=option]').filter({ hasText: name }).first();

export default {
  article: 'sell-a-size-and-colour',
  title: 'How to sell a size and colour',
  seed: 'clothes-shop',
  start: '/staff/retail/stock',
  stagingSkip: 'needs the clothes items on retaildemo; slice 4 makes them through the screens first',
  steps: [
    {
      caption: 'Tap Sell',
      say: 'Each size and colour is its own item on the sale, with its own stock. Tap Sell, at the bottom of the screen.',
      async run(d) {
        await d.pause(900);
        await d.tap(d.page.locator('nav').getByRole('link', { name: 'Sell', exact: true }).last(), { scroll: false });
      },
    },
    {
      caption: 'Type the name and the size',
      say: 'Tap Find an item. Type the name and the size, here T-shirt M. You see every colour of that size, with how many are left.',
      async run(d) {
        await d.tap(picker(d.page));
        await d.type(search(d.page), 't-shirt m', { clear: false });
        await d.see(option(d.page, 'T-shirt (M, Black)'), 'every colour of size M is listed');
        await d.pause(900);
      },
    },
    {
      caption: 'Tap the colour',
      say: 'The customer wants red. Tap T-shirt, M, red.',
      async run(d) {
        await d.tap(option(d.page, 'T-shirt (M, Red)'), { scroll: false });
        await d.see(d.page.getByRole('button', { name: 'One more T-shirt (M, Red)' }), 'the red T-shirt in M is on the sale');
      },
    },
    {
      caption: 'Add a baby bodysuit',
      say: 'Add the next item the same way. A pink bodysuit for a newborn, size 0 to 3 months. Only 2 are left.',
      async run(d) {
        await d.tap(picker(d.page));
        await d.type(search(d.page), 'bodysuit 0-3m', { clear: false });
        await d.see(option(d.page, 'Baby bodysuit (0-3m, Pink)').getByText(/^2 piece/), 'the pink bodysuit 0-3m shows 2 left');
        await d.tap(option(d.page, 'Baby bodysuit (0-3m, Pink)'), { scroll: false });
      },
    },
    {
      caption: 'Cash: type what you got',
      say: 'The customer pays cash. Type the money you got. The change shows in large figures.',
      async run(d) {
        await d.tap(d.page.getByLabel('Cash', { exact: true }));
        await d.type(d.page.getByLabel('Amount received (UGX)'), '30000');
        await d.show(d.page.getByText('Change to give').first());
      },
    },
    {
      caption: 'Tap Record sale',
      say: 'Check the total, 25,000, then tap Record sale.',
      async run(d) {
        await d.see(d.page.locator('[data-tour="sale-save"]').getByText('25,000'), 'the total is 25,000');
        await d.tap(d.page.locator('[data-tour="sale-save"]'), { scroll: false });
        await d.page.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' }));
        await d.pause(900);
      },
    },
    {
      caption: 'Each size on the receipt',
      say: 'The sale is saved. Tap View receipt. Each line names the size and the colour sold, and its stock went down by one.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'View receipt' }));
        await d.see(d.page.getByText('Baby bodysuit (0-3m, Pink)').last(), 'the receipt names the size and colour');
        await d.scrollTo(d.page.getByText('Baby bodysuit (0-3m, Pink)').last());
        await d.pause(1500);
      },
    },
  ],
};
