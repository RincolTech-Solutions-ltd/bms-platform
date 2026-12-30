// How-to video and walkthrough test: register a new member with a photo of the ID and a next of kin (walkthrough suite slice 3,
// issue #1197, house style ADR-183 and ADR-252, test ADR-185). Next to its article, src/help/articles/register-a-member.md. Each step has a
// short `caption`, the words `say` and `run`, which really taps and types in the app while they are said; `d.see` checks what must
// show. The business is the made-up lending-group seed (lending-book.mjs, lending-members.mjs); Nalubega Harriet is invented.

import { LENDINGDEMO_SKIP, lendingRoutes, openFromMore } from './lending.mjs';
import { idCardPhoto } from './lending-members.mjs';

export default {
  article: 'register-a-member',
  title: 'How to register a new member',
  outcome: 'The new member waits for a manager to check her details.',
  seed: 'lending-group',
  start: '/staff',
  stagingSkip: LENDINGDEMO_SKIP,
  routes: (context) => lendingRoutes(context),
  steps: [
    {
      caption: 'Open Members',
      say: 'A new member wants to join the group. Tap More at the bottom, then Members, and tap Add a member.',
      async run(d) {
        await d.pause(900);
        await openFromMore(d, 'Members');
        await d.tap(d.page.getByRole('link', { name: 'Add a member' }).first());
        await d.see(d.page.getByRole('heading', { name: 'Add a member', level: 1 }), 'the Add a member screen opens');
      },
    },
    {
      caption: 'Name and phone number',
      say: 'The branch is already chosen. Type her full name and her phone number.',
      async run(d) {
        await d.type(d.page.getByLabel('Full name'), 'Nalubega Harriet');
        await d.type(d.page.getByLabel(/^Phone number/), '0799 000 033');
      },
    },
    {
      caption: 'Her national ID number',
      say: 'Type the national ID number from her card. The app checks that nobody else has it.',
      async run(d) {
        await d.type(d.page.getByLabel('National ID number (NIN)'), 'CF0000000113XX');
      },
    },
    {
      caption: 'Her work and where she lives',
      say: 'Add what she does, her usual income a month, and her village.',
      async run(d) {
        await d.type(d.page.getByLabel('Work or business'), 'Sells charcoal');
        await d.type(d.page.getByLabel('Usual income a month (UGX)'), '600000');
        await d.type(d.page.getByLabel('Village or town'), 'Kisaasi');
      },
    },
    {
      caption: 'A photo of the front of the ID',
      say: 'Take a photo of the front of her ID card. It is made smaller before it is sent.',
      async run(d) {
        const take = d.page.getByRole('group', { name: 'Front of the ID' }).getByRole('button', { name: 'Take a photo' });
        await d.point(take);
        await d.page.locator('#mf-front-file').setInputFiles(await idCardPhoto(d));
        await d.hide();
        const ready = d.page.getByRole('listitem').filter({ hasText: 'Ready. It is sent when you save.' }).first();
        await d.see(ready, 'the photo is ready to send');
        await d.show(ready);
      },
    },
    {
      caption: 'Tap Save member',
      say: 'Tap Save member. She gets her member number, and her page opens.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Save member' }));
        await d.see(d.page.getByRole('heading', { name: 'Nalubega Harriet', level: 1 }), 'the new member\'s page opens');
      },
    },
    {
      caption: 'Add a next of kin',
      say: 'Every member needs a next of kin. Tap Add a next of kin, type the name, who they are and the phone, and tap Save.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Add a next of kin' }));
        const form = d.page.getByRole('form', { name: 'Add a next of kin' });
        await d.type(form.getByLabel('Full name'), 'Ssali Robert');
        await d.choose(form.getByLabel('Who they are to the member'), 'Husband or wife');
        await d.type(form.getByLabel('Phone number'), '0799 000 034');
        await d.tap(form.getByRole('button', { name: 'Save', exact: true }));
        await d.see(d.page.getByRole('region', { name: 'Next of kin' }).getByText('Ssali Robert'), 'the next of kin is listed');
      },
    },
    {
      caption: 'Ready to be checked',
      say: 'With the ID, the photo and a next of kin, her details now wait for a branch manager to check them.',
      async run(d) {
        const kyc = d.page.getByRole('region', { name: 'Checking the member\'s details' });
        await d.scrollTo(kyc);
        await d.see(kyc.getByText('Waiting to be checked'), 'the details wait to be checked');
        await d.show(kyc);
      },
    },
  ],
};
