// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { retailAnalytics } from '../../../api/retail-analytics';
import { mockMe } from '../../../api/retail-mock';
import { router as appRouter } from '../../../app/router';
import { otherDays } from '../../../app/ui/days-kit';
import { StaffContext } from '../context';
import { CreditControlPage } from './credit-control';
import { StockHealthPage } from './stock-health';

// Review of #1531, of the kind of issue #1166: on Credit control and Stock health the days button moves to the part it is for when the
// report arrives. The sheet of days a person has open then stays open, with the days typed. Every figure is invented.

const me = mockMe('admin');
const shop = me.branches?.[0]?.id ?? '';

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('the days sheet while the report arrives', () => {
  it.each([['creditControl', CreditControlPage], ['stockHealth', StockHealthPage]] as const)('%s keeps it open with the day typed, and the button works after it', async (call, Page) => {
    let arrive: (report: object) => void = () => undefined;
    const asked = vi.spyOn(retailAnalytics, call).mockImplementation((() => new Promise((done) => { arrive = done; })) as never);
    vi.spyOn(retailAnalytics, 'damageShare').mockImplementation(() => new Promise(() => undefined));
    const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff/retail'] }) });
    render(
      <RouterContextProvider router={router}>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <StaffContext.Provider value={{ me, branch: shop }}><Page /></StaffContext.Provider>
        </QueryClientProvider>
      </RouterContextProvider>,
    );
    const sheet = otherDays();
    fireEvent.change(within(sheet).getByLabelText('From'), { target: { value: '2026-10-05' } });
    await act(async () => {
      arrive({ currency: 'UGX', from: '2026-10-01', to: '2026-10-31', as_of: '2026-10-31' });
      await new Promise((r) => setTimeout(r, 50));
    });
    // The report is on the page, and its days button stands in its part.
    const button = document.querySelector('[data-tour="credit-range"], [data-tour="health-range"]');
    expect(button).toBeTruthy();
    expect(button?.closest('.rh-row')).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Choose the days' })).toBe(sheet);
    expect((within(sheet).getByLabelText('From') as HTMLInputElement).value).toBe('2026-10-05');
    fireEvent.click(within(sheet).getByRole('button', { name: 'Show these days' }));
    await waitFor(() => expect(asked).toHaveBeenLastCalledWith(expect.objectContaining({ from: '2026-10-05' })));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
