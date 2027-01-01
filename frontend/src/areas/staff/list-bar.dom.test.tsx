// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../api/client';
import { mockMe } from '../../api/retail-mock';
import { router as appRouter } from '../../app/router';
import { ListHeader } from '../../app/ui/ListHeader';
import { PageTitle } from '../../app/ui/PageFrame';
import { OfflineProvider, type Offline } from '../../offline/offline-context';
import { TourProvider, query } from '../../tour/host';
import { StaffContext } from './context';
import { ASK_STATUS_KEY } from './help/ask';
import { StaffBar } from './route';

// Issue #1395 (ADR-216): on a phone a page has one row on top, the menu, the shop and the account; first My stock, every staff page
// since issue #1412. What the bar and the line under it held is in the account menu there; a sync problem still shows in the bar. A
// laptop keeps its bar.

const me = { ...mockMe('admin'), tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
const branch = me.branches?.[0]?.id ?? '';
let phone = true;

beforeEach(() => {
  phone = true;
  vi.stubGlobal('matchMedia', (media: string) => ({ matches: phone && media === '(max-width: 719px)', media, addEventListener: () => undefined, removeEventListener: () => undefined }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete document.documentElement.dataset.listHeader;
});

const syncing = (online: boolean, items: unknown[] = []) => {
  const snapshot = { items, syncing: false, needsSignIn: false };
  return {
    manager: true, othersWaiting: 0,
    connectivity: { online: () => online, subscribe: () => () => undefined },
    engine: { subscribe: () => () => undefined, snapshot: () => snapshot, load: async () => undefined },
  } as unknown as Offline;
};

function show(path: string, { offline = syncing(true), onBranch = vi.fn(), who = me, header = false, at = branch as string | null }: { offline?: Offline; onBranch?: (b: string) => void; who?: Me; header?: boolean; at?: string | null } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(ASK_STATUS_KEY, { enabled: true, revision: 'test' });
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: [path] }) });
  render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={client}>
        <StaffContext.Provider value={{ me: who, branch: at }}>
          <OfflineProvider value={offline}>
            <TourProvider me={who} saveProgress={false}>
              <StaffBar me={who} branch={at} onBranch={onBranch} onSignOut={() => undefined} onSignOutEverywhere={() => undefined} onMyDetails={() => undefined} />
              {header && <ListHeader search={<input aria-label="Search" />} chips={<button type="button">Low stock</button>} where="Test Shop" heads={null} />}
            </TourProvider>
          </OfflineProvider>
        </StaffContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>,
  );
  return { onBranch };
}

const STOCK = '/staff/retail/stock';
const inBar = () => [...document.querySelectorAll('.staff-bar-top > *')].filter((el) => el.matches('button, a') || el.querySelector(':scope > :is(button, select)')).map((el) => el.className.split(' ').find((c) => /^(menu-button|top-title|sync-status|top-menu|back-arrow|refresh|find-open|help-open)$/.test(c)));

