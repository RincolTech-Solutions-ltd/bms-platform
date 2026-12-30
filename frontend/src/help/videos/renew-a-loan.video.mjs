// How-to video and walkthrough test: renew a loan (walkthrough suite slice 3, issue #1197, house style ADR-183 and ADR-252, test ADR-185). Next to its
// article, src/help/articles/renew-a-loan.md. Each step has a short `caption`, the words `say` and `run`, which really taps and types in
// the app while they are said; `d.see` checks what must show. The business and its members are the made-up lending-group seed
// (lending-book.mjs); the loan servicing answers are lending-servicing.mjs.

import { LENDINGDEMO_SKIP, lendingRoutes } from './lending.mjs';
import { atLakeside, openLoan, tapMore } from './lending-servicing.mjs';

export default {
  article: 'renew-a-loan',
  title: 'How to renew a loan',
  outcome: 'The interest is paid, and the new loan waits for approval.',
  seed: 'lending-group',
  start: '/staff/lending',
  stagingSkip: LENDINGDEMO_SKIP,
  // The member's loan is at Lakeside, the branch chosen at the top.
  routes: async (context) => {
    await atLakeside(context);
    return lendingRoutes(context);
  },
  steps: [
    {
      caption: 'Open the loan',
      say: 'Byaruhanga Fred has paid half of his business loan on time. He wants to pay this month\'s interest and borrow the rest again over six months. Open his loan.',
      async run(d) {
        await d.pause(900);
        await openLoan(d, 'Byaruhanga', 'LN000205');
      },
    },
    {
      caption: 'Tap More, then Renew',
      say: 'Tap More, then Renew. The interest due now is 72,000, and 1,200,000 of principal is still owed.',
      async run(d) {
        await tapMore(d, 'Renew');
        const due = d.page.getByText('UGX 72,000').first();
        await d.see(due, 'the interest due now is 72,000');
        await d.show(due);
      },
    },
    {
      caption: 'Collect the interest, set the term',
      say: 'Type what he pays now, 72,000, paid in cash. Then the new term, 6 months, and why.',
      async run(d) {
        await d.type(d.page.getByLabel(/^Collected now/), '72000');
        await d.type(d.page.getByLabel(/^New term/), '6');
        await d.type(d.page.getByLabel(/^Why/), 'Smaller payments while fish prices are low.');
      },
    },
    {
      caption: 'Check the renewal',
      say: 'Tap Check the renewal. 1,200,000 moves to a new loan of 6 months, and the renewal fee of 20,000 is taken with the interest.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Check the renewal' }));
        const moved = d.page.locator('.key-figure').filter({ hasText: 'Moves to the new loan' });
        await d.see(moved, 'the review shows what moves to the new loan');
        await d.show(moved);
      },
    },
    {
      caption: 'Take the money and send it',
      say: 'Tap Take 92,000 and send the renewal. The money is recorded now, and a branch manager approves the new loan on Approvals.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: /^Take UGX 92,000 and send the renewal/ }));
        const sent = d.page.getByText(/Sent for approval\./);
        await d.see(sent, 'the renewal is sent for approval');
        await d.show(sent);
      },
    },
  ],
};
