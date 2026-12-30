// How-to video: record a sale (issue #1098, ADR-162, house style ADR-183 and ADR-252). Next to its article, src/help/articles/record-a-sale.md.
// Each step has a short `caption` (above the phone, with its number), the words `say` (the voice and the captions file) and
// `run`, which really taps and types in the app while they are said. The shop, its items and its prices are the fabricated Demo
// Shop seed (src/api/retail-mock-demo-shop.ts).

const picker = (page) => page.getByRole('button', { name: /by name, code or category/ }).first();
const search = (page) => page.locator('.ip-box input');
const option = (page, name) => page.locator('.ip-screen [role=option]').filter({ hasText: name }).first();

export default {
  article: 'record-a-sale',
  title: 'How to record a sale',
  outcome: 'The sale is saved and the stock goes down by itself.',
  start: '/staff/retail/stock',
  staging: 'demoshop',
  steps: [
    {
      caption: 'Tap Sell',
      say: 'Tap Sell, at the bottom of the screen.',
      async run(d) {
        await d.pause(900);
        await d.tap(d.page.locator('nav').getByRole('link', { name: 'Sell', exact: true }).last(), { scroll: false });
      },
    },
    {
      caption: 'Find the item',
      say: 'Tap the search box. Type part of the item name, then tap the item.',
      async run(d) {
        await d.tap(picker(d.page));
        await d.type(search(d.page), 'soda', { clear: false });
        await d.tap(option(d.page, 'Soda 500ml'), { scroll: false });
      },
    },
    {
      caption: 'Two of them: tap plus',
      say: 'The item is on the sale. The customer wants two, so tap the plus button.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: /^One more/ }).first());
      },
    },
    {
      caption: 'Add the next item',
      say: 'Add more items the same way. Here we add a packet of sugar.',
      async run(d) {
        await d.tap(picker(d.page));
        await d.type(search(d.page), 'sugar', { clear: false });
        await d.tap(option(d.page, 'Sugar 1kg packet'), { scroll: false });
      },
    },
    {
      caption: 'Cash: type what you got',
      say: 'Choose how the customer pays. For cash, tap Work out the change, and type the money the customer gave you. The change shows in large figures.',
      async run(d) {
        await d.tap(d.page.getByLabel('Cash', { exact: true }));
        await d.tap(d.page.getByRole('button', { name: /^Work out the change/ }));
        await d.type(d.page.getByLabel('Amount received (UGX)'), '10000');
        await d.show(d.page.getByText('Change to give').first());
      },
    },
    {
      caption: 'Tap Record sale',
      say: 'Check the total, then tap Record sale.',
      async run(d) {
        await d.tap(d.page.locator('[data-tour="sale-save"]'), { scroll: false });
        await d.page.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' }));
        await d.pause(900);
      },
    },
    {
      caption: 'Saved: see the receipt',
      say: 'The sale is saved. You see the total and the change to give. Tap View receipt to see it, or Share receipt to send it on WhatsApp.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'View receipt' }));
        await d.pause(800);
      },
    },
    {
      caption: 'Every item on the receipt',
      say: 'The receipt lists each item the customer bought.',
      async run(d) {
        await d.see(d.page.getByText(/sugar 1kg packet/i).last(), 'the receipt lists the sugar');
        await d.scrollTo(d.page.getByText(/sugar 1kg packet/i).last());
        await d.pause(1500);
      },
    },
  ],
};
