// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { businessToday } from '../../../api/business-day';
import { RetailError } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { OfflineProvider } from '../../../offline/offline-context';
import { testOffline } from '../../../offline/test-kit';
import { StaffContext } from '../context';
import { restoreDraft } from './idempotency';
import { branch } from './cashbook-test-utils';

const createCashParty = vi.fn();
const createAdvance = vi.fn();

vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return { ...real, retail: { ...real.retail, createCashParty: (...a: unknown[]) => createCashParty(...a), createAdvance: (...a: unknown[]) => createAdvance(...a) } };
});

const { AdvanceForm } = await import('./advances');

// Issue #1030's review: the real AdvanceForm (not a hand-built list) wires its party field with kinds and listed set to
// ADVANCE_KINDS (owner, staff, related_entity); a supplier must never be offered, through that real wiring, not a copy of it.

const parties = [
  { id: 'p1', name: 'Test Owner 01', kind: 'owner', active: true },
  { id: 'p2', name: 'Test Company 01', kind: 'related_entity', active: true },
  { id: 'p3', name: 'Test Vendor 01', kind: 'supplier', active: true },
];

afterEach(() => {
  cleanup();
  createCashParty.mockReset();
});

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

// Issue #1039, ADR-147, FR-RET-105: Advances' party field shares the add sheet, so a switched-off person typed again is
// offered back and switched on as the same party there too, through the real AdvanceForm.
describe('the advance party field offers a switched-off person back (issue #1039)', () => {
  it('switches the same party on and chooses it for the advance', async () => {
    createCashParty.mockRejectedValueOnce(new RetailError('Switched off.', 409, 'party_switched_off', {
      code: 'party_switched_off', existing_id: 'p9', existing_name: 'Test Staff 09', existing_kind: 'staff', may_switch_on: true,
    }));
    createCashParty.mockResolvedValueOnce({ id: 'p9', name: 'Test Staff 09', kind: 'staff', active: true });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(['retail', 'cash-parties'], [...parties, { id: 'p9', name: 'Test Staff 09', kind: 'staff', active: false }]);
    render(
      <QueryClientProvider client={client}>
        <StaffContext.Provider value={{ me: mockMe('admin'), branch }}>
          <AdvanceForm branchId={branch} />
        </StaffContext.Provider>
      </QueryClientProvider>,
    );
    const field = () => screen.getByRole('button', { name: /^Who is the advance for\?/ });
    fireEvent.click(field());
    expect(within(screen.getByRole('listbox')).getAllByRole('option').map((o) => o.textContent)).not.toContain('Test Staff 09');
    fireEvent.click(screen.getByRole('option', { name: '+ Add a person or company' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'test staff 09' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add to the list' }));
    await waitFor(() => expect(screen.getByText('Test Staff 09 is already in the list, but switched off.')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Switch on and choose' }));
    await waitFor(() => expect(createCashParty).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'test staff 09', switch_on: true })));
    await waitFor(() => expect(field().textContent).toContain('Test Staff 09'));
  });
});

// Issue #1766: the refused advance is taken off after the fixed one is saved. A phone that cannot write that leaves it, and nothing breaks.
it('saves a fixed advance also when the phone cannot take the refused one off', async () => {
  const me = mockMe('admin');
  const offline = testOffline(me, { online: true })!;
  const entry = { kind: 'advance', path: '/api/v1/retail/advances', body: { client_ref: 'ref-1' }, words: 'Advance, Test' };
  await offline.engine.queue({ id: 'k-old', scope: offline.scope, key: 'k-old', occurredAt: '2026-10-22T08:00:00Z', branchId: branch, branchName: 'Test Branch A', totalMinor: 500, lines: [], provisionalNo: 'OFF-1', state: 'failed', attempts: 1, nextAttemptAt: 0, entry } as never);
  const full = Promise.reject(new Error('The phone is full.'));
  const heard = vi.spyOn(full, 'catch');
  const takeBack = vi.spyOn(offline.engine, 'takeBack').mockReturnValue(full);
  createAdvance.mockResolvedValue({ id: 'adv-1', principal_minor: 500 });
  sessionStorage.clear();
  restoreDraft(`advance:${me.user_id ?? ''}:${branch}`, { date: businessToday(), partyId: 'p1', takenById: '', principal: '500', purpose: '', clientRef: 'ref-1' });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['retail', 'cash-parties'], parties);
  const onSaved = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch }}>
        <OfflineProvider value={offline}><AdvanceForm branchId={branch} onSaved={onSaved} /></OfflineProvider>
      </StaffContext.Provider>
    </QueryClientProvider>,
  );
  fireEvent.submit(document.querySelector('form')!);
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(takeBack).toHaveBeenCalledWith('k-old', 'fixed');
  expect(heard).toHaveBeenCalled();
});
