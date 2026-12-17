// @vitest-environment jsdom
import { Outlet, RouterProvider, createBrowserHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { act, cleanup, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import type { Me } from '../api/client';
import { mockMe } from '../api/retail-mock';
import { TourProvider } from './host';

// A new shop's first day (issue #1153, ADR-180): while the shop's first item or first sale is still to do, the staff shell holds
// every tour that would start by itself, so the screen's one next step is what the owner sees. Once both are done the welcome tour
// starts as before (ADR-025). Fabricated people only.

const owner = { ...mockMe('admin'), permissions: [...(mockMe('admin').permissions ?? []), 'core.settings.manage'], tours: {} } as Me;

let release: () => void = () => undefined;

function Shell() {
  const [hold, setHold] = useState(true);
  release = () => setHold(false);
  return (
    <TourProvider me={owner} saveProgress={false} hold={hold}>
      <Outlet />
    </TourProvider>
  );
}

afterEach(cleanup);

describe('the welcome tour waits for the first sale (issue #1153)', () => {
  it('does not start by itself while held, and starts once the hold is let go', async () => {
    window.history.replaceState(null, '', '/a');
    const root = createRootRoute({ component: Shell });
    const a = createRoute({ getParentRoute: () => root, path: '/a', component: () => <p>Test page A</p> });
    render(<RouterProvider router={createRouter({ routeTree: root.addChildren([a]), history: createBrowserHistory() })} />);
    expect(await screen.findByText('Test page A')).toBeTruthy();
    // The host starts a tour 400 ms after the page settles; well past that, nothing has started.
    await act(() => new Promise((resolve) => setTimeout(resolve, 900)));
    expect(screen.queryByText('Welcome to your business account')).toBeNull();
    act(() => release());
    expect(await screen.findByText('Welcome to your business account', {}, { timeout: 3000 })).toBeTruthy();
  });
});
