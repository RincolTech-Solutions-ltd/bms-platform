// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { type ReactElement, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminBranch } from '../../../api/branches';
import type { Me } from '../../../api/client';
import type { Product } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { router as appRouter } from '../../../app/router';
import { StaffContext } from '../context';

// A new business names its shop first (issue #1153 slice 3, ADR-182). Activation makes only Head Office, which stocks and sells, so
// a new owner who went straight to Quick add put all her stock into the office. Now the owner of a retail business whose only
// branch is the head office, with no item yet, is first asked "What is your shop called?": Add my shop makes it a Shop, switches
// Head Office to keep no goods when nothing is held there, makes the shop the branch in use, and the card moves on to Add your
// first item. A seller, or an owner with any other branch, sees what they saw before. Fabricated names only.

let catalogue: Product[] = [];
let profile: Me;
const create = vi.fn();
const list = vi.fn();
const setStocking = vi.fn();
const update = vi.fn();
const chooseBranch = vi.fn();

vi.mock('./dashboard', () => ({ RetailDashboard: () => <div data-testid="dashboard-marker" /> }));
vi.mock('./own-sales', () => ({ OwnSales: () => null }));
vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return {
    ...real,
    retail: {
      ...real.retail,
      listCatalogue: () => Promise.resolve({ items: catalogue }),
      listSales: () => Promise.resolve({ items: [] }),
    },
  };
});
vi.mock('../../../api/branches', async (original) => {
  const real = await original<typeof import('../../../api/branches')>();
  return {
    ...real,
    branches: {
      ...real.branches,
      create: (...a: unknown[]) => create(...a),
      list: (...a: unknown[]) => list(...a),
      setStocking: (...a: unknown[]) => setStocking(...a),
      update: (...a: unknown[]) => update(...a),
    },
  };
});

const { RetailHome } = await import('./home');
const { StaffHome } = await import('../home');
const { asksForShop } = await import('./first-items');
const { BranchesError, NETWORK_WORDS } = await import('../../../api/branches');

const TOURS_OFF: Me['tours'] = { 'tours-off': { status: 'dismissed', version: 1 } };
const HQ = { id: '00000000-0000-4000-8000-0000000000a1', code: 'HQ', name: 'Head Office', is_head_office: true, stocks_goods: true, sells_goods: true };
const SHOP = { id: '00000000-0000-4000-8000-0000000000a2', code: 'TESTSH', name: 'Test Shop Kawempe', is_head_office: false, stocks_goods: true, sells_goods: true };
const admin = mockMe('admin');
const newOwner: Me = { ...admin, permissions: [...(admin.permissions ?? []), 'core.branches.read', 'core.branches.manage'], is_owner: true, tours: TOURS_OFF, branches: [HQ], default_branch_id: HQ.id };
const ITEM: Product = { id: 'p1', code: 'TST-0001', description: 'Test brake pad', category_id: 'c1', category: 'Test brakes', unit_id: 'u1', unit: 'Piece', sell_minor: 25000, active: true, version: 1 };

/** The staff shell's part in this: the profile under ['me'], read again after a change, and the branch in use. */
function Shell({ page }: { page: ReactElement }) {
  const me = useQuery({ queryKey: ['me', 'token'], queryFn: () => Promise.resolve(profile) });
  const [branch, setBranch] = useState<string | null>(HQ.id);
  if (!me.data) return null;
  return (
    <StaffContext.Provider value={{ me: me.data, branch, chooseBranch: (b) => { chooseBranch(b); setBranch(b); } }}>
      <p data-testid="in-use">{branch}</p>
      {page}
    </StaffContext.Provider>
  );
}

function show(page: ReactElement, me: Me = newOwner) {
  profile = me;
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff/retail'] }) });
  return render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <Shell page={page} />
      </QueryClientProvider>
    </RouterContextProvider>,
  );
}

