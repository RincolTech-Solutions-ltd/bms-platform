// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StockRow } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';
import { StockLines, StockTable } from './stock';

// Issues #680 and #1395: My stock on a phone is a line per item, as on Prices and stock: the name, then "8 pieces" (a unit stored as
// "pc" too) and the two prices in columns; a tap opens the category, the item and Correct. A wide screen keeps the table with the new headers. Every name is invented.

vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  Link: ({ children, 'aria-label': label }: { children: ReactNode; 'aria-label'?: string }) => <a href="/item" aria-label={label}>{children}</a>,
}));

const rows: StockRow[] = [
  { product_id: 'p1', code: 'TE-1', description: 'Test extension cable 4 way', category: 'Extensions', unit: 'piece', qty: '8.000', negative: false, sell_minor: 8000, cost_minor: 6000 },
];

function screenAt(phone: boolean) {
  vi.stubGlobal('matchMedia', (media: string) => ({ matches: phone && media === '(max-width: 719px)', media, addEventListener: () => undefined, removeEventListener: () => undefined }));
}

function show(node: ReactNode) {
  const me = mockMe('admin');
  render(
    <QueryClientProvider client={new QueryClient()}>
      <StaffContext.Provider value={{ me, branch: me.branches?.[0]?.id ?? '' }}>{node}</StaffContext.Provider>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('My stock on a phone (issue #680)', () => {
  it('shows each item as a line, its figures named, that opens its category, the item and Correct', () => {
    screenAt(true);
    show(<StockLines data={rows} showCost correctable={{ branchId: 'b1' }} />);
    expect(screen.queryByRole('table')).toBeNull();
    const line = screen.getByRole('button', { name: /Test extension cable 4 way/ });
    expect(line.textContent).toContain('In stock 8 pieces');
    expect(line.textContent).toContain('Buying price UGX 6,000');
    expect(line.textContent).toContain('Selling price UGX 8,000');
    expect(screen.queryByRole('button', { name: /^Correct/ })).toBeNull();
    fireEvent.click(line);
    expect(line.getAttribute('aria-expanded')).toBe('true');
    const item = screen.getByRole('listitem');
    expect(within(item).getByText('Extensions')).toBeTruthy();
    expect(within(item).getByRole('link', { name: 'Open Test extension cable 4 way' })).toBeTruthy();
    const correct = within(item).getByRole('button', { name: 'Correct Test extension cable 4 way' });
    fireEvent.click(correct);
    expect(correct.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('correct-item')).toBeTruthy();
  });

  it('says a short unit code in full words, and one of a unit in the singular', () => {
    screenAt(true);
    show(<StockLines data={[{ ...rows[0], unit: 'pc' }, { ...rows[0], product_id: 'p2', description: 'Test plug', qty: '1.000' }]} showCost={false} />);
    expect(screen.getAllByRole('button').map((l) => /In stock (\d+ pieces?)/.exec(l.textContent ?? '')?.[1])).toEqual(['8 pieces', '1 piece']);
  });

  it('shows only the selling price to a seller who may not see buying prices, and no Correct', () => {
    screenAt(true);
    show(<StockLines data={[{ ...rows[0], cost_minor: undefined } as StockRow]} showCost={false} />);
    const line = screen.getByRole('button', { name: /Test extension cable/ });
    expect(line.textContent).toContain('Selling price UGX 8,000');
    expect(line.textContent).not.toContain('Buying');
    fireEvent.click(line);
    expect(screen.queryByRole('button', { name: /^Correct/ })).toBeNull();
  });

  it('keeps the table on a wide screen, with the new headers', () => {
    screenAt(false);
    show(<StockTable rows={rows} showCost />);
    // The two prices carry a help tip, a question mark after the words (issue #707).
    const headers = within(screen.getByRole('table')).getAllByRole('columnheader').map((h) => h.textContent?.replace(/\s*\?$/, ''));
    // Grouped by category, as the list starts, so the category is the group's header and not a column.
    expect(headers).toEqual(['Item', 'In stock', 'Average buying price', 'Selling price']);
    expect(screen.getByRole('button', { name: 'More about Average buying price' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'More about Selling price' })).toBeTruthy();
  });
});
