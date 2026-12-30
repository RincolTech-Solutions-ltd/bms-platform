// How-to video and walkthrough test: an investment has matured; roll it over as the member asked (walkthrough suite slice 3, #1197,
// house style ADR-183 and ADR-252, test ADR-185). Each step has a short `caption`, the words `say` and `run`, which really taps and types in the
// app while they are said; `d.see` checks what must show. The business, its members and their fixed deposits are the made-up
// lending-group seed (lending-book.mjs, lending-investments.mjs).

import { LENDINGDEMO_SKIP, balance, lendingRoutes, openFromMore } from './lending.mjs';
import { investmentAction, investmentRow, investmentsNav } from './lending-investments.mjs';

export default {
  article: 'roll-over-an-investment',
  title: 'How to pay out or roll over an investment at maturity',
  outcome: 'The old deposit is closed and a new one has started.',
  seed: 'lending-group',
  start: '/staff',
  stagingSkip: LENDINGDEMO_SKIP,
  routes: (context) => lendingRoutes(context),
  steps: [
    {
      caption: 'Open Maturities',
      say: 'To see what falls due, tap More at the bottom, then Investments, then Maturities.',
      async run(d) {
        await d.pause(900);
        await openFromMore(d, 'Investments');
        await d.tap(investmentsNav(d.page, 'Maturities'));
      },
    },
    {
      caption: 'Cash needed for payouts',
      say: 'At the top, the money needed: matured and not yet paid, then within 7 days, 30 days and 90 days. Plan the cash from it.',
      async run(d) {
        const ladder = d.page.getByRole('region', { name: 'Cash needed for payouts' });
        await d.see(ladder.getByText('Matured, not yet paid'), 'the ladder shows what matured');
        await d.show(ladder);
      },
    },
    {
      caption: 'Open the one that matured',
      say: 'Tumusiime Ronald\'s 6-month deposit of 3,000,000 matured two days ago. Tap it.',
      async run(d) {
        await d.tap(investmentRow(d.page, 'IV000002'));
        await d.see(d.page.getByText('Matured', { exact: true }).first(), 'the investment has matured');
      },
    },
    {
      caption: 'What the member asked for',
      say: 'At maturity shows his choice: roll over principal and return. If he wanted his money, you would tap Pay out instead.',
      async run(d) {
        const choice = balance(d.page, 'At maturity');
        await d.see(choice.getByText('Roll over principal and return'), 'he asked to roll it all over');
        await d.show(choice);
      },
    },
    {
      caption: 'Roll it over',
      say: 'Tap Roll over. Principal and return, 3,150,000 shillings, is chosen. Tap Roll over.',
      async run(d) {
        await d.tap(investmentAction(d.page, 'Roll over'));
        const form = d.page.getByRole('form', { name: 'Roll over' });
        await d.see(form.getByText('Principal and return: UGX 3,150,000'), 'principal and return is 3,150,000');
        await d.tap(form.getByRole('button', { name: 'Roll over' }));
      },
    },
    {
      caption: 'A new deposit starts',
      say: 'A new deposit of 3,150,000 starts on the day the old one matured, for another 6 months.',
      async run(d) {
        const amount = balance(d.page, 'Amount invested').getByText('UGX 3,150,000');
        await d.see(amount, 'the new investment holds 3,150,000');
        await d.show(balance(d.page, 'Amount invested'), balance(d.page, 'Matures'));
      },
    },
  ],
};
