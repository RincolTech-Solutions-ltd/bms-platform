// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import type { AskAnswer } from '../../../api/help';
import { mockMe } from '../../../api/retail-mock';
import { router as appRouter } from '../../../app/router';
import { StaffContext } from '../context';
import { SCREENS } from '../retail/permissions';

// Ask BMS answers from the app itself (issue #1242, ADR-189): when no article answers, the screens to open, with the assistant's
// one line when there is one, and no Ask us; and the ? of a screen's header (FR-HLP-26), which opens Ask with that screen's name
// filled in and sends the screen with the question. The server is a mock. Every person is fabricated.

const ask = vi.hoisted(() => ({ status: vi.fn(), ask: vi.fn() }));

vi.mock('../../../api/help', async (original) => {
  const real = await original<typeof import('../../../api/help')>();
  return { ...real, askBms: ask };
});

const { HowDoIPage, aboutFromUrl } = await import('./page');
const { ScreenAsk, screenNameOf } = await import('./how-do-i');
const { ASK_STATUS_KEY, linkOf } = await import('./ask');

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  window.history.replaceState({}, '', '/');
});

const owner = mockMe('admin') as Me;
const seller = mockMe('sales') as Me;

function show(node: ReactNode, me: Me = owner, askOn = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(ASK_STATUS_KEY, { enabled: askOn, revision: 'r' });
  ask.status.mockResolvedValue({ enabled: askOn, revision: 'r' });
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff'] }) });
  return render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={client}>
        <StaffContext.Provider value={{ me, branch: me.branches?.[0]?.id ?? null }}>{node}</StaffContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>,
  );
}

const reply = (over: Partial<AskAnswer>): AskAnswer => ({ source: 'app_map', answer: null, cited: null, articles: [], screens: [], revision: 'r', ...over });

