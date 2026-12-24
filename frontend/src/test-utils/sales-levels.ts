import { fireEvent, screen } from '@testing-library/react';
import { keep } from '../areas/staff/retail/remembered';
import { chainUser } from '../areas/staff/retail/sales-chain-state';

// All sales opens day by day and Credit sales buyer by buyer (issue #1509). A test of the levels starts as a person who chose them does.

/** All sales opens by its levels for this person, as after they chose a level in Group by. */
export const salesByLevels = (me: Parameters<typeof chainUser>[0]) => keep(chainUser(me), 'sales.by', 'levels');

/** Credit sales opens on All credit sales, by its levels. */
export const creditByLevels = () => window.history.replaceState(null, '', '/?show=all');

/** Another choice in the Show menu of Credit sales, named as it is now. */
export function pickShow(now: string, next: string) {
  fireEvent.click(screen.getByRole('button', { name: `Show: ${now}` }));
  fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${next}`) }));
}

/** The full order of the levels: Group by, then More choices. */
export async function openGroupOrder() {
  fireEvent.click(await screen.findByRole('button', { name: /^Group by: / }));
  fireEvent.click(await screen.findByRole('button', { name: /^More choices/ }));
}

/** The filters of All sales, in their sheet. */
export const openFilters = async () => fireEvent.click(await screen.findByRole('button', { name: /^Filter(, \d+ on)?$/ }));
/** The sheet shut again, so the list can be read. */
export const shutFilters = () => fireEvent.click(screen.getByRole('button', { name: 'Show the sales' }));
