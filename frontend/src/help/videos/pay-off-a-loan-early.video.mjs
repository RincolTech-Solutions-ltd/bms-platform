// How-to video and walkthrough test: give a payoff amount and close a loan early (walkthrough suite slice 3, issue #1197, house style ADR-183 and ADR-252, test ADR-185). Next to its
// article, src/help/articles/pay-off-a-loan-early.md. Each step has a short `caption`, the words `say` and `run`, which really taps and types in
// the app while they are said; `d.see` checks what must show. The business and its members are the made-up lending-group seed
// (lending-book.mjs); the loan servicing answers are lending-servicing.mjs.

import { LENDINGDEMO_SKIP, lendingRoutes } from './lending.mjs';
import { action, openLoan, tapMore } from './lending-servicing.mjs';

const quoteFact = (page, label) => page.getByRole('region', { name: 'Payoff quote' }).locator('dt', { hasText: new RegExp(`^${label}$`) }).locator('xpath=following-sibling::dd[1]');

export default {
  article: 'pay-off-a-loan-early',
  title: 'How to pay off a loan early',
  outcome: 'The loan is closed and nothing is left to pay.',
  seed: 'lending-group',
  start: '/staff/lending',
  stagingSkip: LENDINGDEMO_SKIP,
  routes: (context) => lendingRoutes(context),
  steps: [
    {
      caption: 'Open the loan',
      say: 'Nakato Sarah sold well this season and wants to clear her business loan early. Find her loan and open it.',
      async run(d) {
        await d.pause(900);
        await openLoan(d, 'Nakato', 'LN000201');
      },
    },
    {
      caption: 'Tap More, then Payoff quote',
      say: 'Tap More, then Payoff quote. It shows what she pays to close the loan today.',
      async run(d) {
        await tapMore(d, 'Payoff quote');
        await d.see(quoteFact(d.page, 'Total to pay off').getByText('UGX 836,000'), 'the payoff is 836,000');
      },
    },
    {
      caption: 'Less interest for paying early',
      say: 'She owes the principal and this month\'s interest. The interest of the later months is taken off as a rebate. She pays 836,000.',
      async run(d) {
        await d.show(quoteFact(d.page, 'Rebate'), quoteFact(d.page, 'Total to pay off'));
      },
    },
    {
      caption: 'Record the payoff',
      say: 'When she pays, tap Record repayment, type 836,000 and choose how she paid. Tap Record repayment.',
      async run(d) {
        await d.tap(action(d.page, 'Record repayment'));
        await d.type(d.page.getByLabel(/^Amount \(UGX\)/), '836000');
        await d.tap(d.page.getByRole('radio', { name: 'MTN Mobile Money', exact: true }));
        await d.tap(d.page.getByRole('form', { name: 'Record a repayment' }).getByRole('button', { name: 'Record repayment' }));
      },
    },
    {
      caption: 'The loan is closed',
      say: 'Nothing is left to pay, and the loan is closed. Give her the receipt number.',
      async run(d) {
        const closed = d.page.getByText(/Loan status: Closed/);
        await d.see(closed, 'the loan is closed');
        await d.show(closed);
      },
    },
  ],
};
