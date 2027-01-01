// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { Me } from '../../../api/client';
import { mockMe } from '../../../api/retail-mock';
import { router } from '../../../app/router';
import { StaffContext } from '../context';
import { ViewPick, WORTH_VIEWS, viewsFor } from './page-views';

// Issue #1889: one page for what the stock is worth, its views in one control; the old address leads to its view with its search.

afterEach(cleanup);

const owner = mockMe('admin');
const costs = { ...mockMe('sales'), permissions: ['retail.stock.read', 'retail.cost.read', 'retail.sale.create'] } as Me;

const draw = (me: Me, now: string) => render(<StaffContext.Provider value={{ me, branch: '' }}><ViewPick views={WORTH_VIEWS} now={now} /></StaffContext.Provider>);

/** Where an address of the app's router leads, when its route sends it on. */
function movedTo(path: string, searchStr: string): string | undefined {
  const route = (router.routesByPath as unknown as Record<string, { options: { beforeLoad?: (a: unknown) => unknown } }>)[path];
  try {
    route?.options.beforeLoad?.({ location: { searchStr } });
  } catch (thrown) {
    return (thrown as { options?: { href?: string } }).options?.href;
  }
  return undefined;
}

describe('the views of What my stock is worth', () => {
  it('offers both views to the owner in one control, the one shown named on it', () => {
    draw(owner, 'shop');
    const control = screen.getByRole('button', { name: 'View: By shop or kind' });
    fireEvent.click(control);
    expect(screen.getByRole('button', { name: /By item/ })).toBeTruthy();
  });

  it('shows no control to a person who may use one view only, and keeps each view to its own rights', () => {
    draw(costs, 'item');
    expect(screen.queryByRole('button', { name: /^View:/ })).toBeNull();
    expect(viewsFor(costs, WORTH_VIEWS).map((v) => v.value)).toEqual(['item']);
    expect(viewsFor({ ...costs, permissions: ['retail.profit.read'] }, WORTH_VIEWS).map((v) => v.value)).toEqual(['shop']);
  });

  it('leads the old Stock value address to By item, its search kept, with no read of the server', () => {
    expect(movedTo('/staff/retail/valuation', '?branch=b-1')).toBe('/staff/retail/evaluation/items?branch=b-1');
    expect(movedTo('/staff/retail/valuation', '')).toBe('/staff/retail/evaluation/items');
  });
});
