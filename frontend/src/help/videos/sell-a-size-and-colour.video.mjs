// How-to video and walkthrough test: sell a size and colour (walkthrough suite slice 1, issue #1198, house style ADR-183 and ADR-252, test
// ADR-185). Next to its article, src/help/articles/sell-a-size-and-colour.md. Each step has a short `caption` (the bar at the top,
// with its number), the words `say` (the voice and the captions file) and `run`, which really taps and types in the app while they
// are said; `d.see` checks what must show. The shop, its T-shirts and bodysuits in sizes and colours, their photos (drawn in code),
// prices and stock are the fabricated clothes and bedding shop (src/api/retail-mock-clothes-shop.ts). It sells by picture (issue
// #1196, ADR-184): the Pictures view, the item's photo, then the colour and the size as chips, each colour with its own photo.

const card = (page, name) => page.locator('.pic-card').filter({ hasText: name }).first();
const sheet = (page) => page.getByRole('dialog');
const chip = (page, group, name) => sheet(page).getByRole('group', { name: group }).getByRole('button').filter({ hasText: new RegExp(`^\\s*${name}\\s*$`) }).first();

export default {
  article: 'sell-a-size-and-colour',
  title: 'How to sell a size and colour',
  outcome: 'The sale is saved, with each size and colour.',
  seed: 'clothes-shop',
  start: '/staff/retail/stock',
  stagingSkip: 'needs the clothes items on retaildemo; slice 4 makes them through the screens first',
  steps: [
    {
      caption: 'Tap Sell, then Pictures',
      say: 'You can sell by the photo of the item. Tap Sell, at the bottom of the screen, then tap Pictures.',
      async run(d) {
        await d.pause(900);
        await d.tap(d.page.locator('nav').getByRole('link', { name: 'Sell', exact: true }).last(), { scroll: false });
        await d.tap(d.page.getByRole('radio', { name: 'Pictures' }));
        await d.see(card(d.page, 'T-shirt'), 'the T-shirt card shows');
      },
    },
    {
      caption: 'Tap the photo of the item',
      say: 'Each item shows once, with its photo. The customer wants a T-shirt. Tap its photo.',
      async run(d) {
        await d.tap(card(d.page, 'T-shirt'));
        await d.see(sheet(d.page).getByRole('group', { name: 'Colour' }), 'the colours of the T-shirt show');
      },
    },
    {
      caption: 'Tap the colour',
      say: 'Tap the colour. Here, red. The photo shows the red one.',
      async run(d) {
        await d.tap(chip(d.page, 'Colour', 'Red'), { scroll: false });
        await d.pause(600);
      },
    },
    {
      caption: 'Tap the size, then Add',
      say: 'Tap the size, M. Then tap Add. The red T-shirt in M is on the sale.',
      async run(d) {
        await d.tap(chip(d.page, 'Size', 'M'), { scroll: false });
        await d.tap(sheet(d.page).getByRole('button', { name: /^Add T-shirt \(M, Red\)/ }), { scroll: false });
        await d.see(d.page.getByRole('button', { name: 'One more T-shirt (M, Red)' }), 'the red T-shirt in M is on the sale');
      },
    },
    {
      caption: 'Add a baby bodysuit',
      say: 'Add the next item the same way. A pink bodysuit for a newborn, size 0 to 3 months.',
      async run(d) {
        await d.tap(card(d.page, 'Baby bodysuit'));
        await d.tap(chip(d.page, 'Colour', 'Pink'), { scroll: false });
        await d.tap(chip(d.page, 'Size', '0-3m'), { scroll: false });
        await d.tap(sheet(d.page).getByRole('button', { name: /^Add Baby bodysuit \(0-3m, Pink\)/ }), { scroll: false });
        await d.see(d.page.getByRole('button', { name: 'One more Baby bodysuit (0-3m, Pink)' }), 'the pink bodysuit is on the sale');
      },
    },
    {
      caption: 'Cash: type what you got',
      say: 'The customer pays cash. Tap Work out the change, and type the money you got. The change shows in large figures.',
      async run(d) {
        await d.tap(d.page.getByLabel('Cash', { exact: true }));
        await d.tap(d.page.getByRole('button', { name: /^Work out the change/ }));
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
