// How-to video and walkthrough test: pay a member the monthly return due on a fixed deposit (walkthrough suite slice 3, #1197,
// house style ADR-183 and ADR-252, test ADR-185). Each step has a short `caption`, the words `say` and `run`, which really taps and types in the
// app while they are said; `d.see` checks what must show. The business, its members and their fixed deposits are the made-up
// lending-group seed (lending-book.mjs, lending-investments.mjs).

import { LENDINGDEMO_SKIP, balance, lendingRoutes, openFromMore } from './lending.mjs';
import { investmentAction, investmentRow } from './lending-investments.mjs';

export default {
  article: 'pay-an-investment-return',
  title: 'How to pay an investment return',
  outcome: 'The return is paid and on the statement.',
  seed: 'lending-group',
  start: '/staff',
  stagingSkip: LENDINGDEMO_SKIP,
  routes: (context) => lendingRoutes(context),
  steps: [
    {
      caption: 'Open Investments',
      say: 'Ssemakula Peter has 10,000,000 shillings on a 12-month deposit that pays its return every month. Tap More at the bottom, then Investments.',
      async run(d) {
        await d.pause(900);
        await openFromMore(d, 'Investments');
      },
    },
    {
      caption: 'A return is due',
      say: 'An investment with money to pay says Return due. His is 108,333 shillings. Tap it.',
      async run(d) {
        const row = investmentRow(d.page, 'IV000001');
        await d.see(row.getByText('Return due UGX 108,333'), 'the return due is 108,333');
        await d.show(row);
        await d.tap(row);
      },
    },
    {
      caption: 'Earned, paid and due',
      say: 'Balances show the return earned so far, what was already paid, and the return due now.',
      async run(d) {
        await d.see(balance(d.page, 'Return due now').getByText('UGX 108,333'), 'the return due now is 108,333');
        await d.show(balance(d.page, 'Return earned so far'), balance(d.page, 'Return paid'), balance(d.page, 'Return due now'));
      },
    },
    {
      caption: 'Pay the return',
      say: 'Tap Pay return due. Choose how it is paid, here MTN Mobile Money, and tap Pay now.',
      async run(d) {
        await d.tap(investmentAction(d.page, 'Pay return due'));
        const form = d.page.getByRole('form', { name: 'Pay the return due' });
        await d.tap(form.getByLabel('MTN Mobile Money'));
        await d.tap(form.getByRole('button', { name: 'Pay now' }));
      },
    },
    {
      caption: 'Paid, on the statement',
      say: 'The return due goes back to nothing until next month. The payment is on the statement with its voucher number.',
      async run(d) {
        await d.see(balance(d.page, 'Return due now').getByText('UGX 0'), 'nothing more is due now');
        const paid = d.page.locator('li.rt-card').filter({ hasText: 'Return paid' }).filter({ hasText: 'MTN Mobile Money' }).first();
        await d.scrollTo(paid);
        await d.see(paid.getByText(/RC\d+/), 'the return paid shows on the statement with its voucher');
        await d.show(paid);
      },
    },
  ],
};
