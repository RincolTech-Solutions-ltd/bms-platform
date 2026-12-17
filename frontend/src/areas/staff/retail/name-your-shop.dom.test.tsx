// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminBranch } from '../../../api/branches';
import type { Me } from '../../../api/client';
import { mockMe } from '../../../api/retail-mock';

// The Name your shop step (issue #1153 slice 3, ADR-182; the dev lead, 17 Dec 2026: "a first time user really should name their
// shop(s) the right name"). The first box starts on the business's own name; placeholder names, names under three letters and the
// same name twice are refused under the field; with room on the plan each shop is added as a Shop and Head Office keeps no goods;
// on a plan with room for one branch, the head office becomes the first shop and the form says the plan has one shop. Fabricated
// names only.

let businessName: string | null = null;
const create = vi.fn();
const list = vi.fn();
const setStocking = vi.fn();
const update = vi.fn();
const onNamed = vi.fn();

vi.mock('../../../app/branding', async (original) => {
  const real = await original<typeof import('../../../app/branding')>();
  return { ...real, useBusinessName: () => businessName };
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

const { NameYourShop, ONE_SHOP_PLAN } = await import('./name-your-shop');
const { BranchesError, NETWORK_WORDS } = await import('../../../api/branches');
const { NAME_NEEDED, NAME_TOO_SHORT, NAME_TWICE, namePlaceholder } = await import('./shop-names');

const HQ = { id: '00000000-0000-4000-8000-0000000000a1', code: 'HQ', name: 'Head Office', is_head_office: true, stocks_goods: true, sells_goods: true };
const admin = mockMe('admin');
const owner: Me = { ...admin, permissions: [...(admin.permissions ?? []), 'core.branches.manage'], is_owner: true, branches: [HQ] };
const PLAN_FULL = () => new BranchesError('Your plan has no room for another open branch.', 422, 'plan_limit_reached');

let made = 0;
beforeEach(() => {
  businessName = null;
  made = 0;
  for (const f of [create, list, setStocking, update, onNamed]) f.mockReset();
  create.mockImplementation((body: Record<string, unknown>) => {
    made += 1;
    return Promise.resolve({ id: `00000000-0000-4000-8000-0000000000b${made}`, name: body.name, location: body.location, is_head_office: false, version: 0 } as AdminBranch);
  });
  list.mockImplementation(() => Promise.resolve([{ ...HQ, version: 3 }] as AdminBranch[]));
  setStocking.mockImplementation((b: AdminBranch, on: boolean) => Promise.resolve({ ...b, stocks_goods: on }));
  update.mockImplementation((b: AdminBranch, change: Record<string, unknown>) => Promise.resolve({ ...b, ...change, version: (b.version ?? 0) + 1 }));
});

afterEach(cleanup);

function show(me: Me = owner, client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  return render(
    <QueryClientProvider client={client}>
      <NameYourShop me={me} onNamed={onNamed} />
    </QueryClientProvider>,
  );
}

const nameBoxes = () => screen.getAllByRole('textbox', { name: /What is your shop called\?/ }) as HTMLInputElement[];
const whereBoxes = () => screen.getAllByRole('textbox', { name: 'Where is it?' }) as HTMLInputElement[];
const save = () => fireEvent.click(screen.getByRole('button', { name: /^Save my shop/ }));
const type = (box: HTMLElement, value: string) => fireEvent.change(box, { target: { value } });

describe('the Name your shop step', () => {
  it('has one shop box, Where is it? with its hint, Add another shop, and one primary', () => {
    const { container } = show();
    expect(screen.getByRole('heading', { name: 'Name your shop' })).toBeTruthy();
    expect(nameBoxes()).toHaveLength(1);
    expect(whereBoxes()).toHaveLength(1);
    expect(screen.getByText('Helps tell your shops apart.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add another shop' })).toBeTruthy();
    expect([...container.querySelectorAll('.btn-primary, .rt-primary')].map((b) => b.textContent?.trim())).toEqual(['Save my shop']);
  });

  it('starts the first box on the business name, which can be changed', async () => {
    businessName = 'Test Spares Kawempe';
    show();
    await waitFor(() => expect(nameBoxes()[0]?.value).toBe('Test Spares Kawempe'));
    type(nameBoxes()[0]!, 'Test Spares Gulu');
    expect(nameBoxes()[0]?.value).toBe('Test Spares Gulu');
  });

  it.each([
    ['', NAME_NEEDED],
    ['Shop 1', namePlaceholder('Shop 1')],
    ['head office', namePlaceholder('head office')],
    ['MAIN', namePlaceholder('MAIN')],
    ['Ab', NAME_TOO_SHORT],
  ])('refuses %j under the field, and sends nothing', async (name, words) => {
    show();
    type(nameBoxes()[0]!, name);
    save();
    expect(await screen.findByText(words)).toBeTruthy();
    expect(nameBoxes()[0]?.getAttribute('aria-invalid')).toBe('true');
    expect(create).not.toHaveBeenCalled();
  });

  it('focuses the first wrong box on Save', async () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Add another shop' }));
    type(nameBoxes()[0]!, 'Test Shop Kawempe');
    type(nameBoxes()[1]!, 'Shop 2');
    save();
    await waitFor(() => expect(document.activeElement).toBe(nameBoxes()[1]));
  });

  it('shows a wrong name once the box is left, before Save', async () => {
    show();
    type(nameBoxes()[0]!, 'Branch 1');
    fireEvent.blur(nameBoxes()[0]!);
    expect(await screen.findByText(namePlaceholder('Branch 1'))).toBeTruthy();
  });

  // Issue #1153: after a refused Save, "A shop name has at least 3 letters." flashed under each key of "Mango Tree Shop".
  it('never flags the name on each key while it is typed again after a refused Save', async () => {
    show();
    type(nameBoxes()[0]!, 'Shop 1');
    save();
    expect(await screen.findByText(namePlaceholder('Shop 1'))).toBeTruthy();
    nameBoxes()[0]!.focus();
    for (const typed of ['', 'M', 'Ma']) {
      type(nameBoxes()[0]!, typed);
      expect(screen.queryByText(NAME_TOO_SHORT), typed).toBeNull();
      expect(screen.queryByText(NAME_NEEDED), typed).toBeNull();
    }
    type(nameBoxes()[0]!, 'Mango Tree Shop');
    expect(screen.queryByText(namePlaceholder('Shop 1'))).toBeNull();
    expect(nameBoxes()[0]?.getAttribute('aria-invalid')).toBe('false');
  });

  it('shows no error while the first name is typed, and the short name once the box is left', async () => {
    show();
    nameBoxes()[0]!.focus();
    for (const typed of ['M', 'Ma']) {
      type(nameBoxes()[0]!, typed);
      expect(screen.queryByText(NAME_TOO_SHORT), typed).toBeNull();
    }
    fireEvent.blur(nameBoxes()[0]!);
    expect(await screen.findByText(NAME_TOO_SHORT)).toBeTruthy();
  });

  it('refuses the same name for two shops', async () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Add another shop' }));
    type(nameBoxes()[0]!, 'Test Shop Kawempe');
    type(nameBoxes()[1]!, 'test shop  kawempe');
    save();
    expect(await screen.findAllByText(NAME_TWICE)).toHaveLength(2);
    expect(create).not.toHaveBeenCalled();
  });
});

