// How-to video and walkthrough test: freeze a savings account, then unfreeze it (walkthrough suite slice 3, issue #1197, house
// style ADR-183, test ADR-185). Next to its article, src/help/articles/freeze-a-savings-account.md. Each step has a short
// `caption`, the words `say` and `run`, which really taps and types in the app while they are said; `d.see` checks what must show.
// The business and Achieng Lillian's Ordinary savings account SV000005 are the made-up lending-group seed.

import { LENDINGDEMO_SKIP, lendingRoutes, openFromMore } from './lending.mjs';
import { accountCard, openSavingsAccount } from './lending-savings.mjs';

export default {
  article: 'freeze-a-savings-account',
  title: 'How to freeze, unfreeze or close a savings account',
  seed: 'lending-group',
  start: '/staff',
  stagingSkip: LENDINGDEMO_SKIP,
  routes: (context) => lendingRoutes(context),
  steps: [
    {
      caption: 'Find the account',
      say: 'Achieng Lillian phones to say she lost her passbook. Freeze her account so no one can take money out. Tap More, then Savings, and find her account.',
      async run(d) {
        await d.pause(900);
        await openSavingsAccount(d, openFromMore, 'Achieng', 'SV000005');
      },
    },
    {
      caption: 'Tap Freeze and say why',
      say: 'Tap Freeze. Type why, so the next person knows. Then tap Freeze under it.',
      async run(d) {
        await d.tap(d.page.getByRole('group', { name: 'Actions' }).getByRole('button', { name: 'Freeze' }));
        await d.type(d.page.getByLabel('Why freeze this account?'), 'Passbook lost. Pay out only when she comes with her ID.');
        await d.tap(d.page.locator('form').getByRole('button', { name: 'Freeze' }));
      },
    },
    {
      caption: 'The account is frozen',
      say: 'The account now says Frozen, with the reason. Deposits still come in, but nothing can be paid out.',
      async run(d) {
        await d.see(accountCard(d.page).getByText('Frozen', { exact: true }), 'the account is frozen');
        await d.show(accountCard(d.page).getByText('Frozen', { exact: true }), accountCard(d.page).getByText(/^Reason:/));
      },
      // Days later she comes back: the page opens afresh (a hidden step, cut out of the video). The status form keeps its saved
      // state when Freeze turns into Unfreeze on the same page, so without this Unfreeze would show no form.
      async after(d) {
        await d.page.reload();
        await d.page.waitForLoadState('networkidle');
        await d.see(accountCard(d.page).getByText('Frozen', { exact: true }), 'the account is still frozen');
      },
    },
    {
      caption: 'Unfreeze when she comes',
      say: 'When she comes with her national ID, tap Unfreeze, type how she was checked, and tap Unfreeze.',
      async run(d) {
        await d.tap(d.page.getByRole('group', { name: 'Actions' }).getByRole('button', { name: 'Unfreeze' }));
        await d.type(d.page.getByLabel('Why unfreeze this account?'), 'She came in with her national ID. New passbook given.');
        await d.tap(d.page.locator('form').getByRole('button', { name: 'Unfreeze' }));
      },
    },
    {
      caption: 'Active again',
      say: 'The account is active again, and she can take money out. To close an account for good, use Close account.',
      async run(d) {
        await d.see(accountCard(d.page).getByText('Active', { exact: true }), 'the account is active again');
        await d.show(accountCard(d.page).getByText('Active', { exact: true }), d.page.getByRole('button', { name: 'Close account' }));
      },
    },
  ],
};
