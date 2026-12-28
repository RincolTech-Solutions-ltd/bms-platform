// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import { retailAnalytics } from '../../../api/retail-analytics';
import { mockMe } from '../../../api/retail-mock';
import { router as appRouter } from '../../../app/router';
import { NewBadge, restartBlinkClock } from '../../../app/ui/NewBadge';
import { TourProvider } from '../../../tour/host';
import { StaffContext } from '../context';

// The help page's entry (issue #603): How do I...?, whether or not the business has Ask BMS on (issue #1412), just after Home on the More page and in
// feature search, with a New pill on the entry and a dot on the More tab. Both blink until the person opens
// /staff/help once, then stay gone on this device; under reduced motion they stand still, and blocked storage breaks nothing.
// Round 2, since issue #1505: the one help button of a laptop's top bar opens a sheet with every way to help, whose first row opens
// /staff/help with the cursor in the question box, and each article carries the Ask BMS box at its top.
// The server is a mock and every person is fabricated.

const ask = vi.hoisted(() => ({ status: vi.fn(), ask: vi.fn() }));

vi.mock('../../../api/help', async (original) => {
  const real = await original<typeof import('../../../api/help')>();
  return { ...real, askBms: ask };
});

const { ArticleView, HowDoIPage } = await import('./page');
const { MorePage } = await import('../tab-pages');
const { TabBar } = await import('../tabs');
const { StaffBar, StaffSideNav } = await import('../route');
const { articlesFor } = await import('../../../help/corpus');

const TOURS_OFF = { 'tours-off': { status: 'dismissed', version: 1 } };
const admin = { ...mockMe('admin'), tours: TOURS_OFF } as unknown as Me;

/** A window `px` wide, which asks for reduced motion when `still`. */
function screenIs(px: number, still = false) {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: query.includes('reduced-motion') ? still : px <= Number(/max-width: (\d+)px/.exec(query)?.[1] ?? Infinity),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    })),
  );
}

function show(children: ReactNode, path = '/staff/more', me: Me = admin) {
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: [path] }) });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  return { router, ...render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={client}>
        <StaffContext.Provider value={{ me, branch: me.branches?.[0]?.id ?? null, signOut: () => undefined }}>
          <TourProvider me={me} saveProgress={false}>
            {children}
          </TourProvider>
        </StaffContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>,
  ) };
}

const bar = (me: Me = admin) => <StaffBar me={me} branch={null} onBranch={() => undefined} onSignOut={() => undefined} />;
const askOrHowDoI = /^How do I\.\.\.\?(, New)?$/;

const moreList = () => document.querySelector('[data-tour="more-list"] .row-list') as HTMLElement;
const rowNames = () => within(moreList()).getAllByRole('link').map((a) => a.querySelector('.list-row-title')?.firstChild?.textContent);
const pill = () => document.querySelector('.new-badge');
const dot = () => screen.queryByTestId('new-dot');

