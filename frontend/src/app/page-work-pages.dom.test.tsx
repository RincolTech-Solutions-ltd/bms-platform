// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pickItem } from '../test-utils/item-picker';

// A shop's day on the real pages, through the real routes and staff layout (issue #1519): a filter is no work, so whoever filters a
// list and leaves the app there still gets the new version by itself. The retail mock answers; every name and amount is invented.

configure({ asyncUtilTimeout: 10_000 });
vi.setConfig({ testTimeout: 60_000 });
vi.hoisted(() => vi.stubEnv('VITE_RETAIL_MOCK', '1'));

const { router: appRouter } = await import('./router');
const { createUpdater } = await import('./auto-update');
const { followPages, pageHasWork, pageSaved, watchPageWork } = await import('./page-work');
const { hasUnsavedWork } = await import('./unsaved-work');

let ends: (() => void)[] = [];
beforeEach(() => {
  window.scrollTo = vi.fn();
  localStorage.clear();
  localStorage.setItem('bms.entry-location', 'no');
  sessionStorage.clear();
  // Every day, so the mock's sales are there whatever day of the week the test runs on.
  window.history.replaceState(null, '', `/?days=${encodeURIComponent('~')}`);
});
afterEach(() => {
  cleanup();
  ends.forEach((end) => end());
  vi.unstubAllGlobals();
});

const wide = (px: number) =>
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: px <= Number(/max-width: (\d+)px/.exec(query)?.[1] ?? Infinity) && px >= Number(/min-width: (\d+)px/.exec(query)?.[1] ?? 0),
    media: query, addEventListener: () => undefined, removeEventListener: () => undefined,
  }));

function app(path: string, px: number) {
  wide(px);
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: [path] }) });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  ends = [watchPageWork(), followPages(router.history), client.getMutationCache().subscribe((e) => { if (e.type === 'updated' && e.action.type === 'success') pageSaved(); })];
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
  const reload = vi.fn();
  let now = 0;
  const updater = createUpdater({
    build: 'old', update: async () => undefined, reload, claim: () => true, claimState: () => 'free', online: () => true,
    typing: () => false, kept: pageHasWork, announce: (then) => then(), hide: () => undefined, now: () => now, notify: () => undefined, armIdleTimer: () => undefined,
  });
  document.addEventListener('click', updater.activity, true);
  ends.push(() => document.removeEventListener('click', updater.activity, true));
  return {
    router, reload,
    /** The app is left on this page, a version arrives, and an hour later the person is back. */
    awayAndBack: () => {
      updater.activity();
      updater.workerChanged();
      now += 3_600_000;
      updater.shownAgain(3_600_000);
    },
  };
}

/** A filter's field, in the Filter sheet, which this test's history shuts after each choice. */
async function filter(label: string) {
  if (!screen.queryByLabelText(label)) fireEvent.click(await screen.findByRole('button', { name: /^Filter/ }));
  return screen.findByLabelText(label);
}

/** Chooses the Credit chip above the days (issue #1509), and Group by amount among the filters. */
async function filterByPayment() {
  const chip = () => screen.findByRole('radio', { name: /^Credit/ });
  fireEvent.click(await chip());
  await waitFor(async () => expect((await chip()).getAttribute('aria-checked')).toBe('true'));
  await waitFor(async () => {
    const box = (await filter('Group by amount')) as HTMLInputElement;
    if (!box.checked) fireEvent.click(box);
    expect(((await filter('Group by amount')) as HTMLInputElement).checked).toBe(true);
  });
}

describe.each([['a phone', 390], ['a laptop', 1280]] as const)('All sales on %s', (_, px) => {
  it('filtered and left there: the new version comes at the return', async () => {
    const { awayAndBack, reload } = app('/staff/retail/sales', px);
    await filterByPayment();
    expect(pageHasWork()).toBe(false);
    awayAndBack();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('filtered, then Home, then back on All sales: the same', async () => {
    const { awayAndBack, reload, router } = app('/staff/retail/sales', px);
    await filterByPayment();
    await router.navigate({ to: '/staff/retail' });
    await screen.findByRole('heading', { level: 1, name: 'Retail' });
    await router.navigate({ to: '/staff/retail/sales' });
    await screen.findByRole('heading', { level: 1, name: 'All sales' });
    awayAndBack();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

// The Save of these forms stands in the bar at the bottom of the screen, drawn elsewhere on the page than its fields (issue #1506).
describe('a form whose Save is in the bar', () => {
  const held = () => hasUnsavedWork() || pageHasWork();

  it('a new supplier keeps the page until it is saved', async () => {
    const { awayAndBack, reload } = app('/staff/retail/catalogue/suppliers', 390);
    fireEvent.click(await screen.findByRole('button', { name: 'Add a supplier' }));
    fireEvent.change(await screen.findByLabelText(/^Name/), { target: { value: 'Test Supplier 07' } });
    expect(held()).toBe(true);
    awayAndBack();
    expect(reload).not.toHaveBeenCalled();
    const save = screen.getByRole('button', { name: 'Add supplier' });
    expect(save.closest('.action-bar')).not.toBeNull();
    fireEvent.click(save);
    await waitFor(() => expect(held()).toBe(false));
  });

  it('a banking keeps the page until it is saved', async () => {
    app('/staff/retail/banking/new', 390);
    fireEvent.change(await screen.findByLabelText(/^Amount/), { target: { value: '30000' } });
    // The save waits for the day's figures.
    await waitFor(() => expect(document.querySelector('form .loading')).toBeNull());
    expect(held()).toBe(true);
    const save = screen.getByRole('button', { name: 'Save banking UGX 30,000' });
    expect(save.closest('.action-bar')).not.toBeNull();
    fireEvent.click(save);
    expect(await screen.findByText('Banking recorded')).toBeTruthy();
    await waitFor(() => expect(held()).toBe(false));
  });
});

it('a whole day on a phone: sell, filter All sales, open Home, leave, come back, and it switches', async () => {
  const { awayAndBack, reload, router } = app('/staff/retail/sale', 390);
  await screen.findByRole('heading', { level: 1, name: 'Sell' });
  fireEvent.click(await screen.findByRole('button', { name: /by name, code or category/ }));
  await pickItem('LED bulb 9W screw');
  expect(hasUnsavedWork() || pageHasWork()).toBe(true);
  fireEvent.click(await screen.findByRole('button', { name: /^Record sale/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'New sale' }));
  await waitFor(() => expect(hasUnsavedWork() || pageHasWork()).toBe(false));
  await router.navigate({ to: '/staff/retail/sales' });
  await filterByPayment();
  await router.navigate({ to: '/staff/retail' });
  await screen.findByRole('heading', { level: 1, name: 'Retail' });
  awayAndBack();
  expect(reload).toHaveBeenCalledTimes(1);
});
