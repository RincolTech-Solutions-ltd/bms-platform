// How-to video and walkthrough test: put customers in a group that shares a price list (walkthrough suite slice 2, house style
// ADR-183, test ADR-185). Next to its article, src/help/articles/put-customers-in-a-group.md. Each step has a short `caption`, the
// words `say` and `run`, which really taps and types in the app while they are said; `d.see` checks what must show. The business,
// its price lists, groups and customers are the fabricated wholesaler (src/api/retail-mock-wholesaler.ts).

import { TRADEDEMO_SKIP, menu } from './trade.mjs';

const card = (page, name) => page.locator('main li, main article, main .rt-card').filter({ has: page.getByText(name, { exact: true }) }).first();

// On a phone the list is a line a customer, and a tap opens the customer's sheet (issue #1402).
const sheet = (page, name) => page.getByRole('dialog', { name });

export default {
  article: 'put-customers-in-a-group',
  title: 'How to give a group of customers a price list',
  outcome: 'The school now pays the prices of its group.',
  seed: 'wholesaler',
  start: '/staff/retail/stock',
  stagingSkip: TRADEDEMO_SKIP,
  steps: [
    {
      caption: 'Open Customer groups',
      say: 'Customers that pay the same prices go in a group, and the group gets a price list. Tap Retail at the bottom, and tap Customer groups.',
      async run(d) {
        await d.pause(900);
        await menu(d, 'Customer groups');
        await d.see(d.page.getByRole('heading', { name: 'Customer groups' }), 'the Customer groups screen shows');
      },
    },
    {
      caption: 'Add a customer group',
      say: 'Tap Add a customer group, and type its name. Here, Schools.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Add a customer group' }));
        await d.type(d.page.getByLabel('Name', { exact: true }), d.unique('Schools'));
      },
    },
    {
      caption: 'Choose its price list',
      say: 'Choose the price list the group buys at. Schools buy at the wholesale prices. Then tap Add group. The group is on the list, with no customers yet.',
      async run(d) {
        await d.choose(d.page.getByLabel('Price list (optional)'), 'Wholesale');
        await d.tap(d.page.getByRole('button', { name: 'Add group' }));
        const added = d.page.getByText('Priced from the list Wholesale. 0 customers.').first();
        await d.see(added, 'the new group is on the list');
        await d.scrollTo(added);
        await d.show(added);
      },
      async after(d) {
        await d.go('/staff/retail/catalogue/buyers');
      },
    },
    {
      caption: 'Find the customer',
      say: 'Now put a customer in it. On Customers who owe, find the customer. Here, Greenhill Primary School. It pays the retail price.',
      async run(d) {
        await d.tap(d.page.locator('main').getByText('Greenhill Primary School', { exact: true }).first());
        const school = sheet(d.page, 'Greenhill Primary School');
        await d.show(school.getByText('No group. Pays the retail price.'));
      },
    },
    {
      caption: 'Tap Change prices',
      say: 'Tap Change prices. Choose the customer group, Schools, and tap Save.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Change the prices of Greenhill Primary School' }));
        await d.choose(d.page.getByLabel('Customer group', { exact: true }), d.unique('Schools'));
        await d.tap(sheet(d.page, 'Greenhill Primary School').getByRole('button', { name: 'Save', exact: true }));
      },
    },
    {
      caption: 'The school pays the group prices',
      say: 'The school is in the group, and every sale to it now takes the wholesale prices.',
      async run(d) {
        const line = sheet(d.page, 'Greenhill Primary School').getByText(/Priced from the group's list Wholesale/);
        await d.see(line, 'the school is priced from the group\'s list');
        await d.show(line);
      },
    },
  ],
};
