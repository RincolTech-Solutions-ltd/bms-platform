// How-to video and walkthrough test: approve or decline an appraised loan application (walkthrough suite slice 3, issue #1197, house
// style ADR-183, test ADR-185). Next to its article, src/help/articles/decide-a-loan-application.md. Each step has a short `caption`,
// the words `say` and `run`, which really taps and types in the app while they are said; `d.see` checks what must show. Achieng
// Lillian's appraised application for her hair salon, LN000207, is the made-up lending-group seed (lending-book.mjs).

import { chooseStatus, LENDINGDEMO_SKIP, lendingRoutes, loanRow, openFromMore } from './lending.mjs';

export default {
  article: 'decide-a-loan-application',
  title: 'How to approve or decline a loan application',
  outcome: 'The loan is approved and ready to pay out.',
  seed: 'lending-group',
  start: '/staff',
  stagingSkip: LENDINGDEMO_SKIP,
  routes: (context) => lendingRoutes(context),
  steps: [
    {
      caption: 'Applications to decide',
      say: 'An appraised application waits for a decision. Tap More, then Loans, and choose Appraised under Status.',
      async run(d) {
        await d.pause(900);
        await openFromMore(d, 'Loans');
        await chooseStatus(d, 'Appraised');
        await d.tap(loanRow(d.page, 'LN000207'));
        await d.see(d.page.getByText('Appraised. Waiting for a decision.'), 'the application waits for a decision');
      },
    },
    {
      caption: 'Read the appraisal',
      say: 'Achieng Lillian asks for 900,000 for her salon. The appraisal scored 72 of 100 and suggests Approve.',
      async run(d) {
        const appraisal = d.page.getByRole('region', { name: 'Appraisal' });
        await d.see(appraisal.getByText('72 of 100'), 'the appraisal scored 72');
        await d.show(appraisal);
      },
    },
    {
      caption: 'Tap Decide',
      say: 'Tap Decide at the bottom, then choose Approve or Decline.',
      async run(d) {
        await d.tap(d.page.getByRole('link', { name: 'Decide', exact: true }));
        await d.tap(d.page.getByRole('radio', { name: 'Approve' }));
      },
    },
    {
      caption: 'The amount and the time',
      say: 'You may approve what she asked for, or less. Here 800,000 over 6 months, with a note for the file.',
      async run(d) {
        await d.type(d.page.getByLabel(/^Amount to lend/), '800000');
        await d.type(d.page.getByLabel('Note for the file'), 'The second dryer can wait for the next loan.');
      },
    },
    {
      caption: 'Tap Approve the loan',
      say: 'Tap Approve the loan. It is approved and ready to pay out. To decline, choose Decline and write the reason.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Approve the loan' }));
        const status = d.page.getByText(/^Approved on .* for UGX 800,000 over 6 months\. Ready to pay out\./);
        await d.see(status, 'the loan is approved for 800,000');
        await d.show(status);
      },
    },
  ],
};
