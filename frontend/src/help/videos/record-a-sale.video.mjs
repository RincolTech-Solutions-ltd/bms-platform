// How-to video: record a sale (issue #1098, ADR-161). Next to its article, src/help/articles/record-a-sale.md. Each scene's `say`
// is the voice-over and the captions; `run` uses the real app while it is said; `after` runs between scenes, hidden by the crossfade.
// The shop, its items and its prices are the fabricated Demo Shop seed (src/api/retail-mock-demo-shop.ts).

const picker = (page) => page.getByRole('button', { name: /by name, code or category/ }).first();
const search = (page) => page.locator('.ip-box input');
const option = (page, name) => page.locator('.ip-screen [role=option]').filter({ hasText: name }).first();

export default {
  article: 'record-a-sale',
  title: 'How to record a sale',
  start: '/staff/retail/stock',
  scenes: [
    {
      say: 'This video shows how to record a sale. Tap Sell, at the bottom of the screen.',
      async run(d) {
        await d.pause(1200);
        await d.tap(d.page.locator('nav').getByRole('link', { name: 'Sell', exact: true }).last(), { scroll: false });
      },
    },
    {
      say: 'Tap Find an item. Type part of the item name, then tap the item.',
      async run(d) {
        await d.tap(picker(d.page));
        await d.type(search(d.page), 'soda', { clear: false });
        await d.tap(option(d.page, 'Soda 500ml'), { scroll: false });
      },
    },
    {
      say: 'The item is on the sale. The customer wants two, so tap the plus button.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: /^One more/ }).first());
      },
    },
    {
      say: 'Add more items the same way. Here we add a packet of sugar.',
      async run(d) {
        await d.tap(picker(d.page));
        await d.type(search(d.page), 'sugar', { clear: false });
        await d.tap(option(d.page, 'Sugar 1kg packet'), { scroll: false });
      },
    },
    {
      say: 'Choose how the customer pays. For cash, type the money the customer gave you. The change shows in large figures.',
      async run(d) {
        await d.tap(d.page.getByLabel('Cash', { exact: true }));
        await d.type(d.page.getByLabel('Amount received (UGX)'), '10000');
        await d.scrollTo(d.page.getByText('Change to give').first());
      },
    },
    {
      say: 'Check the total, then tap Record sale.',
      async run(d) {
        await d.tap(d.page.locator('[data-tour="sale-save"]'), { scroll: false });
        await d.page.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' }));
        await d.pause(900);
      },
    },
    {
      say: 'The sale is saved. You see the change to give, and you can show the receipt or share it on WhatsApp.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'View receipt' }));
        await d.hide();
        await d.pause(800);
      },
      async after(d) {
        await d.go('/staff/retail/sales');
      },
    },
    {
      say: 'All sales now counts the new sale, and the total has gone up.',
      async run(d) {
        await d.hide();
        await d.pause(1500);
      },
    },
  ],
};