describe('a plan with room', () => {
  it('adds two shops as Shops, Head Office keeps no goods, and the first shop is the one to go on with', async () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Add another shop' }));
    type(nameBoxes()[0]!, 'Test Shop Kawempe');
    type(whereBoxes()[0]!, 'Test Market');
    type(nameBoxes()[1]!, 'Test Shop Gulu');
    fireEvent.click(screen.getByRole('button', { name: 'Save my shops' }));
    await waitFor(() => expect(onNamed).toHaveBeenCalledWith('00000000-0000-4000-8000-0000000000b1'));
    expect(create.mock.calls.map((c) => c[0])).toEqual([
      { name: 'Test Shop Kawempe', location: 'Test Market', sells_goods: true, stocks_goods: true },
      { name: 'Test Shop Gulu', location: undefined, sells_goods: true, stocks_goods: true },
    ]);
    expect(setStocking).toHaveBeenCalledTimes(1);
    expect(setStocking.mock.calls[0]?.[0]).toMatchObject({ id: HQ.id, version: 3 });
    expect(setStocking.mock.calls[0]?.[1]).toBe(false);
    expect(update).not.toHaveBeenCalled();
  });

  it('a shop can be taken off the form again', () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Add another shop' }));
    expect(nameBoxes()).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Remove this shop' }));
    expect(nameBoxes()).toHaveLength(1);
  });

  it('goes on when Head Office cannot be switched off (goods held there)', async () => {
    setStocking.mockRejectedValue(new BranchesError('Test Head Office still holds goods.', 422, 'branch_still_has_stock'));
    show();
    type(nameBoxes()[0]!, 'Test Shop Kawempe');
    save();
    await waitFor(() => expect(onNamed).toHaveBeenCalledWith('00000000-0000-4000-8000-0000000000b1'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says what went wrong and adds nothing twice when tried again', async () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Add another shop' }));
    type(nameBoxes()[0]!, 'Test Shop Kawempe');
    type(nameBoxes()[1]!, 'Test Shop Gulu');
    create.mockImplementationOnce((body: Record<string, unknown>) => Promise.resolve({ id: 'b-first', name: body.name } as AdminBranch));
    create.mockImplementationOnce(() => Promise.reject(new BranchesError(NETWORK_WORDS, 0, 'network')));
    fireEvent.click(screen.getByRole('button', { name: 'Save my shops' }));
    expect((await screen.findByRole('alert')).textContent).toContain(NETWORK_WORDS);
    expect(onNamed).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Save my shop' }));
    await waitFor(() => expect(onNamed).toHaveBeenCalledWith('b-first'));
    expect(create.mock.calls.map((c) => (c[0] as { name: string }).name)).toEqual(['Test Shop Kawempe', 'Test Shop Gulu', 'Test Shop Gulu']);
  });
});

