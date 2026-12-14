// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, RouterProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// FR-TEN-14 (issue #1107, ADR-164): the public page that explains the app. It opens with no sign-in and asks nothing of any
// business's API for data, sign-in links to it as "What is this app?", Talk to us goes to WhatsApp, Try it yourself shows only
// when /app-config.json names an https demo shop URL (BMS_DEMO_SHOP_URL), the videos are the help's own block with only the
// poster before a tap, and only the platform host may be indexed. The requests below are recorded by a stand-in fetch put in
// place before anything is imported.

const net = vi.hoisted(() => {
  const state = {
    seen: [] as string[],
    config: { tenantHostPattern: '{slug}.localhost', platformHost: 'localhost' } as Record<string, string>,
  };
  globalThis.fetch = ((input: Request | string | URL) => {
    const url = input instanceof Request ? input.url : String(input);
    state.seen.push(url);
    if (url.endsWith('/app-config.json')) return Promise.resolve(new Response(JSON.stringify(state.config), { status: 200 }));
    return Promise.resolve(new Response('{}', { status: 401 }));
  }) as typeof fetch;
  return state;
});

import { router as appRouter } from '../../app/router';
import { SignIn } from '../auth/sign-in';
import { ABOUT_DESCRIPTION, ABOUT_TITLE, ABOUT_VIDEOS, AboutTheApp, WHATSAPP_LINK, demoShopLink } from './about-the-app';

const DEMO_SHOP_URL = 'https://demoshop-bms-staging.rincoltech.com/sign-in';
const HOME = 'http://localhost:3000/';

/** Puts the page on another host name, so the host configuration can read it as a business's or the platform's. */
function openOn(url: string) {
  (globalThis as unknown as { jsdom: { reconfigure(o: { url: string }): void } }).jsdom.reconfigure({ url });
}

afterEach(() => {
  cleanup();
  openOn(HOME);
  window.localStorage.clear();
  net.seen = [];
  net.config = { tenantHostPattern: '{slug}.localhost', platformHost: 'localhost' };
  document.head.querySelectorAll('meta[name="robots"], meta[name="description"]').forEach((m) => m.remove());
});

