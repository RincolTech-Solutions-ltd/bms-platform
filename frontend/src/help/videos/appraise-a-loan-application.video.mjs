// How-to video and walkthrough test: appraise a loan application after the visit (walkthrough suite slice 3, issue #1197, house
// style ADR-183, test ADR-185). Next to its article, src/help/articles/appraise-a-loan-application.md. Each step has a short
// `caption`, the words `say` and `run`, which really taps and types in the app while they are said; `d.see` checks what must show.
// Namubiru Florence's application for a second sewing machine, LN000208, is the made-up lending-group seed (lending-book.mjs);
// lending-applications.mjs scores the appraisal.

import { chooseStatus, LENDINGDEMO_SKIP, lendingRoutes, loanRow, openFromMore } from './lending.mjs';

export default {
  article: 'appraise-a-loan-application',
  title: 'How to appraise a loan application',
  outcome: 'The application has its score and waits for a decision.',
  seed: 'lending-group',
  start: '/staff',
  stagingSkip: LENDINGDEMO_SKIP,
  routes: (context) => lendingRoutes(context),
  steps: [
    {
      caption: 'Applications waiting',
      say: 'Applications sent for appraisal wait under Submitted. Tap More, then Loans, and choose Submitted under Status.',
      async run(d) {
        await d.pause(900);
        await openFromMore(d, 'Loans');
        await chooseStatus(d, 'Submitted');
        await d.see(loanRow(d.page, 'LN000208'), 'the application of Namubiru Florence is waiting');
      },
    },
    {
      caption: 'Open the application',
      say: 'Tap it. Namubiru Florence, a tailor, asks for 600,000 over 6 months for a second sewing machine.',
      async run(d) {
        await d.tap(loanRow(d.page, 'LN000208'));
        await d.see(d.page.getByText(/Waiting for an appraisal\./), 'it waits for an appraisal');
        await d.show(d.page.getByRole('region', { name: 'Application' }));
      },
    },
    {
      caption: 'Tap Appraise',
      say: 'After you visit her, tap Appraise at the bottom. The largest payment the loan would mean shows at the top.',
      async run(d) {
        await d.tap(d.page.getByRole('link', { name: 'Appraise', exact: true }));
        await d.see(d.page.getByText(/The largest payment would be/), 'the largest payment shows');
      },
    },
    {
      caption: 'What she earns and pays',
      say: 'Type what she earns in a month, 650,000, and what she already pays each month, here 120,000 of rent. Write what you saw on the visit.',
      async run(d) {
        await d.type(d.page.getByLabel(/^Income a month/), '650000');
        await d.type(d.page.getByLabel(/^Other payments a month/), '120000');
        await d.type(d.page.getByLabel('Notes from the visit'), 'Busy stall in Kisaasi market, school uniform orders seen.');
      },
    },
    {
      caption: 'Save the appraisal',
      say: 'Tap Appraise. The app scores the application out of 100 and says what the score suggests. It only advises; a person decides.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Appraise', exact: true }));
        const score = d.page.getByText('74 of 100');
        await d.see(score, 'the appraisal scores 74 of 100');
        await d.show(d.page.getByRole('region', { name: 'Appraisal' }));
      },
    },
  ],
};
