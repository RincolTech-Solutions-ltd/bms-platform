// How-to video and walkthrough test: reverse a repayment entered wrongly (walkthrough suite slice 3, issue #1197, house style ADR-183 and ADR-252, test ADR-185). Next to its
// article, src/help/articles/reverse-a-repayment.md. Each step has a short `caption`, the words `say` and `run`, which really taps and types in
// the app while they are said; `d.see` checks what must show. The business and its members are the made-up lending-group seed
// (lending-book.mjs); the loan servicing answers are lending-servicing.mjs.

import { LENDINGDEMO_SKIP, balance, lendingRoutes } from './lending.mjs';
import { openLoan, wrongRepayment } from './lending-servicing.mjs';

export default {
  article: 'reverse-a-repayment',
  title: 'How to reverse a repayment entered wrongly',
  outcome: 'The payment entered twice is taken off the loan.',
  seed: 'lending-group',
  start: '/staff/lending',
  stagingSkip: LENDINGDEMO_SKIP,
  // This morning Tumusiime Ronald's school fees instalment of 220,000 was recorded a second time.
  routes: (context) => lendingRoutes(context, { setup: (book) => wrongRepayment(book, 'LN000204', 220_000) }),
  steps: [
    {
      caption: 'Open the loan',
      say: 'This morning a payment of 220,000 was recorded twice on Tumusiime Ronald\'s school fees loan. Find his loan and open it.',
      async run(d) {
        await d.pause(900);
        await openLoan(d, 'Tumusiime', 'LN000204');
      },
    },
    {
      caption: 'Find the wrong payment',
      say: 'Under Transactions, the newest payment is at the top. This one was entered by mistake. Tap Reverse on it.',
      async run(d) {
        const reverse = d.page.getByRole('button', { name: /^Reverse RC/ }).first();
        await d.scrollTo(reverse);
        await d.tap(reverse);
      },
    },
    {
      caption: 'Say why',
      say: 'Say why it is reversed, so the loan\'s history explains it. Then tap Request reversal.',
      async run(d) {
        await d.type(d.page.getByLabel(/^Why reverse/), 'Recorded twice. He paid once.');
        await d.tap(d.page.getByRole('button', { name: 'Request reversal' }));
      },
    },
    {
      caption: 'The payment is reversed',
      say: 'The payment is marked Reversed, and a reversal shows above it. What he owes is back to what it was before. A large amount waits for a second person on Approvals first.',
      async run(d) {
        const reversed = d.page.getByText('Reversed', { exact: true }).first();
        await d.see(reversed, 'the payment is marked reversed');
        await d.see(d.page.locator('li.rt-card').filter({ hasText: 'Reversal' }).filter({ hasText: 'UGX 220,000' }).first(), 'a reversal of 220,000 shows');
        await d.see(balance(d.page, 'Still to pay').getByText('UGX 660,000'), 'what he owes is back to 660,000');
        await d.scrollTo(reversed);
        await d.show(reversed);
      },
    },
  ],
};