describe('a reply lost on the way back (review of #1191)', () => {
  it('never makes a shop twice: the retry reads the branches and takes the one the server already made', async () => {
    const server: AdminBranch[] = [{ ...HQ, version: 3 } as AdminBranch];
    list.mockImplementation(() => Promise.resolve(server.map((b) => ({ ...b }))));
    create.mockImplementation((body: Record<string, unknown>) => {
      const shop = { id: `b-${server.length}`, name: String(body.name), is_head_office: false, status: 'active', version: 0 } as AdminBranch;
      server.push(shop);
      // Gulu is made on the server, but its answer never reaches the phone.
      return body.name === 'Test Shop Gulu' ? Promise.reject(new BranchesError(NETWORK_WORDS, 0, 'network')) : Promise.resolve(shop);
    });
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Add another shop' }));
    type(nameBoxes()[0]!, 'Test Shop Kawempe');
    type(nameBoxes()[1]!, 'Test Shop Gulu');
    fireEvent.click(screen.getByRole('button', { name: 'Save my shops' }));
    expect((await screen.findByRole('alert')).textContent).toContain(NETWORK_WORDS);
    fireEvent.click(screen.getByRole('button', { name: 'Save my shop' }));
    await waitFor(() => expect(onNamed).toHaveBeenCalledWith('b-1'));
    expect(create).toHaveBeenCalledTimes(2);
    expect(server.filter((b) => b.name === 'Test Shop Gulu')).toHaveLength(1);
    expect(setStocking).toHaveBeenCalledTimes(1);
  });

  it('opened again after a lost answer (another page and back), a Save makes nothing twice', async () => {
    const server: AdminBranch[] = [{ ...HQ, version: 3 } as AdminBranch];
    list.mockImplementation(() => Promise.resolve(server.map((b) => ({ ...b }))));
    create.mockImplementation((body: Record<string, unknown>) => {
      server.push({ id: `b-${server.length}`, name: String(body.name), is_head_office: false, status: 'active', version: 0 } as AdminBranch);
      return Promise.reject(new BranchesError(NETWORK_WORDS, 0, 'network'));
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    show(owner, client);
    type(nameBoxes()[0]!, 'Test Shop Kawempe');
    save();
    expect((await screen.findByRole('alert')).textContent).toContain(NETWORK_WORDS);
    // The profile is read again, so a shop that was made lifts the step by itself.
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['me'] });
    cleanup();
    show();
    type(nameBoxes()[0]!, '  test shop KAWEMPE ');
    save();
    await waitFor(() => expect(onNamed).toHaveBeenCalledWith('b-1'));
    expect(create).toHaveBeenCalledTimes(1);
    expect(server.filter((b) => b.name === 'Test Shop Kawempe')).toHaveLength(1);
  });

  it('takes a head office already renamed by a lost answer as the shop, and leaves it keeping goods', async () => {
    let renamedOnServer = false;
    list.mockImplementation(() => Promise.resolve([{ ...HQ, name: renamedOnServer ? 'Test Shop Kawempe' : HQ.name, version: 4 }] as AdminBranch[]));
    create.mockImplementation(() => Promise.reject(PLAN_FULL()));
    update.mockImplementationOnce(() => {
      renamedOnServer = true;
      return Promise.reject(new BranchesError(NETWORK_WORDS, 0, 'network'));
    });
    show();
    type(nameBoxes()[0]!, 'Test Shop Kawempe');
    save();
    expect((await screen.findByRole('alert')).textContent).toContain(NETWORK_WORDS);
    save();
    await waitFor(() => expect(onNamed).toHaveBeenCalledWith(HQ.id));
    expect(update).toHaveBeenCalledTimes(1);
    expect(setStocking).not.toHaveBeenCalled();
  });
});

