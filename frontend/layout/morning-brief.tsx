import { createRoot } from 'react-dom/client';
import type { MorningBrief } from '../src/api/advisor';
import { MorningBriefView } from '../src/areas/staff/insights/morning-brief';
import '../src/app/theme.css';
import '../src/app/ui/index.css';

// The page morning-brief.layout.test.ts lays out in a real browser (issue #1377): a lender's morning brief as Home draws it, with
// long amounts and a long name. The rows open in place here, so no router is needed. Every name and figure is fabricated.

const font = Number(new URLSearchParams(window.location.search).get('font') ?? '1');
document.documentElement.style.fontSize = `${font * 100}%`;

const rows = { screen: 'rows' as const, table: 'arrears', params: { min_dpd: '1' }, title: 'Late loans', from: '2026-12-22', to: '2026-12-22' };
const brief: MorningBrief = {
  label: 'Your morning brief',
  as_of: '2026-12-22T05:05:00Z',
  facts_as_of: '2026-12-22',
  summary: '',
  points: [
    {
      code: 'late',
      happening: 'UGX 1,234,567,890 is late, on all 128 loans running.',
      why: 'UGX 650,000,000 of it is with Test Borrower Namukasabukirwa-Nakalembe Kyomuhendo 01, 112 days late.',
      action: 'Start with Test Borrower Namukasabukirwa-Nakalembe Kyomuhendo 01',
      link: rows,
    },
    {
      code: 'money_out',
      happening: '2 approved loans, UGX 1,650,000,000 in all, are not paid out yet.',
      why: 'Only UGX 413,333,333 falls due from borrowers by 29 December.',
      action: 'Check your cash before you pay out',
      link: rows,
    },
    {
      code: 'decide',
      happening: '2 loan applications, UGX 1,400,000 in all, are waiting for a decision.',
      why: 'The first was sent in 6 days ago, on 16 December.',
      action: 'Decide on the first one',
      link: null,
    },
  ],
  note: 'Written by BMS from your loan records, penalties not counted. Check before you act. It changes no record.',
};

createRoot(document.getElementById('root') as HTMLElement).render(
  <main className="rt">
    <section className="home-cards" aria-label="Your business today">
      <div className="home-advisor" data-testid="morning-brief">
        <MorningBriefView brief={brief} today="2026-12-22" onRows={() => {}} />
      </div>
    </section>
  </main>,
);
