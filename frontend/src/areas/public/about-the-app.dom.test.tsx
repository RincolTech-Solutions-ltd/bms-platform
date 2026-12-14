// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, RouterProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// FR-TEN-14 (issue #1107, ADR-164): the public page that explains the app. It opens with no sign-in and asks nothing of any
// business's API, sign-in links to it as "What is this app?", Talk to us goes to WhatsApp, Try it yourself is hidden unless the
// host's /app-config.json says demoLink on, the videos are the help's own block and only their poster loads before a tap, and only
// the platform host may be indexed. The requests below are recorded by a stand-in fetch put in place before anything is imported.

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
import { ABOUT_DESCRIPTION, ABOUT_TITLE, ABOUT_VIDEOS, AboutTheApp, DEMO_SHOP_LINK, WHATSAPP_LINK, robotsFor } from './about-the-app';

afterEach(() => {
  cleanup();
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

function page(demo?: boolean) {
  return render(
    <QueryClientProvider client={client()}>
      <AboutTheApp {...(demo === undefined ? {} : { demo })} />
    </QueryClientProvider>,
  );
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

  it('hides Try it yourself by default, and shows it with the demo shop sign-in link only when the host config says demoLink on', async () => {
    page();
    // The config has been read (the robots line says so) and has no demoLink: the section stays hidden.
    await vi.waitFor(() => expect(net.seen.some((u) => u.endsWith('/app-config.json'))).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole('heading', { name: 'Try it yourself' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Open the demo shop' })).toBeNull();
    cleanup();
    net.config = { ...net.config, demoLink: 'off' };
    page();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByTestId('public-demo')).toBeNull();
    cleanup();
    net.config = { ...net.config, demoLink: 'on' };
    page();
    const demo = await screen.findByTestId('public-demo');
    expect(within(demo).getByRole('link', { name: 'Open the demo shop' }).getAttribute('href')).toBe(DEMO_SHOP_LINK);
    expect(DEMO_SHOP_LINK).toBe('https://demoshop-bms-staging.rincoltech.com/sign-in');
  });

  it('shows the three help videos as posters, tap to play, with only the poster loaded before the tap', () => {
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

  it('carries the approved words, every line of them word for word, with no en or em dash', () => {
    const { container } = page(true);
    const text = (container.textContent ?? '').replace(/\s+/g, ' ');
    const approved = [
      'Run your shop from your phone',
      'See what you sold, what is left in stock, and where your money is. Every day, in plain words.',
      'What you can do',
      'Sell: record each sale in seconds: cash, mobile money or credit. Print or send a receipt on WhatsApp.',
      'Stock: know what is in the shop and the store, what is running low, and what you bought from each supplier.',
      'Cartons and packs: buy by the carton and sell by the piece, or sell the whole carton at its own price.',
      'Wholesale prices: keep a separate price list for your bulk customers.',
      "Money: see today's cash, mobile money and bank, your expenses, and who owes you.",
      'Your staff: invite your shop attendants with their own login. You decide what each one can see and do.',
      'Works with poor network: keep selling when the internet goes. It catches up when it comes back.',
      'See it working',
      'Try it yourself',
      "Open the demo shop and try everything. It's a made-up business, so nothing you do is real, and it starts fresh every night.",
      'Open the demo shop',
      'Want it for your business?',
      'We set it up with you: your shops, your items and your staff. Then we help you through the first weeks.',
      'Talk to us on WhatsApp',
    ];
    for (const line of approved) expect(text, line).toContain(line);
    expect(container.querySelectorAll('.public-features li')).toHaveLength(7);
    expect(text).not.toMatch(/[\u2013\u2014]/);
  });

  it('says noindex on a business host and an unknown host, and index only on the platform host', () => {
    const config = { tenantHostPattern: '{slug}-bms.example.test', platformHost: 'bms.example.test' };
    expect(robotsFor('shop01-bms.example.test', config)).toBe('noindex');
    expect(robotsFor('elsewhere.example.test', config)).toBe('noindex');
    expect(robotsFor('bms.example.test', config)).toBe('index, follow');
    expect(robotsFor('bms.example.test', undefined)).toBe('noindex');
  });

  it('sets the approved heading as the title and the lead as the description, and noindex once the config is read on a host that is not the platform', async () => {
    // jsdom's host is localhost: with this config it is not the platform host. demoLink on lets the test see the config has arrived.
    net.config = { tenantHostPattern: '{slug}.localhost', platformHost: 'bms.example.test', demoLink: 'on' };
    page();
    expect(document.title).toBe('Run your shop from your phone');
    expect(document.title).toBe(ABOUT_TITLE);
    expect(document.head.querySelector('meta[name="description"]')?.getAttribute('content')).toBe(ABOUT_DESCRIPTION);
    await screen.findByTestId('public-demo');
    expect(document.head.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe('noindex');
    cleanup();
    net.config = { tenantHostPattern: '{slug}.example.test', platformHost: 'localhost' };
    page();
    await vi.waitFor(() => expect(document.head.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe('index, follow'));
  });
});
