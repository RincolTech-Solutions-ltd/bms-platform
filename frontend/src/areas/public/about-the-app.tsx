import { useQuery } from '@tanstack/react-query';
import { createLazyRoute } from '@tanstack/react-router';
import { useEffect } from 'react';
import { type HostConfig, classifyHost, loadHostConfig } from '../../app/hosts';
import { HelpVideo } from '../staff/help/video';

// The public page that explains the app (issue #1107, FR-TEN-14, ADR-164), for a business to share with people it tells about the
// app. Its words are the owner's approved wording (D5 on the issue), word for word. It needs no sign-in and reads no business data:
// the root layout gives it the Rincol Tech brand without reading the host's branding, and the page itself makes no API data call. It
// reads only /app-config.json (a static file) to know whether search engines may index it and whether Try it yourself shows. The tab
// icon and the manifest of index.html stay the host's. The words are part of the app, so they show with no network once the app has
// been opened; the videos are the help's own block (ADR-162), poster and tap to play, only the poster loaded before the tap, and
// offline the block shows its "needs the internet" line and the transcript.

export const ABOUT_PATH = '/about';

/** Where "Talk to us on WhatsApp" goes: the owner's line (D5). */
export const WHATSAPP_LINK = 'https://wa.me/256775102684';

// The demo shop of issue #1106, live since 14 Dec 2026 as the slug demoshop ('demo' is an older test business, issue #1124). Its
// sign-in page, not the root, shows the demo login and its one-tap button.
export const DEMO_SHOP_LINK = 'https://demoshop-bms-staging.rincoltech.com/sign-in';

/** The help videos the page shows under See it working, in this order. */
export const ABOUT_VIDEOS = ['record-a-sale', 'buy-stock', 'sell-packs-at-their-own-price'] as const;

/** The approved heading (D5), word for word, as the tab and search title. */
export const ABOUT_TITLE = 'Run your shop from your phone';
/** The approved lead line (D5), word for word: the description invents nothing. */
export const ABOUT_DESCRIPTION = 'See what you sold, what is left in stock, and where your money is. Every day, in plain words.';

/**
 * Whether search engines may index the page on `hostname`: on the platform host only. A business's own host, and a host not
 * yet known, says noindex, so the same page is never listed once per business (ADR-164 decision 4).
 */
export function robotsFor(hostname: string, config: HostConfig | undefined): 'index, follow' | 'noindex' {
  return config !== undefined && classifyHost(hostname, config).kind === 'platform' ? 'index, follow' : 'noindex';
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

/** The title, the description and the robots line; returns the host configuration once read. */
function useSearchMeta(): HostConfig | undefined {
  const hosts = useQuery({ queryKey: ['app-config'], queryFn: loadHostConfig, staleTime: Infinity });
  useEffect(() => {
    const before = document.title;
    document.title = ABOUT_TITLE;
    return () => {
      document.title = before;
    };
  }, []);
  useMeta('description', ABOUT_DESCRIPTION);
  useMeta('robots', robotsFor(window.location.hostname, hosts.data));
  return hosts.data;
}

/**
 * The page. Try it yourself shows only where the host's /app-config.json says demoLink (BMS_DEMO_LINK=on in the web container's
 * environment: on in staging's compose, off in production's), so one image serves both and nothing is rebuilt to turn it off
 * (ADR-164 decision 3, `docs/runbooks/public-page.md`). Until the configuration is read, and when it cannot be read, it is hidden.
 */
export function AboutTheApp({ demo }: { demo?: boolean }) {
  const hosts = useSearchMeta();
  const showDemo = demo ?? hosts?.demoLink === true;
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

      {showDemo && (
        <section className="card public-section" aria-labelledby="public-demo" data-testid="public-demo">
          <h2 id="public-demo">Try it yourself</h2>
          <p>Open the demo shop and try everything. It's a made-up business, so nothing you do is real, and it starts fresh every night.</p>
          <a className="btn btn-lg btn-block" href={DEMO_SHOP_LINK} target="_blank" rel="noopener noreferrer">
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
