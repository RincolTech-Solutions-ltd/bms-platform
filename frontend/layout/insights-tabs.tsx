import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { InsightsTabs } from '../src/areas/staff/insights/tabs';
import '../src/app/theme.css';
import '../src/app/ui/index.css';

// The page insights-tabs.layout.test.ts lays out in a real browser (issue #1364): the tabs of Insights with the four sections, two
// panels of other modules and the daily digest, as an administrator of a lender with savings and investments sees them.
// ?font= scales the root font size.

const font = Number(new URLSearchParams(window.location.search).get('font') ?? '1');
document.documentElement.style.fontSize = `${font * 100}%`;

const tabs = ['Today', 'Portfolio', 'Revenue', 'Members', 'Savings', 'Investments', 'Daily digest'].map((label) => ({ key: label, label }));

function Page() {
  const [tab, setTab] = useState('Today');
  return (
    <main className="rt ln iv">
      <InsightsTabs tabs={tabs} tab={tab} onTab={setTab} />
    </main>
  );
}

createRoot(document.getElementById('root') as HTMLElement).render(<Page />);