beforeEach(() => {
  screenIs(390);
  localStorage.clear();
  ask.status.mockClear();
  restartBlinkClock();
  ask.status.mockResolvedValue({ enabled: false, revision: 'r' });
  vi.spyOn(retailAnalytics, 'home').mockResolvedValue({ low_stock: 0 } as never);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('the help entry (issue #603)', () => {
  it('is How do I...? just after Home on More while Ask BMS is off, with a blinking New pill, and a New dot on the More tab', async () => {
    show(
      <>
        <MorePage />
        <TabBar me={admin} />
      </>,
    );
    await waitFor(() => expect(ask.status).toHaveBeenCalled());
    expect(rowNames().slice(0, 2)).toEqual(['Home', 'How do I...?']);
    expect(screen.getByRole('link', { name: 'How do I...?, New' }).getAttribute('href')).toBe('/staff/help');
    expect(pill()?.className).toBe('new-badge new-blink');
    expect(dot()?.className).toBe('new-dot new-blink');
    expect(screen.getByRole('link', { name: 'More, New' })).toBeTruthy();
  });

  it('keeps its one name where the business has Ask BMS on, on More, and is no row of a laptop\'s side menu', async () => {
    ask.status.mockResolvedValue({ enabled: true, revision: 'r' });
    screenIs(1280);
    show(
      <>
        <MorePage />
        <StaffSideNav me={admin} />
      </>,
    );
    await waitFor(() => expect(rowNames().slice(0, 2)).toEqual(['Home', 'How do I...?']));
    const menu = screen.getByRole('navigation', { name: 'Staff areas' });
    // The one help button of a laptop is in the top bar (issue #1505).
    expect(within(menu).queryByRole('link', { name: askOrHowDoI })).toBeNull();
  });

  it.each([
    [false, 'help', 'How do I...?'],
    [false, 'ask', 'How do I...?'],
    [true, 'help', 'How do I...?'],
    [true, 'ask', 'How do I...?'],
  ])('is found in feature search (Ask BMS on: %s) by typing %s', async (on, word, label) => {
    ask.status.mockResolvedValue({ enabled: on, revision: 'r' });
    show(<MorePage />);
    await waitFor(() => expect(rowNames()[1]).toBe(label));
    fireEvent.click(screen.getByRole('button', { name: 'Search for what you want to do' }));
    const box = (await screen.findByRole('combobox', { name: 'What do you want to do?' })) as HTMLInputElement;
    fireEvent.change(box, { target: { value: word } });
    await waitFor(() => expect(screen.getAllByRole('option').map((o) => o.querySelector('.cb-text')?.firstChild?.textContent)).toContain(label));
  });

  it('goes for good once the person opens /staff/help, on More, the top bar and the More tab at once', async () => {
    screenIs(1280);
    const more = show(
      <>
        <MorePage />
        {bar()}
        <TabBar me={admin} />
      </>,
    );
    await waitFor(() => expect(document.querySelectorAll('.new-badge')).toHaveLength(1));
    expect(screen.getByRole('button', { name: 'How do I...?, New' })).toBeTruthy();
    expect(screen.getAllByTestId('new-dot').length).toBeGreaterThan(1);
    show(<HowDoIPage />);
    await waitFor(() => expect(document.querySelectorAll('.new-badge')).toHaveLength(0));
    expect(dot()).toBeNull();
    expect(screen.getByRole('link', { name: 'More' })).toBeTruthy();
    expect(localStorage.getItem('bms.new.ask-bms.seen')).toBe('1');
    more.unmount();
    cleanup();
    show(<MorePage />);
    await waitFor(() => expect(rowNames()[1]).toBe('How do I...?'));
    expect(pill()).toBeNull();
  });

  it('stands still under reduced motion: the pill and the dot show without the blink', async () => {
    screenIs(390, true);
    show(
      <>
        <MorePage />
        <TabBar me={admin} />
      </>,
    );
    await waitFor(() => expect(pill()).not.toBeNull());
    expect(pill()?.className).toBe('new-badge');
    expect(dot()?.className).toBe('new-dot');
    expect(document.querySelector('.new-blink')).toBeNull();
  });

  it('keeps showing and never breaks when storage refuses to be read or written', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('storage blocked');
    });
    show(
      <>
        <MorePage />
        <TabBar me={admin} />
      </>,
    );
    await waitFor(() => expect(pill()).not.toBeNull());
    show(<HowDoIPage />);
    expect(await screen.findByRole('heading', { name: 'How do I...?' })).toBeTruthy();
    expect(pill()).not.toBeNull();
    expect(dot()).not.toBeNull();
  });
});

