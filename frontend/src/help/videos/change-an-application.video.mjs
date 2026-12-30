// How-to video and walkthrough test: change a loan application before it is decided (walkthrough suite slice 3, issue #1197, house
// style ADR-183, test ADR-185). Next to its article, src/help/articles/change-an-application.md. Each step has a short `caption`, the
// words `say` and `run`, which really taps and types in the app while they are said; `d.see` checks what must show. Mugisha Brian's
// draft school fees loan, LN000209, is the made-up lending-group seed (lending-book.mjs); lending-applications.mjs answers the form.

import { chooseStatus, LENDINGDEMO_SKIP, lendingRoutes, loanRow, openFromMore } from './lending.mjs';

export default {
  article: 'change-an-application',
  title: 'How to change a loan application',
  outcome: 'The changed application is sent for appraisal.',
  seed: 'lending-group',
  start: '/staff',
  stagingSkip: LENDINGDEMO_SKIP,
  routes: (context) => lendingRoutes(context),
  steps: [
    {
      caption: 'Find the draft',
      say: 'An application not sent yet is a draft. Tap More, then Loans, and choose Draft under Status.',
      async run(d) {
        await d.pause(900);
        await openFromMore(d, 'Loans');
        await chooseStatus(d, 'Draft');
        await d.see(loanRow(d.page, 'LN000209'), 'the draft of Mugisha Brian is listed');
      },
    },
    {
      caption: 'Open the application',
      say: 'Tap it. Mugisha Brian asked for 500,000 for school fees, over 3 months.',
      async run(d) {
        await d.tap(loanRow(d.page, 'LN000209'));
        const status = d.page.getByText('Draft: not sent for appraisal yet.');
        await d.see(status, 'the draft says it is not sent yet');
        await d.show(d.page.getByRole('region', { name: 'Application' }));
      },
    },
    {
      caption: 'Tap Change the application',
      say: 'He came back to say he needs less, over a longer time. Tap Change the application.',
      async run(d) {
        await d.tap(d.page.getByRole('link', { name: 'Change the application' }));
        // The page is headed by the borrower's name (issue #1405); the form is named for what it does.
        await d.see(d.page.getByRole('form', { name: 'Change the application' }), 'the form opens with what he asked');
      },
    },
    {
      caption: 'Type the new amount and time',
      say: 'Type the new amount, 400,000, and the new time, 4 months. Add a word on why.',
      async run(d) {
        await d.type(d.page.getByLabel(/^Amount asked for/), '400000');
        await d.type(d.page.getByLabel(/^How long, in months/), '4');
        await d.type(d.page.getByLabel('More about what it is for'), 'Senior 2 fees for a nephew; the rest from the family');
      },
    },
    {
      caption: 'Send for appraisal',
      say: 'Tap Send for appraisal. The changes are saved, and the application goes on to be appraised with the new amount.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Send for appraisal' }));
        await d.see(d.page.getByText(/^Sent for appraisal on/), 'the changed application is sent');
        const asked = d.page.getByRole('definition').filter({ hasText: 'UGX 400,000' }).first();
        await d.see(asked, 'it now asks for 400,000');
        await d.show(asked);
      },
    },
  ],
};
