// How-to video and walkthrough test: pay a member back a fixed deposit before it matures (walkthrough suite slice 3, #1197,
// house style ADR-183 and ADR-252, test ADR-185). Each step has a short `caption`, the words `say` and `run`, which really taps and types in the
// app while they are said; `d.see` checks what must show. The business, its members and their fixed deposits are the made-up
// lending-group seed (lending-book.mjs, lending-investments.mjs).

import { LENDINGDEMO_SKIP, lendingRoutes, openFromMore } from './lending.mjs';
import { investmentAction, investmentRow } from './lending-investments.mjs';

export default {
  article: 'withdraw-an-investment-early',
  title: 'How to withdraw an investment early',
  outcome: 'The deposit is closed and he has his money.',
  seed: 'lending-group',
  start: '/staff',
  stagingSkip: LENDINGDEMO_SKIP,
  routes: (context) => lendingRoutes(context),
  steps: [
    {
      caption: 'Open Investments',
      say: 'Wasswa Isaac put 1,500,000 shillings on a 6-month deposit two months ago, and now needs it back. Tap More, then Investments.',
      async run(d) {
        await d.pause(900);
        await openFromMore(d, 'Investments');
      },
    },
    {
      caption: 'Open his investment',
      say: 'Type part of his name and tap his investment.',
      async run(d) {
        await d.type(d.page.getByLabel('Account number, member number, name or phone'), 'Wasswa');
        await d.tap(investmentRow(d.page, 'IV000004'));
      },
    },
    {
      caption: 'What he would get today',
      say: 'Tap Early withdrawal. The app works out what he gets today: his money, a lower return for the time it was held, less a penalty of 1 percent.',
      async run(d) {
        await d.tap(investmentAction(d.page, 'Early withdrawal'));
        const quote = d.page.locator('dl[aria-label="Early withdrawal today"]');
        await d.see(quote.getByText('Cash to the member'), 'the cash to the member is worked out');
        await d.show(quote);
      },
    },
    {
      caption: 'How it is paid, and why',
      say: 'Choose how it is paid, here cash, and type why he withdraws early.',
      async run(d) {
        const form = d.page.getByRole('form', { name: 'Early withdrawal' });
        await d.tap(form.getByLabel('Cash'));
        await d.type(form.getByLabel('Why does the member withdraw early?'), 'Needs the money for a hospital bill');
      },
    },
    {
      caption: 'Request the withdrawal',
      say: 'Tap Request early withdrawal. When the amount is above your limit, a second person approves it first.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Request early withdrawal' }));
      },
    },
    {
      caption: 'The deposit is closed',
      say: 'The investment now says Withdrawn early, and the payment is on its statement.',
      async run(d) {
        const badge = d.page.getByRole('region', { name: 'Investment' }).getByText('Withdrawn early', { exact: true });
        await d.see(badge, 'the investment is withdrawn early');
        await d.show(badge);
        const line = d.page.locator('li.rt-card').filter({ hasText: 'Early withdrawal' }).first();
        await d.scrollTo(line);
        await d.see(line, 'the payment is on the statement');
        await d.see(line.getByText('UGX 1,498,562'), 'he is paid 1,498,562');
        await d.see(line.getByText(/Penalty UGX 15,000/), 'the penalty of 1 percent, 15,000, is taken');
        await d.show(line);
      },
    },
  ],
};
