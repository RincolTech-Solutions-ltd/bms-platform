// @vitest-environment jsdom
import { Outlet, RouterProvider, createBrowserHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { mockMe } from '../api/retail-mock';
import { TourProvider, useTour } from './host';
import type { Tour } from './model';

// The tour card is an overlay (issue #1075, ADR-159): Back closes it first. A tour that opens another page for its next step
// takes its card's step off first and pushes it again over that page (review of 3b52dde), so Back there closes the card and
// stays on the page, the next Back returns to where the tour started, and no step that goes nowhere is left. Fabricated.

const me = mockMe('admin');
const TOUR: Tour = {
  id: 'test-two-pages', version: 1, title: 'Test tour', audience: () => true, autoStart: false,
  steps: [
    { id: 'one', route: '/a', title: 'Test step one', body: 'On page A.' },
    { id: 'two', route: '/b', title: 'Test step two', body: 'On page B.' },
  ],
};

function Start() {
  const { start } = useTour();
  return <button type="button" onClick={() => start(TOUR)}>Start the test tour</button>;
}

function app() {
  window.history.replaceState(null, '', '/a');
  const root = createRootRoute({ component: () => <TourProvider me={me} saveProgress={false}><Start /><Outlet /></TourProvider> });
  const a = createRoute({ getParentRoute: () => root, path: '/a', component: () => <p>Test page A</p> });
  const b = createRoute({ getParentRoute: () => root, path: '/b', component: () => <p>Test page B</p> });
  const router = createRouter({ routeTree: root.addChildren([a, b]), history: createBrowserHistory() });
  render(<RouterProvider router={router} />);
  return router;
}

afterEach(cleanup);

describe('Back with a tour open (issue #1075)', () => {
  it('closes the tour first on the page it opened, then the next Back returns to where it started, with no dead step left', async () => {
    const router = app();
    fireEvent.click(await screen.findByRole('button', { name: 'Start the test tour' }));
    expect(await screen.findByText('Test step one')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Test step two')).toBeTruthy();
    await waitFor(() => expect(router.state.location.pathname).toBe('/b'));
    window.history.back();
    await waitFor(() => expect(screen.queryByText('Test step two')).toBeNull());
    expect(router.state.location.pathname).toBe('/b');
    window.history.back();
    await waitFor(() => expect(router.state.location.pathname).toBe('/a'));
    expect(await screen.findByText('Test page A')).toBeTruthy();
  });

  it('closes on Back on its first page, leaving the page as it was', async () => {
    const router = app();
    fireEvent.click(await screen.findByRole('button', { name: 'Start the test tour' }));
    expect(await screen.findByText('Test step one')).toBeTruthy();
    window.history.back();
    await waitFor(() => expect(screen.queryByText('Test step one')).toBeNull());
    expect(router.state.location.pathname).toBe('/a');
  });
});