const primaries = (root: HTMLElement) => [...root.querySelectorAll('.btn-primary, .rt-primary')].map((b) => b.textContent?.trim());
const card = async () => (await screen.findByRole('heading', { name: 'What is your shop called?' })).closest('section') as HTMLElement;

beforeEach(() => {
  catalogue = [];
  localStorage.clear();
  create.mockReset();
  list.mockReset();
  setStocking.mockReset();
  update.mockReset();
  chooseBranch.mockReset();
  create.mockImplementation((body: Record<string, unknown>) => {
    const made = { ...SHOP, name: body.name as string, location: body.location as string | undefined, version: 0 };
    // The server now lists the shop in the profile, as GET /me does after a branch is added.
    profile = { ...profile, branches: [...(profile.branches ?? []), made] };
    return Promise.resolve(made as AdminBranch);
  });
  list.mockImplementation(() => Promise.resolve([{ ...HQ, version: 3 }, { ...SHOP, version: 0 }] as AdminBranch[]));
  setStocking.mockImplementation((b: AdminBranch, on: boolean) => {
    profile = { ...profile, branches: (profile.branches ?? []).map((x) => (x.id === b.id ? { ...x, stocks_goods: on } : x)) };
    return Promise.resolve({ ...b, stocks_goods: on, version: (b.version ?? 0) + 1 });
  });
  update.mockImplementation((b: AdminBranch, change: Record<string, unknown>) => {
    profile = { ...profile, branches: (profile.branches ?? []).map((x) => (x.id === b.id ? { ...x, ...change } : x)) };
    return Promise.resolve({ ...b, ...change, version: (b.version ?? 0) + 1 });
  });
});

afterEach(cleanup);

describe('who is asked for the shop first', () => {
  it('asks only the owner of a business whose only branch is the head office', () => {
    expect(asksForShop(newOwner)).toBe(true);
    expect(asksForShop({ ...newOwner, is_owner: false })).toBe(false);
    expect(asksForShop({ ...newOwner, branches: [HQ, SHOP] })).toBe(false);
    expect(asksForShop({ ...newOwner, branches: [HQ, { ...SHOP, sells_goods: false }] })).toBe(false);
    expect(asksForShop({ ...newOwner, branches: [] })).toBe(false);
    // A head office already renamed into the shop (by Add my shop on a one-branch plan, or by hand) is the shop.
    expect(asksForShop({ ...newOwner, branches: [{ ...HQ, name: 'Test Shop Kawempe' }] })).toBe(false);
    expect(asksForShop({ ...newOwner, branches: [{ ...HQ, name: ' head office ' }] })).toBe(true);
    expect(asksForShop({ ...newOwner, permissions: (newOwner.permissions ?? []).filter((p) => p !== 'core.branches.manage') })).toBe(false);
  });

  it.each([['Retail', <RetailHome key="r" />], ['Home', <StaffHome key="h" />]])('shows the new owner one card on %s: Name, Where is it? and one primary, Add my shop', async (_, page) => {
    const { container } = show(page);
    const shown = await card();
    expect(within(shown).getByRole('textbox', { name: /Name/ })).toBeTruthy();
    expect(within(shown).getByRole('textbox', { name: 'Where is it?' })).toBeTruthy();
    expect(within(shown).queryByRole('link')).toBeNull();
    expect(primaries(container)).toEqual(['Add my shop']);
    // The first item waits for the shop, and so do the figures.
    expect(screen.queryByRole('heading', { name: 'Add your first item' })).toBeNull();
    expect(screen.queryByTestId('dashboard-marker')).toBeNull();
  });

  it('is never shown to an owner who already has a shop besides the head office', async () => {
    show(<RetailHome />, { ...newOwner, branches: [HQ, SHOP] });
    await screen.findByRole('heading', { name: 'Add your first item' });
    expect(screen.queryByRole('heading', { name: 'What is your shop called?' })).toBeNull();
  });

  it('shows a seller nothing new: the first-item card that asks the owner', async () => {
    show(<RetailHome />, { ...mockMe('sales'), tours: TOURS_OFF, branches: [HQ] });
    await screen.findByText('Ask the owner to add the items first.');
    expect(screen.queryByRole('heading', { name: 'What is your shop called?' })).toBeNull();
  });

  it('is not shown once the business has an item, even with only the head office', async () => {
    catalogue = [ITEM];
    show(<RetailHome />);
    await screen.findByRole('heading', { name: 'Record your first sale' });
    expect(screen.queryByRole('heading', { name: 'What is your shop called?' })).toBeNull();
  });
});

