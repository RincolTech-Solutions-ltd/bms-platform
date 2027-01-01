// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createBrowserHistory, createRouter } from '@tanstack/react-router';
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openFilters, shutFilters } from '../test-utils/sales-levels';
import { lastDays, type Sale, type SalesSummary, type SalesSummaryGroup, type SalesSummaryQuery } from '../api/retail';
import { otherDays, takeDays } from './ui/days-kit';
import { periodName } from './ui/ReportHead';

// Back goes back one step at a time (issue #1075, FR-UXN-17, ADR-159), through the real route tree, the staff layout and the
// browser's own history: the header's back arrow walks the sales drill-down up one level per press (item, category, day,
// month, year, shop) and then leaves for the screen it came from; a reload on a deep level opens that level; a link opened
// fresh, with no earlier step, goes up to the breadcrumb parent and not to Home; and an open sheet closes first. The retail
// mock serves the session; the sales answers are fixed here. Fabricated names and amounts.

configure({ asyncUtilTimeout: 10_000 });
vi.setConfig({ testTimeout: 60_000 });
vi.hoisted(() => vi.stubEnv('VITE_RETAIL_MOCK', '1'));

const as = <T,>(value: T): T => value;
const group = (key: string, label: string, over: Partial<SalesSummaryGroup> = {}) =>
  as<SalesSummaryGroup>({ key, label, sales_count: 1, total_minor: 3000, voided_count: 0, ...over });
const LEVELS: Record<string, SalesSummaryGroup[]> = {
  branch: [group('b1', 'Test Branch Gayaza'), group('b2', 'Test Branch Wampewo')],
  year: [group('2026', '2026', { period: '2026', from: '2026-01-01', to: '2026-12-31' })],
  month: [group('2026-10', '2026-10', { period: '2026-10', from: '2026-10-01', to: '2026-10-31' })],
  day: [group('2026-10-19', '2026-10-19', { period: '2026-10-19', from: '2026-10-19', to: '2026-10-19' })],
  category: [group('c1', 'Test Category Cables')],
  item: [group('p1', 'Test Product Cable 2m')],
  variant: [group('p1', 'Test Product Cable 2m')],
};
const USAGE: Record<string, object[]> = {
  branch: [{ key: 'b1', label: 'Test Branch Gayaza', records: 2, used: 1, damaged: 1 }],
  month: [{ key: '2026-10', label: '2026-10', period: '2026-10', from: '2026-10-01', to: '2026-10-31', records: 2, used: 1, damaged: 1 }],
};
const sale = as<Sale>({
  id: '5eed0000-0000-4000-8000-000000001075', sale_no: 'S-901075', sale_date: '2026-10-19', payment_method: 'cash', status: 'completed',
  buyer_name: 'Test Buyer One', total_minor: 3000, paid_minor: 3000, balance_minor: 0, historical: false,
  lines: [{ id: 'l1', line_no: 1, product_id: 'p1', description: 'Test Product Cable 2m', qty: '1', unit_price_minor: 3000, line_total_minor: 3000 }],
} as Sale);

vi.mock('../api/retail', async (original) => {
  const real = await original<typeof import('../api/retail')>();
  return {
    ...real,
    retail: new Proxy(real.retail, {
      get(target, name, receiver) {
        if (name === 'salesSummary') {
          return async (q: SalesSummaryQuery) => {
            const chain = q.chain ?? [q.level];
            const next = chain[chain.indexOf(q.level) + 1];
            return as<SalesSummary>({ group_by: q.level, levels: chain, ...(next ? { next_level: next } : {}), currency: 'UGX', has_more: false, items: LEVELS[q.level] ?? [] });
          };
        }
        if (name === 'usageSummary') {
          return async (q: { level: string; chain?: string[] }) => ({ group_by: q.level, levels: q.chain ?? [q.level], has_more: false, items: USAGE[q.level] ?? [] });
        }
        if (name === 'listSales') return async () => ({ items: [sale] });
        if (name === 'getSale') return async () => sale;
        return Reflect.get(target, name, receiver) as unknown;
      },
    }),
  };
});