function client() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function openApp(path: string) {
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: [path] }) });
  render(
    <QueryClientProvider client={client()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

function page() {
  return render(
    <QueryClientProvider client={client()}>
      <AboutTheApp />
    </QueryClientProvider>,
  );
}

/** Waits until /app-config.json has been read and answered, so what follows sees the host configuration, not the default. */
async function configRead() {
  await waitFor(() => expect(net.seen.some((url) => url.endsWith('/app-config.json'))).toBe(true));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** The owner's approved wording (D5 on issue #1107), word for word, in page order, one entry per heading, line, item or button. */
const APPROVED = {
  top: ['Run your shop from your phone', 'See what you sold, what is left in stock, and where your money is. Every day, in plain words.'],
  features: [
    'What you can do',
    'Sell: record each sale in seconds: cash, mobile money or credit. Print or send a receipt on WhatsApp.',
    'Stock: know what is in the shop and the store, what is running low, and what you bought from each supplier.',
    'Cartons and packs: buy by the carton and sell by the piece, or sell the whole carton at its own price.',
    'Wholesale prices: keep a separate price list for your bulk customers.',
    "Money: see today's cash, mobile money and bank, your expenses, and who owes you.",
    'Your staff: invite your shop attendants with their own login. You decide what each one can see and do.',
    'Works with poor network: keep selling when the internet goes. It catches up when it comes back.',
  ],
  videos: ['See it working'],
  demo: [
    'Try it yourself',
    "Open the demo shop and try everything. It's a made-up business, so nothing you do is real, and it starts fresh every night.",
    'Open the demo shop',
  ],
  own: [
    'Want it for your business?',
    'We set it up with you: your shops, your items and your staff. Then we help you through the first weeks.',
    'Talk to us on WhatsApp',
  ],
};

/** Every heading, line, item and button of the page in order, leaving out the help's own video block (ADR-162 owns its words). */
function pageWords(container: HTMLElement): string[] {
  return [...container.querySelectorAll('main h1, main h2, main p, main li, main a')]
    .filter((el) => !el.closest('figure'))
    .map((el) => (el.textContent ?? '').replace(/\s+/g, ' ').trim());
}

describe('the public page that explains the app (FR-TEN-14)', () => {
  it('opens at /about with no sign-in, in the shared shell with the footer, and asks no API of any business', async () => {
    const router = openApp('/about');
    expect(await screen.findByRole('heading', { level: 1, name: 'Run your shop from your phone' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/about');
    expect(screen.queryByLabelText('Email or phone')).toBeNull();
    for (const name of ['What you can do', 'See it working', 'Want it for your business?']) {
      expect(screen.getByRole('heading', { level: 2, name })).toBeTruthy();
    }
    expect(screen.getByText(/Rincol Tech Solutions Ltd\. All rights reserved\./)).toBeTruthy();
    expect(net.seen.filter((url) => new URL(url, 'http://localhost').pathname.startsWith('/api/'))).toEqual([]);
  });

  it('is linked from the sign-in page with the plain link What is this app?', () => {
    const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/sign-in'] }) });
    render(
      <RouterContextProvider router={router}>
        <SignIn />
      </RouterContextProvider>,
    );
    const link = screen.getByRole('link', { name: 'What is this app?' });
    expect(link.getAttribute('href')).toBe('/about');
    expect(link.className).toBe('');
  });

  it('sends Talk to us on WhatsApp to the owner line', () => {
    page();
    const link = screen.getByRole('link', { name: 'Talk to us on WhatsApp' });
    expect(link.getAttribute('href')).toBe('https://wa.me/256775102684');
    expect(WHATSAPP_LINK).toBe('https://wa.me/256775102684');
    expect(link.getAttribute('rel')).toContain('noopener');
  });

  it('hides Try it yourself when BMS_DEMO_SHOP_URL is empty or not an https URL', async () => {
    for (const demoShopUrl of [undefined, '', '   ', 'on', 'http://demoshop-bms-staging.rincoltech.com/sign-in', 'javascript:alert(1)', '/sign-in']) {
      net.config = { tenantHostPattern: '{slug}.localhost', platformHost: 'localhost', ...(demoShopUrl === undefined ? {} : { demoShopUrl }) };
      page();
      await configRead();
      expect(screen.queryByRole('heading', { name: 'Try it yourself' })).toBeNull();
      expect(screen.queryByRole('link', { name: 'Open the demo shop' })).toBeNull();
      cleanup();
      net.seen = [];
    }
    expect(demoShopLink(undefined)).toBeNull();
    expect(demoShopLink('')).toBeNull();
    expect(demoShopLink('ftp://demoshop-bms-staging.rincoltech.com/')).toBeNull();
    expect(demoShopLink('https://user:secret@demoshop-bms-staging.rincoltech.com/')).toBeNull();
  });

  it('shows Try it yourself with a valid https BMS_DEMO_SHOP_URL, and the button opens exactly that URL', async () => {
    net.config = { tenantHostPattern: '{slug}.localhost', platformHost: 'localhost', demoShopUrl: DEMO_SHOP_URL };
    page();
    const demo = await screen.findByTestId('public-demo');
    const link = within(demo).getByRole('link', { name: 'Open the demo shop' });
    expect(link.getAttribute('href')).toBe(DEMO_SHOP_URL);
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(demoShopLink(` ${DEMO_SHOP_URL} `)).toBe(DEMO_SHOP_URL);
  });

  it('shows the three help videos as posters, tap to play, with nothing loaded before the tap', () => {
    const { container } = page();
    const videos = [...container.querySelectorAll('video')];
    expect(videos).toHaveLength(ABOUT_VIDEOS.length);
    expect(ABOUT_VIDEOS).toEqual(['record-a-sale', 'buy-stock', 'sell-packs-at-their-own-price']);
    for (const video of videos) {
      expect(video.getAttribute('preload')).toBe('none');
      expect(video.hasAttribute('autoplay')).toBe(false);
      expect(video.getAttribute('poster')).toMatch(/^\/help-videos\/.+\.jpg\?v=/);
    }
  });

  it('carries the full approved wording, word for word and in order, with no en or em dash', async () => {
    const off = page();
    await configRead();
    expect(pageWords(off.container)).toEqual([...APPROVED.top, ...APPROVED.features, ...APPROVED.videos, ...APPROVED.own]);
    cleanup();
    net.config = { tenantHostPattern: '{slug}.localhost', platformHost: 'localhost', demoShopUrl: DEMO_SHOP_URL };
    const on = page();
    await screen.findByTestId('public-demo');
    const words = pageWords(on.container);
    expect(words).toEqual([...APPROVED.top, ...APPROVED.features, ...APPROVED.videos, ...APPROVED.demo, ...APPROVED.own]);
    expect(on.container.textContent).not.toMatch(/[\u2013\u2014]/);
  });

  it('takes the approved heading as its title and the approved lead line as its description', () => {
    page();
    expect(ABOUT_TITLE).toBe('Run your shop from your phone');
    expect(document.title).toBe(ABOUT_TITLE);
    expect(document.head.querySelector('meta[name="description"]')?.getAttribute('content')).toBe(ABOUT_DESCRIPTION);
    expect(ABOUT_DESCRIPTION).toBe(APPROVED.top[1]);
  });

  it('says noindex on a business host once the host configuration has been read', async () => {
    openOn('http://acme.localhost:3000/about');
    net.config = { tenantHostPattern: '{slug}.localhost', platformHost: 'localhost' };
    page();
    await configRead();
    expect(document.head.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe('noindex');
  });

  it('lets the platform host be indexed', async () => {
    openOn('http://bms.localhost:3000/about');
    net.config = { tenantHostPattern: '{slug}-shop.localhost', platformHost: 'bms.localhost' };
    page();
    await vi.waitFor(() => expect(document.head.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe('index, follow'));
  });
});
