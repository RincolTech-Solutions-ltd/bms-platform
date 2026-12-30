// How-to video and walkthrough test: change a member's details, a new phone number and a higher income (walkthrough suite slice 3,
// issue #1197, house style ADR-183 and ADR-252, test ADR-185). Next to its article, src/help/articles/change-a-members-details.md. Each step
// has a short `caption`, the words `say` and `run`, which really taps and types in the app while they are said; `d.see` checks what
// must show. Nakato Sarah, who sells vegetables in the market, is in the made-up lending-group seed (lending-book.mjs).

import { LENDINGDEMO_SKIP, lendingRoutes, openFromMore } from './lending.mjs';
import { openMember } from './lending-members.mjs';

export default {
  article: 'change-a-members-details',
  title: 'How to change a member\'s details',
  outcome: 'The new phone number and income are saved.',
  seed: 'lending-group',
  start: '/staff',
  stagingSkip: LENDINGDEMO_SKIP,
  routes: (context) => lendingRoutes(context),
  steps: [
    {
      caption: 'Open Members',
      say: 'Nakato Sarah has a new phone number, and her market stall now brings in more. Tap More at the bottom, then Members.',
      async run(d) {
        await d.pause(900);
        await openFromMore(d, 'Members');
        await d.see(d.page.getByRole('heading', { name: 'Members', level: 1 }), 'the Members screen opens');
      },
    },
    {
      caption: 'Find the member',
      say: 'Type part of her name, her member number or her phone, and tap her name.',
      async run(d) {
        await openMember(d, 'Nakato', 'Nakato Sarah');
      },
    },
    {
      caption: 'Tap Change details',
      say: 'Further down her page, About the member shows what is saved now. Tap Change details.',
      async run(d) {
        await d.tap(d.page.getByRole('link', { name: 'Change details' }));
        await d.see(d.page.getByRole('heading', { name: 'Change member details', level: 1 }), 'the form opens with her details');
      },
    },
    {
      caption: 'The new phone and income',
      say: 'Type over the phone number with the new one, and change her usual income a month to 1,100,000.',
      async run(d) {
        await d.type(d.page.getByLabel(/^Phone number/), '0799 000 035');
        await d.type(d.page.getByLabel('Usual income a month (UGX)'), '1100000');
      },
    },
    {
      caption: 'Tap Save changes',
      say: 'Tap Save changes. Only what you changed is sent, so someone else\'s change at the same time is not lost.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Save changes' }));
        await d.see(d.page.getByRole('heading', { name: 'Nakato Sarah', level: 1 }), 'her page opens again');
      },
    },
    {
      caption: 'Her details are updated',
      say: 'Her page now shows the new number and the new income. Text messages and receipts go to the new number.',
      async run(d) {
        const head = d.page.getByRole('region', { name: 'About the member' });
        await d.see(head.getByText('+256 799 000 035'), 'the new phone number shows');
        await d.see(head.getByText('UGX 1,100,000'), 'the new income shows');
        await d.show(head.getByText('+256 799 000 035'), head.getByText('UGX 1,100,000'));
      },
    },
  ],
};