async function askQuestion(text: string) {
  await screen.findByRole('button', { name: 'Ask' });
  const box = screen.getByRole('searchbox');
  fireEvent.change(box, { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
}

describe('an answer from the app map (FR-HLP-24)', () => {
  it('shows the assistant line and the screen to open, and no Ask us', async () => {
    ask.ask.mockResolvedValue(
      reply({
        answer: 'Open Margins to see the profit of each item.',
        screens: [{ path: '/staff/retail/margins', label: 'Margins', hint: 'Profit by item, low margins, price changes' }],
      }),
    );
    show(<HowDoIPage />);
    await askQuestion('Where are my margins?');
    expect((await screen.findByTestId('ask-app-map-answer')).textContent).toBe('Open Margins to see the profit of each item.');
    const screens = screen.getByRole('list', { name: 'Screens that may answer it' });
    expect(within(screens).getByRole('link', { name: /Margins/ }).getAttribute('href')).toBe('/staff/retail/margins');
    expect(screen.queryByText(/could not find this in the help/)).toBeNull();
    expect(within(screen.getByRole('region', { name: 'Your question' }) as HTMLElement).queryByRole('link', { name: 'Ask us' })).toBeNull();
  });

  it('with no line lists the screens as links, keeping a screen\'s search and section', async () => {
    ask.ask.mockResolvedValue(
      reply({
        screens: [
          { path: '/staff/retail/catalogue/products?packs=yes', label: 'Cartons and boxes', hint: null },
          { path: '/staff/setup#your-data', label: 'Download all my data', hint: 'Every table of the business in one Excel file' },
        ],
      }),
    );
    show(<HowDoIPage />);
    await askQuestion('carton excel');
    const links = within(await screen.findByRole('list', { name: 'Screens that may answer it' })).getAllByRole('link');
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['/staff/retail/catalogue/products?packs=yes', '/staff/setup#your-data']);
    expect(screen.queryByTestId('ask-app-map-answer')).toBeNull();
    expect(linkOf('/staff/setup#your-data')).toEqual({ to: '/staff/setup', hash: 'your-data' });
    expect(linkOf('/staff/retail/stock')).toEqual({ to: '/staff/retail/stock' });
  });

  it('says it could not find it, with Ask us, only when nothing matches', async () => {
    ask.ask.mockResolvedValue(reply({ source: 'no_match' }));
    show(<HowDoIPage />);
    await askQuestion('zzqx wvvy');
    expect(await screen.findByText(/could not find this in the help/)).toBeTruthy();
    expect(screen.getAllByRole('link', { name: 'Ask us' })).toHaveLength(1);
  });
});

describe('the ? of a screen (FR-HLP-26)', () => {
  it('opens Ask about the screen, by its name, with its address, 48px and named for the screen', async () => {
    show(<ScreenAsk pathname="/staff/retail/stock" me={owner} />);
    const link = await screen.findByTestId('screen-ask');
    expect(link.getAttribute('aria-label')).toBe('Ask about My stock');
    expect(link.textContent).toBe('?');
    const href = new URL(link.getAttribute('href') ?? '', 'http://x');
    expect(href.pathname).toBe('/staff/help');
    expect(href.hash).toBe('#ask');
    expect(href.searchParams.get('about')).toBe('My stock');
    expect(href.searchParams.get('screen')).toBe('/staff/retail/stock');
    expect(link.className).toContain('btn-ghost');
  });

  it('is not drawn while Ask BMS is off, on the help page, or on a screen the person may not open', async () => {
    show(<ScreenAsk pathname="/staff/retail/stock" me={owner} />, owner, false);
    await waitFor(() => expect(screen.queryByTestId('screen-ask')).toBeNull());
    cleanup();
    show(<ScreenAsk pathname="/staff/help" me={owner} />);
    expect(screen.queryByTestId('screen-ask')).toBeNull();
    cleanup();
    show(<ScreenAsk pathname="/staff/retail/margins" me={seller} />, seller);
    expect(screen.queryByTestId('screen-ask')).toBeNull();
    expect(screenNameOf('/staff/retail/margins', seller, true)).toBeNull();
    expect(screenNameOf('/staff/retail/margins/', owner, true)).toBe('Margins');
  });

  it('never opens on "No article answers that yet.": the screen\'s own article or the common questions show (issue #1412)', () => {
    const empty: string[] = [];
    const common: string[] = [];
    for (const s of SCREENS) {
      window.history.replaceState({}, '', `/staff/help?about=${encodeURIComponent(s.label)}&screen=${encodeURIComponent(s.path)}#ask`);
      show(<HowDoIPage />);
      if (screen.queryByText('No article answers that yet.') || screen.queryByText(/^No results/)) empty.push(s.label);
      if (screen.queryByRole('list', { name: 'Common questions' })) common.push(s.label);
      cleanup();
    }
    expect(empty).toEqual([]);
    expect(common.length).toBeGreaterThan(0);
    // Words the person typed still say that nothing matches.
    show(<HowDoIPage />);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'zzqx wvvy' } });
    fireEvent.submit(screen.getByRole('search'));
    expect(screen.getByText('No article answers that yet.')).toBeTruthy();
  });

  it('fills in the question on the help page and sends the screen with it', async () => {
    window.history.replaceState({}, '', '/staff/help?about=My%20stock&screen=%2Fstaff%2Fretail%2Fstock#ask');
    ask.ask.mockResolvedValue(reply({ source: 'no_match' }));
    show(<HowDoIPage />);
    const box = screen.getByRole('searchbox') as HTMLInputElement;
    expect(box.value).toBe('How do I use My stock?');
    fireEvent.click(await screen.findByRole('button', { name: 'Ask' }));
    await waitFor(() => expect(ask.ask).toHaveBeenCalledWith('How do I use My stock?', '/staff/retail/stock'));
    expect(aboutFromUrl('?about=X&screen=https://evil.example')).toEqual({ question: 'How do I use X?', screen: null });
    expect(aboutFromUrl('')).toEqual({ question: '', screen: null });
  });
});