const { router: appRouter } = await import('./router');
const { ALL_BRANCHES, saveBranch } = await import('../auth/branch');
const { saveLayout } = await import('../areas/staff/layout-choice');
const { Sheet } = await import('./ui/Sheet');
const { LEAVE_GIVE_UP_MS, LEAVE_POLL_MS, backClosesAt, leaveOverlayStep, takeOwnStepOff, useAddressRecord, useAddressText, writeParams } = await import('./back');
/** The retail mock's session user (`mockMe` in api/retail-mock.ts), named here: importing the mock would race its lazy load. */
const MOCK_USER = '00000000-0000-4000-8000-0000000000f1';

/** The app at `path` on the browser's own history, as a fresh open of that address (the router numbers it step 0). */
function app(path: string) {
  window.history.replaceState(null, '', path);
  const router = createRouter({ routeTree: appRouter.routeTree, history: createBrowserHistory() });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

const row = (name: RegExp) => screen.findByRole('button', { name });
const arrow = () => screen.findByTestId('back-arrow');
const trail = async () => within(await screen.findByRole('navigation', { name: 'Where you are' })).getAllByRole('listitem').map((li) => li.textContent);
const at = (router: ReturnType<typeof app>, path: string) => waitFor(() => expect(router.state.location.pathname).toBe(path));
/**
 * The order of the steps for the visit, in the address (issue #1868): All sales stands on its steps for everyone (issue #1873), which
 * never read an order the phone kept.
 */
const ORDER = 'branch.year.month.day.category.item';
const drillParam = () => JSON.parse(new URLSearchParams(window.location.search).get('drill') ?? '[]') as [string, string][];

beforeEach(() => {
  localStorage.clear();
  // All sales by its levels, as a person who chose them in Group by opens it (issue #1509).
  localStorage.setItem(`bms.report1410.sales.by.${MOCK_USER}`, 'levels');
  // Every shop at the top of the page, so the shop is the drill-down's first level.
  saveBranch(MOCK_USER, ALL_BRANCHES);
});
afterEach(async () => {
  cleanup();
  // An overlay closed by the cleanup takes its own step off a moment later; let it land before the next test opens the app.
  await new Promise((r) => setTimeout(r, 300));
  window.history.replaceState(null, '', '/');
});

describe('the header back arrow (issue #1075)', () => {
  it('walks the sales drill-down back one level per press, item to shop, then back to the screen it came from', async () => {
    const router = app('/staff/retail/catalogue');
    await arrow();
    await router.navigate({ to: '/staff/retail/sales', search: { order: ORDER } as never });
    await at(router, '/staff/retail/sales');
    fireEvent.click(await row(/^Test Branch Gayaza /));
    fireEvent.click(await row(/^2026 /));
    fireEvent.click(await row(/^October 2026 /));
    fireEvent.click(await row(/^Mon 19 Oct /));
    fireEvent.click(await row(/^Test Category Cables /));
    fireEvent.click(await row(/^Test Product Cable 2m /));
    await waitFor(() => expect(drillParam().map(([part]) => part)).toEqual(['branch:b1', 'year:2026', 'month:2026-10', 'day:2026-10-19', 'category:c1', 'item:p1']));

    const steps: [RegExp, number][] = [
      [/^Test Product Cable 2m /, 6], // the items of the category
      [/^Test Category Cables /, 5], // the categories of the day
      [/^Mon 19 Oct /, 4], // the days of the month
      [/^October 2026 /, 3], // the months of the year
      [/^2026 /, 2], // the years of the shop
    ];
    for (const [shown, crumbs] of steps) {
      fireEvent.click(await arrow());
      expect(await row(shown)).toBeTruthy();
      expect(await trail()).toHaveLength(crumbs);
    }
    // Then the shops, with nothing chosen and no breadcrumb.
    fireEvent.click(await arrow());
    expect(await row(/^Test Branch Wampewo /)).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('navigation', { name: 'Where you are' })).toBeNull());
    // And the screen it came from, never Home.
    fireEvent.click(await arrow());

    await at(router, '/staff/retail/catalogue');
  });

  it('opens on the deep level a reload lands on, and Back from there goes up one level in place with no earlier step', async () => {
    const drill = JSON.stringify([['branch:b1', 'Test Branch Gayaza'], ['year:2026', '2026'], ['month:2026-10', 'October 2026']]);
    const router = app(`/staff/retail/sales?order=${ORDER}&drill=${encodeURIComponent(drill)}`);
    expect(await row(/^Mon 19 Oct /)).toBeTruthy();
    expect(await trail()).toEqual(['All', 'Test Branch Gayaza', '2026', 'October 2026']);
    fireEvent.click(await arrow());
    expect(await row(/^October 2026 /)).toBeTruthy();
    expect(router.state.location.pathname).toBe('/staff/retail/sales');
    fireEvent.click(await arrow());
    fireEvent.click(await arrow());
    expect(await row(/^Test Branch Wampewo /)).toBeTruthy();
    // With no level left and no earlier step, the breadcrumb parent: Retail, the shop home.
    fireEvent.click(await arrow());
    await at(router, '/staff/retail');
  });

  it('goes to the breadcrumb parent when a link is opened fresh, never straight to Home', async () => {
    saveLayout(MOCK_USER, 'phone');
    const router = app('/staff/retail/catalogue/categories');
    fireEvent.click(await arrow());
    await at(router, '/staff/retail/catalogue');
    // Catalogue's own parent is the shop home, which is Home in the phone layout: no arrow there.
    fireEvent.click(await arrow());
    await at(router, '/staff/retail');
    await waitFor(() => expect(screen.queryByTestId('back-arrow')).toBeNull());
  });

  it('treats the shop home as an ordinary screen in the office layout, whose Home is /staff', async () => {
    saveLayout(MOCK_USER, 'office');
    const router = app('/staff/retail');
    fireEvent.click(await arrow());
    await at(router, '/staff');
    await waitFor(() => expect(screen.queryByTestId('back-arrow')).toBeNull());
  });

  it('has no arrow on Home, and names itself Back for a screen reader with a 48px target class', async () => {
    const router = app('/staff');
    await waitFor(() => expect(document.querySelector('.staff-bar')).not.toBeNull());
    expect(screen.queryByTestId('back-arrow')).toBeNull();
    await router.navigate({ to: '/staff/retail/sales' });
    const button = await arrow();
    expect(button.textContent).toBe('Back');
    expect(button.className).toContain('back-arrow');
    // The phone's own "Back to" crumb is not drawn beside it (review of 3b52dde).
    await waitFor(() => expect(document.querySelector('nav.breadcrumbs')?.classList.contains('breadcrumbs-beside-arrow')).toBe(true));
  });
});

