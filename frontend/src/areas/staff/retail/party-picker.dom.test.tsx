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

function Harness({ value: start = '', optional = true, parties = PARTIES, loading = false, load }: {
  value?: string; optional?: boolean; parties?: CashParty[]; loading?: boolean; load?: { isError: boolean; refetch: () => unknown };
}) {
  const [value, setValue] = useState(start);
  return (
    <>
      <PartyPicker id="t-party" label="Beneficiary" parties={parties} kinds={['other']} value={value} onChange={setValue}
        thing="beneficiary" noneLabel="No beneficiary" optional={optional} loading={loading} load={load} />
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
    // JUSTIFICATION-A3: the add row stays at the end of a filtered list too (DataPicker always appends it); this corrects the
    // expected array rather than adding a mechanism.
    expect(names()).toEqual(['Beta Hardware', '+ Add a beneficiary']);
  });

  it('never offers a party with no id, so it cannot collide with the blank row\'s own empty value', () => {
    const noId: CashParty[] = [{ name: 'Test No Id', kind: 'other', active: true }];
    open(<Harness parties={[...PARTIES, ...noId]} />);
    openPicker();
    expect(names()).not.toContain('Test No Id');
    // Nothing chosen still shows the blank row, not the id-less party as if it were selected.
    expect(screen.getByRole('button', { name: /Beneficiary/ }).textContent).toContain('No beneficiary');
  });

  it('offers only the listed kinds, leaving the rest out even when they are active', () => {
    const mixed: CashParty[] = [
      { id: 'q1', name: 'Test Owner 01', kind: 'owner', active: true },
      { id: 'q2', name: 'Test Company 01', kind: 'related_entity', active: true },
      { id: 'q3', name: 'Test Vendor 01', kind: 'supplier', active: true },
    ];
    open(<PartyPicker id="t-advance" label="Who is the advance for?" parties={mixed} kinds={['owner', 'staff', 'related_entity']}
      listed={['owner', 'staff', 'related_entity']} value="" onChange={() => undefined} thing="person or company" noneLabel="Choose who it is for" />);
    fireEvent.click(screen.getByRole('button', { name: /Who is the advance for\?/ }));
    const opts = within(screen.getByRole('listbox')).getAllByRole('option').map((o) => o.textContent);
    expect(opts).toContain('Test Owner 01');
    expect(opts).toContain('Test Company 01');
    expect(opts).not.toContain('Test Vendor 01');
  });

  it('keeps a party already chosen named even once it is recategorised out of the listed kinds', () => {
    // An old advance's party was a related company, then recategorised to supplier (outside ADVANCE_KINDS): editing that
    // advance must still show its name, not fall back to the placeholder.
    const mixed: CashParty[] = [
      { id: 'q1', name: 'Test Owner 01', kind: 'owner', active: true },
      { id: 'q2', name: 'Test Company 01', kind: 'supplier', active: true },
    ];
    open(<PartyPicker id="t-advance" label="Who is the advance for?" parties={mixed} kinds={['owner', 'staff', 'related_entity']}
      listed={['owner', 'staff', 'related_entity']} value="q2" onChange={() => undefined} thing="person or company" noneLabel="Choose who it is for" />);
    expect(screen.getByRole('button', { name: /Who is the advance for\?/ }).textContent).toContain('Test Company 01');
    fireEvent.click(screen.getByRole('button', { name: /Who is the advance for\?/ }));
    expect(within(screen.getByRole('listbox')).getAllByRole('option').map((o) => o.textContent)).toContain('Test Company 01');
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

  it('the clean sheet (every beneficiary switched off): still shows No beneficiary and the add row, never a dead end', async () => {
    // The owner's operator switches every one of the 137 old names off on 5 Dec 2026 (issue #1030, "Done when"): the
    // optional field must still open and let Hatibu add the first new name, not fall back to the empty-list line.
    createCashParty.mockResolvedValue({ id: 'new1', name: 'Gamma Traders', kind: 'other', active: true });
    open(<Harness parties={PARTIES.map((p) => ({ ...p, active: false }))} />);
    openPicker();
    expect(names()).toEqual(['No beneficiary', '+ Add a beneficiary']);
    fireEvent.click(screen.getByRole('option', { name: '+ Add a beneficiary' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Gamma Traders' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add to the list' }));
    await waitFor(() => expect(screen.getByTestId('value').textContent).toBe('new1'));
    expect(screen.getByRole('button', { name: /Beneficiary/ }).textContent).toContain('Gamma Traders');
  });

  it('a required field with nothing offered shows the party just added, not the empty line, even if the refetch fails', async () => {
    // The read starts fine (so the empty state offers Add, not Try again); its refetch after the add is what fails, which
    // onChange stands in for here by flipping isError the moment a value is chosen, the same moment kept is set.
    createCashParty.mockResolvedValue({ id: 'new1', name: 'Test Owner 01', kind: 'other', active: true });
    function Required() {
      const [value, setValue] = useState('');
      const [isError, setIsError] = useState(false);
      return (
        <>
          <PartyPicker id="t-party" label="Beneficiary" parties={[]} kinds={['other']} value={value}
            onChange={(v) => { setValue(v); setIsError(true); }} thing="beneficiary" noneLabel="No beneficiary"
            load={{ isError, refetch: () => undefined }} />
          <output data-testid="value">{value}</output>
        </>
      );
    }
    open(<Required />);
    expect(screen.getByTestId('t-party-empty')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Add a beneficiary/ }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Test Owner 01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add to the list' }));
    await waitFor(() => expect(screen.getByTestId('value').textContent).toBe('new1'));
    // The choice shows at once, even though load now answers isError (the refetch after the add failed): the field
    // never falls back to "No beneficiaries yet." once something is actually chosen.
    expect(screen.getByRole('button', { name: /Beneficiary/ }).textContent).toContain('Test Owner 01');
    expect(screen.queryByTestId('t-party-empty')).toBeNull();
  });

  it('an optional field whose read failed shows Try again, not a picker stuck loading forever', () => {
    // loading stays true forever once the read has failed and never answered (the screen's own loading={data === undefined}),
    // so a failed read must route to EmptyChoice on its own, not only for a required field.
    open(<Harness optional loading load={{ isError: true, refetch: () => undefined }} parties={[]} />);
    expect(screen.getByTestId('t-party-empty')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Beneficiary/ })).toBeNull();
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
