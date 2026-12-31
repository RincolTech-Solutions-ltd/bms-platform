// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import type { Me } from '../../../api/client';
import { router as appRouter } from '../../../app/router';
import { ALL_BRANCHES } from '../../../auth/branch';
import { MenuShop, branchHeld, switchedTo, useBranchHold, useBranchSwitch } from '../branch-picker';
import { TOAST_MS, type ToastTone, useToast } from './toast';

// Issue #680: every staff page names the shop it works in, and one tap there switches shop. Since issue #1505 a laptop says it once, at
// the top of the side menu, and no longer again over the page; every switch says "You are now in <shop>." in the house toast. Every name below is invented.

const me = {
  user_id: 'u-self',
  all_branches: true,
  branches: [
    { id: 'b-one', code: 'HQ', name: 'Test Shop One', stocks_goods: true, sells_goods: true },
    { id: 'b-two', code: 'SHOP2', name: 'Test Shop Two', stocks_goods: true, sells_goods: true },
  ],
} as unknown as Me;

const one = { ...me, all_branches: false, branches: [me.branches?.[0]] } as unknown as Me;

function Harness({ who = me, branch = 'b-one', choose }: { who?: Me; branch?: string; choose: (selection: string) => boolean }) {
  const { choose: switchTo, toast } = useBranchSwitch(who, branch, choose);
  const [router] = useState(() => createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff/retail/stock'] }) }));
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  return (
    <RouterContextProvider router={router}>
      <QueryClientProvider client={client}>
        <MenuShop me={who} branch={branch} role="Owner" onChoose={switchTo} />
        {toast}
      </QueryClientProvider>
    </RouterContextProvider>
  );
}

/** The name the label shows, without the options of its select. */
const shown = () => document.querySelector('.menu-shop-branch-name')?.textContent;

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('the shop of a laptop (issues #680, #1505)', () => {
  it('names the shop in use and switches shop in one tap', () => {
    const choose = vi.fn(() => true);
    render(<Harness choose={choose} />);
    expect(shown()).toBe('Test Shop One (HQ)');
    const select = screen.getByRole('combobox', { name: 'Switch branch' });
    expect([...select.querySelectorAll('option')].map((o) => o.textContent)).toEqual(['All shops', 'Test Shop One (HQ)', 'Test Shop Two (SHOP2)']);
    fireEvent.change(select, { target: { value: 'b-two' } });
    expect(choose).toHaveBeenCalledWith('b-two');
  });

  it('shows a lone shop as plain words with nothing to switch, and All branches by name', () => {
    render(<Harness who={one} choose={() => true} />);
    expect(shown()).toBe('Test Shop One (HQ)');
    expect(screen.queryByRole('combobox')).toBeNull();
    cleanup();
    render(<Harness branch={ALL_BRANCHES} choose={() => true} />);
    expect(shown()).toBe('All shops');
  });

});

describe('the toast on a change of shop (issue #680)', () => {
  it('says where the person now is, politely, in the dark neutral toast, for about four seconds (TOAST_MS)', () => {
    vi.useFakeTimers();
    render(<Harness choose={() => true} />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'b-two' } });
    const toast = screen.getByRole('status');
    expect(toast.textContent).toBe('You are now in Test Shop Two (SHOP2).');
    expect(toast.getAttribute('aria-live')).toBe('polite');
    expect(toast.className).toBe('toast toast-info');
    act(() => void vi.advanceTimersByTime(TOAST_MS));
    expect(screen.queryByRole('status')).toBeNull();
  });

  // JUSTIFICATION-A3: a new test case for the one-toast rule of round 3, not a wrapper around a small change.
  it('shows one toast at a time: a switch replaces the screen toast, and the next screen toast replaces the switch', () => {
    let screenSays: ((message: string, tone: ToastTone) => void) | undefined;
    function ScreenWithToast() {
      const { show, toast } = useToast();
      screenSays = show;
      return toast;
    }
    render(
      <>
        <ScreenWithToast />
        <Harness choose={() => true} />
      </>,
    );
    act(() => screenSays?.('Could not save the count.', 'error'));
    expect(screen.getByRole('alert').textContent).toBe('Could not save the count.');
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'b-two' } });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.querySelectorAll('.toast')).toHaveLength(1);
    expect(screen.getByRole('status').textContent).toBe('You are now in Test Shop Two (SHOP2).');
    act(() => screenSays?.('Stock corrected.', 'success'));
    expect([...document.querySelectorAll('.toast')].map((t) => t.textContent)).toEqual(['Stock corrected.']);
  });

  it('says nothing when a screen holds the branch, or the same shop is chosen again', () => {
    render(<Harness choose={() => false} />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'b-two' } });
    expect(screen.queryByRole('status')).toBeNull();
    cleanup();
    const choose = vi.fn(() => true);
    render(<Harness choose={choose} />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'b-one' } });
    expect(choose).not.toHaveBeenCalled();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('words All branches as a view, not a place', () => {
    expect(switchedTo(me, ALL_BRANCHES)).toBe('You now see all shops.');
    expect(switchedTo(me, 'b-two')).toBe('You are now in Test Shop Two (SHOP2).');
  });
});

it('a switch says whether the shop is in use now, so a page that needs it does not go on without it (issue #1815)', () => {
  let ask: (selection: string) => boolean = () => true;
  let holds = true;
  const Page = () => { ask = useBranchSwitch(me, 'b-one', () => !holds).choose; return null; };
  render(<Page />);
  expect(ask('b-two')).toBe(false);
  expect(ask('b-one')).toBe(true);
  holds = false;
  act(() => expect(ask('b-two')).toBe(true));
});

it('whether a screen holds the shop can be asked without switching it (issue #1815)', () => {
  const Sell = ({ held }: { held: boolean }) => { useBranchHold(() => held); return null; };
  const view = render(<Sell held />);
  expect(branchHeld()).toBe(true);
  view.rerender(<Sell held={false} />);
  expect(branchHeld()).toBe(false);
  view.rerender(<Sell held />);
  view.unmount();
  expect(branchHeld()).toBe(false);
});