describe('the drill-down level stays in the address (review of b292d9a)', () => {
  it('keeps the level open on Past usage and damage when the period changes while drilled', async () => {
    const router = app('/staff/retail/usage-history?from=2026-10-01&to=2026-10-31');
    fireEvent.click(await screen.findByRole('radio', { name: 'Grouped' }));
    const rows = () => [...document.querySelectorAll<HTMLButtonElement>('.rt-drill-list .list-row')].filter((b) => !/^All\b/.test(b.textContent ?? ''));
    await waitFor(() => expect(rows().length).toBeGreaterThan(0));
    fireEvent.click(rows()[0] as HTMLButtonElement);
    await waitFor(() => expect(drillParam()).toHaveLength(1));
    const level = drillParam();
    takeDays('This week');
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('from')).not.toBe('2026-10-01'));
    expect(router.state.location.pathname).toBe('/staff/retail/usage-history');
    expect(drillParam()).toEqual(level);
  });

  // Review of #1531: the days chosen in the sheet went into the sheet's own step, so one Back brought the old days into the address
  // while the button said the new ones, and a reload showed the old ones.
  const settled = () => act(async () => { await new Promise((r) => setTimeout(r, 600)); });
  const days = () => screen.getByRole('button', { name: /^Days: / }).textContent;
  const inAddress = (name: string) => new URLSearchParams(window.location.search).get(name);

  it.each(['by one tap', 'as two dates'])('keeps the days chosen %s in the address of a link, with one Back to the screen before', async (how) => {
    const router = app('/staff/retail/catalogue');
    await arrow();
    await router.navigate({ to: '/staff/retail/usage-history', search: { from: '2026-10-01', to: '2026-10-31', kind: 'used' } as never });
    await screen.findByRole('button', { name: /^Days: / });
    await settled();
    const steps = window.history.length;
    const from = how === 'by one tap' ? lastDays(7).from : '2026-10-05';
    if (how === 'by one tap') takeDays('Last 7 days');
    else {
      const sheet = otherDays();
      fireEvent.change(within(sheet).getByLabelText('From'), { target: { value: from } });
      fireEvent.click(within(sheet).getByRole('button', { name: 'Show these days' }));
    }
    await settled();
    expect(inAddress('from')).toBe(from);
    expect(inAddress('kind')).toBe('used');
    expect((window.history.state as { overlay?: number }).overlay ?? 0).toBe(0);
    expect(router.state.location.search).toMatchObject({ from, kind: 'used' });
    // The sheet's own step at most lies ahead of this one.
    expect(window.history.length - steps).toBeLessThanOrEqual(1);
    const said = days();
    if (how === 'by one tap') expect(said).toBe('Last 7 days');
    // A reload reads the address again.
    cleanup();
    await settled();
    const again = createRouter({ routeTree: appRouter.routeTree, history: createBrowserHistory() });
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RouterProvider router={again} /></QueryClientProvider>);
    // The address keeps the days, not the choice that was tapped: on a Sunday (and on the 7th of a month) another choice covers the
    // same seven days, and the button then says that one (#1608).
    const week = lastDays(7);
    const reread = how === 'by one tap' ? periodName(week.from, week.to, week.to) : said;
    await waitFor(() => expect(days()).toBe(reread));
    window.history.back();
    await at(again, '/staff/retail/catalogue');
  });

  it('leaves the address without days when the page was not opened from a link, with one Back to the screen before', async () => {
    const router = app('/staff/retail/catalogue');
    await arrow();
    await router.navigate({ to: '/staff/retail/usage-history' });
    await screen.findByRole('button', { name: 'Days: Last 30 days' });
    await settled();
    takeDays('Last 7 days');
    await settled();
    expect(days()).toBe('Last 7 days');
    expect(inAddress('from')).toBeNull();
    window.history.back();
    await at(router, '/staff/retail/catalogue');
  });
});

