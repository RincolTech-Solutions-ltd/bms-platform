import { createRoot } from 'react-dom/client';
import { HelpVideo } from '../src/areas/staff/help/video';
import '../src/app/theme.css';
import '../src/app/ui/index.css';

// The page help-video.layout.test.ts measures (issue #1773): the how-to video of an article, 60px of top bar above it and, with ?tabs=1,
// the bottom tabs under it. ?w= and ?h= are the size of the recorded video. Invented words.

const query = new URLSearchParams(window.location.search);
if (query.get('theme') === 'dark') document.documentElement.dataset.theme = 'dark';
if (query.get('tabs')) document.documentElement.classList.add('has-tab-bar');
const facts = {
  title: 'How to record a sale', seconds: 46, bytes: 1, version: 'abcd1234', transcript: ['Tap Sell.'],
  width: Number(query.get('w')), height: Number(query.get('h')),
};

createRoot(document.getElementById('root') as HTMLElement).render(
  <div className="app-shell"><div className="app-content"><main className="rt ln stack help-page">
    <h1>How to record a sale</h1>
    <HelpVideo articleId="record-a-sale" videos={{ 'record-a-sale': facts }} />
  </main></div></div>,
);
