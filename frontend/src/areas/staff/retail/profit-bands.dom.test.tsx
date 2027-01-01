// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { retail } from '../../../api/retail';
import { createMockRetail, mockMe } from '../../../api/retail-mock';
import { pickData } from '../../../test-utils/item-picker';
import { StaffContext } from '../context';
import { ProfitBandsSettings } from './profit-bands';

// The minimum profit bands editor on Retail settings (issue #1022, ADR-020 decision 5 as amended): a plain list of
// bands under retail.price.edit, validated the same way the server does (no gap before the first band, no two bands
// starting at the same cost). Issue #1064: each band shows the cost it runs to, and named sets attach to categories.
// Fabricated amounts.

beforeEach(() => {
  Object.assign(retail, createMockRetail());
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function open(me = mockMe('admin')) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me, branch: '00000000-0000-4000-8000-0000000000a1' }}>
        <ProfitBandsSettings />
      </StaffContext.Provider>
    </QueryClientProvider>,
  );
}

/** Opens a folded row of the bands (issue #1787). */
const unfold = (name: RegExp) => fireEvent.click(screen.getByRole('button', { name, expanded: false }));

describe('minimum profit bands (issue #1022)', () => {
  it('shows nothing to someone without retail.price.edit', () => {
    open(mockMe('sales'));
    expect(screen.queryByRole('form', { name: 'Minimum profit bands' })).toBeNull();
  });

  it('is a section that a link and the app\'s search can open (issue #1865)', () => {
    open();
    expect(document.getElementById('minimum-profit')?.getAttribute('data-tour')).toBe('profit-bands-settings');
  });

  it('starts empty, says today\'s rule applies, and adds and saves a band', async () => {
    open();
    await screen.findByRole('form', { name: 'Minimum profit bands' });
    expect(screen.getByText(/Every sale only needs to clear the item's cost/)).toBeTruthy();
    unfold(/^General None/);
    fireEvent.click(screen.getByRole('button', { name: 'Add a band' }));
    const from = screen.getByLabelText(/Band 1: cost from/) as HTMLInputElement;
    const profit = screen.getByLabelText(/Band 1: minimum profit/) as HTMLInputElement;
    fireEvent.change(from, { target: { value: '0' } });
    fireEvent.change(profit, { target: { value: '500' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profit bands' }));
    await waitFor(async () => expect((await retail.profitBands()).bands).toEqual([{ from_cost_minor: 0, min_profit_minor: 500 }]));
  });

  it('refuses two bands starting at the same cost', async () => {
    open();
    await screen.findByRole('form', { name: 'Minimum profit bands' });
    unfold(/^General None/);
    fireEvent.click(screen.getByRole('button', { name: 'Add a band' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add a band' }));
    fireEvent.change(screen.getByLabelText(/Band 1: cost from/), { target: { value: '0' } });
    fireEvent.change(screen.getByLabelText(/Band 1: minimum profit/), { target: { value: '500' } });
    fireEvent.change(screen.getByLabelText(/Band 2: cost from/), { target: { value: '0' } });
    fireEvent.change(screen.getByLabelText(/Band 2: minimum profit/), { target: { value: '2000' } });
    expect(screen.getByRole('alert').textContent).toBe('Two bands start at the same cost. Each band must start at its own cost.');
    expect(screen.getByRole('button', { name: 'Save profit bands' }).getAttribute('data-not-ready')).toBe('true');
  });

  it('refuses a table that does not start at 0', async () => {
    open();
    await screen.findByRole('form', { name: 'Minimum profit bands' });
    unfold(/^General None/);
    fireEvent.click(screen.getByRole('button', { name: 'Add a band' }));
    fireEvent.change(screen.getByLabelText(/Band 1: cost from/), { target: { value: '5000' } });
    fireEvent.change(screen.getByLabelText(/Band 1: minimum profit/), { target: { value: '500' } });
    expect(screen.getByRole('alert').textContent).toBe('The bands must cover every cost from 0 upward. Add a band that starts at 0.');
  });
});

const LIGHTING = '00000000-0000-4000-8000-0000000c0002';

describe('the cost each band runs to, and named sets (issue #1064)', () => {
  it('shows each band\'s "to" as the next start less one, and the last as and above', async () => {
    const read = await retail.profitBands();
    await retail.changeProfitBands(read.version ?? 0, {
      bands: [
        { from_cost_minor: 2001, min_profit_minor: 500 },
        { from_cost_minor: 0, min_profit_minor: 300 },
        { from_cost_minor: 5001, min_profit_minor: 2000 },
      ],
    });
    open();
    await screen.findByRole('form', { name: 'Minimum profit bands' });
    expect(screen.getByTestId('band-to-0').textContent).toBe('UGX 2,000');
    expect(screen.getByTestId('band-to-1').textContent).toBe('UGX 5,000');
    expect(screen.getByTestId('band-to-2').textContent).toBe('and above');
    // Typing a new start moves the "to" of the band below it at once: 0 to 2,000 is how the owner reads it.
    fireEvent.change(screen.getByLabelText(/Band 2: cost from/), { target: { value: '3001' } });
    expect(screen.getByTestId('band-to-0').textContent).toBe('UGX 3,000');
  });

  it('adds a named set, attaches a category and saves it under the same version', async () => {
    open();
    await screen.findByRole('form', { name: 'Minimum profit bands' });
    fireEvent.click(screen.getByRole('button', { name: 'Add a set' }));
    fireEvent.change(screen.getByLabelText(/Set name/), { target: { value: 'Bulbs' } });
    fireEvent.change(screen.getByLabelText(/Bulbs band 1: minimum profit/), { target: { value: '200' } });
    // Nothing is wrong in it any more, and no field in it was ever focused by this test: it folds.
    unfold(/^Bulbs UGX 200 Not used yet/);
    expect(screen.getByTestId('set-10000-to-0').textContent).toBe('and above');
    await pickData('Add a category', 'Lighting');
    expect(screen.getByRole('button', { name: 'Remove Lighting' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save profit bands' }));
    await waitFor(async () => {
      const saved = await retail.profitBands();
      expect(saved.version).toBe(2);
      expect(saved.sets).toEqual([
        expect.objectContaining({ name: 'Bulbs', bands: [{ from_cost_minor: 0, min_profit_minor: 200 }], category_ids: [LIGHTING], price_list_ids: [] }),
      ]);
    });
  });

  it('refuses a set called General and a set with no bands', async () => {
    open();
    await screen.findByRole('form', { name: 'Minimum profit bands' });
    fireEvent.click(screen.getByRole('button', { name: 'Add a set' }));
    fireEvent.change(screen.getByLabelText(/Set name/), { target: { value: 'general' } });
    expect(screen.getByRole('alert').textContent).toBe('Another set is already called general. Give each set its own name.');
    fireEvent.change(screen.getByLabelText(/Set name/), { target: { value: 'Wholesale' } });
    fireEvent.click(screen.getByRole('button', { name: 'Remove wholesale band 1' }));
    expect(screen.getByRole('alert').textContent).toBe('The Wholesale set has no bands. Add a band that starts at 0, or remove the set.');
    expect(screen.getByRole('button', { name: 'Save profit bands' }).getAttribute('data-not-ready')).toBe('true');
  });

  it('removes a saved set', async () => {
    const read = await retail.profitBands();
    await retail.changeProfitBands(read.version ?? 0, {
      bands: [],
      sets: [{ name: 'Bulbs', bands: [{ from_cost_minor: 0, min_profit_minor: 200 }], category_ids: [LIGHTING], price_list_ids: [] }],
    });
    open();
    await screen.findByRole('form', { name: 'Minimum profit bands' });
    unfold(/^Bulbs UGX 200/);
    fireEvent.click(screen.getByRole('button', { name: 'Remove the Bulbs set' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save profit bands' }));
    await waitFor(async () => expect((await retail.profitBands()).sets).toEqual([]));
  });
});

// Issue #1787: every band is folded behind a row that says what is set, and one line says what price lists go by.
describe('the folded bands', () => {
  const base = mockMe('admin');
  const LINE = 'These do not apply to wholesale and other price lists without a set of their own.';
  const save = async () => retail.changeProfitBands((await retail.profitBands()).version ?? 0, {
    bands: [{ from_cost_minor: 0, min_profit_minor: 500 }],
    sets: [{ name: 'Bulbs', bands: [{ from_cost_minor: 0, min_profit_minor: 300 }], category_ids: [LIGHTING], price_list_ids: [] }],
  });

  it('shows what is set and no field, and opens a row that has an error in it', async () => {
    await save();
    open();
    await screen.findByRole('button', { name: /^General UGX 500/, expanded: false });
    unfold(/^Bulbs UGX 300 For Lighting/);
    fireEvent.change(screen.getByLabelText(/^Band 1: cost from/), { target: { value: '5' } });
    expect(screen.getByRole('button', { name: /^General/, expanded: true })).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('must cover every cost from 0 upward');
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect((screen.getByLabelText(/^Band 1: cost from/) as HTMLInputElement).value).toBe('0');
  });

  it('says that price lists are not held to them, only where there are price lists', async () => {
    await save();
    open({ ...base, module_capabilities: { retail: ['price_lists'] } } as typeof base);
    expect(await screen.findByText(LINE)).toBeTruthy();
    cleanup();
    open({ ...base, module_capabilities: { retail: [] } } as unknown as typeof base);
    await screen.findByRole('form', { name: 'Minimum profit bands' });
    expect(screen.queryByText(LINE)).toBeNull();
  });
});