describe('views and records in the address (review of b292d9a)', () => {
  function Screen() {
    const [tab, setTab] = useAddressText<'one' | 'two'>('tab', 'one', (raw) => raw === 'one' || raw === 'two');
    const [record, openRecord, closeRecord] = useAddressRecord('record');
    return (
      <>
        <p>Tab {tab}</p>
        <button type="button" onClick={() => setTab('two')}>Second tab</button>
        {record ? <button type="button" onClick={closeRecord}>Close record {record}</button> : <button type="button" onClick={() => openRecord('r1')}>Open record</button>}
      </>
    );
  }

  it('makes a tab a history step that Back undoes, and keeps it on a reload', async () => {
    window.history.replaceState({ __TSR_index: 0 }, '', '/staff/retail/test');
    render(<Screen />);
    fireEvent.click(screen.getByRole('button', { name: 'Second tab' }));
    expect(screen.getByText('Tab two')).toBeTruthy();
    expect(new URLSearchParams(window.location.search).get('tab')).toBe('two');
    cleanup();
    render(<Screen />);
    expect(screen.getByText('Tab two')).toBeTruthy();
    window.history.back();
    await waitFor(() => expect(screen.getByText('Tab one')).toBeTruthy());
  });

  it('opens a record as a history step, and closing it goes back that step, leaving nothing ahead to come back to', async () => {
    window.history.replaceState({ __TSR_index: 0 }, '', '/staff/retail/test');
    render(<Screen />);
    fireEvent.click(screen.getByRole('button', { name: 'Open record' }));
    expect(new URLSearchParams(window.location.search).get('record')).toBe('r1');
    const backSpy = vi.spyOn(window.history, 'back');
    fireEvent.click(screen.getByRole('button', { name: 'Close record r1' }));
    expect(backSpy).toHaveBeenCalledTimes(1);
    backSpy.mockRestore();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Open record' })).toBeTruthy());
    expect(new URLSearchParams(window.location.search).get('record')).toBeNull();
  });

  it('closes a record opened by a link in place, with no step to go back to', async () => {
    window.history.replaceState({ __TSR_index: 0 }, '', '/staff/retail/test?record=r9');
    render(<Screen />);
    const backSpy = vi.spyOn(window.history, 'back');
    fireEvent.click(screen.getByRole('button', { name: 'Close record r9' }));
    expect(backSpy).not.toHaveBeenCalled();
    backSpy.mockRestore();
    expect(screen.getByRole('button', { name: 'Open record' })).toBeTruthy();
    expect(new URLSearchParams(window.location.search).get('record')).toBeNull();
  });
});

