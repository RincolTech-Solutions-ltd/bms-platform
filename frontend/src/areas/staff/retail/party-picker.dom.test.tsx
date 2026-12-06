// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import { RetailError, type CashParty } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';

// Issue #1030, ADR-138: the beneficiary (and other cash party) field is the shared data picker, the same as the Item field:
// every active party A to Z on open, typing filters case blind, "+ Add a <thing>" at the end of the list in the shared add
// sheet, a "No beneficiary" row for an optional field, and a party switched off since is left off the list unless it is the
// one already chosen (an old expense keeps naming its beneficiary). Fabricated names.

const createCashParty = vi.fn();
const listCashParties = vi.fn();

vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return {
    ...real,
    retail: { ...real.retail, createCashParty: (...a: unknown[]) => createCashParty(...a), listCashParties: (...a: unknown[]) => listCashParties(...a) },
  };
});

const { PartyPicker } = await import('./party-picker');
const { DoneToast, doneToasts } = await import('./toast');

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
  listCashParties.mockReset();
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

// Issue #1039, ADR-147, FR-RET-105: after the clean sheet, typing a switched-off name in the add sheet is not refused as
// "already in the app" while the picker cannot find it: the sheet offers that same party back, switched on and chosen.
describe('adding a name that is switched off (issue #1039)', () => {
  const switchedOff = (may: boolean) => new RetailError('That name is already in the list, but switched off.', 409, 'party_switched_off', {
    code: 'party_switched_off', existing_id: 'p3', existing_name: 'Test Old Beneficiary', may_switch_on: may,
  });
  const typeAndAdd = (typed: string) => {
    openPicker();
    fireEvent.click(screen.getByRole('option', { name: '+ Add a beneficiary' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: typed } });
    fireEvent.click(screen.getByRole('button', { name: 'Add to the list' }));
  };

  it('offers to switch the same party back on and chooses it, for whoever may manage the lists', async () => {
    createCashParty.mockRejectedValueOnce(switchedOff(true));
    createCashParty.mockResolvedValueOnce({ id: 'p3', name: 'Test Old Beneficiary', kind: 'other', active: true });
    // The app's own success toast is mounted, so its words for a switch (not "added") are the ones the person sees.
    open(<><Harness /><DoneToast /></>, mockMe('admin'), new QueryClient({ defaultOptions: { queries: { retry: false } }, mutationCache: doneToasts() }));
    typeAndAdd('  test old BENEFICIARY ');
    await waitFor(() => expect(screen.getByTestId('t-party-switched-off')).toBeTruthy());
    expect(screen.getByTestId('t-party-switched-off').textContent).toContain('Test Old Beneficiary is already in the list, but switched off.');
    expect(screen.queryByText(/already someone/i)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Switch on and choose' }));
    await waitFor(() => expect(createCashParty).toHaveBeenLastCalledWith({ name: 'test old BENEFICIARY', kind: 'other', switch_on: true }));
    // The same record (p3), so every old expense keeps its link to it; never a new party.
    await waitFor(() => expect(screen.getByTestId('value').textContent).toBe('p3'));
    expect(screen.getByRole('button', { name: /Beneficiary/ }).textContent).toContain('Test Old Beneficiary');
    await waitFor(() => expect(document.querySelector('.toast-success')?.textContent).toContain('Test Old Beneficiary switched back on'));
  });

  it('chooses the party when another manager switched it on a moment earlier, instead of showing a refusal', async () => {
    createCashParty.mockRejectedValueOnce(switchedOff(true));
    createCashParty.mockRejectedValueOnce(new RetailError('There is already someone with that name in the list.', 409, 'duplicate_party', { code: 'duplicate_party' }));
    // The server now holds it on, under its own kind (a supplier), which is what the field takes.
    listCashParties.mockResolvedValueOnce([{ id: 'p3', name: 'Test Old Beneficiary', kind: 'supplier', active: true }]);
    open(<Harness />);
    typeAndAdd('Test Old Beneficiary');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Switch on and choose' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Switch on and choose' }));
    await waitFor(() => expect(screen.getByTestId('value').textContent).toBe('p3'));
    expect(listCashParties).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('There is already someone with that name in the list.')).toBeNull();
  });

  it('shows the duplicate refusal when the offered party is still off after the retry (another party took the name)', async () => {
    createCashParty.mockRejectedValueOnce(switchedOff(true));
    createCashParty.mockRejectedValueOnce(new RetailError('There is already someone with that name in the list.', 409, 'duplicate_party', { code: 'duplicate_party' }));
    listCashParties.mockResolvedValueOnce([{ id: 'p3', name: 'Test Old Beneficiary', kind: 'other', active: false }]);
    open(<Harness />);
    typeAndAdd('Test Old Beneficiary');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Switch on and choose' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Switch on and choose' }));
    await waitFor(() => expect(screen.getByText('There is already someone with that name in the list.')).toBeTruthy());
    expect(screen.getByTestId('value').textContent).toBe('');
  });

  it('tells someone who may not manage the lists who can, and offers no switch', async () => {
    createCashParty.mockRejectedValueOnce(switchedOff(false));
    open(<Harness />, mockMe('sales'));
    typeAndAdd('Test Old Beneficiary');
    await waitFor(() => expect(screen.getByTestId('t-party-switched-off')).toBeTruthy());
    expect(screen.getByText('Ask someone who manages the expense lists to switch it back on.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add to the list' }).hasAttribute('disabled')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Switch on and choose' })).toBeNull();
    expect(createCashParty).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('value').textContent).toBe('');
  });

  it('still refuses an active duplicate in plain words, with no switch on offer', async () => {
    createCashParty.mockRejectedValueOnce(new RetailError('There is already someone with that name in the list.', 409, 'duplicate_party', { code: 'duplicate_party' }));
    open(<Harness />);
    typeAndAdd('beta hardware');
    await waitFor(() => expect(screen.getByText('There is already someone with that name in the list.')).toBeTruthy());
    expect(screen.queryByTestId('t-party-switched-off')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Switch on and choose' })).toBeNull();
    expect(screen.getByTestId('value').textContent).toBe('');
  });
});
