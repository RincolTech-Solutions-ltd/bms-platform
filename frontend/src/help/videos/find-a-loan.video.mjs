// How-to video and walkthrough test: find a loan and see what is due and what is late (walkthrough suite slice 3, issue #1197,
// house style ADR-183 and ADR-252, test ADR-185). Next to its article, src/help/articles/find-a-loan.md. Each step has a short `caption`, the
// words `say` and `run`, which really taps and types in the app while they are said; `d.see` checks what must show. The business
// and Okello Moses, three weeks behind on his weekly boda boda loan, are the made-up lending-group seed (lending-book.mjs).

import { LENDINGDEMO_SKIP, balance, lendingRoutes, loanRow, openFromMore } from './lending.mjs';

export default {
  article: 'find-a-loan',
  title: 'How to find a loan and see what is due',
  outcome: 'Now you can tell him exactly what to bring.',
  seed: 'lending-group',
  start: '/staff',
  stagingSkip: LENDINGDEMO_SKIP,
  routes: (context) => lendingRoutes(context),
  steps: [
    {
      caption: 'Open Loans',
      say: 'A member comes in to ask what he owes. Tap More at the bottom, then Loans.',
      async run(d) {
        await d.pause(900);
        await openFromMore(d, 'Loans');
        await d.see(d.page.getByRole('heading', { name: 'Loans', level: 1 }), 'the Loans screen opens');
      },
    },
    {
      caption: 'Search by name, number or phone',
      say: 'Type part of his name, his member number, his phone or the loan number. Here, Okello.',
      async run(d) {
        await d.type(d.page.getByLabel('Loan number, member number, name or phone'), 'Okello');
        await d.see(loanRow(d.page, 'LN000202'), 'the loan of Okello Moses is found');
      },
    },
    {
      caption: 'Late loans say so',
      say: 'Each loan shows what is still owed and whether it is late. This one is 18 days late.',
      async run(d) {
        const row = loanRow(d.page, 'LN000202');
        await d.see(row.getByText('18 days'), 'the loan shows 18 days past due');
        await d.show(row);
      },
    },
    {
      caption: 'Open the loan',
      say: 'Tap the loan. Its balances show what is still to pay, what is late and the next due date.',
      async run(d) {
        await d.tap(loanRow(d.page, 'LN000202'));
        await d.see(balance(d.page, 'Late').getByText('UGX 360,000'), 'the arrears are 360,000');
        await d.show(balance(d.page, 'Still to pay'), balance(d.page, 'Late'));
      },
    },
    {
      caption: 'The weeks that were missed',
      say: 'Under Schedule, every instalment. The three weeks he missed are marked Late.',
      async run(d) {
        const overdue = d.page.getByRole('list', { name: 'Payments' }).getByText('Late');
        await d.see(overdue.first(), 'the missed weeks are overdue');
        await d.scrollTo(overdue.first());
        await d.show(overdue.first());
      },
    },
    {
      caption: 'What he paid, and when',
      say: 'Under Transactions, every payment with its date and receipt number. Now you can tell him exactly what to bring.',
      async run(d) {
        const last = d.page.locator('li.rt-card').filter({ hasText: 'Repayment' }).first();
        await d.scrollTo(last);
        await d.see(last, 'his last repayment shows');
        await d.show(last);
      },
    },
  ],
};
