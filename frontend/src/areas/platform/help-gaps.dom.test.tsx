// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { router as appRouter } from '../../app/router';

// Questions with no answer (issue #1242, ADR-189, FR-HLP-25): the operator's list of what Ask BMS could not answer from an
// article, most asked first, each with how often, in how many businesses and whether a screen was suggested. Fabricated words.

const gaps = vi.hoisted(() => vi.fn());
vi.mock('../../api/help', async (original) => ({ ...(await original<typeof import('../../api/help')>()), helpGaps: gaps }));

const { HelpGapsPage, gapLine } = await import('./help-gaps');

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function show() {
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/platform/help-gaps'] }) });
  render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <HelpGapsPage />
      </QueryClientProvider>
    </RouterContextProvider>,
  );
}

describe('Questions with no answer', () => {
  it('lists the week\'s questions most asked first, with how often and where', async () => {
    gaps.mockResolvedValue({
      from: '2026-12-11T00:00:00Z',
      to: '2026-12-18T00:00:00Z',
      items: [
        { words: 'how do i download my data to excel', asked: 5, businesses: 3, app_map: 5 },
        { words: 'where are my margins _', asked: 1, businesses: 1, app_map: 0 },
      ],
    });
    show();
    const list = await screen.findByRole('list', { name: 'Questions with no answer' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows[0]?.textContent).toContain('how do i download my data to excel');
    expect(rows[0]?.textContent).toContain('Asked 5 times in 3 businesses, a screen suggested each time');
    expect(rows[1]?.textContent).toContain('Asked once in 1 business, no screen suggested');
    expect(gaps).toHaveBeenCalledWith(7);
  });

  it('says so when every question was answered', async () => {
    gaps.mockResolvedValue({ from: '', to: '', items: [] });
    show();
    expect(await screen.findByText('Every question was answered by an article.')).toBeTruthy();
    expect(gapLine({ words: 'x', asked: 4, businesses: 2, app_map: 1 })).toBe('Asked 4 times in 2 businesses, a screen suggested once');
  });
});
