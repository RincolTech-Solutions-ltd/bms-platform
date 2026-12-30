// How-to video and walkthrough test: stop reminders to a member who asked, while receipts still go (walkthrough suite slice 3,
// issue #1197, house style ADR-183 and ADR-252, test ADR-185). Next to its article, src/help/articles/stop-text-messages-to-a-member.md. Each
// step has a short `caption`, the words `say` and `run`, which really taps in the app while they are said; `d.see` checks what must
// show. Achieng Lillian, who runs a hair salon, is in the made-up lending-group seed (lending-book.mjs).

import { LENDINGDEMO_SKIP, lendingRoutes, openFromMore } from './lending.mjs';
import { openMember } from './lending-members.mjs';

const texts = (page) => page.getByRole('region', { name: 'Text messages' });

export default {
  article: 'stop-text-messages-to-a-member',
  title: 'How to stop reminders or text messages to a member',
  outcome: 'Reminders have stopped, and receipts still go out.',
  seed: 'lending-group',
  start: '/staff',
  stagingSkip: LENDINGDEMO_SKIP,
  routes: (context) => lendingRoutes(context),
  steps: [
    {
      caption: 'Open the member',
      say: 'Achieng Lillian asks the group to stop sending her reminders. Tap More, then Members, and open her page.',
      async run(d) {
        await d.pause(900);
        await openFromMore(d, 'Members');
        await openMember(d, 'Achieng', 'Achieng Lillian');
      },
    },
    {
      caption: 'Text messages, at the bottom',
      say: 'At the bottom of her page, Text messages says what she gets now. Today she gets every text message.',
      async run(d) {
        await d.scrollTo(texts(d.page));
        await d.see(texts(d.page).getByText('Receives texts'), 'she receives texts now');
        await d.show(texts(d.page));
      },
    },
    {
      caption: 'Tap Stop reminders',
      say: 'Tap Stop reminders. Reminders and arrears notices stop, but she still gets a receipt for every payment. Stop every text message would stop receipts too.',
      async run(d) {
        await d.tap(texts(d.page).getByRole('button', { name: 'Stop reminders' }));
        await d.see(texts(d.page).getByText('Opted out'), 'she is opted out of reminders');
      },
    },
    {
      caption: 'Her choice follows her',
      say: 'The choice is kept on the member, not the number, so it holds if she changes her phone. Only an administrator can start reminders again.',
      async run(d) {
        const said = texts(d.page).getByText('Reminders and arrears notices are not sent. Receipts still are.');
        await d.see(said, 'reminders are stopped and receipts still go');
        await d.show(said);
      },
    },
  ],
};
