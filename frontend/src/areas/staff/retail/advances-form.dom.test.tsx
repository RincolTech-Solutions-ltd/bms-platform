// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';
import { AdvanceForm } from './advances';
import { branch } from './cashbook-test-utils';

// Issue #1030's review: the real AdvanceForm (not a hand-built list) wires its party field with kinds and listed set to
// ADVANCE_KINDS (owner, staff, related_entity); a supplier must never be offered, through that real wiring, not a copy of it.

const parties = [
  { id: 'p1', name: 'Test Owner 01', kind: 'owner', active: true },
  { id: 'p2', name: 'Test Company 01', kind: 'related_entity', active: true },
  { id: 'p3', name: 'Test Vendor 01', kind: 'supplier', active: true },
];

afterEach(cleanup);

describe('the advance party field offers only owners, staff and related companies (issue #1030)', () => {
  it('leaves a supplier out of the real AdvanceForm, both party fields', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(['retail', 'cash-parties'], parties);
    render(
      <QueryClientProvider client={client}>
        <StaffContext.Provider value={{ me: mockMe('admin'), branch }}>
          <AdvanceForm branchId={branch} />
        </StaffContext.Provider>
      </QueryClientProvider>,
    );
    for (const label of [/^Who is the advance for\?/, /^Who took the money\?/]) {
      fireEvent.click(screen.getByRole('button', { name: label }));
      const opts = within(screen.getByRole('listbox')).getAllByRole('option').map((o) => o.textContent);
      expect(opts).toContain('Test Owner 01');
      expect(opts).toContain('Test Company 01');
      expect(opts).not.toContain('Test Vendor 01');
      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    }
  });
});
