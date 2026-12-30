// How-to video and walkthrough test: take a savings deposit from a member (walkthrough suite slice 3, issue #1197, house style
// ADR-183, test ADR-185). Next to its article, src/help/articles/take-a-savings-deposit.md. Each step has a short `caption`, the
// words `say` and `run`, which really taps and types in the app while they are said; `d.see` checks what must show. The business
// and Nakato Sarah's Ordinary savings account SV000001 are the made-up lending-group seed (lending-book.mjs, lending-savings.mjs).

import { LENDINGDEMO_SKIP, lendingRoutes, openFromMore } from './lending.mjs';
import { accountCard, openSavingsAccount } from './lending-savings.mjs';

export default {
  article: 'take-a-savings-deposit',
  title: 'How to take a savings deposit',
  outcome: 'The deposit is saved, and her balance went up.',
  seed: 'lending-group',
  start: '/staff',
  stagingSkip: LENDINGDEMO_SKIP,
  routes: (context) => lendingRoutes(context),
  steps: [
    {
      caption: 'Find the member\'s account',
      say: 'Nakato Sarah has brought 50,000 shillings to save. Tap More, then Savings, and type her name.',
      async run(d) {
        await d.pause(900);
        await openSavingsAccount(d, openFromMore, 'Nakato', 'SV000001');
      },
    },
    {
      caption: 'Her balance now',
      say: 'Her account opens with its balance, and what can be paid out now.',
      async run(d) {
        await d.show(accountCard(d.page).getByText('Balance', { exact: true }));
      },
    },
    {
      caption: 'Tap Deposit and type the amount',
      say: 'Tap Deposit. Type the amount, 50,000, and choose how she paid. Here, cash.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Deposit', exact: true }));
        await d.type(d.page.getByLabel('Amount (UGX)'), '50000');
        await d.tap(d.page.getByRole('radio', { name: 'Cash' }));
      },
    },
    {
      caption: 'Check it before you save',
      say: 'Tap Review deposit. The app shows the account, how she paid, and her balance after. Read it to her.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Review deposit' }));
        await d.see(d.page.getByRole('heading', { name: 'Deposit UGX 50,000' }), 'the deposit is shown for checking');
        await d.show(d.page.getByRole('region', { name: 'Confirm the deposit' }));
      },
    },
    {
      caption: 'Confirm the deposit',
      say: 'Tap Confirm deposit. The receipt number shows with the new balance. Write it in her passbook.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Confirm deposit' }));
        const done = d.page.getByRole('status', { name: 'Recorded' });
        await d.see(done.getByText('Deposit recorded.'), 'the deposit is recorded with its receipt');
        await d.show(done);
      },
    },
    {
      caption: 'The deposit on her account',
      say: 'Under Transactions, the deposit is now at the top, with the date, the receipt and her balance after.',
      async run(d) {
        const row = d.page.locator('li.rt-card').filter({ hasText: 'Deposit' }).filter({ hasText: '+UGX 50,000' }).first();
        await d.scrollTo(row);
        await d.see(row, 'the deposit is under Transactions');
        await d.show(row);
      },
    },
  ],
};
