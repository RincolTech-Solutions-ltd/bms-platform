import { createRoot } from 'react-dom/client';
import { AutoUpdateLayer, reportPreloadError, updater } from '../src/app/auto-update';
import { Toast } from '../src/areas/staff/retail/toast';
import { MARK, tabWork } from '../src/app/tab-work';
import { setUnsavedWork } from '../src/app/unsaved-work';
import '../src/app/theme.css';
import '../src/app/ui/index.css';

// The page app-update-notice.layout.test.ts lays out in a real browser (issue #1031): the quiet "a new version is ready"
// notice with its Update now button, and the plain "this screen could not open" notice with its Load the page again button,
// each a persistent Toast drawn by AutoUpdateLayer. `?case=notice` (the default), `?case=preload-error` or
// `?case=unsaved`, the same with something unsaved, so a tap warns first (issue #1695), or `?case=no-answer`, a save without an answer whose mark no storage took (issue #1734); `?font=` scales the
// root font size as a phone's large text setting does. `?case=undo` and `?case=undo-busy` are a success toast with Undo, idle and while its
// request runs (issue #1709).

const query = new URLSearchParams(window.location.search);
document.documentElement.style.fontSize = `${16 * Number(query.get('font') ?? '1')}px`;
const which = query.get('case') ?? 'notice';

const undo = which.startsWith('undo');
createRoot(document.getElementById('root') as HTMLElement).render(
  undo ? <Toast message="Test Item 01 switched off" tone="success" action={{ label: 'Undo', run: () => undefined, busy: which === 'undo-busy' }} /> : <AutoUpdateLayer />,
);

if (which === 'unsaved') setUnsavedWork('cart', true);
if (undo) {
  // Nothing of the update to show.
} else if (which !== 'notice' && which !== 'no-answer') reportPreloadError();
else {
  if (which === 'no-answer') {
    const full = Storage.prototype.setItem;
    Storage.prototype.setItem = () => undefined;
    tabWork.setItem(`${MARK}test-key`, '1');
    Storage.prototype.setItem = full;
  }
  // Somebody has touched the app: untouched, it would change by itself with no notice (issue #1519).
  updater.activity();
  updater.workerChanged();
}
