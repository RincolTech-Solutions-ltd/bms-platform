// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HELP_TIPS } from '../../../app/help-tips';

// FR-RET-120 (issue #1125, ADR-165): the business's low stock level on Retail settings, saved with the settings version, a whole
// number from 0 to 100000; the dashboard's Low stock tile says what it counts by; the item level's help tip says an empty level
// uses it. Fabricated figures.

const change = vi.fn();

vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return { ...real, retail: { changeCapabilities: (...args: unknown[]) => change(...args) } };
});

const { LowStockLevelSetting } = await import('./settings');
const { lowStockHint } = await import('./dashboard');

afterEach(() => {
  cleanup();
  change.mockReset();
});

function show(level: number | undefined) {
  const read = { capabilities: { profile: 'shops', low_stock_level: level }, version: 7 } as never;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <LowStockLevelSetting read={read} />
    </QueryClientProvider>,
  );
  return {
    input: screen.getByLabelText('Count an item as low at') as HTMLInputElement,
    save: screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement,
  };
}

describe('the business low stock level', () => {
  it('starts at 10 and says in plain words that an item level comes first', () => {
    const { input, save } = show(undefined);
    expect(input.value).toBe('10');
    expect(save.disabled).toBe(true);
    // The approved copy, exactly: two sentences and nothing more (review of #1128).
    expect(document.getElementById('low-stock-level-hint')?.textContent?.trim()).toBe("Count an item as low when this many or fewer are left. An item's own level comes first.");
    expect(input.getAttribute('inputmode')).toBe('numeric');
  });

  it('saves a new level with the settings version', async () => {
    change.mockResolvedValue({ capabilities: { profile: 'shops', low_stock_level: 2 }, version: 8 });
    const { input, save } = show(10);
    fireEvent.change(input, { target: { value: '2' } });
    fireEvent.click(save);
    await waitFor(() => expect(change).toHaveBeenCalledWith({ low_stock_level: 2 }, 7));
  });

  it('takes 0, and refuses a level that is not a whole number from 0 to 100000 before anything is sent', () => {
    const { input, save } = show(10);
    fireEvent.change(input, { target: { value: '0' } });
    expect(save.disabled).toBe(false);
    for (const bad of ['', '-1', '2.5', '100001', 'ten', '1e3', '0x10', '+5']) {
      fireEvent.change(input, { target: { value: bad } });
      expect(screen.getByRole('alert').textContent).toBe('Use a whole number from 0 to 100000.');
      expect(save.disabled).toBe(true);
    }
    expect(change).not.toHaveBeenCalled();
  });
});

describe('the selling window of the low count (FR-RET-139, issue #1289)', () => {
  it('starts at 30 days, saves a new window alone, and refuses one over 365', async () => {
    change.mockResolvedValue({ capabilities: { profile: 'shops', low_stock_level: 10, low_stock_selling_days: 14 }, version: 8 });
    const { save } = show(10);
    const days = screen.getByLabelText('Only if it sold in the last (days)') as HTMLInputElement;
    expect(days.value).toBe('30');
    expect(document.getElementById('low-stock-selling-days-hint')?.textContent).toContain('under Not selling on My stock');
    fireEvent.change(days, { target: { value: '366' } });
    expect(screen.getByRole('alert').textContent).toBe('Use a whole number of days from 0 to 365.');
    expect(save.disabled).toBe(true);
    fireEvent.change(days, { target: { value: '14' } });
    fireEvent.click(save);
    await waitFor(() => expect(change).toHaveBeenCalledWith({ low_stock_selling_days: 14 }, 7));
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
