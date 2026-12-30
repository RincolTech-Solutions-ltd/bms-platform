// How-to video and walkthrough test: record a loan application and send it for appraisal (walkthrough suite slice 3, issue #1197,
// house style ADR-183 and ADR-252, test ADR-185). Next to its article, src/help/articles/loan-application.md. Each step has a short `caption`,
// the words `say` and `run`, which really taps and types in the app while they are said; `d.see` checks what must show. Wasswa
// Isaac, a carpenter asking for a business loan, and his guarantor Tumusiime Ronald are the made-up lending-group seed
// (lending-book.mjs); the application screens are answered by lending-applications.mjs.

import { LENDINGDEMO_SKIP, lendingRoutes, openFromMore } from './lending.mjs';

export default {
  article: 'loan-application',
  title: 'How to record a loan application',
  outcome: 'The application is sent and waits for an appraisal.',
  seed: 'lending-group',
  start: '/staff',
  stagingSkip: LENDINGDEMO_SKIP,
  routes: (context) => lendingRoutes(context),
  steps: [
    {
      caption: 'Start a new application',
      say: 'A member asks for a loan. Tap More at the bottom, then Loans, then New loan application.',
      async run(d) {
        await d.pause(900);
        await openFromMore(d, 'Loans');
        await d.tap(d.page.getByRole('link', { name: 'New loan application' }));
        await d.see(d.page.getByRole('heading', { name: 'New loan application', level: 1 }), 'the application form opens');
      },
    },
    {
      caption: 'Find the member',
      say: 'Type part of the member\'s name, number or phone, and tap them. Here, Wasswa Isaac, a carpenter.',
      async run(d) {
        await d.type(d.page.getByLabel(/^Find the member/), 'Wasswa');
        await d.tap(d.page.getByRole('button', { name: /Wasswa Isaac/ }));
        await d.see(d.page.getByText('Wasswa Isaac').first(), 'Wasswa Isaac is chosen');
      },
    },
    {
      caption: 'The product and the amount',
      say: 'Choose the loan product. What it allows shows under it. He asks for 800,000 over 6 months.',
      async run(d) {
        await d.choose(d.page.getByLabel('Loan product'), 'Business loan (BIZ)');
        await d.show(d.page.getByRole('definition').filter({ hasText: '3% a month, flat' }).first());
        await d.type(d.page.getByLabel(/^Amount asked for/), '800000');
        await d.type(d.page.getByLabel(/^How long, in months/), '6');
      },
    },
    {
      caption: 'What the loan is for',
      say: 'Choose what the loan is for, and add a few words: timber and glue for school desks.',
      async run(d) {
        await d.choose(d.page.getByLabel('What the loan is for'), 'Business');
        await d.type(d.page.getByLabel('More about what it is for'), 'Timber and glue for 20 school desks');
      },
    },
    {
      caption: 'Add a guarantor',
      say: 'A business loan needs a guarantor. Tap Add a guarantor, find the member who stands for him, and type the amount they guarantee, here 400,000.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Add a guarantor' }));
        await d.type(d.page.getByLabel(/^Find the guarantor/), 'Tumusiime');
        await d.tap(d.page.getByRole('button', { name: /Tumusiime Ronald/ }));
        await d.type(d.page.getByLabel(/^Amount they guarantee/), '400000');
        await d.type(d.page.getByLabel('How they know the member'), 'Neighbour');
      },
    },
    {
      caption: 'Send for appraisal',
      say: 'Tap Send for appraisal. The application is saved with its loan number, and waits for an appraisal.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Send for appraisal' }));
        const status = d.page.getByText(/^Sent for appraisal on .*Waiting for an appraisal\./);
        await d.see(status, 'the application is sent for appraisal');
        await d.show(status);
      },
    },
  ],
};