describe('a plan with room for one branch', () => {
  beforeEach(() => {
    create.mockImplementation(() => Promise.reject(PLAN_FULL()));
  });

  it('makes the head office the one shop: its name and place, still stocking and selling', async () => {
    show({ ...owner, branches: [{ ...HQ, stocks_goods: false }] });
    type(nameBoxes()[0]!, 'Test Shop Kawempe');
    type(whereBoxes()[0]!, 'Test Market');
    save();
    await waitFor(() => expect(onNamed).toHaveBeenCalledWith(HQ.id));
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0]?.[0]).toMatchObject({ id: HQ.id, version: 3 });
    expect(update.mock.calls[0]?.[1]).toEqual({ name: 'Test Shop Kawempe', location: 'Test Market', sells_goods: true, stocks_goods: true });
    expect(setStocking).not.toHaveBeenCalled();
  });

  it('leaves the place as it was when none is typed', async () => {
    show();
    type(nameBoxes()[0]!, 'Test Shop Six');
    save();
    await waitFor(() => expect(onNamed).toHaveBeenCalledWith(HQ.id));
    expect(update.mock.calls[0]?.[1]).toEqual({ name: 'Test Shop Six', sells_goods: true, stocks_goods: true });
  });

  it('with two shops typed, keeps the first, says the plan has one shop, hides Add another shop, then goes on', async () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Add another shop' }));
    type(nameBoxes()[0]!, 'Test Shop Kawempe');
    type(nameBoxes()[1]!, 'Test Shop Gulu');
    fireEvent.click(screen.getByRole('button', { name: 'Save my shops' }));
    const line = await screen.findByTestId('shop-plan-full');
    expect(line.textContent).toBe(`${ONE_SHOP_PLAN} Test Shop Kawempe is your shop. Not added: Test Shop Gulu.`);
    expect(screen.queryByRole('button', { name: 'Add another shop' })).toBeNull();
    expect(nameBoxes()).toHaveLength(1);
    expect(update).toHaveBeenCalledTimes(1);
    expect(onNamed).not.toHaveBeenCalled();
    // Two quick taps go on once.
    fireEvent.click(screen.getByRole('button', { name: 'Go on' }));
    fireEvent.click(screen.getByRole('button', { name: 'Go on' }));
    await waitFor(() => expect(onNamed).toHaveBeenCalledWith(HQ.id));
    await new Promise((r) => setTimeout(r, 20));
    expect(onNamed).toHaveBeenCalledTimes(1);
  });

  it('says what went wrong when the rename is refused', async () => {
    update.mockRejectedValue(new BranchesError('Someone else changed this branch. Reload the page and try again.', 409, 'version_conflict'));
    show();
    type(nameBoxes()[0]!, 'Test Shop Seven');
    save();
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText(/Someone else changed this branch/)).toBeTruthy();
    expect(onNamed).not.toHaveBeenCalled();
  });
});
