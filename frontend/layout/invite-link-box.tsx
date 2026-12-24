import { createRoot } from 'react-dom/client';
import { LinkBox, type ShownLink } from '../src/areas/staff/users/link-box';
import '../src/app/theme.css';
import '../src/app/ui/index.css';

// The page invite-link-box.layout.test.ts lays out in a real browser (issue #1112): the one-time link box shown after an
// invitation, with its warning, the link, Copy the link and Send on WhatsApp. `?kind=invited` (the default), `again` or
// `reset`; `?font=` scales the root font size as a phone's large text setting does. The person and the link are invented.

const query = new URLSearchParams(window.location.search);
document.documentElement.style.fontSize = `${16 * Number(query.get('font') ?? '1')}px`;
const link: ShownLink = {
  name: 'Test Person',
  phone: null,
  url: 'https://example.test/invite/0000000000000000000000000000000000000000',
  expiresAt: '2026-12-21T09:00:00Z',
  kind: (query.get('kind') ?? 'invited') as ShownLink['kind'],
};

createRoot(document.getElementById('root') as HTMLElement).render(
  <div className="app-shell"><div className="app-content"><div className="nav-layout">
    <div className="nav-layout-main">
      <main className="rt"><LinkBox link={link} business="Test Shop" onDone={() => undefined} /></main>
    </div>
  </div></div></div>,
);
