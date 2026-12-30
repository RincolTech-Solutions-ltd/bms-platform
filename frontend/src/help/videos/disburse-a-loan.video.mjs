// How-to video and walkthrough test: pay out an approved loan (walkthrough suite slice 3, issue #1197, house style ADR-183 and ADR-252, test
// ADR-185). Next to its article, src/help/articles/disburse-a-loan.md. Each step has a short `caption`, the words `say` and `run`,
// which really taps and types in the app while they are said; `d.see` checks what must show. Ssemakula Peter's approved business
// loan of 3,000,000, LN000206, is the made-up lending-group seed (lending-book.mjs); lending-applications.mjs pays it out.

import { chooseStatus, LENDINGDEMO_SKIP, balance, lendingRoutes, loanRow, openFromMore } from './lending.mjs';

export default {
  article: 'disburse-a-loan',
  title: 'How to pay out an approved loan',
  outcome: 'The money is out and the payment dates are set.',
  seed: 'lending-group',
  start: '/staff',
  stagingSkip: LENDINGDEMO_SKIP,
  routes: (context) => lendingRoutes(context),
  steps: [
    {
      caption: 'Loans ready to pay out',
      say: 'An approved loan is ready to pay out. Tap More, then Loans, and choose Approved under Status.',
      async run(d) {
        await d.pause(900);
        await openFromMore(d, 'Loans');
        await chooseStatus(d, 'Approved');
        await d.see(loanRow(d.page, 'LN000206'), 'the approved loan of Ssemakula Peter is listed');
      },
    },
    {
      caption: 'Open the loan',
      say: 'Tap it. Ssemakula Peter was approved for 3,000,000 over 10 months, for his hardware shop.',
      async run(d) {
        await d.tap(loanRow(d.page, 'LN000206'));
        const ready = d.page.getByText(/Ready to pay out\./);
        await d.see(ready, 'the loan is ready to pay out');
        await d.show(ready);
      },
    },
    {
      caption: 'Tap Disburse',
      say: 'Tap Disburse. The date is today; change it only if the money went out on another day.',
      async run(d) {
        await d.tap(d.page.getByRole('group', { name: 'Actions' }).getByRole('button', { name: 'Disburse' }));
        await d.see(d.page.getByText(/Pays out UGX 3,000,000 to the member/), 'the form says what is paid out');
      },
    },
    {
      caption: 'How the money went out',
      say: 'Choose how it was paid, here MTN Mobile Money, and type the transaction number from the phone.',
      async run(d) {
        await d.tap(d.page.getByRole('radio', { name: 'MTN Mobile Money' }));
        await d.type(d.page.getByLabel('Reference (optional)'), 'MP251219');
      },
    },
    {
      caption: 'Pay it out',
      say: 'Tap Disburse. The loan is now active, and its schedule of 10 monthly payments is set from today.',
      async run(d) {
        await d.tap(d.page.getByRole('form', { name: 'Disburse the loan' }).getByRole('button', { name: 'Disburse' }));
        await d.see(d.page.getByText('Disbursed. The loan is now active and its schedule is below.'), 'the loan is disbursed');
        await d.see(balance(d.page, 'Principal still to pay').getByText('UGX 3,000,000'), 'the whole 3,000,000 is outstanding');
        await d.show(balance(d.page, 'Principal still to pay'), balance(d.page, 'Next due date'));
      },
    },
  ],
};