describe('Add my shop', () => {
  it('needs the name, and sends nothing without it', async () => {
    show(<RetailHome />);
    const shown = await card();
    fireEvent.click(within(shown).getByRole('button', { name: 'Add my shop' }));
    expect(await within(shown).findByText('Type the name of your shop.')).toBeTruthy();
    expect(create).not.toHaveBeenCalled();
  });

  it('makes a Shop, sets Head Office to keep no goods, makes the shop the branch in use, then asks for the first item', async () => {
    show(<RetailHome />);
    const shown = await card();
    fireEvent.change(within(shown).getByRole('textbox', { name: /Name/ }), { target: { value: '  Test Shop Kawempe ' } });
    fireEvent.change(within(shown).getByRole('textbox', { name: 'Where is it?' }), { target: { value: 'Test Market' } });
    fireEvent.click(within(shown).getByRole('button', { name: 'Add my shop' }));
    await screen.findByRole('heading', { name: 'Add your first item' });
    expect(create).toHaveBeenCalledWith({ name: 'Test Shop Kawempe', location: 'Test Market', sells_goods: true, stocks_goods: true });
    // The head office is switched off with the version the server gave, through the branches page's own call.
    expect(setStocking).toHaveBeenCalledTimes(1);
    expect(setStocking.mock.calls[0]?.[0]).toMatchObject({ id: HQ.id, version: 3 });
    expect(setStocking.mock.calls[0]?.[1]).toBe(false);
    await waitFor(() => expect(chooseBranch).toHaveBeenCalledWith(SHOP.id));
    expect(screen.getByTestId('in-use').textContent).toBe(SHOP.id);
    expect(screen.queryByRole('heading', { name: 'What is your shop called?' })).toBeNull();
  });

  it('leaves out an empty Where is it?', async () => {
    show(<RetailHome />);
    const shown = await card();
    fireEvent.change(within(shown).getByRole('textbox', { name: /Name/ }), { target: { value: 'Test Shop Two' } });
    fireEvent.click(within(shown).getByRole('button', { name: 'Add my shop' }));
    await screen.findByRole('heading', { name: 'Add your first item' });
    expect(create.mock.calls[0]?.[0]).toEqual({ name: 'Test Shop Two', location: undefined, sells_goods: true, stocks_goods: true });
  });

  it('leaves a head office that already keeps no goods as it is', async () => {
    show(<RetailHome />, { ...newOwner, branches: [{ ...HQ, stocks_goods: false }] });
    const shown = await card();
    fireEvent.change(within(shown).getByRole('textbox', { name: /Name/ }), { target: { value: 'Test Shop Three' } });
    fireEvent.click(within(shown).getByRole('button', { name: 'Add my shop' }));
    await waitFor(() => expect(chooseBranch).toHaveBeenCalledWith(SHOP.id));
    expect(list).not.toHaveBeenCalled();
    expect(setStocking).not.toHaveBeenCalled();
  });

  it('still makes the shop and moves on when the server keeps Head Office stocking (goods held there)', async () => {
    setStocking.mockRejectedValue(new BranchesError('Test Head Office still holds goods.', 422, 'branch_still_has_stock'));
    show(<RetailHome />);
    const shown = await card();
    fireEvent.change(within(shown).getByRole('textbox', { name: /Name/ }), { target: { value: 'Test Shop Four' } });
    fireEvent.click(within(shown).getByRole('button', { name: 'Add my shop' }));
    await screen.findByRole('heading', { name: 'Add your first item' });
    await waitFor(() => expect(chooseBranch).toHaveBeenCalledWith(SHOP.id));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says what went wrong when the shop cannot be added, and stays on the card', async () => {
    create.mockRejectedValue(new BranchesError(NETWORK_WORDS, 0, 'network'));
    show(<RetailHome />);
    const shown = await card();
    fireEvent.change(within(shown).getByRole('textbox', { name: /Name/ }), { target: { value: 'Test Shop Five' } });
    fireEvent.click(within(shown).getByRole('button', { name: 'Add my shop' }));
    expect((await within(shown).findByRole('alert')).textContent).toContain(NETWORK_WORDS);
    expect(setStocking).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(chooseBranch).not.toHaveBeenCalled();
  });

  it('refuses Head Office as the shop name, and sends nothing', async () => {
    show(<RetailHome />);
    const shown = await card();
    fireEvent.change(within(shown).getByRole('textbox', { name: /Name/ }), { target: { value: 'head office' } });
    fireEvent.click(within(shown).getByRole('button', { name: 'Add my shop' }));
    expect(await within(shown).findByText('Give your shop its own name.')).toBeTruthy();
    expect(create).not.toHaveBeenCalled();
  });
});

