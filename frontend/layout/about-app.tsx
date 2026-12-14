import { createRoot } from 'react-dom/client';
import { AboutApp, VersionNote } from '../src/app/about';
import { Shell } from '../src/app/shell';
import '../src/app/theme.css';
import '../src/app/ui/index.css';

// The page about-app.layout.test.ts lays out in a real browser (issue #1097, ADR-161): the About row with its sha tag, the version
// note of the sign-in page and the shell's footer with its copyright line, as a phone shows them at the end of More. `?font=`
// scales the root font size as a phone's large text setting does. The build number and sha tag are invented.

const query = new URLSearchParams(window.location.search);
document.documentElement.style.fontSize = `${16 * Number(query.get('font') ?? '1')}px`;

createRoot(document.getElementById('root') as HTMLElement).render(
  <Shell>
    <main className="tab-page">
      <h1>More</h1>
      <VersionNote />
      <AboutApp />
    </main>
  </Shell>,
);
