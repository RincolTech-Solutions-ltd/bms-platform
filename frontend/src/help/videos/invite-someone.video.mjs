// How-to video: invite someone (issue #1098, ADR-162, house style ADR-183 and ADR-252). Next to its article,
// src/help/articles/invite-someone.md. Each step has a short `caption` (above the phone, with its number), the words `say` (the
// voice and the captions file) and `run`, which really taps and types in the app while they are said; `after` runs between steps
// and is cut out of the video. The staff screens read the core API, not the retail mock, so `routes` answers them in the browser
// with a fabricated staff list, roles and branches; the person invited, their phone and the link are made up, and nothing is sent
// anywhere.

const BRANCHES = [
  { id: '00000000-0000-4000-8000-0000000000a1', code: 'MS', name: 'Main Shop', status: 'active' },
  { id: '00000000-0000-4000-8000-0000000000b2', code: 'ST', name: 'Back Store', status: 'active', sells_goods: false },
];
const ROLES = [
  { key: 'tenant_admin', name: 'Administrator', permissions: [] },
  { key: 'cashier', name: 'Cashier', permissions: [] },
  { key: 'retail_sales', name: 'Seller', permissions: [] },
  { key: 'retail_storekeeper', name: 'Storekeeper', permissions: [] },
];
const OWNER = { id: '00000000-0000-4000-8000-0000000000f1', full_name: 'Amina Owner', phone_e164: '+256700000001', status: 'active', is_owner: true, roles: [{ role_key: 'tenant_admin' }], version: 1 };

export default {
  article: 'invite-someone',
  title: 'How to invite someone to use the app',
  outcome: 'Send the link, and the person can start work.',
  start: '/staff/retail/stock',
  stagingSkip: 'inviting sends a real invitation and the demo business refuses it; slice 4 decides how to clean it up',
  async routes(context) {
    const staff = [OWNER];
    await context.route(/\/api\/v1\/roles(\?|$)/, (route) => route.fulfill({ json: { items: ROLES } }));
    await context.route(/\/api\/v1\/branches(\?|$)/, (route) => route.fulfill({ json: { items: BRANCHES } }));
    await context.route(/\/api\/v1\/users(\?|$)/, async (route) => {
      if (route.request().method() !== 'POST') return route.fulfill({ json: { items: staff, next_cursor: null } });
      const body = route.request().postDataJSON();
      const user = { id: '00000000-0000-4000-8000-0000000000f3', full_name: body.full_name, phone_e164: '+256700000003', status: 'invited', roles: body.roles, version: 1 };
      staff.push(user);
      const expires = new Date(Date.now() + 3 * 86400000).toISOString();
      return route.fulfill({ status: 201, json: { user, invitation: { url: 'https://mango-tree-shop.example/accept-invitation#token=invitation-0001', expires_at: expires } } });
    });
  },
  steps: [
    {
      caption: 'Open Staff',
      say: 'You invite a person with their phone number. Open the menu, and tap Staff, under Business.',
      async run(d) {
        await d.pause(900);
        await d.tap(d.page.getByRole('button', { name: 'Menu', exact: true }), { scroll: false });
        await d.tap(d.page.locator('.side-menu-drawer, .side-menu').getByRole('link', { name: 'Staff', exact: true }).first());
      },
    },
    {
      caption: 'Tap Invite someone',
      say: 'Tap Invite someone.',
      async run(d) {
        await d.tap(d.page.getByRole('link', { name: 'Invite someone' }).or(d.page.getByRole('button', { name: 'Invite someone' })).first());
      },
    },
    {
      caption: 'Name and phone number',
      // The app says this until the whole number is typed.
      meant: /Use a Uganda mobile number/,
      say: 'Type the full name, and the phone number.',
      async run(d) {
        await d.type(d.page.getByLabel('Full name'), 'Grace Seller');
        await d.type(d.page.getByLabel('Phone number'), '0700 000 003');
      },
    },
    {
      caption: 'Pick the role',
      say: 'Pick the role. It decides what the person can see and do. Here, a sales person.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: /^What will this person do\?/ }));
        await d.tap(d.page.getByRole('option', { name: 'Sales person' }).first(), { scroll: false });
      },
    },
    {
      caption: 'Tick where they work',
      say: 'Then tick where they work. Here, the shop.',
      async run(d) {
        await d.tap(d.page.getByRole('checkbox', { name: /Main Shop/ }).first());
      },
    },
    {
      caption: 'Tap Invite',
      say: 'Tap Invite.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Invite', exact: true }));
        await d.hide();
      },
    },
    {
      caption: 'Send the link',
      say: 'Copy the link, or tap Send on WhatsApp. The link is shown only now, and it works once.',
      async run(d) {
        await d.show(d.page.getByRole('button', { name: /Send on WhatsApp/ }).or(d.page.getByRole('link', { name: /Send on WhatsApp/ })).first());
      },
    },
  ],
};
