// How-to video and walkthrough test: open a fixed deposit for a member and record the money (walkthrough suite slice 3, #1197,
// house style ADR-183 and ADR-252, test ADR-185). Each step has a short `caption`, the words `say` and `run`, which really taps and types in the
// app while they are said; `d.see` checks what must show. The business, its members and their fixed deposits are the made-up
// lending-group seed (lending-book.mjs, lending-investments.mjs).

import { LENDINGDEMO_SKIP, balance, lendingRoutes, openFromMore } from './lending.mjs';
import { investmentAction, investmentsNav } from './lending-investments.mjs';

export default {
  article: 'take-a-new-investment',
  title: 'How to take a new investment and fund it',
  outcome: 'The deposit is running and its certificate is ready.',
  seed: 'lending-group',
  start: '/staff',
  stagingSkip: LENDINGDEMO_SKIP,
  routes: (context) => lendingRoutes(context),
  steps: [
    {
      caption: 'Open Investments',
      say: 'Achieng Lillian wants to put 2,000,000 shillings on a fixed deposit. Tap More at the bottom, then Investments, then New investment.',
      async run(d) {
        await d.pause(900);
        await openFromMore(d, 'Investments');
        await d.tap(investmentsNav(d.page, 'New investment'));
      },
    },
    {
      caption: 'Find the member',
      say: 'Type part of her name or her member number, and tap her name.',
      async run(d) {
        await d.type(d.page.getByLabel('Member number, name or phone'), 'Achieng');
        await d.tap(d.page.getByRole('region', { name: 'Member' }).locator('button.ln-item').filter({ hasText: 'Achieng Lillian' }));
        await d.see(d.page.getByRole('form', { name: 'New investment' }), 'the investment form opens for her');
      },
    },
    {
      caption: 'Product, amount and term',
      say: 'Choose the product, here the 6-month fixed deposit at 10 percent a year. Type the amount, 2,000,000, and say what she wants at maturity.',
      async run(d) {
        await d.choose(d.page.getByLabel('Product'), '6-month fixed deposit: 10% a year, paid at maturity');
        await d.type(d.page.getByLabel('Amount (UGX)'), '2000000');
        await d.choose(d.page.getByLabel('At maturity'), 'Pay out at maturity');
      },
    },
    {
      caption: 'What she will get',
      say: 'The app works out the return: 100,000 shillings, so 2,100,000 at maturity. Tap Open the investment.',
      async run(d) {
        const facts = d.page.getByRole('definition').filter({ hasText: 'UGX 2,100,000' });
        await d.see(facts.first(), 'the value at maturity is 2,100,000');
        await d.show(facts.first());
        await d.tap(d.page.getByRole('button', { name: 'Open the investment' }));
        await d.see(d.page.getByText('Pending funding').first(), 'the investment opens pending funding');
      },
    },
    {
      caption: 'Record the money received',
      say: 'It waits for the money. When she pays, tap Record funding, choose how she paid, here cash, and tap Record funding.',
      async run(d) {
        await d.tap(investmentAction(d.page, 'Record funding'));
        const form = d.page.getByRole('form', { name: 'Record funding' });
        await d.tap(form.getByLabel('Cash'));
        await d.tap(form.getByRole('button', { name: 'Record funding' }));
      },
    },
    {
      caption: 'The deposit is running',
      say: 'The investment is now active, with its schedule and a certificate to print for her.',
      async run(d) {
        const active = d.page.getByRole('region', { name: 'Investment' }).getByText('Active', { exact: true });
        await d.see(active, 'the investment is active');
        await d.see(balance(d.page, 'Principal held now').getByText('UGX 2,000,000'), 'it holds 2,000,000');
        await d.show(active, balance(d.page, 'Principal held now'));
      },
    },
  ],
};
