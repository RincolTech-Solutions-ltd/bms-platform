// How-to video and walkthrough test: waive interest or a fee on one instalment (walkthrough suite slice 3, issue #1197, house style ADR-183, test ADR-185). Next to its
// article, src/help/articles/waive-fee-or-interest.md. Each step has a short `caption`, the words `say` and `run`, which really taps and types in
// the app while they are said; `d.see` checks what must show. The business and its members are the made-up lending-group seed
// (lending-book.mjs); the loan servicing answers are lending-servicing.mjs.

import { LENDINGDEMO_SKIP, lendingRoutes } from './lending.mjs';
import { atLakeside, fact, openLoan } from './lending-servicing.mjs';

export default {
  article: 'waive-fee-or-interest',
  title: 'How to waive interest or a fee',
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
      say: 'Dry weather spoiled Kyomuhendo Annet\'s maize, and the committee agreed to waive one month\'s interest. Open her loan.',
      async run(d) {
        await d.pause(900);
        await openLoan(d, 'Kyomuhendo', 'LN000203');
        await d.see(fact(d.page, 'Arrears').getByText('UGX 885,000'), 'the loan is 885,000 in arrears');
      },
    },
    {
      caption: 'Tap Waive on the instalment',
      say: 'Under Schedule, each instalment with interest or fees still due has a Waive button. Tap it on instalment 2.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Waive fee or interest on item 2' }));
        await d.see(d.page.getByRole('dialog'), 'the waiver form opens');
      },
    },
    {
      caption: 'How much, and why',
      say: 'Interest is chosen. Type the amount, 45,000, the whole month\'s interest, and say why.',
      async run(d) {
        const sheet = d.page.getByRole('dialog');
        await d.type(sheet.getByLabel(/^Amount to waive/), '45000');
        await d.type(sheet.getByLabel(/^Why/), 'Dry weather spoiled the maize. Agreed by the committee.');
        await d.tap(sheet.getByRole('button', { name: 'Check the waiver' }));
      },
    },
    {
      caption: 'Check, then send',
      say: 'Check who asks, the loan, the instalment and the reason. Tap Send waiver. Principal is never waived.',
      async run(d) {
        await d.tap(d.page.getByRole('dialog').getByRole('button', { name: /^Send waiver of UGX 45,000/ }));
        const done = d.page.getByText(/Waived UGX 45,000 of the interest on item 2/);
        await d.see(done, 'the interest is waived');
        // The toast stands over the result for a moment: ring the result once it has gone.
        const toast = d.page.getByText('Waived on item 2', { exact: true });
        await toast.waitFor({ state: 'visible', timeout: 3000 }).catch(() => undefined);
        await toast.waitFor({ state: 'hidden', timeout: 8000 }).catch(() => undefined);
        // Its fade out lasts a moment after it leaves the page's reading order.
        await d.pause(900);
        await d.show(done);
      },
    },
    {
      caption: 'Less in arrears',
      say: 'Tap Done. Her arrears are 45,000 less, 840,000.',
      async run(d) {
        await d.tap(d.page.getByRole('dialog').getByRole('button', { name: 'Done' }));
        const arrears = fact(d.page, 'Arrears').getByText('UGX 840,000');
        await d.see(arrears, 'the arrears are now 840,000');
        await d.show(arrears);
      },
    },
  ],
};
