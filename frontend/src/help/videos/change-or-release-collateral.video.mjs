// How-to video and walkthrough test: give collateral back once its loan is paid, after a valuation (walkthrough suite slice 3,
// issue #1197, house style ADR-183 and ADR-252, test ADR-185). Next to its article, src/help/articles/change-or-release-collateral.md. Each step
// has a short `caption`, the words `say` and `run`, which really taps and types in the app while they are said; `d.see` checks what
// must show. Tumusiime Ronald, whose school fees loan is paid in full and whose land title is still in the safe, is in the
// made-up lending-group seed (lending-book.mjs, lending-members.mjs).

import { LENDINGDEMO_SKIP, lendingRoutes, openFromMore } from './lending.mjs';

const PLOT = 'Plot of land at Kyanja, 50 by 100 feet';

export default {
  article: 'change-or-release-collateral',
  title: 'How to change or give back collateral',
  outcome: 'The title goes back once a second person agrees.',
  seed: 'lending-group',
  start: '/staff',
  stagingSkip: LENDINGDEMO_SKIP,
  routes: (context) => lendingRoutes(context),
  steps: [
    {
      caption: 'Open Collateral',
      say: 'Tumusiime Ronald paid his loan in full, and comes for his land title. Tap More, then Members, then Collateral at the top.',
      async run(d) {
        await d.pause(900);
        await openFromMore(d, 'Members');
        await d.tap(d.page.getByRole('navigation', { name: 'Customers' }).getByRole('link', { name: 'Collateral' }));
        await d.see(d.page.getByRole('heading', { name: 'Collateral', level: 1 }), 'the collateral register opens');
      },
    },
    {
      caption: 'Open the item',
      say: 'Every item shows who holds it and what it is worth. Tap the plot at Kyanja.',
      async run(d) {
        await d.tap(d.page.locator('main a.ln-item').filter({ hasText: PLOT }).first());
        await d.see(d.page.getByRole('heading', { name: PLOT, level: 1 }), 'the item\'s page opens');
      },
    },
    {
      caption: 'Change its details if needed',
      say: 'Change details corrects the description, the number or the value, and Record a change notes a move to another place.',
      async run(d) {
        const actions = d.page.getByRole('region', { name: 'Item' });
        await d.show(actions.getByRole('link', { name: 'Change details' }), actions.getByRole('button', { name: 'Record a change' }));
      },
    },
    {
      caption: 'Tap Ask to give it back',
      say: 'To hand it back, tap Ask to give it back, and type who is collecting it.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Ask to give it back' }));
        await d.type(d.page.getByLabel('Who is collecting it'), 'Tumusiime Ronald');
        await d.type(d.page.getByLabel('Note'), 'Loan LN000150 paid in full. Title checked with him.');
      },
    },
    {
      caption: 'Send the request',
      say: 'Tap Send the request. A second person agrees in the approvals inbox before the title leaves the safe.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Send the request' }));
        const sent = d.page.getByText(/The request is sent\. A second person must agree/);
        await d.see(sent, 'the request is sent and waits for a second person');
        await d.show(sent);
      },
    },
  ],
};
