// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Loading } from '../components/states';
import { meWithEverything } from '../test-utils/retail-route';
import { OfflineProvider } from './offline-context';
import { testOffline } from './test-kit';

// Issue #1864, review of PR 1885: with no internet a Loading says that this is not on the phone only once the phone's own copies have been read, the
// items (the picture grid, Change the items) as much as the figures, so it never says it for a moment before they show.

beforeEach(() => {
  onlineManager.setOnline(false);
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
});
afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  vi.restoreAllMocks();
});

const open = (loading: { catalogueLoading?: boolean; readsLoading?: boolean }) => {
  const offline = testOffline(meWithEverything('admin'), { online: false });
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <OfflineProvider value={offline && { ...offline, ...loading }}><Loading /></OfflineProvider>
    </QueryClientProvider>,
  );
};

describe('a loading state with no internet', () => {
  it('waits while the items kept on the phone are still being read', () => {
    open({ catalogueLoading: true });
    expect(screen.queryByTestId('nothing-here')).toBeNull();
    expect(document.querySelector('.loading')?.textContent).toBe('Loading');
  });

  it('waits while the figures kept on the phone are still being read', () => {
    open({ readsLoading: true });
    expect(screen.queryByTestId('nothing-here')).toBeNull();
  });

  it('says it once both have been read', () => {
    open({ catalogueLoading: false, readsLoading: false });
    expect(screen.getByTestId('nothing-here').textContent).toMatch(/no internet/);
  });
});
