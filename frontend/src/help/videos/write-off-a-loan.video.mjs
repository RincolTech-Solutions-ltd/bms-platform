// How-to video and walkthrough test: ask to write off a loan (walkthrough suite slice 3, issue #1197, house style ADR-183 and ADR-252, test ADR-185). Next to its
// article, src/help/articles/write-off-a-loan.md. Each step has a short `caption`, the words `say` and `run`, which really taps and types in
// the app while they are said; `d.see` checks what must show. The business and its members are the made-up lending-group seed
// (lending-book.mjs); the loan servicing answers are lending-servicing.mjs.

import { LENDINGDEMO_SKIP, lendingRoutes } from './lending.mjs';
import { atLakeside, fact, olderBy, openLoan, tapMore } from './lending-servicing.mjs';

export default {
  article: 'write-off-a-loan',
  title: 'How to write off a loan',
  outcome: 'The write-off waits for a second person to approve it.',
  seed: 'lending-group',
  start: '/staff/lending',
  stagingSkip: LENDINGDEMO_SKIP,
  // The farming loan is older here: nothing has come in for nine months.
  // The member's loan is at Lakeside, the branch chosen at the top.
  routes: async (context) => {
    await atLakeside(context);
    return lendingRoutes(context, { setup: (book) => olderBy(book.loan('LN000203'), 200) });
  },
  steps: [
    {
      caption: 'Open the loan',
      say: 'Kyomuhendo Annet has paid nothing for nine months, and her guarantor cannot pay either. Open her loan.',
      async run(d) {
        await d.pause(900);
        await openLoan(d, 'Kyomuhendo', 'LN000203');
        const late = fact(d.page, 'Days late');
        await d.see(late.getByText('270'), 'the loan is 270 days past due');
        await d.show(late);
      },
    },
    {
      caption: 'Tap More, then Request write-off',
      say: 'Writing off is the last step, after every visit and call. Tap More, then Request write-off.',
      async run(d) {
        await tapMore(d, 'Request write-off');
      },
    },
    {
      caption: 'Say why',
      say: 'Say why, so the committee and the auditor can read it later.',
      async run(d) {
        await d.type(d.page.getByLabel('Why write this loan off?'), 'Nothing paid for nine months. She moved away and the guarantor cannot pay.');
      },
    },
    {
      caption: 'A second person approves it',
      say: 'Tap Request write-off. It waits on Approvals for a second person. Once approved, the loan leaves the loan book, and any money she pays later is recorded as a recovery.',
      async run(d) {
        await d.tap(d.page.getByRole('region', { name: 'Request write-off' }).getByRole('button', { name: 'Request write-off' }));
        const sent = d.page.getByText(/Sent for approval\. It is waiting for a checker/);
        await d.see(sent, 'the write-off waits for approval');
        await d.show(sent);
      },
    },
  ],
};
