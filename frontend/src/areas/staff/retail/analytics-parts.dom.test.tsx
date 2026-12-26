// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Margins, StockHealth } from '../../../api/retail-analytics';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';
import { MarginsView } from './margins';
import { StockHealthView } from './stock-health';

// Issue #1512: Margins and Stock health show one part at a time by a chip, with the server's count; All shows every part. Every name and
// figure is invented.

vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  Link: ({ children }: { children: ReactNode }) => <a href="/record">{children}</a>,
}));

const me = mockMe('admin');
const show = (view: ReactNode) => render(<StaffContext.Provider value={{ me, branch: me.branches?.[0]?.id ?? '' }}>{view}</StaffContext.Provider>);
const headings = () => screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
const chips = () => screen.getAllByRole('radio').map((c) => c.textContent);
const tap = (name: RegExp) => fireEvent.click(screen.getByRole('radio', { name }));

afterEach(cleanup);

describe('Margins', () => {
  const data = {
    from: '2026-12-01', to: '2026-12-20', currency: 'UGX', target_bp: 2000, totals: { sales_minor: 9000, cost_minor: 6000, profit_minor: 3000, margin_bp: 3333 },
    below_target: { total: 7, items: [] }, price_changes: { total: 0, items: [] }, by_product: [], by_category: [],
  } as unknown as Margins;

  it('opens on the profit, with every part under All, and one part by its chip', () => {
    show(<MarginsView data={data} />);
    expect(document.querySelector('.key-figure-value')?.textContent).toBe('UGX 3,000');
    expect(chips()).toEqual(['All', 'Below 20% 7', 'Price changes 0', 'By item', 'By category']);
    expect(headings()).toHaveLength(4);
    tap(/^Price changes/);
    expect(headings()).toEqual(['Price changes']);
    tap(/^All/);
    expect(headings()).toHaveLength(4);
  });
});

describe('Stock health', () => {
  const data = {
    from: '2026-12-01', to: '2026-12-20', currency: 'UGX', velocity_days: 30, lead_days: 14, cover_days: 30, cover: { total: 12, items: [] }, reorder: { total: 5, items: [] },
    dead_stock: { days: 90, items_total: 3, branches: [], items: [] }, slow_movers: { days: 90, slow_months: 4, total: 2, items: [] }, shrinkage: [],
  } as unknown as StockHealth;

  it('counts each part as the server does and shows the one chosen', () => {
    show(<StockHealthView data={data} nameOf={() => 'Test Shop'} />);
    expect(chips()).toEqual(['All', 'To buy now 5', 'How long it lasts 12', 'Slow movers 2', 'Not sold 3', 'Used or lost']);
    expect(headings()).toHaveLength(5);
    tap(/^To buy now/);
    expect(headings()).toEqual(['To buy now: 5 items']);
    tap(/^Not sold/);
    expect(headings()).toEqual(['Dead stock: no sale in 90 days']);
  });

  it('lets the page hold the part, so that other days keep it', () => {
    const pick = vi.fn();
    show(<StockHealthView data={data} nameOf={() => 'Test Shop'} chosen={['slow', pick]} />);
    expect(headings()).toHaveLength(1);
    tap(/^All/);
    expect(pick).toHaveBeenCalledWith('all');
  });
});
