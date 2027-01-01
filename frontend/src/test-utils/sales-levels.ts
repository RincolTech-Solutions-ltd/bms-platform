import { fireEvent, screen, waitFor } from '@testing-library/react';
import { keep } from '../areas/staff/retail/remembered';
import { chainUser } from '../areas/staff/retail/sales-chain-state';

// All sales opens day by day and Credit sales buyer by buyer (issue #1509). A test of the levels starts as a person who chose them does.

/** All sales opens by its levels for this person, as after they chose a level in Group by. */
export const salesByLevels = (me: Parameters<typeof chainUser>[0]) => keep(chainUser(me), 'sales.by', 'levels');

/** Credit sales opens on All credit sales, by its levels; an order of the steps the address names stays in it. */
export function creditByLevels() {
  const order = new URLSearchParams(window.location.search).get('order');
  window.history.replaceState(null, '', `/?show=all${order ? `&order=${order}` : ''}`);
}

/**
 * The order of the steps for this visit, in the address (issue #1868), the rest of the address kept. All sales and All credit sales
 * stand on their steps for everyone (issue #1873), and the steps never read an order a phone kept.
 */
export function stepsInOrder(levels: readonly string[]) {
  const at = new URL(window.location.href);
  at.searchParams.set('order', levels.join('.'));
  window.history.replaceState(window.history.state, '', `${at.pathname}${at.search}`);
}

/** Another choice in the Show menu of Credit sales, named as it is now. */
export function pickShow(now: string, next: string) {
  fireEvent.click(screen.getByRole('button', { name: `Show: ${now}` }));
  fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${next}`) }));
}

/** The full order of the levels: Group by (behind Filter, issue #1873), then More choices. */
export async function openGroupOrder() {
  if (!screen.queryByRole('button', { name: /^Group by: / })) await openFilters();
  fireEvent.click(await screen.findByRole('button', { name: /^Group by: / }));
  fireEvent.click(await screen.findByRole('button', { name: /^More choices/ }));
}

/** The filters of All sales, in their sheet. */
export const openFilters = async () => fireEvent.click(await screen.findByRole('button', { name: /^Filter(, \d+ on)?$/ }));
/** The sheet shut again, so the list can be read. A choice that takes a history step of its own has shut it already. */
export async function shutFilters() {
  const done = screen.queryByRole('button', { name: 'Show the sales' });
  if (done) fireEvent.click(done);
  await waitFor(() => {
    if (screen.queryByRole('dialog', { name: 'Filter' }) || (window.history.state as { overlay?: number } | null)?.overlay) throw new Error('the filters are still open');
  });
}
