import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import type { AskAnswer, AskStatus } from '../src/api/ask-business';
import { businessToday } from '../src/api/retail';
import { AskBusiness, AskWorkView } from '../src/areas/staff/insights/ask-business';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page ask-business.layout.test.ts lays out in a real browser (issue #1393): the box of Ask your business as Home draws it, an
// answer with a large figure, long amounts and long names, a list to call, a message to copy, a choice of people, questions that go
// on, and the wait. Every name and figure is fabricated.

// ?ask=1: nothing asked yet, under a top bar that stays while the page scrolls, with cards after it, to be typed and tapped in.
const live = new URLSearchParams(window.location.search).get('ask') === '1';
const font = Number(new URLSearchParams(window.location.search).get('font') ?? '1');
document.documentElement.style.fontSize = `${font * 100}%`;

const LOAN = '55555555-5555-4555-8555-555555555555';
const NAME = 'Test Borrower Namukasabukirwa-Nakalembe Kyomuhendo 01';
const loan = { screen: 'loan' as const, id: LOAN };

const answer: AskAnswer = {
  kind: 'answered',
  question_id: LOAN,
  conversation_id: LOAN,
  figure: 'UGX 1,234,567,890,000 owed to you',
  covers: 'Zorvex Main Branch',
  next: ['Who has not paid this month?', 'How much should come in this week?'],
  lines: [
    { text: '128 of your 1,264 running loans are late: UGX 1,234,567,890, or 18% of what is owed on the 1,264.', rows: [], link: { screen: 'late' } },
    { text: `${NAME} owes you UGX 650,000,000 on 2 loans. UGX 450,000,000 of it is late, the oldest by 112 days.`, rows: [], link: loan },
    {
      text: 'Call these first, the most late money on top (those more than 90 days late are left out):',
      call: true,
      rows: [
        { text: `${NAME}: UGX 450,000,000 late on 2 loans, the oldest by 88 days, last paid on 18 November`, link: loan, call: { name: NAME, phone: '+256700000001' } },
        { text: 'Test Borrower 02: UGX 1,500,000 late, the oldest by 1 day, nothing paid on it yet', link: null },
      ],
    },
    {
      text: 'This is what you made:',
      table: {
        currency: 'UGX',
        heads: ['2025 to 23 Dec', '2026 to 23 Dec'],
        rows: [
          { label: 'Earned', amounts: ['872,156', '42,411,145'] },
          { label: 'Spent', amounts: ['1,000,000', '2,000,000'] },
          { label: 'Written off', amounts: ['0', '3,000,000'] },
          { label: 'Got back', amounts: ['0', '500,000'] },
          { label: 'Left over', amounts: ['-12,127,844', '37,911,145'] },
        ],
      },
      rows: [],
      link: { screen: 'performance' },
    },
    {
      text: 'This is what you made:',
      table: { currency: 'UGX', heads: ['2025 to 23 Dec', '2026 to 23 Dec'], rows: [{ label: 'Left over', amounts: ['1,242,411,145', '1,234,567,890'] }] },
      rows: [],
      link: null,
    },
    {
      text: 'This is what you made:',
      table: { currency: 'UGX', heads: ['2025 to 23 Dec', '2026 to 23 Dec'], rows: [{ label: 'Left over', amounts: ['-1,234,567,890', '-1,234,567,890,000'] }] },
      rows: [],
      link: null,
    },
    {
      text: 'This is what you made:',
      table: { currency: 'UGX', heads: ['1 to 23 Oct', '1 to 23 Nov', '1 to 23 Dec'], rows: [{ label: 'Earned', amounts: ['842,411,145', '-42,411,145', '842,411,145'] }] },
      rows: [],
      link: null,
    },
    {
      text: 'This is what you made:',
      table: { currency: 'UGX', heads: ['Test Namukasabukirwa Branch', '1 to 23 Nov', '1 to 23 Dec'], rows: [{ label: 'Got back', amounts: ['1,842,411,145', '-1,234,567,890', '2'] }] },
      rows: [],
      link: null,
    },
    { text: `You could say to ${NAME}: "Good day. UGX 450,000,000 on your loans is late, and the first of it was due on 26 September. Which day this week can you pay, and how much?"`, copy: 'Good day.', rows: [], link: null },
  ],
  after: 'I cannot see the cash and bank money you hold now. Count it, or look at the accounts in Reports.',
  link: { screen: 'reports' },
  step: { text: `Call ${NAME} today and agree a day to pay.`, link: loan },
  notes: ['I left out a word I do not know: Wilberto.', 'From your records now. Penalties are not counted in what is owed. Check before you act.'],
  left: 12,
};

const choice: AskAnswer = {
  kind: 'choose',
  before: 'Who do you mean by "namukasabukirwa"?',
  lines: [],
  notes: [],
  left: 12,
  choice: { word: 'namukasabukirwa', options: [{ id: LOAN, name: NAME, detail: 'Owes UGX 650,000,000, Zorvex Main Branch' }, { id: 'b', name: 'Test Borrower 02', detail: 'No running loan' }] },
};

const status: AskStatus = { on: true, left: 3, examples: ['How is my business doing?'], covers: 'Zorvex Main Branch' };
const client = new QueryClient();
client.setQueryData(['advisor', 'ask', 'all'], status);
const day = businessToday();
client.setQueryData(['advisor', 'ask-answers', 'nobody'], { draft: '', turns: live ? [] : [
  { key: 2, day, question: 'how much is Namukasabukirwa late with and what do I tell her', answer },
  { key: 1, day, question: 'namukasabukirwa', answer: choice },
] });

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterContextProvider router={layoutRouter('/staff')}>
    <QueryClientProvider client={client}>
      {live && (
        <header className="staff-bar" data-testid="bar">
          <div className="staff-bar-top"><a className="back-arrow" href="#back">Back</a><strong className="top-title">Test Lender</strong><button type="button">Menu</button></div>
        </header>
      )}
      <main className="rt">
        <section className="home-cards" aria-label="Your business today">
          <div className="home-advisor" data-testid="ask-business"><AskBusiness place="home" /></div>
          <div className="home-advisor">
            <section className="card ask" data-testid="ask-work">
              <AskWorkView
                work={{ now: 'Going through what was found', done: ['Looked at payments that came in', 'Compared the loan officers'] }}
                onStop={() => {}}
              />
            </section>
          </div>
        </section>
        {live && <div style={{ height: '150vh' }} />}
      </main>
    </QueryClientProvider>
  </RouterContextProvider>,
);
