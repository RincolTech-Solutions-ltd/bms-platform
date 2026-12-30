// How-to video and walkthrough test: check a new member's details against the photo of the ID and accept them (walkthrough suite
// slice 3, issue #1197, house style ADR-183 and ADR-252, test ADR-185). Next to its article, src/help/articles/check-a-members-details.md. Each
// step has a short `caption`, the words `say` and `run`, which really taps in the app while they are said; `d.see` checks what must
// show. Wasswa Isaac, a carpenter who joined last week, is in the made-up lending-group seed (lending-book.mjs, lending-members.mjs).

import { LENDINGDEMO_SKIP, lendingRoutes, openFromMore } from './lending.mjs';
import { memberRow } from './lending-members.mjs';

const kyc = (page) => page.getByRole('region', { name: 'Checking the member\'s details' });

export default {
  article: 'check-a-members-details',
  title: 'How to check a new member\'s details',
  outcome: 'The member is checked and can now borrow.',
  seed: 'lending-group',
  start: '/staff',
  stagingSkip: LENDINGDEMO_SKIP,
  routes: (context) => lendingRoutes(context),
  steps: [
    {
      caption: 'Open Members',
      say: 'Before a new member can borrow, a branch manager checks the details against the ID. Tap More, then Members.',
      async run(d) {
        await d.pause(900);
        await openFromMore(d, 'Members');
        await d.see(d.page.getByRole('heading', { name: 'Members', level: 1 }), 'the Members screen opens');
      },
    },
    {
      caption: 'Waiting to be checked',
      say: 'A member whose details are complete says Waiting to be checked. Tap Wasswa Isaac.',
      async run(d) {
        const row = memberRow(d.page, 'Wasswa Isaac');
        await d.scrollTo(row);
        await d.see(row.getByText('Waiting to be checked'), 'Wasswa Isaac waits to be checked');
        await d.tap(row);
        await d.see(d.page.getByRole('heading', { name: 'Wasswa Isaac', level: 1 }), 'his page opens');
      },
    },
    {
      caption: 'Compare with the ID',
      say: 'Compare his name, his ID number and date of birth with the photo of his ID, under Documents and photos.',
      async run(d) {
        const head = d.page.getByRole('region', { name: 'About the member' });
        await d.show(head.locator('dt', { hasText: /^ID$/ }).locator('xpath=following-sibling::dd[1]'));
        const docs = d.page.getByRole('region', { name: 'Documents and photos' });
        await d.scrollTo(docs);
        await d.show(docs.getByRole('listitem').filter({ hasText: 'Front of the ID' }).first());
      },
    },
    {
      caption: 'Tap Details are correct',
      say: 'When they match, tap Details are correct. If not, tap Do not accept and say why, so the officer can fix them.',
      async run(d) {
        const ok = kyc(d.page).getByRole('button', { name: 'Details are correct' });
        await d.scrollTo(ok);
        await d.tap(ok);
      },
    },
    {
      caption: 'The member is checked',
      say: 'His details are now Checked, and a loan application can be made for him.',
      async run(d) {
        await d.see(kyc(d.page).getByText('Checked', { exact: true }), 'the details are checked');
        await d.show(kyc(d.page).getByText('Checked', { exact: true }));
      },
    },
  ],
};
