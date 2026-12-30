// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockMe } from '../../../api/retail-mock';
import type { MinimumSuggestions, QuietItems } from '../../../api/selling-stock';
import { StaffContext } from '../context';

// Issue #1289 (ADR-203): Not selling lately (FR-RET-140) and the suggested minimums (FR-RET-141) on My stock. Fabricated items,
// places and quantities.

vi.setConfig({ testTimeout: 20000 });

const quiet = vi.fn();
const hide = vi.fn();
const unhide = vi.fn();
const suggestions = vi.fn();
const accept = vi.fn();
const setBranch = vi.fn();
const updateProduct = vi.fn();

vi.mock('../../../api/selling-stock', async (original) => {
  const real = await original<typeof import('../../../api/selling-stock')>();
  return {
    ...real,
    sellingStockApi: {
      quiet: (...a: unknown[]) => quiet(...a),
      hide: (...a: unknown[]) => hide(...a),
      unhide: (...a: unknown[]) => unhide(...a),
      suggestions: (...a: unknown[]) => suggestions(...a),
      accept: (...a: unknown[]) => accept(...a),
    },
  };
});

vi.mock('../../../api/stock-minimum', async (original) => {
  const real = await original<typeof import('../../../api/stock-minimum')>();
  return { ...real, stockMinimumApi: { ...real.stockMinimumApi, setBranch: (...a: unknown[]) => setBranch(...a) } };
});

vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return { ...real, retail: { ...real.retail, updateProduct: (...a: unknown[]) => updateProduct(...a) } };
});

const { RetailError } = await import('../../../api/retail');
const { NotSellingList, SuggestedMinimums, acceptedWords } = await import('./not-selling');
const { exportsClient } = await import('../../../app/ui/ExportButton');
const { DoneToast, doneToasts } = await import('./toast');

afterEach(() => {
  cleanup();
  for (const f of [quiet, hide, unhide, suggestions, accept, setBranch, updateProduct]) f.mockReset();
});

const quietItems: QuietItems = {
  branch_id: 'b1',
  window_days: 30,
  since: '2026-11-20',
  can_hide: true,
  more: false,
  items: [
    { product_id: 'p1', code: 'QT-1', description: 'Test Lamp 01', category: 'Test Lights', unit: 'piece', qty: '12.000', last_sold_on: '2026-09-02', product_version: 3, sells_at: [], hidden: false },
    { product_id: 'p2', code: 'QT-2', description: 'Test Hinge 02', unit: 'piece', qty: '3.000', product_version: 1, sells_at: ['Test Branch B'], hidden: false },
  ],
};

const suggested: MinimumSuggestions = {
  branch_id: 'b1',
  window_days: 30,
  can_set: true,
  items: [
    { product_id: 's1', code: 'SG-1', description: 'Test Bulb 01', unit: 'piece', sold_qty: '30.000', current_min_qty: '2.000', suggested_min_qty: '7.000' },
    { product_id: 's2', code: 'SG-2', description: 'Test Socket 02', unit: 'piece', sold_qty: '1.000', suggested_min_qty: '1.000' },
  ],
};

function on(node: ReactNode, permissions?: string[]) {
  const me = mockMe('admin');
  if (permissions) me.permissions = permissions;
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } }, mutationCache: doneToasts() })}>
      <StaffContext.Provider value={{ me, branch: 'b1', chooseBranch: () => undefined }}>
        {node}
        <DoneToast />
      </StaffContext.Provider>
    </QueryClientProvider>,
  );
}

const toasts = () => Array.from(document.querySelectorAll('.toast')).map((t) => t.textContent ?? '');

