// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { businessToday, daysBefore, retail } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';
import { CashSummary } from './cash-summary';

// Issue #1007: the Cash summary opens on the one day an entry was made for, from `?day=`. Fabricated data.

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return { ...real, Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a> };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

function open() {
  const me = mockMe('admin');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch: me.branches?.[0]?.id ?? '' }}><CashSummary /></StaffContext.Provider>
    </QueryClientProvider>,
  );
}

describe('the Cash summary opened on a day', () => {
  it('asks for that one day when the address names it', async () => {
    const day = daysBefore(businessToday(), 1);
    window.history.replaceState(null, '', `/staff/retail/cash-summary?day=${day}`);
    const daily = vi.spyOn(retail, 'cashDaily');
    open();
    await waitFor(() => expect(daily).toHaveBeenCalled());
    expect(daily).toHaveBeenCalledWith(expect.objectContaining({ from: day, to: day }));
  });

  it('opens on today without it (issue #1511), and ignores a day that is not a day or is in the future', async () => {
    const today = businessToday();
    for (const bad of ['', 'not-a-day', daysBefore(today, -3)]) {
      cleanup();
      window.history.replaceState(null, '', bad === '' ? '/staff/retail/cash-summary' : `/staff/retail/cash-summary?day=${bad}`);
      const daily = vi.spyOn(retail, 'cashDaily');
      open();
      await waitFor(() => expect(daily).toHaveBeenCalled());
      expect(daily).toHaveBeenCalledWith(expect.objectContaining({ from: today, to: today }));
      daily.mockRestore();
    }
    expect(screen).toBeTruthy();
  });
});
