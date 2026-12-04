import { RouterContextProvider } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import { KeptFormOffer } from '../src/areas/staff/lending/kept-form';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page kept-form-offer.layout.test.ts lays out in a real browser (issue #1013): the offer that takes the place of the new
// member form (`?case=member`, with the line about photos) or of the new loan application (`?case=loan`) when an unfinished one
// was kept on the phone. `?font=` scales the root font size as a phone's large text setting does. The time is fixed.

const query = new URLSearchParams(window.location.search);
document.documentElement.style.fontSize = `${16 * Number(query.get('font') ?? '1')}px`;
const member = (query.get('case') ?? 'member') === 'member';
// Kept just now, so the offer reads as a time of day ("14:32") and not "yesterday at".
const at = Date.now();

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterContextProvider router={layoutRouter(member ? '/staff/lending/members/new' : '/staff/lending/applications/new')}>
    <div className="app-shell"><div className="app-content"><main>
      <KeptFormOffer what={member ? 'new member' : 'new loan application'} at={at}
        note={member ? 'The ID photos are not kept on the phone. Add them again after you continue.' : undefined} onContinue={() => undefined} onStartAgain={() => undefined} />
    </main></div></div>
  </RouterContextProvider>,
);
