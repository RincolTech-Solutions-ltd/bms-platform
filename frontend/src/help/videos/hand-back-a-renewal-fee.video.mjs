// How-to video and walkthrough test: hand back a renewal fee no renewal used (walkthrough suite slice 3, issue #1197, house style ADR-183 and ADR-252, test ADR-185). Next to its
// article, src/help/articles/hand-back-a-renewal-fee.md. Each step has a short `caption`, the words `say` and `run`, which really taps and types in
// the app while they are said; `d.see` checks what must show. The business and its members are the made-up lending-group seed
// (lending-book.mjs); the loan servicing answers are lending-servicing.mjs.

import { LENDINGDEMO_SKIP, lendingRoutes } from './lending.mjs';
import { atLakeside, heldRenewalFee } from './lending-servicing.mjs';

export default {
  article: 'hand-back-a-renewal-fee',
  title: 'How to hand back a renewal fee',
  outcome: 'The fee is handed back, with its own receipt.',
  seed: 'lending-group',
  start: '/staff',
  stagingSkip: LENDINGDEMO_SKIP,
  // Twelve days ago Byaruhanga Fred paid the 20,000 renewal fee; the branch manager did not approve that renewal.
  // His loan is at Lakeside, the branch chosen at the top.
  routes: async (context) => {
    await atLakeside(context);
    return lendingRoutes(context, { setup: (book) => heldRenewalFee(book, 'LN000205', 20_000, 12) });
  },
  steps: [
    {
      caption: 'Renewal fees to hand back',
      say: 'When a renewal is not approved, the member gets the renewal fee back. Home lists the loans holding one, under Renewal fees to hand back.',
      async run(d) {
        await d.pause(900);
        const card = d.page.getByRole('article', { name: 'Renewal fees to hand back' });
        await d.see(card, 'the card of renewal fees to hand back shows');
        await d.scrollTo(card);
        await d.show(card);
      },
    },
    {
      caption: 'Open the loan',
      say: 'Tap the loan. Byaruhanga Fred paid 20,000 for a renewal that did not go ahead.',
      async run(d) {
        const line = d.page.getByRole('article', { name: 'Renewal fees to hand back' }).getByRole('listitem').filter({ hasText: 'LN000205' });
        await d.tap(line.getByRole('link', { name: 'LN000205' }), { around: line });
        await d.see(d.page.getByRole('heading', { name: /Hand back UGX 20,000 to the member/ }), 'the loan says to hand back 20,000');
      },
    },
    {
      caption: 'How it goes back',
      say: 'Choose how you give it back, here cash from the till, and tap Hand back 20,000.',
      async run(d) {
        const panel = d.page.getByRole('region', { name: 'Hand back the renewal fee' });
        await d.tap(panel.getByRole('radio', { name: 'Cash', exact: true }));
        await d.tap(panel.getByRole('button', { name: /^Hand back UGX 20,000/ }));
      },
    },
    {
      caption: 'Handed back, with a receipt',
      say: 'The fee is recorded as handed back, with its own receipt, and the loan no longer asks for it. Give him the receipt.',
      async run(d) {
        const back = d.page.getByText('Renewal fee handed back').first();
        await d.see(back, 'the hand-back is on the loan\'s transactions');
        // The loan no longer asks for the fee: its hand-back panel is gone.
        await d.page.getByRole('heading', { name: /Hand back UGX 20,000 to the member/ }).waitFor({ state: 'detached' });
        await d.scrollTo(back);
        await d.show(back);
      },
    },
  ],
};
