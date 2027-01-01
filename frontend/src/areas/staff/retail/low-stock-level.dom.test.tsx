// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockMe } from '../../../api/retail-mock';
import { HELP_TIPS } from '../../../app/help-tips';
import { StaffContext } from '../context';

// FR-RET-120 (issue #1125, ADR-165): the business's low stock level on Retail settings, saved with the settings version, a whole
// number from 0 to 100000; the dashboard's Low stock tile says what it counts by; the item level's help tip says an empty level
// uses it. Issue #1866: each number saves when it is changed, with no Save button, and My stock's Low stock changes the same number
// in one line. Fabricated figures.

const change = vi.fn();
const capabilities = vi.fn();

vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return { ...real, retail: { changeCapabilities: (...args: unknown[]) => change(...args), capabilities: () => capabilities() } };
});

const { LowStockLevelSetting } = await import('./settings');
const { LowStockLine } = await import('./stock-minimum');
const { lowStockHint } = await import('./dashboard');

afterEach(() => {
  cleanup();
  change.mockReset();
  capabilities.mockReset();
});

function withClient(node: ReactNode, read: unknown, me = mockMe('admin')) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['retail', 'capabilities'], read);
  render(
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch: null }}>{node}</StaffContext.Provider>
    </QueryClientProvider>,
  );
}

function show(level: number | undefined) {
  const read = { capabilities: { profile: 'shops', low_stock_level: level }, version: 7 } as never;
  withClient(<LowStockLevelSetting read={read} />, read);
  return screen.getByLabelText('Count an item as low at') as HTMLInputElement;
}

describe('the business low stock level', () => {
  it('starts at 10, says in plain words that an item level comes first, and has no Save button', () => {
    const input = show(undefined);
    expect(input.value).toBe('10');
    // The approved copy, exactly: two sentences and nothing more (review of #1128).
    expect(document.getElementById('low-stock-level-hint')?.textContent?.trim()).toBe("Count an item as low when this many or fewer are left. An item's own level comes first.");
    expect(input.getAttribute('inputmode')).toBe('numeric');
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    // Search leads here by the section's id (issue #1866).
    expect(input.closest('fieldset')?.id).toBe('low-stock');
  });

  it('saves a new level with the settings version when the box is left, and only the level', async () => {
    change.mockResolvedValue({ capabilities: { profile: 'shops', low_stock_level: 2 }, version: 8 });
    const input = show(10);
    fireEvent.change(input, { target: { value: '2' } });
    fireEvent.blur(input);
    await waitFor(() => expect(change).toHaveBeenCalledWith({ low_stock_level: 2 }, 7));
    expect(change).toHaveBeenCalledTimes(1);
  });

  it('saves on Enter, and leaving the box unchanged sends nothing', async () => {
    change.mockResolvedValue({ capabilities: { profile: 'shops', low_stock_level: 4 }, version: 8 });
    const input = show(10);
    input.focus();
    fireEvent.blur(input);
    expect(change).not.toHaveBeenCalled();
    input.focus();
    fireEvent.change(input, { target: { value: '4' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(change).toHaveBeenCalledWith({ low_stock_level: 4 }, 7));
  });

  it('takes 0, and refuses a level that is not a whole number from 0 to 100000 before anything is sent', async () => {
    change.mockResolvedValue({ capabilities: { profile: 'shops', low_stock_level: 0 }, version: 8 });
    const input = show(10);
    for (const bad of ['', '-1', '2.5', '100001', 'ten', '1e3', '0x10', '+5']) {
      fireEvent.change(input, { target: { value: bad } });
      expect(screen.getByRole('alert').textContent).toBe('Use a whole number from 0 to 100000.');
      fireEvent.blur(input);
    }
    expect(change).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: '0' } });
    fireEvent.blur(input);
    await waitFor(() => expect(change).toHaveBeenCalledWith({ low_stock_level: 0 }, 7));
  });
});

describe('the selling window of the low count (FR-RET-139, issue #1289)', () => {
  it('starts at 30 days, saves a new window alone, and refuses one over 365', async () => {
    change.mockResolvedValue({ capabilities: { profile: 'shops', low_stock_level: 10, low_stock_selling_days: 14 }, version: 8 });
    show(10);
    const days = screen.getByLabelText('Only if it sold in the last (days)') as HTMLInputElement;
    expect(days.value).toBe('30');
    expect(document.getElementById('low-stock-selling-days-hint')?.textContent).toContain('under Not selling on My stock');
    fireEvent.change(days, { target: { value: '366' } });
    expect(screen.getByRole('alert').textContent).toBe('Use a whole number of days from 0 to 365.');
    fireEvent.blur(days);
    expect(change).not.toHaveBeenCalled();
    fireEvent.change(days, { target: { value: '14' } });
    fireEvent.blur(days);
    await waitFor(() => expect(change).toHaveBeenCalledWith({ low_stock_selling_days: 14 }, 7));
  });
});