describe('a view parameter of a screen left behind (review of 01ace95)', () => {
  it('closes a sale on Credit sales after a visit to Controls, whose own opened sale is also `sale`', async () => {
    const router = app('/staff/retail/controls');
    await screen.findByRole('heading', { name: 'Controls' });
    await router.navigate({ to: '/staff/retail/credit-sales', search: { sale: sale.id } as never });
    await at(router, '/staff/retail/credit-sales');
    fireEvent.click(await screen.findByRole('button', { name: 'See all credit sales' }));
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('sale')).toBeNull());
    await waitFor(() => expect(screen.queryByRole('button', { name: 'See all credit sales' })).toBeNull());
  });

  it('has no button to the list on a credit sale tapped there, since Back finds the list as it was (issue #1509)', async () => {
    const router = app('/staff/retail/credit-sales?show=owing');
    fireEvent.click(await screen.findByRole('button', { name: /^Open the sale/ }));
    await screen.findByRole('heading', { level: 1, name: /^Sale S-901075/ });
    expect(screen.queryByRole('button', { name: 'See all credit sales' })).toBeNull();
    router.history.back();
    await screen.findByRole('heading', { level: 1, name: 'Credit sales' });
    expect(await screen.findByRole('button', { name: 'Show: Still owing' })).toBeTruthy();
  });
});

describe('an open sheet closes first on Back (issue #1075)', () => {
  function Screen() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>Open the test sheet</button>
        <Sheet open={open} onClose={() => setOpen(false)} title="Test sheet">
          <p>Test sheet body</p>
        </Sheet>
      </>
    );
  }

  it('takes one history step while open, closes on the phone Back, and leaves the address as it was', async () => {
    window.history.replaceState(null, '', '/staff/retail/sales?drill=x');
    render(<Screen />);
    const before = window.location.href;
    const pushSpy = vi.spyOn(window.history, 'pushState');
    fireEvent.click(screen.getByRole('button', { name: 'Open the test sheet' }));
    expect(await screen.findByText('Test sheet body')).toBeTruthy();
    expect(pushSpy).toHaveBeenCalledTimes(1);
    pushSpy.mockRestore();
    window.history.back();
    await waitFor(() => expect(screen.queryByText('Test sheet body')).toBeNull());
    expect(window.location.href).toBe(before);
  });

  it('closes only the overlay on top when two are stacked, one per Back (review of b292d9a)', async () => {
    function Stacked() {
      const [outer, setOuter] = useState(true);
      const [inner, setInner] = useState(false);
      return (
        <Sheet open={outer} onClose={() => setOuter(false)} title="Test outer sheet">
          <p>Test outer body</p>
          <button type="button" onClick={() => setInner(true)}>Open the inner one</button>
          <Sheet open={inner} onClose={() => setInner(false)} title="Test inner sheet">
            <p>Test inner body</p>
          </Sheet>
        </Sheet>
      );
    }
    render(<Stacked />);
    expect(await screen.findByText('Test outer body')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open the inner one' }));
    expect(await screen.findByText('Test inner body')).toBeTruthy();
    window.history.back();
    await waitFor(() => expect(screen.queryByText('Test inner body')).toBeNull());
    expect(screen.getByText('Test outer body')).toBeTruthy();
    window.history.back();
    await waitFor(() => expect(screen.queryByText('Test outer body')).toBeNull());
  });

  it('closes the camera scanner first on the phone Back, leaving the screen under it (review of b292d9a)', async () => {
    const { default: CameraScanner } = await import('../areas/staff/retail/camera-scan');
    const onClose = vi.fn();
    render(<CameraScanner onCode={() => undefined} onClose={onClose} />);
    expect(screen.getByRole('dialog', { name: 'Scan with the camera' })).toBeTruthy();
    window.history.back();
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('takes its own step off again when closed another way, so the next Back is a real one', async () => {
    render(<Screen />);
    fireEvent.click(screen.getByRole('button', { name: 'Open the test sheet' }));
    expect(await screen.findByText('Test sheet body')).toBeTruthy();
    const backSpy = vi.spyOn(window.history, 'back');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByText('Test sheet body')).toBeNull());
    await waitFor(() => expect(backSpy).toHaveBeenCalledTimes(1));
    backSpy.mockRestore();
  });
});

/** The welcome tour starts by itself once per page load (tour/host.tsx); these tests close it first, so its card and its own
 * history step are not what Back closes. */
