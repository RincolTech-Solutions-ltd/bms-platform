import { createRoot } from 'react-dom/client';
import { EveningReportView } from '../src/areas/staff/retail/evening-report';
import { EVENING_SAMPLE } from '../src/areas/staff/retail/evening-test-data';
import '../src/app/theme.css';
import '../src/app/ui/index.css';

// The page evening-report.layout.test.ts lays out in a real browser (issue #1144): the Evening report's figures as the page draws
// them, two shops with their cards and lists. ?font= scales the root font size. Every name and figure is fabricated.

const font = Number(new URLSearchParams(window.location.search).get('font') ?? '1');
document.documentElement.style.fontSize = `${font * 100}%`;

createRoot(document.getElementById('root') as HTMLElement).render(
  <main className="rt" data-testid="evening-report">
    <EveningReportView r={EVENING_SAMPLE} />
  </main>,
);
