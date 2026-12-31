// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { LineTable } from './LineTable';

// The lines of a saved record (issue #1795, docs/ui-rules.md rule 53). How it looks on a phone is read in Chromium, layout/phone-faults.layout.test.ts.

afterEach(cleanup);

const lines = [{ id: 'l1', name: 'Test pen', qty: '2 pieces', price: 'UGX 1,000', got: '1 piece', total: 'UGX 2,000' }];

it('is one table for a screen reader at every width, each cell under its heading', () => {
  render(
    <LineTable
      rows={lines}
      keyOf={(l) => l.id}
      foot="Order total"
      columns={[
        { head: 'Item', is: 'item', cell: (l) => l.name },
        { head: 'Ordered', is: 'qty', cell: (l) => l.qty },
        { head: 'Received', is: 'more', num: true, cell: (l) => l.got },
        false,
        { head: 'Cost of one', is: 'price', cell: (l) => l.price },
        { head: 'Total', is: 'total', cell: (l) => l.total, sum: 'UGX 2,000' },
      ]}
    />,
  );
  expect(screen.getAllByRole('table')).toHaveLength(1);
  expect(screen.getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Item', 'Ordered', 'Received', 'Cost of one', 'Total']);
  const [, row, foot] = screen.getAllByRole('row');
  const cells = within(row as HTMLElement).getAllByRole('cell');
  // The order it is read in is the order of the headings; a phone only places the total higher.
  expect(cells.map((c) => c.textContent)).toEqual(['Test pen', '2 pieces', '1 piece', 'UGX 1,000', 'UGX 2,000']);
  // On a phone what is not the item, the quantity, the price or the total says its own name; an amount is one piece.
  expect(cells.map((c) => c.getAttribute('data-label'))).toEqual([null, null, 'Received', null, null]);
  expect(cells[4]?.querySelector('.amount')?.textContent).toBe('UGX 2,000');
  expect([...(foot as HTMLElement).children].map((c) => [c.textContent, c.getAttribute('colspan')])).toEqual([['Order total', '4'], ['UGX 2,000', null]]);
});