async function closeAnyTour() {
  await new Promise((r) => setTimeout(r, 500));
  const close = screen.queryByRole('button', { name: 'Close the tour' });
  if (close) fireEvent.click(close);
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Close the tour' })).toBeNull());
  await new Promise((r) => setTimeout(r, 50));
}

describe('Back after a handoff from another screen (review of 3b52dde)', () => {
  const ITEM = '00000000-0000-4000-8000-0000000b0001';

  it('leaves Items in one Back after Fix opened an item price form with ?price=', async () => {
    const router = app('/staff/retail/catalogue');
    await arrow();
    await closeAnyTour();
    await router.navigate({ to: '/staff/retail/catalogue/products', search: { price: ITEM } as never });
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('item')).toBe(`price:${ITEM}`));
    expect(new URLSearchParams(window.location.search).get('price')).toBeNull();
    fireEvent.click(await arrow());
    await at(router, '/staff/retail/catalogue');
  });

  it('leaves Advances in one Back after Fix opened a form with ?show=', async () => {
    const router = app('/staff/retail/cash-summary');
    await arrow();
    await closeAnyTour();
    // An entry kept before issue #1142 asks Advances for its form; the form is now a page of its own, in place of that step.
    await router.navigate({ to: '/staff/retail/advances', search: { show: 'new' } as never });
    await at(router, '/staff/retail/advances/new');
    expect(new URLSearchParams(window.location.search).get('show')).toBeNull();
    fireEvent.click(await arrow());
    await at(router, '/staff/retail/cash-summary');
  });
});

describe('a screen keeps only its own views (review of 3b52dde)', () => {
  it('lets Stock "Every item" drop the one item after a visit to Items, which keeps an item of its own in the address', async () => {
    const router = app('/staff/retail/catalogue/products');
    await screen.findByRole('heading', { name: 'Items' });
    await closeAnyTour();
    await router.navigate({ to: '/staff/retail/stock', search: { item: '00000000-0000-4000-8000-0000000b0001' } as never });
    fireEvent.click(await screen.findByRole('button', { name: /every item/i }));
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('item')).toBeNull());
    expect(router.state.location.pathname).toBe('/staff/retail/stock');
  });
});

describe('the item picker over a sheet (review of 3b52dde)', () => {
  it('closes only the picker on one Back, and the sheet on the next', async () => {
    const { ItemCombobox } = await import('./ui/ItemCombobox');
    const { useLiveSearch } = await import('./ui/useLiveSearch');
    if (typeof window.ResizeObserver === 'undefined') {
      vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    }
    function SheetWithPicker() {
      const [open, setOpen] = useState(true);
      const search = useLiveSearch();
      return (
        <Sheet open={open} onClose={() => setOpen(false)} title="Test sheet with a picker">
          <p>Test sheet body</p>
          <ItemCombobox id="t-sheet-item" label="Find an item" search={search} results={['Test Bulb 9W']} optionKey={(i) => i} renderOption={(i) => i}
            onPick={() => undefined} fullScreen local modal />
        </Sheet>
      );
    }
    render(<SheetWithPicker />);
    expect(await screen.findByText('Test sheet body')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Find an item/ }));
    expect(await screen.findByRole('listbox')).toBeTruthy();
    window.history.back();
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByText('Test sheet body')).toBeTruthy();
    window.history.back();
    await waitFor(() => expect(screen.queryByText('Test sheet body')).toBeNull());
    vi.unstubAllGlobals();
  });
});