describe('the one-row bar of a phone list', () => {
  // JUSTIFICATION-A3: review of #1419, a list that is no tab had no way back in its bar.
  it('has the back arrow on a list that is not one of the person\'s tabs, and none on one that is (issue #1404)', () => {
    const lender = (modules: string[]) => ({ ...me, modules, permissions: ['lending.loans.read', 'lending.members.read', 'lending.savings.read', 'lending.investments.read', 'lending.collateral.read'] }) as unknown as Me;
    const arrow = (path: string, who: Me) => {
      show(path, { who });
      const has = inBar().includes('back-arrow');
      cleanup();
      return has;
    };
    expect(['/staff/lending', '/staff/lending/members', '/staff/lending/savings'].map((p) => arrow(p, lender(['lending'])))).toEqual([false, false, false]);
    expect(['/staff/lending/investments', '/staff/lending/collateral'].map((p) => arrow(p, lender(['lending'])))).toEqual([true, true]);
    // With a shop too, the tabs are the shop's, so every lending list was opened from More.
    expect(arrow('/staff/lending', lender(['retail', 'lending']))).toBe(true);
  });

  it('is on the pages of one loan and one member and on the forms beside them, with the way back (issue #1432)', () => {
    const who = { ...me, modules: ['lending'], permissions: ['lending.loans.read', 'lending.members.read'] } as unknown as Me;
    for (const path of ['loans/l1', 'loans/l1/appraise', 'loans/l1/decide', 'loans/l1/edit', 'members/m1', 'members/new', 'members/m1/edit', 'members/m1/savings']) {
      show(`/staff/lending/${path}`, { who });
      expect(inBar(), path).toEqual(['back-arrow', 'menu-button', 'top-title', 'top-menu']);
      expect(document.querySelector('.staff-bar .breadcrumbs'), path).toBeNull();
      cleanup();
    }
  });

  it('is on Home and the shop\'s start page, and a tour finds Refresh behind the account button (issue #1442)', () => {
    const lender = { ...me, modules: ['lending'], permissions: ['lending.loans.read'] } as unknown as Me;
    show('/staff', { who: lender });
    expect(inBar()).toEqual(['menu-button', 'top-title', 'top-menu']);
    expect(document.querySelector('.staff-bar .breadcrumbs')).toBeNull();
    const account = screen.getByRole('button', { name: /^Me, menu for/ });
    vi.stubGlobal('CSS', { escape: (value: string) => value });
    expect(['refresh', 'feature-search'].map(query)).toEqual([account, account]);
    fireEvent.click(account);
    expect(query('refresh')?.closest('.top-menu-panel')).not.toBeNull();
    cleanup();
    show('/staff/retail');
    expect(inBar()).toEqual(expect.arrayContaining(['menu-button', 'top-title', 'top-menu']));
  });

  it('draws the title of a start page on a phone too, the same as on every other page (issue #1505)', () => {
    render(<PageTitle title="Home" tour="staff-home-header" />);
    expect(screen.getByRole('heading', { level: 1, name: 'Home' }).className).toBe('');
    expect(document.querySelector('.page-title')?.getAttribute('data-tour')).toBe('staff-home-header');
  });

  it('holds the menu, the shop and the account, and the shop is there once', () => {
    const { onBranch } = show(STOCK);
    expect(inBar()).toEqual(['menu-button', 'top-title', 'top-menu']);
    expect(document.querySelector('.staff-bar .breadcrumbs')).toBeNull();
    const picker = screen.getByRole('combobox', { name: 'Branch' });
    fireEvent.change(picker, { target: { value: me.branches?.[1]?.id } });
    expect(onBranch).toHaveBeenCalledWith(me.branches?.[1]?.id);
  });

  it('asks for a shop when none is chosen yet', () => {
    show(STOCK, { at: null });
    expect(document.querySelector('.top-title-branch')?.textContent).toBe('Choose a shop');
    expect((screen.getByRole('combobox', { name: 'Branch' }) as HTMLSelectElement).value).toBe('');
  });

  it('keeps Refresh, Find a screen, the help and the waiting sales in the account menu', async () => {
    show(STOCK);
    expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
    const account = screen.getByRole('button', { name: /^Me, menu for/ });
    fireEvent.click(account);
    const panel = document.querySelector('.top-menu-panel') as HTMLElement;
    fireEvent.click(within(panel).getByRole('button', { name: 'Refresh' }));
    // Refresh stays open to say how it went.
    expect(panel.hidden).toBe(false);
    expect(within(panel).getByRole('link', { name: 'Ask about My stock' }).getAttribute('href')).toContain('/staff/help');
    expect(within(panel).getByRole('link', { name: /^How do I\.\.\.\?/ })).toBeTruthy();
    fireEvent.click(within(panel).getByRole('button', { name: 'Find a screen' }));
    expect(await screen.findByRole('dialog', { name: 'Find a screen' })).toBeTruthy();
    expect(panel.hidden).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    // The button that opened it is out of sight, so the focus is on the menu's own.
    await waitFor(() => expect(document.activeElement).toBe(account));
    fireEvent.click(account);
    const sheet = document.querySelector('dialog.sync-sheet') as HTMLDialogElement;
    let before: Element | null = null;
    sheet.showModal = () => { before = document.activeElement; sheet.setAttribute('open', ''); };
    fireEvent.click(within(panel).getByRole('button', { name: 'Sales waiting on phones' }));
    expect(sheet.hasAttribute('open')).toBe(true);
    // The row is out of sight by now: the browser gives the focus back to what had it before the dialog, the menu's own button.
    expect(before).toBe(account);
    expect(document.activeElement?.id).toBe('sync-title');
    document.body.appendChild(document.createElement('main'));
    // And it keeps it, although there is no sync button (issue #1766).
    sheet.close = () => { sheet.removeAttribute('open'); (before as HTMLElement).focus(); sheet.dispatchEvent(new Event('close')); };
    fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
    expect(sheet.hasAttribute('open')).toBe(false);
    expect(document.activeElement).toBe(account);
    document.querySelector('main')?.remove();
  });

  it('shows the sync sign only when something is wrong or waiting', () => {
    show(STOCK, { offline: syncing(false) });
    expect(screen.getByRole('button', { name: 'Offline' }).className).toContain('sync-button');
    expect(screen.getByText(/^You are offline/)).toBeTruthy();
  });

  it('has the back arrow only where a link opened the list for one item', () => {
    show(`${STOCK}?item=p1`);
    expect(inBar()[0]).toBe('back-arrow');
  });

  it('has the back arrow on Items and Customers who owe, no tabs of the session, and says All shops where the page counts them all', () => {
    show('/staff/retail/catalogue/products');
    expect(inBar()).toEqual(['back-arrow', 'menu-button', 'top-title', 'top-menu']);
    cleanup();
    show('/staff/retail/catalogue/buyers');
    // This page never follows the chosen shop (issue #1401), so there is nothing to choose.
    expect(inBar()).toEqual(['back-arrow', 'menu-button', 'top-menu']);
    expect(document.querySelector('.top-title-name')?.textContent).toBe('All shops');
  });

  it('is on every daily entry form, with the way back, the shop picker and the help in the account menu (issue #1407)', () => {
    for (const path of ['sale', 'restock', 'stocktake', 'transfer', 'usage', 'quick-add', 'banking/new', 'savings/new', 'expenses/new', 'withdrawals/new', 'advances/new', 'advances/repay', 'supplier-payments/new', 'goods-received/new', 'returns/new/s1'].map((p) => `/staff/retail/${p}`)) {
      phone = true;
      const { onBranch } = show(path);
      expect(inBar(), path).toEqual(['back-arrow', 'menu-button', 'top-title', 'top-menu']);
      expect(document.querySelector('.staff-bar .breadcrumbs'), path).toBeNull();
      fireEvent.change(screen.getByRole('combobox', { name: 'Branch' }), { target: { value: me.branches?.[1]?.id } });
      expect(onBranch, path).toHaveBeenCalledWith(me.branches?.[1]?.id);
      fireEvent.click(screen.getByRole('button', { name: /^Me, menu for/ }));
      const panel = document.querySelector('.top-menu-panel') as HTMLElement;
      expect(within(panel).getByRole('button', { name: 'Refresh' }), path).toBeTruthy();
      // Where an article is about the page: these money forms have none yet.
      if (!/expenses|withdrawals|advances|supplier-payments|returns|goods-received/.test(path)) expect(within(panel).getByText('How this page works'), path).toBeTruthy();
      cleanup();
      phone = false;
      show(path);
      expect(document.querySelector('.staff-bar-list'), path).toBeNull();
      // The one picker of a laptop is in the side menu, never in the bar or over the page (issue #1505).
      expect(screen.queryByRole('combobox'), path).toBeNull();
      expect(document.querySelectorAll('.staff-bar .help-open'), path).toHaveLength(1);
      cleanup();
    }
  });

  it('is on the three loan forms, and on the help and its answers (issue #1407)', () => {
    const lender = { ...me, modules: ['lending', 'retail'] } as Me;
    for (const path of ['/staff/lending/applications/new', '/staff/lending/collateral/new', '/staff/lending/existing-loans', '/staff/help', '/staff/help/record-a-sale']) {
      phone = true;
      show(path, { who: lender });
      expect(inBar()[0], path).toBe('back-arrow');
      expect(document.querySelector('.staff-bar .breadcrumbs'), path).toBeNull();
      cleanup();
      phone = false;
      show(path, { who: lender });
      expect(document.querySelector('.staff-bar-list'), path).toBeNull();
      cleanup();
    }
  });

  it('is on every other page of the staff area too (issue #1412), with the way back', () => {
    for (const path of ['/staff/retail/supplier-credits/new', '/staff/retail/prices-and-stock', '/staff/retail/settings', '/staff/setup', '/staff/setup/plan', '/staff/sms', '/staff/users', '/staff/approvals']) {
      show(path);
      expect(inBar()[0], path).toBe('back-arrow');
      expect(document.querySelector('.staff-bar-list'), path).not.toBeNull();
      expect(document.querySelector('.staff-bar .breadcrumbs'), path).toBeNull();
      cleanup();
    }
  });

  it('leaves a laptop its own bar, and a page that two-step set-up blocks', () => {
    show('/staff/approvals', { who: { ...me, mfa_required: true, mfa_enabled: false } as Me });
    expect(document.querySelector('.staff-bar-list')).toBeNull();
    cleanup();
    phone = false;
    show(STOCK);
    expect(document.querySelector('.staff-bar-list')).toBeNull();
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeTruthy();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(document.querySelectorAll('.staff-bar .help-open')).toHaveLength(1);
  });
});

describe('the header as the page scrolls', () => {
  const small = () => document.documentElement.dataset.listHeader;
  // jsdom lays nothing out: the page is given a height, and the header a list that has passed under it.
  const scroll = async (y: number) => {
    Object.defineProperty(document.documentElement, 'scrollHeight', { value: 5000, configurable: true });
    Object.defineProperty(window, 'scrollY', { value: y, configurable: true });
    window.dispatchEvent(new Event('scroll'));
    await new Promise((done) => setTimeout(done, 40));
  };

  it('gets small on the way down, is back on the way up, and is left as it was when the screen closes', async () => {
    show(STOCK, { header: true });
    await scroll(900);
    expect(small()).toBe('small');
    await scroll(800);
    expect(small()).toBeUndefined();
    await scroll(1200);
    expect(small()).toBe('small');
    cleanup();
    expect(small()).toBeUndefined();
  });

  it('stays whole while the account menu is open', async () => {
    show(STOCK, { header: true });
    fireEvent.click(screen.getByRole('button', { name: /^Me, menu for/ }));
    await scroll(900);
    expect(small()).toBeUndefined();
  });
});
