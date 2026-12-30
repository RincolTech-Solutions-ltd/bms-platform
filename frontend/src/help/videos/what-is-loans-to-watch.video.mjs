// How-to video and walkthrough test: Loans to watch, the lending early warning on Home (issue #1154; walkthrough suite slice 3,
// issue #1197, house style ADR-183 and ADR-252, test ADR-185). Next to its article, src/help/articles/what-is-loans-to-watch.md. Each step has
// a short `caption`, the words `say` and `run`, which really taps in the app while they are said; `d.see` checks what must show.
// The findings are the made-up lending-group book's (watchOf in lending-book.mjs): a boda boda loan slipping, a farming loan more
// than 30 days late, a branch collecting less, and a cash payment entered late.

import { LENDINGDEMO_SKIP, balance, lendingRoutes } from './lending.mjs';

const card = (page) => page.getByRole('article', { name: 'Loans to watch' });
const finding = (page, words) => card(page).getByRole('list', { name: 'Findings, most money at risk first' }).locator('li').filter({ hasText: words }).first();

export default {
  article: 'what-is-loans-to-watch',
  title: 'What Loans to watch tells you',
  outcome: 'You see which loan to act on first.',
  seed: 'lending-group',
  start: '/staff',
  stagingSkip: LENDINGDEMO_SKIP,
  routes: (context) => lendingRoutes(context),
  steps: [
    {
      caption: 'Loans to watch, on Home',
      say: 'Loans to watch is a short list on Home of the loans worth a look this week, before they fall behind. Only the owner and the people who read the lending reports see it.',
      async run(d) {
        await d.pause(900);
        const title = card(d.page).getByRole('heading', { name: 'Loans to watch' });
        await d.see(title, 'the Loans to watch card shows on Home');
        await d.scrollTo(title, { block: 'start' });
        await d.show(title);
      },
    },
    {
      caption: 'Most money at risk first',
      say: 'Each line says what was found, in plain words, with the money at risk on the right. The line with the most money at risk comes first.',
      async run(d) {
        const first = finding(d.page, 'Okello Moses');
        await d.see(first.getByText('UGX 1,800,000'), 'the boda boda loan comes first, with 1,800,000 at risk');
        await d.show(first);
      },
    },
    {
      caption: 'How soon to look',
      say: 'Under each line, how soon to look at it: Look at this first, Look at this soon, or Keep an eye on it.',
      async run(d) {
        const urgent = finding(d.page, 'Kyomuhendo Annet').getByText('Look at this first');
        await d.see(urgent, 'the farming loan says Look at this first');
        await d.show(finding(d.page, 'Kyomuhendo Annet'));
      },
    },
    {
      caption: 'Open the loan behind it',
      say: 'Tap a line to open the loan behind it. Kyomuhendo Annet has missed three monthly instalments, so 885,000 is late.',
      async run(d) {
        await d.tap(finding(d.page, 'Kyomuhendo Annet').getByRole('link'), { around: finding(d.page, 'Kyomuhendo Annet') });
        await d.see(balance(d.page, 'Late').getByText('UGX 885,000'), 'the loan shows 885,000 in arrears');
        await d.show(balance(d.page, 'Late'));
      },
    },
    {
      caption: 'Act before it gets worse',
      say: 'Her loan is 70 days late. Call her or visit her this week, and agree how she will catch up.',
      async run(d) {
        const late = balance(d.page, 'Days late');
        await d.see(late.getByText('70'), 'the loan is 70 days past due');
        await d.show(late);
        await d.pause(800);
      },
    },
  ],
};
