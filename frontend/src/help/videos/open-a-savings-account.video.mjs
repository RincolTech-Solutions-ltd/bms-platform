// How-to video and walkthrough test: open a savings account for a member and take the first deposit (walkthrough suite slice 3,
// issue #1197, house style ADR-183 and ADR-252, test ADR-185). Next to its article, src/help/articles/open-a-savings-account.md. Each step has a
// short `caption`, the words `say` and `run`, which really taps and types in the app while they are said; `d.see` checks what must
// show. The business and Wasswa Isaac, a member with no savings account yet, are the made-up lending-group seed.

import { LENDINGDEMO_SKIP, lendingRoutes, openFromMore } from './lending.mjs';
import { accountCard } from './lending-savings.mjs';

export default {
  article: 'open-a-savings-account',
  title: 'How to open a savings account for a member',
  outcome: 'The account is open, with the first deposit in it.',
  seed: 'lending-group',
  start: '/staff',
  stagingSkip: LENDINGDEMO_SKIP,
  routes: (context) => lendingRoutes(context),
  steps: [
    {
      caption: 'Find the member',
      say: 'Wasswa Isaac, a carpenter, wants to start saving with the group. Tap More, then Members, and type his name.',
      async run(d) {
        await d.pause(900);
        await openFromMore(d, 'Members');
        await d.type(d.page.getByLabel('Member number, name, phone or national ID'), 'Wasswa');
        const row = d.page.locator('main a.ln-item').filter({ hasText: 'Wasswa Isaac' }).first();
        await d.see(row, 'Wasswa Isaac is found');
        await d.tap(row);
      },
    },
    {
      caption: 'Open his savings',
      say: 'On his page, under Savings, tap All savings. He has no account yet.',
      async run(d) {
        await d.tap(d.page.locator('main').getByRole('link', { name: 'All savings' }));
        await d.see(d.page.getByRole('heading', { name: 'Member savings' }), 'his savings page opens');
      },
    },
    {
      caption: 'Choose the savings product',
      say: 'Tap Open a savings account and choose the product, here Ordinary savings. Under it, the smallest first deposit: 20,000.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Open a savings account' }));
        await d.choose(d.page.getByLabel('Product'), 'ORD: Ordinary savings');
        await d.see(d.page.getByText('The first deposit must be at least UGX 20,000.'), 'the first deposit is shown');
      },
    },
    {
      caption: 'Tap Open account',
      say: 'Tap Open account. His new account opens, with its own number and nothing in it yet.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Open account' }));
        await d.see(accountCard(d.page).getByText('Wasswa Isaac'), 'the new account of Wasswa Isaac opens');
        await d.show(accountCard(d.page).locator('strong').first());
      },
    },
    {
      caption: 'Take his first deposit',
      say: 'Tap Deposit, type 20,000, tap Review deposit and then Confirm deposit.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Deposit', exact: true }));
        await d.type(d.page.getByLabel('Amount (UGX)'), '20000');
        await d.tap(d.page.getByRole('button', { name: 'Review deposit' }));
        await d.tap(d.page.getByRole('button', { name: 'Confirm deposit' }));
      },
    },
    {
      caption: 'His account is open',
      say: 'The receipt shows, and his balance is 20,000. He can now save here every week.',
      async run(d) {
        const done = d.page.getByRole('status', { name: 'Recorded' });
        await d.see(done.getByText('New balance: UGX 20,000.'), 'the first deposit is recorded');
        await d.show(done);
      },
    },
  ],
};