describe('the low stock number on My stock (issue #1866)', () => {
  const read = (own: number, level = 10) => ({ capabilities: { profile: 'shops', low_stock_level: level, low_stock_own_levels: own }, version: 7 });

  function line(own: number, me = mockMe('admin')) {
    const data = read(own);
    capabilities.mockResolvedValue(data);
    withClient(<LowStockLine />, data, me);
  }

  it('says the number in one line with Change, and saves a new one in two taps', async () => {
    change.mockResolvedValue(read(0, 6));
    line(0);
    expect(screen.getByTestId('low-at').textContent).toBe('Low at 10 or fewer' + 'Change');
    fireEvent.click(screen.getByRole('button', { name: 'Change' }));
    const input = screen.getByLabelText('Low at') as HTMLInputElement;
    expect(input.value).toBe('10');
    // No items with their own level: nothing more is offered.
    expect(screen.queryByRole('checkbox')).toBeNull();
    capabilities.mockResolvedValue(read(0, 6));
    fireEvent.change(input, { target: { value: '6' } });
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(change).toHaveBeenCalledWith({ low_stock_level: 6 }, 7));
    await waitFor(() => expect(screen.getByTestId('low-at').textContent).toBe('Low at 6 or fewer' + 'Change'));
  });

  it('says out of stock at 0, and Done with the same number closes without a save', () => {
    line(0);
    fireEvent.click(screen.getByRole('button', { name: 'Change' }));
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(change).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Change' })).toBeTruthy();
    cleanup();
    const data = read(0, 0);
    capabilities.mockResolvedValue(data);
    withClient(<LowStockLine />, data);
    expect(screen.getByTestId('low-at').textContent).toContain('Low when none are left');
  });

  it('keeps the items with their own level unless the number for all of them is ticked', async () => {
    change.mockResolvedValue(read(0, 5));
    line(3);
    fireEvent.click(screen.getByRole('button', { name: 'Change' }));
    const all = screen.getByRole('checkbox', { name: 'Also for the 3 items with their own level' }) as HTMLInputElement;
    expect(all.checked).toBe(false);
    fireEvent.change(screen.getByLabelText('Low at'), { target: { value: '5' } });
    fireEvent.click(all);
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(change).toHaveBeenCalledWith({ low_stock_level: 5, low_stock_level_for_all: true }, 7));
  });

  it('only tells a catalogue manager of one shop that the items keep their level, and refuses a bad number', () => {
    const admin = mockMe('admin');
    const scopes = { ...admin.permission_scopes, 'retail.catalogue.manage': { all_branches: false, branch_ids: ['b1'] } };
    line(1, { ...admin, permission_scopes: scopes });
    fireEvent.click(screen.getByRole('button', { name: 'Change' }));
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.getByText('The 1 item with its own level keeps it.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Low at'), { target: { value: '2.5' } });
    expect(screen.getByRole('alert').textContent).toBe('Use a whole number from 0 to 100000.');
    expect((screen.getByRole('button', { name: 'Done' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('is not there for whoever may not change the settings', () => {
    line(2, mockMe('sales'));
    expect(screen.queryByTestId('low-at')).toBeNull();
    expect(capabilities).not.toHaveBeenCalled();
  });
});

describe('where the level is explained', () => {
  it('names the level on the Low stock tile, or the own minimum and out of stock at 0', () => {
    expect(lowStockHint('2.000')).toBe('at their minimum, or 2 or fewer without one');
    expect(lowStockHint(undefined)).toBe('at their minimum, or 10 or fewer without one');
    expect(lowStockHint('0.000')).toBe('at their minimum, or out of stock without one');
  });

  it('tells the item level help tip what an empty level does, at or below the number', () => {
    expect(HELP_TIPS.lowStockLevel.text).toContain('When stock is at or below this number');
    expect(HELP_TIPS.lowStockLevel.text).toContain('Left empty, the item counts as low at the number set for your business in Retail settings.');
  });
});
