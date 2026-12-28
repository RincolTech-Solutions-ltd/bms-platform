import { createRoot } from 'react-dom/client';
import { LinkBox, LinkSheet, type ShownLink } from '../src/areas/staff/users/link-box';
import '../src/app/theme.css';
import '../src/app/ui/index.css';

// The page invite-link-box.layout.test.ts lays out in a real browser (issue #1112): the one-time link shown after an
// invitation, with its warning, the link, Send on WhatsApp and Copy the link. `?kind=invited` (the default) is the box on the
// invite page, `again` and `reset` the sheet over the staff list (issue #1649);
// `?font=` scales the root font size as a phone's large text setting does. The person and the link are invented.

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
      <main className="rt">{link.kind === 'invited'
        ? <LinkBox link={link} business="Test Shop" onDone={() => undefined} doneLabel="I have sent it, invite another person" />
        : <LinkSheet link={link} business="Test Shop" onDone={() => undefined} />}</main>
    </div>
  </div></div></div>,
);
