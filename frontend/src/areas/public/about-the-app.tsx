import { useQuery } from '@tanstack/react-query';
import { createLazyRoute } from '@tanstack/react-router';
import { useEffect } from 'react';
import { classifyHost, loadHostConfig } from '../../app/hosts';
import { HelpVideo } from '../staff/help/video';

// The public page that explains the app (issue #1107, FR-TEN-14, ADR-164), for a business to share with people it tells about the
// app. Its words are the owner's approved wording (D5 on the issue), word for word. It needs no sign-in and reads nothing of any
// business: the root layout gives it the Rincol Tech brand without reading the host's branding, and the page itself makes no API
// data call; it reads only /app-config.json (a static file) to know whether search engines may index it and where Try it yourself
// goes. Like every route, the document's tab icon, manifest and home-screen icon stay the host's (index.html loads the public
// /api/v1/branding/app/* files), so on a business's host they are that business's. The words are part of the app, so they show
// with no network once the app has been opened; the videos are the help's own block (ADR-162), poster only before a tap, and
// offline the block shows its "needs the internet" line and the transcript.

export const ABOUT_PATH = '/about';

/** Where "Talk to us on WhatsApp" goes: the owner's line (D5). */
export const WHATSAPP_LINK = 'https://wa.me/256775102684';

/** The help videos the page shows under See it working, in this order. */
export const ABOUT_VIDEOS = ['record-a-sale', 'buy-stock', 'sell-packs-at-their-own-price'] as const;

/** The approved heading (D5), word for word, as the page title. */
export const ABOUT_TITLE = 'Run your shop from your phone';
/** The approved lead line (D5), word for word: the description invents nothing. */
export const ABOUT_DESCRIPTION = 'See what you sold, what is left in stock, and where your money is. Every day, in plain words.';

/**
 * Where Try it yourself goes, from BMS_DEMO_SHOP_URL in /app-config.json (ADR-164 decision 3, `docs/runbooks/public-page.md`):
 * the URL when it is an absolute https URL, otherwise null and the section stays hidden. Staging sets the demo shop's sign-in
 * page; production leaves it empty, with no rebuild between them (ADR-006, ADR-018).
 */
export function demoShopLink(raw: string | undefined): string | null {
  const value = (raw ?? '').trim();
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname !== '' && url.username === '' && url.password === '' ? value : null;
  } catch {
    return null;
  }
}

const FEATURES: { name: string; text: string }[] = [
  { name: 'Sell', text: 'record each sale in seconds: cash, mobile money or credit. Print or send a receipt on WhatsApp.' },
  { name: 'Stock', text: 'know what is in the shop and the store, what is running low, and what you bought from each supplier.' },
  { name: 'Cartons and packs', text: 'buy by the carton and sell by the piece, or sell the whole carton at its own price.' },
  { name: 'Wholesale prices', text: 'keep a separate price list for your bulk customers.' },
  { name: 'Money', text: "see today's cash, mobile money and bank, your expenses, and who owes you." },
  { name: 'Your staff', text: 'invite your shop attendants with their own login. You decide what each one can see and do.' },
  { name: 'Works with poor network', text: 'keep selling when the internet goes. It catches up when it comes back.' },
];

/** Sets a <meta name> in the head for as long as the page is open, and puts back what was there before. */
function useMeta(name: string, content: string | null) {
  useEffect(() => {
    if (content === null) return;
    let tag = document.head.querySelector<HTMLMetaElement>(`meta[name="${name}"]`);
    const before = tag?.getAttribute('content') ?? null;
    if (!tag) {
      tag = document.createElement('meta');
      tag.setAttribute('name', name);
      document.head.appendChild(tag);
    }
    tag.setAttribute('content', content);
    const placed = tag;
    return () => {
      if (before === null) placed.remove();
      else placed.setAttribute('content', before);
    };
  }, [name, content]);
}

/**
 * Search engines may index the page on the platform host only. A business's own host (and a host not yet known) says noindex, so
 * the same page is never listed once per business (ADR-164 decision 4). Returns the demo shop link of the host configuration.
 */
function useHostConfig(): string | null {
  const hosts = useQuery({ queryKey: ['app-config'], queryFn: loadHostConfig, staleTime: Infinity });
  const platform = hosts.data !== undefined && classifyHost(window.location.hostname, hosts.data).kind === 'platform';
  useEffect(() => {
    const before = document.title;
    document.title = ABOUT_TITLE;
    return () => {
      document.title = before;
    };
  }, []);
  useMeta('description', ABOUT_DESCRIPTION);
  useMeta('robots', platform ? 'index, follow' : 'noindex');
  return demoShopLink(hosts.data?.demoShopUrl);
}

export function AboutTheApp() {
  const demo = useHostConfig();
  return (
    <main className="public-page">
      <section className="card public-section" aria-labelledby="public-title">
        <h1 id="public-title">Run your shop from your phone</h1>
        <p className="lead">{ABOUT_DESCRIPTION}</p>
      </section>

      <section className="card public-section" aria-labelledby="public-can-do">
        <h2 id="public-can-do">What you can do</h2>
        <ul className="public-features">
          {FEATURES.map((f) => (
            <li key={f.name}>
              <strong>{f.name}:</strong> {f.text}
            </li>
          ))}
        </ul>
      </section>

      <section className="card public-section" aria-labelledby="public-videos">
        <h2 id="public-videos">See it working</h2>
        <div className="public-videos">
          {ABOUT_VIDEOS.map((id) => (
            <HelpVideo key={id} articleId={id} />
          ))}
        </div>
      </section>

      {demo && (
        <section className="card public-section" aria-labelledby="public-demo" data-testid="public-demo">
          <h2 id="public-demo">Try it yourself</h2>
          <p>Open the demo shop and try everything. It's a made-up business, so nothing you do is real, and it starts fresh every night.</p>
          <a className="btn btn-lg btn-block" href={demo} target="_blank" rel="noopener noreferrer">
            Open the demo shop
          </a>
        </section>
      )}

      <section className="card public-section" aria-labelledby="public-own">
        <h2 id="public-own">Want it for your business?</h2>
        <p>We set it up with you: your shops, your items and your staff. Then we help you through the first weeks.</p>
        <a className="btn btn-primary btn-lg btn-block" href={WHATSAPP_LINK} target="_blank" rel="noopener noreferrer">
          Talk to us on WhatsApp
        </a>
      </section>
    </main>
  );
}

export const Route = createLazyRoute(ABOUT_PATH)({ component: () => <AboutTheApp /> });
