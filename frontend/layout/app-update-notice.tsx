import { createRoot } from 'react-dom/client';
import { AutoUpdateLayer, reportPreloadError, updater } from '../src/app/auto-update';
import { setUnsavedWork } from '../src/app/unsaved-work';
import '../src/app/theme.css';
import '../src/app/ui/index.css';

// The page app-update-notice.layout.test.ts lays out in a real browser (issue #1031): the quiet "a new version is ready"
// notice with its Update now button, and the plain "this screen could not open" notice with its Load the page again button,
// each a persistent Toast drawn by AutoUpdateLayer. `?case=notice` (the default), `?case=preload-error` or
// `?case=unsaved`, the same with something unsaved, so a tap warns first (issue #1695); `?font=` scales the
// root font size as a phone's large text setting does.

const query = new URLSearchParams(window.location.search);
document.documentElement.style.fontSize = `${16 * Number(query.get('font') ?? '1')}px`;
const which = query.get('case') ?? 'notice';

createRoot(document.getElementById('root') as HTMLElement).render(<AutoUpdateLayer />);

if (which === 'unsaved') setUnsavedWork('cart', true);
if (which !== 'notice') reportPreloadError();
else {
  // Somebody has touched the app: untouched, it would change by itself with no notice (issue #1519).
  updater.activity();
  updater.workerChanged();
}