/** Opens the sheet of the help button; jsdom has no showModal of its own. */
async function openHelp() {
  HTMLDialogElement.prototype.showModal = function open() { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function close() { this.removeAttribute('open'); };
  fireEvent.click(await screen.findByRole('button', { name: askOrHowDoI }));
  return screen.getByRole('dialog', { name: 'How do I...?' });
}

describe('the one help button of a laptop (issues #603, #1505)', () => {
  // On a phone the bar is one row on every page (issue #1412) and Ask is in the account menu (list-bar.dom.test.tsx).
  beforeEach(() => screenIs(1280));

  it.each([
    ['Approvals', '/staff/approvals'],
    ['Prices and stock', '/staff/retail/prices-and-stock'],
    ['one pledge', '/staff/lending/collateral/c1'],
  ])('shows on %s next to Search, with the New dot, and its first row opens /staff/help at the question box', async (_screen, path) => {
    ask.status.mockResolvedValue({ enabled: true, revision: 'r' });
    show(bar(), path);
    const button = await screen.findByRole('button', { name: 'How do I...?, New' });
    expect(button.textContent).toBe('How do I...?');
    expect(button.previousElementSibling?.textContent).toBe('Search');
    expect(within(button).getByTestId('new-dot').className).toBe('new-dot new-blink');
    const first = within(await openHelp()).getAllByRole('link')[0];
    expect(first?.getAttribute('href')).toBe('/staff/help#ask');
    expect(first?.textContent).toBe('Ask a question or find an answer');
  });

  it('holds every way to help in one sheet, two taps away: ask, this page, this screen, the tours, feedback and what is new', async () => {
    ask.status.mockResolvedValue({ enabled: true, revision: 'r' });
    show(bar(), '/staff/retail/stock');
    await waitFor(() => expect(document.querySelector('[data-testid="screen-ask"]')).not.toBeNull());
    const sheet = within(await openHelp());
    expect(sheet.getAllByRole('link').map((a) => a.textContent)).toEqual(['Ask a question or find an answer', 'How this page works', 'Ask about My stock', 'Send feedback', 'What is new']);
    expect(sheet.getAllByRole('button').map((b) => b.textContent)).toEqual(['Show me this page', 'Take the tour', 'Close']);
    expect(sheet.getByRole('link', { name: 'Send feedback' }).getAttribute('href')).toBe('/staff/feedback');
    expect(sheet.getByRole('link', { name: 'What is new' }).getAttribute('href')).toBe('/staff/whats-new');
  });

  it('says How do I...? while Ask BMS is off too, and offers no question then', async () => {
    show(bar(), '/staff/approvals');
    const sheet = within(await openHelp());
    expect(sheet.getAllByRole('link')[0]?.textContent).toBe('Find an answer');
    expect(sheet.queryByRole('link', { name: /Ask/ })).toBeNull();
  });

  it('goes to the question box again when the help page is open already (issue #1505)', async () => {
    show(<>{bar()}<HowDoIPage /></>, '/staff/help#ask');
    const box = screen.getByRole('searchbox');
    await waitFor(() => expect(document.activeElement).toBe(box));
    const sheet = within(await openHelp());
    const first = sheet.getAllByRole('link')[0]!;
    first.focus();
    expect(document.activeElement).not.toBe(box);
    fireEvent.click(first);
    await waitFor(() => expect(document.activeElement).toBe(box));
  });

  it('is lit on /staff/help itself, and is not drawn while two-step set-up keeps the header minimal', async () => {
    show(bar(), '/staff/help');
    expect((await screen.findByRole('button', { name: askOrHowDoI })).getAttribute('aria-current')).toBe('page');
    cleanup();
    // The layout hands StaffBar the profile; a person whose two-step set-up blocks the page gets the minimal header.
    show(bar({ ...admin, mfa_required: true, mfa_enabled: false } as Me), '/staff/retail/sale');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Search' })).toBeTruthy());
    expect(screen.queryByRole('button', { name: askOrHowDoI })).toBeNull();
  });

  it('opens /staff/help#ask, where the cursor lands in the question box', async () => {
    ask.status.mockResolvedValue({ enabled: true, revision: 'r' });
    const { router } = show(bar(), '/staff/approvals');
    fireEvent.click(within(await openHelp()).getAllByRole('link')[0]!);
    await waitFor(() => expect(router.history.location.pathname).toBe('/staff/help'));
    expect(router.history.location.hash).toBe('#ask');
    cleanup();
    show(<HowDoIPage />, '/staff/help#ask');
    const box = screen.getByRole('searchbox');
    await waitFor(() => expect(document.activeElement).toBe(box));
  });

  it('puts the cursor in the same box when Ask BMS is off', async () => {
    show(<HowDoIPage />, '/staff/help#ask');
    await waitFor(() => expect(document.activeElement?.id).toBe('help-q'));
    expect(screen.queryByRole('button', { name: 'Ask' })).toBeNull();
  });

  it('puts the cursor in the same box when the phone is offline and Ask BMS cannot be asked', async () => {
    onlineManager.setOnline(false);
    try {
      show(<HowDoIPage />, '/staff/help#ask');
      await waitFor(() => expect(document.activeElement?.id).toBe('help-q'));
      expect(ask.status).not.toHaveBeenCalled();
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it('loses its dot and the New in its name once the person has opened /staff/help', async () => {
    show(bar(), '/staff/retail/prices-and-stock');
    const button = await screen.findByRole('button', { name: 'How do I...?, New' });
    expect(within(button).queryByTestId('new-dot')).not.toBeNull();
    show(<HowDoIPage />, '/staff/help');
    await waitFor(() => expect(within(button).queryByTestId('new-dot')).toBeNull());
    expect(button.getAttribute('aria-label')).toBe('How do I...?');
  });

  it('loses its dot when the person reads an article, which is part of /staff/help', async () => {
    const [article] = articlesFor(admin);
    show(bar(), '/staff/retail/prices-and-stock');
    const button = await screen.findByRole('button', { name: 'How do I...?, New' });
    show(<ArticleView articleId={article!.id} />, `/staff/help/${article!.id}`);
    await waitFor(() => expect(within(button).queryByTestId('new-dot')).toBeNull());
  });

  it('shows the Ask BMS box at the top of an article while Ask BMS is on, and not while it is off', async () => {
    const [article] = articlesFor(admin);
    ask.status.mockResolvedValue({ enabled: true, revision: 'r' });
    show(<ArticleView articleId={article!.id} />, `/staff/help/${article!.id}`);
    const box = await screen.findByRole('form', { name: 'Ask BMS' });
    expect(box.compareDocumentPosition(screen.getByRole('heading', { level: 1 })) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    cleanup();
    ask.status.mockClear();
    ask.status.mockResolvedValue({ enabled: false, revision: 'r' });
    show(<ArticleView articleId={article!.id} />, `/staff/help/${article!.id}`);
    await waitFor(() => expect(ask.status).toHaveBeenCalled());
    await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByRole('form', { name: 'Ask BMS' })).toBeNull();
  });
});

describe('the blink and the Ask focus at their edges (issue #603, round 4)', () => {
  it('blinks at most five seconds per page load: a badge drawn again after that stands still', async () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(1000);
    const first = show(<NewBadge feature="ask-bms" />);
    expect(pill()?.className).toBe('new-badge new-blink');
    first.unmount();
    now.mockReturnValue(4000);
    const again = show(<NewBadge feature="ask-bms" />);
    expect(pill()?.className).toBe('new-badge new-blink');
    again.unmount();
    now.mockReturnValue(6001);
    show(<NewBadge feature="ask-bms" />);
    expect(pill()?.className).toBe('new-badge');
  });

  it('stops a badge already drawn when the page load\'s five seconds are up', async () => {
    vi.useFakeTimers();
    try {
      vi.spyOn(performance, 'now').mockReturnValue(1000);
      show(<NewBadge feature="ask-bms" />);
      expect(pill()?.className).toBe('new-badge new-blink');
      await vi.advanceTimersByTimeAsync(5000);
      expect(pill()?.className).toBe('new-badge');
    } finally {
      vi.useRealTimers();
    }
  });

  it('puts the cursor in the same box when the Ask BMS status cannot be read', async () => {
    ask.status.mockRejectedValue(new Error('server down'));
    show(<HowDoIPage />, '/staff/help#ask');
    await waitFor(() => expect(document.activeElement?.id).toBe('help-q'));
    expect(ask.status).toHaveBeenCalled();
  });

  it('puts the cursor in the same box offline, even with Ask BMS remembered as on', async () => {
    ask.status.mockResolvedValue({ enabled: true, revision: 'r' });
    show(<HowDoIPage />, '/staff/help');
    await screen.findByRole('button', { name: 'Ask' });
    cleanup();
    onlineManager.setOnline(false);
    try {
      const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff/help#ask'] }) });
      const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
      client.setQueryData(['help', 'ask', 'status'], { enabled: true, revision: 'r' });
      render(
        <RouterContextProvider router={router}>
          <QueryClientProvider client={client}>
            <StaffContext.Provider value={{ me: admin, branch: null }}>
              <HowDoIPage />
            </StaffContext.Provider>
          </QueryClientProvider>
        </RouterContextProvider>,
      );
      await waitFor(() => expect(document.activeElement?.id).toBe('help-q'));
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it('keeps the badge for an article that is not found or is for another role', async () => {
    show(<ArticleView articleId="no-such-article" />, '/staff/help/no-such-article');
    await screen.findByText('This article could not be found.');
    expect(localStorage.getItem('bms.new.ask-bms.seen')).toBeNull();
    cleanup();
    // A cashier opening an article only an owner may read (issue #605).
    const cashier = { ...mockMe('cashier'), tours: TOURS_OFF } as unknown as Me;
    const forbidden = articlesFor(admin).find((a) => !articlesFor(cashier).some((b) => b.id === a.id));
    expect(forbidden).toBeDefined();
    show(<ArticleView articleId={forbidden?.id ?? ''} />, `/staff/help/${forbidden?.id ?? ''}`, cashier);
    await screen.findByText(/This article is for another role/);
    expect(screen.queryByText(forbidden?.title ?? '')).toBeNull();
    expect(localStorage.getItem('bms.new.ask-bms.seen')).toBeNull();
  });
});
