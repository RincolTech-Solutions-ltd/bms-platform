import { useQuery } from '@tanstack/react-query';
import { createLazyRoute } from '@tanstack/react-router';
import { type HelpGap, helpGaps } from '../../api/help';
import { Breadcrumbs } from '../../components/breadcrumbs';
import { PageTitle } from '../../app/ui/PageFrame';
import { Segmented } from '../../app/ui/Segmented';
import { useState } from 'react';

// Questions with no answer (issue #1242, ADR-189, FR-HLP-25): what people asked Ask BMS that no help article answered, every
// business together, most asked first, for the week (or the last 30 days), so the team knows which articles to write next. Each
// question shows only the app's own words: any other word (a name, a product, a place) is "_". No business and no person is named.

/** The line under a question: how often, in how many businesses, and how often a screen was suggested instead. */
export function gapLine(g: HelpGap): string {
  const times = g.asked === 1 ? 'Asked once' : `Asked ${g.asked} times`;
  const where = g.businesses === 1 ? 'in 1 business' : `in ${g.businesses} businesses`;
  const map = g.app_map === 0 ? 'no screen suggested' : g.app_map === g.asked ? 'a screen suggested each time' : g.app_map === 1 ? 'a screen suggested once' : `a screen suggested ${g.app_map} times`;
  return `${times} ${where}, ${map}`;
}

const PERIODS = [
  { value: '7', label: 'This week' },
  { value: '30', label: 'Last 30 days' },
];

export function HelpGapsPage() {
  const [days, setDays] = useState('7');
  const list = useQuery({ queryKey: ['platform-help-gaps', days], queryFn: () => helpGaps(Number(days)) });
  const items = list.data?.items ?? [];
  return (
    <main>
      <Breadcrumbs items={[{ label: 'Operator portal', to: '/platform' }, { label: 'Questions with no answer' }]} />
      <PageTitle title="Questions with no answer" />
      <p className="lead">What people asked Ask BMS that no help article answered, most asked first. Write the articles at the top.</p>
      <Segmented label="Period" options={PERIODS} value={days} onChange={setDays} />
      {list.isPending && (
        <p role="status" className="loading">
          Loading
        </p>
      )}
      {list.isError && (
        <p role="alert" className="alert alert-danger">
          Could not load the questions.
        </p>
      )}
      {list.data && items.length === 0 && <p>Every question was answered by an article.</p>}
      {items.length > 0 && (
        <ol className="ln-list" aria-label="Questions with no answer">
          {items.map((g) => (
            <li key={g.words} className="ln-item">
              <p className="ln-item-head">
                <strong>{g.words}</strong>
              </p>
              <p className="hint">{gapLine(g)}</p>
            </li>
          ))}
        </ol>
      )}
    </main>
  );
}

export const Route = createLazyRoute('/platform/help-gaps')({ component: HelpGapsPage });
