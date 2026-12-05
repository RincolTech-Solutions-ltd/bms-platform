// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { retail } from '../../../api/retail';
import { createMockRetail, mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';
import { ProfitBandsSettings } from './profit-bands';

// The minimum profit bands editor on Retail settings (issue #1022, ADR-020 decision 5 as amended): a plain list of
// bands under retail.price.edit, validated the same way the server does (no gap before the first band, no two bands
// starting at the same cost). Fabricated amounts.

beforeEach(() => {
  Object.assign(retail, createMockRetail());
});

afterEach(() => {
  cleanup();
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

describe('minimum profit bands (issue #1022)', () => {
  it('shows nothing to someone without retail.price.edit', () => {
    open(mockMe('sales'));
    expect(screen.queryByRole('form', { name: 'Minimum profit bands' })).toBeNull();
  });

  it('starts empty, says today\'s rule applies, and adds and saves a band', async () => {
    open();
    await screen.findByRole('form', { name: 'Minimum profit bands' });
    expect(screen.getByText(/Every sale only needs to clear the item's cost/)).toBeTruthy();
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
    fireEvent.click(screen.getByRole('button', { name: 'Add a band' }));
    fireEvent.change(screen.getByLabelText(/Band 1: cost from/), { target: { value: '5000' } });
    fireEvent.change(screen.getByLabelText(/Band 1: minimum profit/), { target: { value: '500' } });
    expect(screen.getByRole('alert').textContent).toBe('The bands must cover every cost from 0 upward. Add a band that starts at 0.');
  });
});
