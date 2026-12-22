// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import type { Me } from '../../api/client';
import { mockMe } from '../../api/retail-mock';
import { router as appRouter } from '../../app/router';
import { ALL_BRANCHES } from '../../auth/branch';
import { MenuShop, ShopHere } from './branch-picker';
import { StaffContext } from './context';
import { Covers } from './covers';
import { BranchTitle } from './top-bar';

// Issue #1401: the picker at the top and the line beside a total read the same words, so a page never names one shop over figures
// of all of them.

const me = mockMe('admin') as Me;
const first = me.branches?.[0];
const SHOP = first?.name ?? '';

function at(path: string, ui: ReactElement, branch: string = first?.id ?? '') {
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: [path] }) });
  return render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <StaffContext.Provider value={{ me, branch }}>{ui}</StaffContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>,
  );
}
const three = (branch: string = first?.id ?? '') => (
  <>
    <ShopHere me={me} branch={branch} onChoose={() => undefined} />
    <BranchTitle me={me} branch={branch} onChoose={() => undefined} />
    <MenuShop me={me} branch={branch} role="Owner" onChoose={() => undefined} />
  </>
);
const names = () => ['.shop-here-name', '.top-title-branch', '.menu-shop-branch-name'].map((c) => document.querySelector(c)?.textContent);

afterEach(cleanup);

describe('the picker of a page that always counts every shop', () => {
  it.each(['evening-report', 'credit-collector', 'evaluation', 'supplier-payables', 'returns'])('says All shops on %s, with nothing to choose', (page) => {
    at(`/staff/retail/${page}`, three());
    expect(names()).toEqual(['All shops', 'All shops', 'All shops']);
    expect(screen.queryAllByRole('combobox')).toHaveLength(0);
  });

  it('says All branches to a lender', () => {
    at('/staff/lending/performance', three());
    expect(names()).toEqual(['All branches', 'All branches', 'All branches']);
  });

  it('still names and switches the shop everywhere else', () => {
    at('/staff/retail/credit-control', three());
    expect(names().every((n) => n?.startsWith(SHOP))).toBe(true);
    expect(screen.getAllByRole('combobox')).toHaveLength(3);
  });
});

describe('the line beside a total', () => {
  const text = () => document.querySelector('.covers')?.textContent;

  it('names the chosen shop and the days', () => {
    at('/staff/retail/credit-control', <Covers days="as of today" />);
    expect(text()).toMatch(new RegExp(`^${SHOP}.*, as of today$`));
  });

  it('says All shops for every shop, chosen or not', () => {
    at('/staff/retail/credit-control', <Covers days="Last 7 days" />, ALL_BRANCHES);
    expect(text()).toBe('All shops, last 7 days');
    cleanup();
    at('/staff/retail/evening-report', <Covers days="15 Dec 2026" />);
    expect(text()).toBe('All shops, 15 Dec 2026');
  });

  it('keeps the capital of a month, and draws nothing with nothing to say', () => {
    at('/staff/retail/profit', <Covers place="Test Shop" days="December 2026" />);
    expect(text()).toBe('Test Shop, December 2026');
    cleanup();
    render(<Covers />);
    expect(document.querySelector('.covers')).toBeNull();
  });
});
