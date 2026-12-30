// How-to video and walkthrough test: record a loan repayment (walkthrough suite slice 3, issue #1197, house style ADR-183 and ADR-252, test ADR-185). Next to its
// article, src/help/articles/record-a-loan-repayment.md. Each step has a short `caption`, the words `say` and `run`, which really taps and types in
// the app while they are said; `d.see` checks what must show. The business and its members are the made-up lending-group seed
// (lending-book.mjs); the loan servicing answers are lending-servicing.mjs.

import { LENDINGDEMO_SKIP, lendingRoutes } from './lending.mjs';
import { action, fact, openLoan } from './lending-servicing.mjs';

export default {
  article: 'record-a-loan-repayment',
  title: 'How to record a loan repayment',
  outcome: 'The repayment is recorded, with its receipt.',
  seed: 'lending-group',
  start: '/staff/lending',
  stagingSkip: LENDINGDEMO_SKIP,
  routes: (context) => lendingRoutes(context),
  steps: [
    {
      caption: 'Find the loan',
      say: 'Okello Moses brings 240,000 for his weekly boda boda loan. On Loans, type his name and tap his loan.',
      async run(d) {
        await d.pause(900);
        await openLoan(d, 'Okello', 'LN000202');
        await d.see(fact(d.page, 'Late').getByText('UGX 360,000'), 'the loan is 360,000 in arrears');
      },
    },
    {
      caption: 'Tap Record repayment',
      say: 'He is three weeks behind, 360,000 late. Tap Record repayment.',
      async run(d) {
        await d.tap(action(d.page, 'Record repayment'));
        await d.see(d.page.getByRole('form', { name: 'Record a repayment' }), 'the repayment form opens');
      },
    },
    {
      caption: 'The amount and how he paid',
      say: 'Type the amount he gave you, 240,000. The date is today. Choose how he paid, here cash.',
      async run(d) {
        await d.type(d.page.getByLabel(/^Amount \(UGX\)/), '240000');
        await d.tap(d.page.getByRole('radio', { name: 'Cash', exact: true }));
      },
    },
    {
      caption: 'Tap Record repayment',
      say: 'Tap Record repayment. The receipt number shows, and where the money went: interest first, then principal, oldest week first.',
      async run(d) {
        await d.tap(d.page.getByRole('form', { name: 'Record a repayment' }).getByRole('button', { name: 'Record repayment' }));
        const receipt = d.page.getByRole('region', { name: 'Repayment recorded' });
        await d.see(receipt.getByText('Repayment recorded'), 'the repayment is recorded with its receipt');
        await d.show(receipt.getByRole('region', { name: 'Where the payment went' }));
      },
    },
    {
      caption: 'One week still late',
      say: 'Only one week is late now, 120,000. Give him the receipt number, and remind him of the next week.',
      async run(d) {
        const arrears = fact(d.page, 'Late').getByText('UGX 120,000');
        await d.see(arrears, 'the arrears are down to 120,000');
        await d.show(arrears);
      },
    },
  ],
};
