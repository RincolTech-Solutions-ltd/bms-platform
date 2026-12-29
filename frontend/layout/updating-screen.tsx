import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { UPDATING_WORDS, UpdatingScreen, type UpdatingState } from '../src/app/updating-screen';
import '../src/app/theme.css';
import '../src/app/ui/index.css';

// The page updating-screen.layout.test.ts lays out in a real browser (issue #1594): the update screen over the page's real caches, which
// this page fills as the worker does. `?state=getting|offline|failed|vain` (vain: a minute after Try again, with nothing more saved; `&draft` with a draft in progress), `?case=cover` for the plain cover of index.html; `?saved=` files of
// 20 (left out: nothing is known); `?font=` scales the root font size as a phone's large text setting does; `?theme=dark`.

const query = new URLSearchParams(window.location.search);
document.documentElement.style.fontSize = `${16 * Number(query.get('font') ?? '1')}px`;
document.documentElement.setAttribute('data-theme', query.get('theme') ?? 'light');

const BUILD = 'layout-1594';
const NEEDED = Array.from({ length: 20 }, (_, i) => `assets/f${i}.js`);

async function fill(): Promise<void> {
  await caches.delete(`bms-assets-${BUILD}`);
  if (!query.has('saved')) return;
  const saved = Number(query.get('saved'));
  const own = await caches.open(`bms-assets-${BUILD}`);
  await own.put('/offline-files.json', new Response(JSON.stringify({ build: BUILD, shell: NEEDED.slice(0, 2), required: NEEDED.slice(2), optional: [] })));
  for (const name of NEEDED.slice(0, saved)) await own.put(`/${name}`, new Response('x'));
  if (saved === NEEDED.length) await own.put('/index.html', new Response('x'));
}

// The new worker of the phone: it only says which build it is.
const worker = { postMessage: (_: unknown, [port]: MessagePort[]) => port?.postMessage(BUILD) };
Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { getRegistrations: async () => [{ installing: worker }] } });

/** Failed, Try again pressed, and nothing more saved for a minute (issue #1717), whose seconds pass a hundred times as fast here. */
function InVain() {
  const [state, setState] = useState<UpdatingState>('failed');
  useEffect(() => document.querySelector<HTMLButtonElement>('.update-cover button')!.click(), []);
  return <UpdatingScreen state={state} onTry={() => setState('getting')} />;
}
if (query.get('state') === 'vain') {
  sessionStorage.setItem('retail-draft-busy:layout', query.has('draft') ? '1' : '');
  const real = window.setInterval.bind(window);
  window.setInterval = ((run: () => void, ms: number) => real(run, ms / 100)) as typeof window.setInterval;
}

void fill().then(() =>
  createRoot(document.getElementById('root') as HTMLElement).render(
    query.get('case') === 'cover' ? (
      <div className="update-cover" role="status">
        <img src="/icon.svg" alt="" width={72} height={72} />
        <p>{UPDATING_WORDS}</p>
      </div>
    ) : query.get('state') === 'vain' ? (
      <InVain />
    ) : (
      <UpdatingScreen state={(query.get('state') ?? 'getting') as UpdatingState} />
    ),
  ),
);