describe('a literal Back to All sales whose step still names its views (issue #1079)', () => {
  it('finds the shop, Group by amount and the way of paying the address of that step names', async () => {
    // Shop out of the Group by order, so the shop is the rail's choice (`shop=`), not a level.
    const router = app('/staff/retail/catalogue');
    await arrow();
    await router.navigate({ to: '/staff/retail/sales', search: { order: 'year.month.day' } as never });
    await at(router, '/staff/retail/sales');
    const rail = async () => within(await screen.findByRole('group', { name: 'Shops' }));
    fireEvent.click(await (await rail()).findByRole('button', { name: /^Test Branch Gayaza/ }));
    await openFilters();
    fireEvent.click(screen.getByLabelText('Group by amount'));
    await shutFilters();
    await openFilters();
    fireEvent.change(screen.getByLabelText('Paid by'), { target: { value: 'cash' } });
    await shutFilters();
    const views = () => { const p = new URLSearchParams(window.location.search); return [p.get('shop') !== null, p.get('amounts'), p.get('paid')]; };
    await waitFor(() => expect(views()).toEqual([true, 'yes', 'cash']));
    fireEvent.click(await row(/^2026 /));
    fireEvent.click(await row(/^October 2026 /));
    fireEvent.click(await row(/^Mon 19 Oct /));
    fireEvent.click(await screen.findByRole('button', { name: /^Open the sale of .* to Test Buyer One$/ }));
    await at(router, `/staff/retail/sales/${sale.id}`);

    // The phone's own Back (not See all sales, not the arrow): the step it lands on still has shop=, amounts= and paid=.
    window.history.back();
    await at(router, '/staff/retail/sales');
    expect(views()).toEqual([true, 'yes', 'cash']);
    await waitFor(async () => expect((await (await rail()).findByRole('button', { name: /^Test Branch Gayaza/ })).getAttribute('aria-pressed')).toBe('true'));
    // Read from the line over the list: the Filter sheet is a step of its own, and opening it would drop the step forward.
    expect(await screen.findByText(/^Showing: .*Paid by Cash.*Grouped by amount/)).toBeTruthy();
    expect(await trail()).toEqual(['All', '2026', 'October 2026', 'Mon 19 Oct']);

    // Review of 18b8eea: the sale page's handback held the same views, and the list took it on that first Back. Forward to
    // the sale and Back again (no handback now, the sale was not opened anew): only the address can bring them back.
    window.history.forward();
    await at(router, `/staff/retail/sales/${sale.id}`);
    window.history.back();
    await at(router, '/staff/retail/sales');
    await waitFor(async () => expect((await (await rail()).findByRole('button', { name: /^Test Branch Gayaza/ })).getAttribute('aria-pressed')).toBe('true'));
    await openFilters();
    expect((screen.getByLabelText('Group by amount') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('Paid by') as HTMLSelectElement).value).toBe('cash');
    await shutFilters();
  });
});

