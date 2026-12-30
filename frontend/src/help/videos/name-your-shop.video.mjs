// How-to video: name your shop (issue #1098, ADR-162, house style ADR-183 and ADR-252), the first step of a new business (#1191, ADR-182).
// Next to its article, src/help/articles/name-your-shop.md. Each step has a short `caption` (above the phone, with its number),
// the words `say` (the voice and the captions file) and `run`, which really taps and types in the app while they are said. The
// shop is the fabricated unnamed-shop seed (src/api/retail-mock-demo-shop.ts): retail only, one branch still called Head Office,
// no item, so the Name your shop step stands in front of Retail. The branch calls are the server's, not the retail mock's, so
// `routes` answers them in the browser and puts the new shop in the mock profile's branch list, as the server's profile would;
// nothing is sent anywhere. It shows the common mistake: a name like "Shop 1" is refused.

const HQ = { id: '00000000-0000-4000-8000-0000000000a1', code: 'HQ', name: 'Head Office', status: 'active', is_head_office: true, sells_goods: true, stocks_goods: true, version: 1 };

export default {
  article: 'name-your-shop',
  title: 'How to name your shop',
  outcome: 'Your shop has its name and is ready for items.',
  seed: 'unnamed-shop',
  start: '/staff/retail',
  stagingSkip: 'a business before its shop is named; staging has no such business yet (slice 4)',
  async routes(context) {
    const all = [HQ];
    await context.route(/\/api\/v1\/branches(\/[^/?]+)?(\?|$)/, async (route) => {
      const request = route.request();
      if (request.method() === 'GET') return route.fulfill({ json: { items: all } });
      if (request.method() === 'POST') {
        const body = request.postDataJSON();
        const shop = { id: '00000000-0000-4000-8000-0000000000b7', code: 'MTS', status: 'active', is_head_office: false, sells_goods: true, stocks_goods: true, version: 1, ...body };
        all.push(shop);
        // The profile lists the new shop from now on, as the server's would: the mock profile's branch list is the one array.
        await request.frame().page().evaluate(async (b) => {
          const { mockMe } = await import('/src/api/retail-mock.ts');
          mockMe('admin').branches?.push({ id: b.id, code: b.code, name: b.name, is_head_office: false, sells_goods: true });
        }, shop);
        return route.fulfill({ status: 201, json: shop });
      }
      // PATCH: Head Office keeps no goods once the shop is made.
      const id = request.url().split('/').pop()?.split('?')[0];
      const branch = all.find((b) => b.id === id) ?? HQ;
      Object.assign(branch, request.postDataJSON(), { version: branch.version + 1 });
      return route.fulfill({ json: branch });
    });
  },
  steps: [
    {
      caption: 'Name your shop first',
      say: 'A new business starts with only Head Office, the office. Before anything else, the app asks you to name your shop. Your items and sales go there.',
      async run(d) {
        await d.pause(900);
        await d.show(d.page.getByRole('heading', { name: 'Name your shop' }));
      },
    },
    {
      caption: 'Shop 1 is not a name',
      meant: /not a shop name/,
      say: 'Type the name your customers know it by. A name like Shop 1 only holds a place, so the app refuses it.',
      async run(d) {
        await d.type(d.page.getByLabel(/^What is your shop called\?/).first(), 'Shop 1');
        await d.tap(d.page.getByRole('button', { name: /^Save my shop/ }), { scroll: false });
        await d.show(d.page.getByText(/is not a shop name/).first());
      },
    },
    {
      caption: 'Type its real name',
      say: 'Type the real name of your shop.',
      async run(d) {
        await d.type(d.page.getByLabel(/^What is your shop called\?/).first(), 'Mango Tree Shop');
      },
    },
    {
      caption: 'Where is it? You may skip',
      say: 'Type where it is, a street, a market or a town. It helps tell your shops apart.',
      async run(d) {
        await d.type(d.page.getByLabel(/^Where is it\?/).first(), 'Market Street');
      },
    },
    {
      caption: 'Tap Save my shop',
      say: 'Tap Save my shop.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: /^Save my shop/ }), { scroll: false });
      },
    },
    {
      caption: 'Your shop is open',
      say: 'The app opens your shop. The next step is to add your first item.',
      async run(d) {
        await d.show(d.page.getByRole('link', { name: 'Add your first item', exact: true }).first());
        await d.pause(1200);
      },
    },
  ],
};
