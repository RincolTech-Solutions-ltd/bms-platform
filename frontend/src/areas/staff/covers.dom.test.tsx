// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import type { Me } from '../../api/client';
import { businessToday, daysBefore } from '../../api/retail';
import { mockMe } from '../../api/retail-mock';
import { router as appRouter } from '../../app/router';
import { showDate } from '../../app/ui/DateField';
import { MenuShop, ShopHere } from './branch-picker';
import { StaffContext } from './context';
import { Covers, useSaysCovers } from './covers';
import { asOf } from './covers-words';
import { BranchTitle } from './top-bar';

// Issue #1401: the line beside a total prints what the server says the figure covers, and the picker of a page that never follows the
// chosen shop says the same, so a page never names one shop over figures of several.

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
const lender = { ...me, modules: ['lending'] } as unknown as Me;
const three = (me_: Me = me, branch: string = first?.id ?? '') => (
  <>
    <ShopHere me={me_} branch={branch} onChoose={() => undefined} />
    <BranchTitle me={me_} branch={branch} onChoose={() => undefined} />
    <MenuShop me={me_} branch={branch} role="Owner" onChoose={() => undefined} />
  </>
);
const names = () => ['.shop-here-name', '.top-title-branch', '.menu-shop-branch-name'].map((c) => document.querySelector(c)?.textContent);

afterEach(cleanup);

describe('the picker of a page that always counts every shop', () => {
  it.each(['credit-collector', 'evaluation', 'supplier-payables', 'returns'])('says All shops on %s, with nothing to choose', (page) => {
    at(`/staff/retail/${page}`, three());
    expect(names()).toEqual(['All shops', 'All shops', 'All shops']);
    expect(screen.queryAllByRole('combobox')).toHaveLength(0);
  });

  it('says All branches to a business that only lends', () => {
    at('/staff/lending/performance', three(lender));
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
  const every = { count: 2, of: 2, every: true, open_only: false, branch_closed: false, people: 'everyone' as const };

  it('prints what the answer says it covers, whatever shop is chosen or the page is', () => {
    at('/staff/retail/credit-control', <Covers of={every} days="as of today" />);
    expect(text()).toBe('All shops, as of today');
    cleanup();
    at('/staff/retail/evening-report', <Covers of={{ ...every, of: 3, every: false }} days="15 Dec 2026" />);
    expect(text()).toBe('2 of 3 shops, 15 Dec 2026');
  });

  it('claims no shop where the answer names none, as one saved before it did', () => {
    at('/staff/retail/credit-control', <Covers of={undefined} days="15 Dec 2026" />);
    expect(text()).toBe('15 Dec 2026');
    cleanup();
    render(<Covers />);
    expect(document.querySelector('.covers')).toBeNull();
  });

  it('says today only while the answer is of today, so a copy saved on the phone says its own day', () => {
    expect(asOf(businessToday())).toBe('as of today');
    expect(asOf(daysBefore(businessToday(), 3))).toBe(`as of ${showDate(daysBefore(businessToday(), 3))}`);
    expect(asOf(undefined)).toBeUndefined();
  });
});

describe('the picker and the answer of the page', () => {
  function Page({ of }: { of: Parameters<typeof useSaysCovers>[0] }) {
    useSaysCovers(of);
    return null;
  }

  it('says the shops ticked for the Evening report once they are known, never All shops before', () => {
    const page = (of: Parameters<typeof useSaysCovers>[0]) => at('/staff/retail/evening-report', <>{three()}<Page of={of} /></>);
    page(undefined);
    expect(names()).toEqual(['The shops of this report', 'The shops of this report', 'The shops of this report']);
    cleanup();
    page({ count: 2, of: 3, every: false });
    expect(names()).toEqual(['2 of 3 shops', '2 of 3 shops', '2 of 3 shops']);
  });
});
