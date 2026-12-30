// How-to video and walkthrough test: register collateral for a member, a land title the business keeps in its safe (walkthrough
// suite slice 3, issue #1197, house style ADR-183 and ADR-252, test ADR-185). Next to its article, src/help/articles/register-collateral.md.
// Each step has a short `caption`, the words `say` and `run`, which really taps and types in the app while they are said; `d.see`
// checks what must show. Ssemakula Peter, whose 3,000,000 business loan is approved, is in the made-up lending-group seed.

import { LENDINGDEMO_SKIP, lendingRoutes, openFromMore } from './lending.mjs';
import { openMember } from './lending-members.mjs';

const PLOT = 'Plot of land at Ntinda, 50 by 100 feet';

export default {
  article: 'register-collateral',
  title: 'How to register collateral for a loan',
  outcome: 'The land title is on record for his loan.',
  seed: 'lending-group',
  start: '/staff',
  stagingSkip: LENDINGDEMO_SKIP,
  routes: (context) => lendingRoutes(context),
  steps: [
    {
      caption: 'Open the member',
      say: 'Ssemakula Peter brings the land title for his business loan. Tap More, then Members, and open his page.',
      async run(d) {
        await d.pause(900);
        await openFromMore(d, 'Members');
        await openMember(d, 'Ssemakula', 'Ssemakula Peter');
      },
    },
    {
      caption: 'Register collateral',
      say: 'Under Collateral, tap Register collateral for this member.',
      async run(d) {
        await d.tap(d.page.getByRole('link', { name: 'Register collateral for this member' }));
        await d.see(d.page.getByRole('heading', { name: 'Register collateral', level: 1 }), 'the form opens for him');
      },
    },
    {
      caption: 'What it is',
      say: 'Choose the kind, here a land title. Describe the plot, and type the title number.',
      async run(d) {
        await d.choose(d.page.getByLabel('Kind of collateral'), 'Land title');
        await d.type(d.page.getByLabel('Describe the item'), PLOT);
        await d.type(d.page.getByLabel('Title number'), 'BLOCK 000 PLOT 002');
      },
    },
    {
      caption: 'What it is worth',
      say: 'Type what it is worth, your own estimate. A valuer\'s figure can be added later.',
      async run(d) {
        await d.type(d.page.getByLabel('What it is worth (UGX, your estimate)'), '25000000');
      },
    },
    {
      caption: 'Who keeps the title',
      say: 'The business keeps the title in its safe until the loan is paid. Choose We hold it, and say where it is kept.',
      async run(d) {
        await d.choose(d.page.getByLabel('Who keeps it'), 'We hold it');
        await d.type(d.page.getByLabel('Where it is kept'), 'Hillside office safe');
      },
    },
    {
      caption: 'Tap Register collateral',
      say: 'Tap Register collateral. Its page shows the value used for loan cover, and that the business holds it.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Register collateral' }));
        const head = d.page.getByRole('region', { name: 'Item' });
        await d.see(d.page.getByRole('heading', { name: PLOT, level: 1 }), 'the item\'s page opens');
        await d.see(head.getByText('We hold it').first(), 'the business holds it');
        await d.see(head.getByText('UGX 25,000,000').last(), 'the value used for loan cover is 25,000,000');
        await d.show(head.locator('dd.ln-strong'));
      },
    },
  ],
};