describe('Not selling lately', () => {
  it('lists each quiet item with its stock and the last day it sold, and says they never count as low', async () => {
    quiet.mockResolvedValue(quietItems);
    on(<NotSellingList branchId="b1" />);
    expect(await screen.findByText('Test Lamp 01')).toBeTruthy();
    expect(screen.getByText(/No sale here in the last 30 days/).textContent).toContain('never count as low stock');
    expect(screen.getByText('12 piece')).toBeTruthy();
    expect(screen.getByText('Never sold here')).toBeTruthy();
    expect(screen.getByText('Last sold 2 Sep 2026')).toBeTruthy();
    expect(quiet).toHaveBeenCalledWith('b1', false);
  });

  it('exports this shop with the Show hidden switch as it stands (issue #1311)', async () => {
    quiet.mockResolvedValue(quietItems);
    const run = { id: 'run-1', export_key: 'retail.export.not_selling', format: 'xlsx', status: 'queued', file_name: 'Not selling lately.xlsx' };
    const create = vi.spyOn(exportsClient, 'create').mockResolvedValue(run);
    const get = vi.spyOn(exportsClient, 'get').mockResolvedValue(run);
    try {
      on(<NotSellingList branchId="b1" />);
      await screen.findByText('Test Lamp 01');
      fireEvent.click(screen.getByLabelText('Show hidden'));
      fireEvent.click(screen.getByRole('button', { name: 'Export' }));
      fireEvent.click(await screen.findByRole('button', { name: /Excel/ }));
      await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
      expect(create).toHaveBeenCalledWith('retail.export.not_selling', 'xlsx', { branch_id: ['b1'], hidden: 'yes' });
    } finally {
      create.mockRestore();
      get.mockRestore();
    }
  });

  it('hides an item from the list with one tap and says so', async () => {
    quiet.mockResolvedValue(quietItems);
    hide.mockResolvedValue(undefined);
    on(<NotSellingList branchId="b1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Hide Test Hinge 02' }));
    await waitFor(() => expect(screen.queryByText('Test Hinge 02')).toBeNull());
    expect(hide).toHaveBeenCalledWith('b1', 'p2');
    await waitFor(() => expect(toasts()).toEqual(['Hidden "Test Hinge 02" until it sells again']));
  });

  it('asks before it retires an item, then switches it off', async () => {
    quiet.mockResolvedValue(quietItems);
    updateProduct.mockResolvedValue({ id: 'p1', active: false });
    on(<NotSellingList branchId="b1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Retire Test Lamp 01' }));
    expect(updateProduct).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Yes, retire it' }));
    await waitFor(() => expect(updateProduct).toHaveBeenCalledWith('p1', 3, { active: false }));
    await waitFor(() => expect(screen.queryByText('Test Lamp 01')).toBeNull());
  });

  it('offers no Retire for an item that still sells at another shop, and says where', async () => {
    quiet.mockResolvedValue(quietItems);
    on(<NotSellingList branchId="b1" />);
    expect(await screen.findByText('Still sells at Test Branch B.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retire Test Hinge 02' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Retire Test Lamp 01' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retire Test Lamp 01' }));
    expect(screen.getByText('Retire Test Lamp 01 at every shop?')).toBeTruthy();
  });

  it('lists the hidden items under Show hidden, and Unhide puts one back', async () => {
    quiet.mockImplementation((_b: string, hidden?: boolean) =>
      Promise.resolve(hidden ? { ...quietItems, items: [{ ...quietItems.items![1], hidden: true }] } : { ...quietItems, items: [quietItems.items![0]] }));
    unhide.mockResolvedValue(undefined);
    on(<NotSellingList branchId="b1" />);
    expect(await screen.findByText('Test Lamp 01')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Show hidden'));
    fireEvent.click(await screen.findByRole('button', { name: 'Unhide Test Hinge 02' }));
    await waitFor(() => expect(unhide).toHaveBeenCalledWith('b1', 'p2'));
    expect(quiet).toHaveBeenCalledWith('b1', true);
    await waitFor(() => expect(screen.queryByText('Test Hinge 02')).toBeNull());
    expect(screen.queryByRole('button', { name: /^Hide / })).toBeNull();
  });

  it('offers no Hide or Retire to a seller who may only read', async () => {
    quiet.mockResolvedValue({ ...quietItems, can_hide: false });
    on(<NotSellingList branchId="b1" />, ['retail.stock.read', 'retail.sale.create']);
    expect(await screen.findByText('Test Lamp 01')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Hide / })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Retire / })).toBeNull();
  });

  it('says so in one line when everything sold lately', async () => {
    quiet.mockResolvedValue({ ...quietItems, items: [] });
    on(<NotSellingList branchId="b1" />);
    expect(await screen.findByText('Everything here sold lately.')).toBeTruthy();
  });
});