describe('Add my shop on a plan with room for one branch', () => {
  beforeEach(() => {
    create.mockRejectedValue(new BranchesError('Your plan has no room for another open branch.', 422, 'plan_limit_reached'));
  });

  it('makes the head office the shop: its name and place, still stocking and selling, then the first item', async () => {
    show(<RetailHome />, { ...newOwner, branches: [{ ...HQ, stocks_goods: false }] });
    const shown = await card();
    fireEvent.change(within(shown).getByRole('textbox', { name: /Name/ }), { target: { value: 'Test Shop Kawempe' } });
    fireEvent.change(within(shown).getByRole('textbox', { name: 'Where is it?' }), { target: { value: 'Test Market' } });
    fireEvent.click(within(shown).getByRole('button', { name: 'Add my shop' }));
    await screen.findByRole('heading', { name: 'Add your first item' });
    expect(create).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0]?.[0]).toMatchObject({ id: HQ.id, version: 3 });
    expect(update.mock.calls[0]?.[1]).toEqual({ name: 'Test Shop Kawempe', location: 'Test Market', sells_goods: true, stocks_goods: true });
    expect(setStocking).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'What is your shop called?' })).toBeNull();
    expect(screen.getByTestId('in-use').textContent).toBe(HQ.id);
  });

  it('leaves the place as it was when none is typed', async () => {
    show(<RetailHome />);
    const shown = await card();
    fireEvent.change(within(shown).getByRole('textbox', { name: /Name/ }), { target: { value: 'Test Shop Six' } });
    fireEvent.click(within(shown).getByRole('button', { name: 'Add my shop' }));
    await screen.findByRole('heading', { name: 'Add your first item' });
    expect(update.mock.calls[0]?.[1]).toEqual({ name: 'Test Shop Six', sells_goods: true, stocks_goods: true });
  });

  it('says what went wrong when the rename is refused, and stays on the card', async () => {
    update.mockRejectedValue(new BranchesError('Someone else changed this branch. Reload the page and try again.', 409, 'version_conflict'));
    show(<RetailHome />);
    const shown = await card();
    fireEvent.change(within(shown).getByRole('textbox', { name: /Name/ }), { target: { value: 'Test Shop Seven' } });
    fireEvent.click(within(shown).getByRole('button', { name: 'Add my shop' }));
    expect((await within(shown).findByRole('alert')).textContent).toContain('Someone else changed this branch.');
    expect(chooseBranch).not.toHaveBeenCalled();
  });
});
