// How-to video and walkthrough test: pay out a savings withdrawal (walkthrough suite slice 3, issue #1197, house style ADR-183 and ADR-252,
// test ADR-185). Next to its article, src/help/articles/pay-out-a-savings-withdrawal.md. Each step has a short `caption`, the words
// `say` and `run`, which really taps and types in the app while they are said; `d.see` checks what must show. The business and
// Ssemakula Peter's Ordinary savings account SV000004, with its 1,000 withdrawal fee, are the made-up lending-group seed.

import { LENDINGDEMO_SKIP, lendingRoutes, openFromMore } from './lending.mjs';
import { accountCard, openSavingsAccount } from './lending-savings.mjs';

export default {
  article: 'pay-out-a-savings-withdrawal',
  title: 'How to pay out a savings withdrawal',
  outcome: 'The withdrawal is paid out, with its voucher.',
  seed: 'lending-group',
  start: '/staff',
  stagingSkip: LENDINGDEMO_SKIP,
  routes: (context) => lendingRoutes(context),
  steps: [
    {
      caption: 'Find the member\'s account',
      say: 'Ssemakula Peter wants 200,000 shillings from his savings to buy cement for his shop. Tap More, then Savings, and find his account.',
      async run(d) {
        await d.pause(900);
        await openSavingsAccount(d, openFromMore, 'Ssemakula', 'SV000004');
      },
    },
    {
      caption: 'What can be paid out now',
      say: 'Can be paid out now is the balance less the minimum the account keeps and the withdrawal fee.',
      async run(d) {
        await d.show(accountCard(d.page).locator('.key-figure-row').filter({ hasText: 'Can be paid out now' }).locator('dd'));
      },
    },
    {
      caption: 'Tap Withdraw and type the amount',
      say: 'Tap Withdraw. Type 200,000 and choose how he is paid. Here, cash from the till.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Withdraw', exact: true }));
        await d.type(d.page.getByLabel('Amount (UGX)'), '200000');
        await d.tap(d.page.getByRole('radio', { name: 'Cash' }));
      },
    },
    {
      caption: 'Check the fee and the balance',
      say: 'Tap Review withdrawal. It shows the fee of 1,000 taken from the account, and the balance after.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Review withdrawal' }));
        const confirm = d.page.getByRole('region', { name: 'Confirm the withdrawal' });
        await d.see(confirm.getByText('Withdrawal fee: UGX 1,000, taken from the account.'), 'the fee is shown');
        await d.show(confirm);
      },
    },
    {
      caption: 'Confirm, then pay him',
      say: 'Tap Confirm withdrawal. When the voucher number shows, count the cash and give it to him.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Confirm withdrawal' }));
        const done = d.page.getByRole('status', { name: 'Recorded' });
        await d.see(done.getByText('Withdrawal paid out.'), 'the withdrawal is paid out with its voucher');
        await d.show(done);
      },
    },
    {
      caption: 'The withdrawal and its fee',
      say: 'Under Transactions, the withdrawal and its fee are at the top, each with the balance after.',
      async run(d) {
        const fee = d.page.locator('li.rt-card').filter({ hasText: 'Withdrawal fee' }).first();
        await d.scrollTo(fee);
        await d.see(fee, 'the withdrawal fee is under Transactions');
        await d.show(fee, d.page.locator('li.rt-card').filter({ hasText: '-UGX 200,000' }).first());
      },
    },
  ],
};