describe('leaving an overlay step before a navigation (issue #1079)', () => {
  /** An overlay's own step current, with the browser's Back held back so the test decides when the popstate comes. */
  function overlayStep() {
    window.history.replaceState({ overlay: 1 }, '', '/staff/retail/sales');
    vi.useFakeTimers();
    return vi.spyOn(window.history, 'back').mockImplementation(() => undefined);
  }
  const stepGone = (event: boolean) => {
    window.history.replaceState({ overlay: 0 }, '', '/staff/retail/sales');
    if (event) window.dispatchEvent(new PopStateEvent('popstate'));
  };
  afterEach(() => {
    // Every count's expiry runs before the real timers are back, so none is left over for the next test.
    if (vi.isFakeTimers()) vi.advanceTimersByTime(LEAVE_GIVE_UP_MS * 2);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('waits for a slow phone\'s late popstate, well past half a second, and navigates once when it comes', () => {
    const back = overlayStep();
    const then = vi.fn();
    leaveOverlayStep(then);
    expect(back).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1500);
    expect(then).not.toHaveBeenCalled();
    stepGone(true);
    expect(then).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(LEAVE_GIVE_UP_MS * 2);
    expect(then).toHaveBeenCalledTimes(1);
  });

  it('navigates at the next look when another step replaced the overlay\'s, and reads the person\'s next Back as theirs', () => {
    overlayStep();
    const then = vi.fn();
    leaveOverlayStep(then);
    // Another navigation replaced the overlay's step before our Back landed: no popstate of ours will come.
    stepGone(false);
    vi.advanceTimersByTime(LEAVE_POLL_MS);
    expect(then).toHaveBeenCalledTimes(1);
    // The person's own Back a moment later closes an overlay opened there; it is not taken for ours.
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(backClosesAt(5)).toBe(true);
  });

  it('keeps its Back counted for the whole wait, though a sheet takes its own step off meanwhile', () => {
    overlayStep();
    leaveOverlayStep(() => undefined);
    takeOwnStepOff(() => true);
    vi.advanceTimersByTime(1000);
    // Both late popstates, a second after: each is ours, never the person's Back.
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(backClosesAt(5)).toBe(false);
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(backClosesAt(5)).toBe(false);
  });

  it('never waits for ever: with the step still there it navigates after the longest wait', () => {
    overlayStep();
    const then = vi.fn();
    leaveOverlayStep(then);
    vi.advanceTimersByTime(LEAVE_GIVE_UP_MS);
    expect(then).not.toHaveBeenCalled();
    vi.advanceTimersByTime(LEAVE_POLL_MS);
    expect(then).toHaveBeenCalledTimes(1);
  });

  it('navigates at once when no overlay step is current', () => {
    window.history.replaceState(null, '', '/staff/retail/sales');
    const back = vi.spyOn(window.history, 'back');
    const then = vi.fn();
    leaveOverlayStep(then);
    expect(then).toHaveBeenCalledTimes(1);
    expect(back).not.toHaveBeenCalled();
  });
});

// JUSTIFICATION-A3: the review of #1162 (nice-to-have 3, asked for by the lead) needs these tests of the kept change; tests, not a wrapper.
// Review of #1162 (FR-UXN-17): a change written while a sheet's own step is current (a new Group by order resets the drill-down)
// is carried into the very step under the sheet when Back lands there, and never into another step of the same screen: not
// after a new step was pushed, and not after a Back that lands on a step outside the sheet's lineage.
describe('a change made under an open sheet (review of #1162)', () => {
  const page = '/staff/retail/restocks';
  const deep = `${page}?drill=${encodeURIComponent(JSON.stringify([['year:2026', '2026'], ['supplier:s1', 'Test Supplier 01']]))}`;
  const year = `${page}?drill=${encodeURIComponent(JSON.stringify([['year:2026', '2026']]))}`;
  const drill = () => new URLSearchParams(window.location.search).get('drill');
  /** The sheet's own step over the step `k1`, then the top written in place, as a new order does. */
  const changedUnderSheet = () => {
    window.history.replaceState({ __TSR_key: 'k1', __TSR_index: 3, overlay: 1 }, '', deep);
    writeParams({ drill: '[]' }, false);
    expect(drill()).toBe('[]');
  };
  /** The history lands on a step, as a Back would. */
  const land = (state: Record<string, unknown>, url: string) => {
    window.history.replaceState(state, '', url);
    window.dispatchEvent(new PopStateEvent('popstate'));
  };

  it('writes the change into the step under the sheet when Back lands on it', () => {
    changedUnderSheet();
    land({ __TSR_key: 'k1', __TSR_index: 3 }, deep);
    expect(drill()).toBe('[]');
  });

  it('drops the change when Back lands on another step of the same screen, and never writes it later', () => {
    changedUnderSheet();
    // The sheet closed by a navigation, with no popstate of its own; Back then lands on the step before.
    land({ __TSR_key: 'k0', __TSR_index: 2 }, year);
    expect(JSON.parse(drill() ?? '[]')).toEqual([['year:2026', '2026']]);
    land({ __TSR_key: 'k1', __TSR_index: 3 }, deep);
    expect(JSON.parse(drill() ?? '[]')).toHaveLength(2);
  });

  it('keeps the change for the step under the sheet when a view opened there takes the sheet\'s place, however many Backs later', () => {
    changedUnderSheet();
    writeParams({ drill: JSON.stringify([['supplier:s1', 'Test Supplier 01']]) }, true);
    const level = window.history.state as Record<string, unknown>;
    const opened = window.location.href;
    writeParams({ drill: JSON.stringify([['supplier:s1', 'Test Supplier 01'], ['year:2026', '2026']]) }, true);
    land(level, opened);
    expect(JSON.parse(drill() ?? '[]')).toHaveLength(1);
    land({ __TSR_key: 'k1', __TSR_index: 3 }, deep);
    expect(drill()).toBe('[]');
    // Written once: a level opened from there and left again is not undone.
    land({ __TSR_key: 'k1', __TSR_index: 3 }, year);
    expect(JSON.parse(drill() ?? '[]')).toHaveLength(1);
  });

  it('drops the change once a new step is pushed', () => {
    changedUnderSheet();
    // The sheet's step gone with no popstate, then a level opened: a step of its own.
    window.history.replaceState({ __TSR_key: 'k1', __TSR_index: 3 }, '', deep);
    writeParams({ drill: JSON.stringify([['supplier:s1', 'Test Supplier 01']]) }, true);
    land({ __TSR_key: 'k1', __TSR_index: 3 }, deep);
    expect(JSON.parse(drill() ?? '[]')).toHaveLength(2);
  });
});
