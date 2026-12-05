// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import type { CashParty } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';

// Issue #1030, ADR-138: the beneficiary (and other cash party) field is the shared data picker, the same as the Item field:
// every active party A to Z on open, typing filters case blind, "+ Add a <thing>" at the end of the list in the shared add
// sheet, a "No beneficiary" row for an optional field, and a party switched off since is left off the list unless it is the
// one already chosen (an old expense keeps naming its beneficiary). Fabricated names.

const createCashParty = vi.fn();

vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return {
    ...real,
    retail: { ...real.retail, createCashParty: (...a: unknown[]) => createCashParty(...a) },
  };
});

const { PartyPicker } = await import('./party-picker');

const PARTIES: CashParty[] = [
  { id: 'p1', name: 'Beta Hardware', kind: 'other', active: true },
  { id: 'p2', name: 'Alpha Transport Ltd', kind: 'other', active: true },
  { id: 'p3', name: 'Test Old Beneficiary', kind: 'other', active: false },
];

function Harness({ value: start = '', optional = true, parties = PARTIES }: { value?: string; optional?: boolean; parties?: CashParty[] }) {
  const [value, setValue] = useState(start);
  return (
    <>
      <PartyPicker id="t-party" label="Beneficiary" parties={parties} kinds={['other']} value={value} onChange={setValue}
        thing="beneficiary" noneLabel="No beneficiary" optional={optional} />
      <output data-testid="value">{value}</output>
    </>
  );
}

function open(node: JSX.Element, me: Me = mockMe('admin'), client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  render(
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch: me.branches?.[0]?.id ?? '' }}>{node}</StaffContext.Provider>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  createCashParty.mockReset();
});

const openPicker = () => fireEvent.click(screen.getByRole('button', { name: /Beneficiary/ }));
const names = () => within(screen.getByRole('listbox')).getAllByRole('option').map((o) => o.textContent);

describe('the beneficiary picker (issue #1030)', () => {
  it('opens on every active beneficiary A to Z with a No beneficiary row, and leaves out a switched-off one', () => {
    open(<Harness />);
    expect(screen.getByRole('button', { name: /Beneficiary/ }).textContent).toContain('No beneficiary');
    openPicker();
    expect(names()).toEqual(['No beneficiary', 'Alpha Transport Ltd', 'Beta Hardware', '+ Add a beneficiary']);
  });

  it('filters as you type, case blind, matching anywhere in the name', () => {
    open(<Harness />);
    openPicker();
    fireEvent.change(screen.getByRole('combobox', { name: 'Beneficiary' }), { target: { value: 'HARD' } });
    expect(names()).toEqual(['Beta Hardware']);
  });

  it('shows no blank row for a required field', () => {
    open(<Harness optional={false} />);
    openPicker();
    expect(names()).not.toContain('No beneficiary');
  });

  it('keeps a party already chosen listed even after it is switched off, but no new entry offers it', () => {
    open(<Harness value="p3" optional={false} />);
    expect(screen.getByRole('button', { name: /Beneficiary/ }).textContent).toContain('Test Old Beneficiary');
    openPicker();
    expect(names()).toContain('Test Old Beneficiary');
    // A fresh entry (nothing chosen yet) never offers the switched-off party.
    cleanup();
    open(<Harness optional={false} />);
    openPicker();
    expect(names()).not.toContain('Test Old Beneficiary');
  });

  it('adds a beneficiary from the end of the list, in the shared sheet, and chooses it at once', async () => {
    createCashParty.mockResolvedValue({ id: 'new1', name: 'Gamma Traders', kind: 'other', active: true });
    open(<Harness />);
    openPicker();
    fireEvent.click(screen.getByRole('option', { name: '+ Add a beneficiary' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Gamma Traders' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add to the list' }));
    await waitFor(() => expect(createCashParty).toHaveBeenCalledWith({ name: 'Gamma Traders', kind: 'other' }));
    await waitFor(() => expect(screen.getByTestId('value').textContent).toBe('new1'));
    expect(screen.getByRole('button', { name: /Beneficiary/ }).textContent).toContain('Gamma Traders');
    expect(screen.queryByText('Add a new beneficiary')).toBeNull();
  });
});
