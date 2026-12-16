// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { businessToday, daysBefore } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { ALL_BRANCHES } from '../../../auth/branch';
import { StaffContext } from '../context';
import { ExpensesReportScreen } from './expenses';

// Issue #1139: the Expenses report's view (By year, month and day, or Totals) is in the address (ADR-159), so Back from a record
// or a reload opens the same view. Fabricated figures.

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return { ...real, Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a> };
});

const today = businessToday();
const from = daysBefore(today, 30);

function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(['retail', 'expenses', undefined, from, today], []);
  client.setQueryData(['retail', 'expenses-report', undefined, from, today, 'category'], { items: [{ key: 'c1', label: 'Test Fuel', count: 2, total_minor: 5000 }], total_minor: 5000, count: 2 });
  return render(
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me: mockMe('admin'), branch: ALL_BRANCHES }}><ExpensesReportScreen /></StaffContext.Provider>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
});

describe('the Expenses report view in the address (issue #1139)', () => {
  it('opens grouped, and writes Totals into the address when its one small button is tapped (issue #1142)', () => {
    window.history.replaceState(null, '', '/staff/retail/expenses-report');
    show();
    expect(screen.queryByRole('radio', { name: 'By category' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show totals' }));
    expect(new URLSearchParams(window.location.search).get('view')).toBe('totals');
    expect(screen.getByRole('radio', { name: 'By category' })).toBeTruthy();
  });

  it('opens on Totals when the address says so (Back from a record, a reload)', () => {
    window.history.replaceState(null, '', '/staff/retail/expenses-report?view=totals');
    show();
    expect(screen.getByRole('radio', { name: 'By category' })).toBeTruthy();
    expect(screen.getByText('Test Fuel')).toBeTruthy();
  });
});