describe('Suggested minimums', () => {
  it('are left out, never a red box, when the server has none for this person (issue #1774)', async () => {
    suggestions.mockRejectedValue(new RetailError('Not here.', 404));
    on(<SuggestedMinimums branchId="b1" />);
    await waitFor(() => expect(screen.queryByLabelText('Loading suggested minimums')).toBeNull());
    expect(suggestions).toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('still say a failure that is one', async () => {
    suggestions.mockRejectedValue(new RetailError('The suggestions could not be read.', 500));
    on(<SuggestedMinimums branchId="b1" />);
    expect((await screen.findByRole('alert')).textContent).toBe('The suggestions could not be read.');
  });

  it('shows what each item sold, its minimum now and the suggestion', async () => {
    suggestions.mockResolvedValue(suggested);
    on(<SuggestedMinimums branchId="b1" />);
    expect(await screen.findByText('Test Bulb 01')).toBeTruthy();
    expect(screen.getByText('7 piece')).toBeTruthy();
    expect(screen.getByText(/on the business level/)).toBeTruthy();
    expect(screen.getByText(/Minimums you typed yourself are left alone/)).toBeTruthy();
  });

  it('accepts all of them at once after asking, and says how many were set', async () => {
    suggestions.mockResolvedValue(suggested);
    accept.mockResolvedValue({ saved: 2, skipped: 0 });
    on(<SuggestedMinimums branchId="b1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Accept all 2' }));
    expect(accept).not.toHaveBeenCalled();
    expect(screen.getByText('Set 2 minimums at this shop?')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Yes, set them' }));
    await waitFor(() => expect(accept).toHaveBeenCalledWith('b1', [{ product_id: 's1', min_qty: '7.000' }, { product_id: 's2', min_qty: '1.000' }]));
    await waitFor(() => expect(toasts()).toEqual(['2 minimums set']));
    expect(await screen.findByText('No new suggestions.')).toBeTruthy();
  });

  it('accepts one at a time and leaves the rest', async () => {
    suggestions.mockResolvedValue(suggested);
    accept.mockResolvedValue({ saved: 1, skipped: 0 });
    on(<SuggestedMinimums branchId="b1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Accept 1 for Test Socket 02' }));
    await waitFor(() => expect(accept).toHaveBeenCalledWith('b1', [{ product_id: 's2', min_qty: '1.000' }]));
    await waitFor(() => expect(screen.queryByText('Test Socket 02')).toBeNull());
    expect(screen.getByText('Test Bulb 01')).toBeTruthy();
  });

  it('saves an edited minimum as the owner\'s own level', async () => {
    suggestions.mockResolvedValue(suggested);
    setBranch.mockResolvedValue({});
    on(<SuggestedMinimums branchId="b1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit the minimum of Test Bulb 01' }));
    fireEvent.change(screen.getByLabelText('Minimum piece'), { target: { value: '9' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(setBranch).toHaveBeenCalledWith('s1', 'b1', '9'));
    expect(accept).not.toHaveBeenCalled();
    await waitFor(() => expect(toasts()).toEqual(['Minimum set to 9']));
  });

  it('offers no Accept to a seller who may only read', async () => {
    suggestions.mockResolvedValue({ ...suggested, can_set: false });
    on(<SuggestedMinimums branchId="b1" />);
    expect(await screen.findByText('Test Bulb 01')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Accept/ })).toBeNull();
  });

  it('says how many were left as the owner set them', () => {
    expect(acceptedWords(1, 0)).toBe('1 minimum set');
    expect(acceptedWords(3, 2)).toBe('3 minimums set, 2 left as you set them');
    expect(acceptedWords(0, 1)).toBe('0 minimums set, 1 left as you set it');
  });
});
