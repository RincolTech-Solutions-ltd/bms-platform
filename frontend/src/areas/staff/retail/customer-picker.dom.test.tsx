// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import type { Customer } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { ADD_CHOICE } from '../../../app/ui/PickerWithAdd';
import { StaffContext } from '../context';

// Issue #688: the customer picker of Sell, Orders and Quotations ends its list with "+ Add a customer". The sheet adds one by
// name over the form, chooses it, and the form keeps what was typed; cancelled, nothing changes; hidden from whoever may not add
// customers. Fabricated customers.

const createCustomer = vi.fn();
const toast = vi.fn();

vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return { ...real, retail: { ...real.retail, createCustomer: (...a: unknown[]) => createCustomer(...a) } };
});

const { CustomerPicker, useNewCustomers } = await import('./customer-picker');
const { ScreenToast } = await import('./toast');
const { forgetUnansweredCustomers, newCustomersOf: storeOf, samePhone, startSweepingCustomers } = await import('./unanswered-customers');
const { newIdempotencyKey } = await import('./idempotency');
const newCustomersOf = (userId: string) => storeOf(userId, newIdempotencyKey);

const list: Customer[] = [{ id: 'b1', name: 'Test Customer 01' }];

function Harness({ customers }: { customers: Customer[] }) {
  // The key of the entry on the form: Next sale starts another one on the same form.
  const [key, setKey] = useState('k1');
  const newCustomers = useNewCustomers(key);
  const [value, setValue] = useState('');
  const [note, setNote] = useState('');
  return (
    <form onSubmit={(e) => e.preventDefault()}>
      <label htmlFor="note">Note</label>
      <input id="note" value={note} onChange={(e) => setNote(e.target.value)} />
      <CustomerPicker id="cust" label="Customer" placeholder="No customer" customers={{ data: customers, isError: false, refetch: () => undefined }} value={value} onChange={setValue} newCustomers={newCustomers} />
      <button type="button" onClick={() => { setKey('k2'); setValue(''); }}>Next sale</button>
      <output data-testid="chosen">{value}</output>
    </form>
  );
}

function open(customers: Customer[], me: Me = mockMe('admin')) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <StaffContext.Provider value={{ me, branch: me.branches?.[0]?.id ?? '' }}><ScreenToast.Provider value={toast}><Harness customers={customers} /></ScreenToast.Provider></StaffContext.Provider>
    </QueryClientProvider>,
  );
}

const withoutCustomers = (): Me => {
  const me = mockMe('admin');
  return { ...me, permissions: (me.permissions ?? []).filter((p) => p !== 'retail.catalogue.manage' && p !== 'retail.customer.manage') };
};

afterEach(() => {
  cleanup();
  createCustomer.mockReset();
  toast.mockReset();
  sessionStorage.clear();
  localStorage.clear();
});

describe('the customer picker (issue #688)', () => {
  it('adds a customer in a sheet over the form, chooses it and keeps what was typed', async () => {
    createCustomer.mockResolvedValue({ id: 'b9', name: 'Test Customer 09' });
    open(list);
    fireEvent.change(screen.getByLabelText('Note'), { target: { value: 'Deliver on Friday' } });
    const select = screen.getByLabelText(/^Customer/) as HTMLSelectElement;
    expect([...select.options].map((o) => o.text)).toEqual(['No customer', 'Test Customer 01', '+ Add a customer']);
    fireEvent.change(select, { target: { value: ADD_CHOICE } });
    const sheet = await screen.findByRole('dialog', { name: 'Add a customer' });
    fireEvent.change(within(sheet).getByLabelText(/^Name of the new customer/), { target: { value: ' Test Customer 09 ' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Add customer' }));
    await waitFor(() => expect(screen.getByTestId('chosen').textContent).toBe('b9'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(createCustomer).toHaveBeenCalledWith({ name: 'Test Customer 09', client_ref: expect.stringMatching(/^[0-9a-f-]{36}$/) as string });
    expect((screen.getByLabelText(/^Customer/) as HTMLSelectElement).selectedOptions[0]?.text).toBe('Test Customer 09');
    expect((screen.getByLabelText('Note') as HTMLInputElement).value).toBe('Deliver on Friday');
  });

  it('changes nothing when the sheet is cancelled', async () => {
    open(list);
    fireEvent.change(screen.getByLabelText(/^Customer/), { target: { value: ADD_CHOICE } });
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Add a customer' })).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByTestId('chosen').textContent).toBe('');
    expect(createCustomer).not.toHaveBeenCalled();
  });

  it('with no customers offers only + Add a customer, and hides it from whoever may not add customers', () => {
    open([]);
    expect(screen.getByText('No customers yet.')).toBeTruthy();
    expect(screen.getByRole('button', { name: '+ Add a customer' })).toBeTruthy();
    cleanup();
    open(list, withoutCustomers());
    const select = screen.getByLabelText(/^Customer/) as HTMLSelectElement;
    expect([...select.options].map((o) => o.text)).toEqual(['No customer', 'Test Customer 01']);
  });
});

// Issue #1756: the server tells one customer sent twice by its temporary id alone, so a save with no answer goes under the same one again.
describe('a new customer whose save got no answer (issue #1756)', () => {
  const lost = () => createCustomer.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  const refs = () => createCustomer.mock.calls.map((c) => (c[0] as { client_ref?: string }).client_ref);
  const sheetNow = () => screen.findByRole('dialog', { name: 'Add a customer' });
  async function add(name: string) {
    if (!screen.queryByRole('dialog')) fireEvent.change(screen.getByLabelText(/^Customer/), { target: { value: ADD_CHOICE } });
    const sheet = await sheetNow();
    fireEvent.change(within(sheet).getByLabelText(/^Name of the new customer/), { target: { value: name } });
    const before = createCustomer.mock.calls.length;
    fireEvent.click(within(sheet).getByRole('button', { name: 'Add customer' }));
    await waitFor(() => expect(createCustomer).toHaveBeenCalledTimes(before + 1));
  }

  it('goes under one id when it is sent again, and the same press again is asked nothing', async () => {
    open(list);
    lost();
    await add('Test Customer 09');
    await screen.findByText('Failed to fetch');
    lost();
    await add('Test Customer 09');
    await screen.findByText('Failed to fetch');
    createCustomer.mockResolvedValueOnce({ id: 'b9', name: 'Test Customer 09', replayed: true });
    await add('Test Customer 09');
    await waitFor(() => expect(screen.getByTestId('chosen').textContent).toBe('b9'));
    expect(screen.queryByTestId('customer-found')).toBeNull();
    expect(refs()[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(new Set(refs()).size).toBe(1);
  });

  /** Ends the press whose answer was lost, each way a next buyer of that name may come. */
  const NEXT: Record<string, () => Promise<unknown>> = {
    'the app opened again': async () => { cleanup(); open(list); },
    'the next sale on the same form': async () => { await cancel(); fireEvent.click(screen.getByRole('button', { name: 'Next sale' })); },
    'the sheet closed and opened again': async () => cancel(),
    'the name typed again': async () => fireEvent.change(within(await sheetNow()).getByLabelText(/^Name of the new customer/), { target: { value: '' } }),
  };
  it.each(Object.keys(NEXT))('one that never reached the server is made and chosen without a question after %s', async (later) => {
    open(list);
    lost();
    await add('Test Customer 09');
    await screen.findByText('Failed to fetch');
    await NEXT[later]?.();
    createCustomer.mockResolvedValueOnce({ id: 'b9', name: 'Test Customer 09', replayed: false });
    await add('Test Customer 09');
    await waitFor(() => expect(chosen()).toBe('b9'));
    expect(refs()[1]).toBe(refs()[0]);
  });

  it.each(Object.keys(NEXT))('one the server has is asked about after %s, also without phones', async (later) => {
    open(list);
    lost();
    await add('Test Customer 09');
    await screen.findByText('Failed to fetch');
    await NEXT[later]?.();
    createCustomer.mockResolvedValueOnce({ id: 'b9', name: 'Test Customer 09', replayed: true }).mockResolvedValueOnce({ id: 'b10', name: 'Test Customer 09' });
    await add('Test Customer 09');
    const question = await screen.findByTestId('customer-found');
    expect(question.textContent).toContain('Already in your customers: Test Customer 09, no phone.You typed no phone. Is it the same person?');
    expect(question.textContent).not.toContain('If you use');
    expect(refs()[1]).toBe(refs()[0]);
    expect(screen.getByTestId('chosen').textContent).toBe('');
    fireEvent.click(within(question).getByRole('button', { name: 'Add another customer' }));
    await waitFor(() => expect(screen.getByTestId('chosen').textContent).toBe('b10'));
    expect(refs()[2]).not.toBe(refs()[1]);
  });

  it('the same press again is asked about when the customer has a phone nobody typed here', async () => {
    open(list);
    lost();
    await add('Test Customer 09');
    await screen.findByText('Failed to fetch');
    createCustomer.mockResolvedValueOnce({ id: 'b9', name: 'Test Customer 09', contact: '0772 000 111', replayed: true });
    await add('Test Customer 09');
    expect((await screen.findByTestId('customer-found')).textContent).toContain('0772 000 111');
    expect(chosen()).toBe('');
  });

  it('another name is another customer, and so is the same name once the first was made', async () => {
    open(list);
    lost();
    await add('Test Customer 08');
    await screen.findByText('Failed to fetch');
    for (const id of ['b9', 'b10']) {
      createCustomer.mockResolvedValueOnce({ id, name: 'Test Customer 09' });
      await add('Test Customer 09');
      await waitFor(() => expect(screen.getByTestId('chosen').textContent).toBe(id));
    }
    expect(new Set(refs()).size).toBe(3);
  });

  /** An add that waits for its answer. */
  async function waiting(name: string) {
    let ok: (c: Customer & { replayed?: boolean }) => void = () => undefined;
    createCustomer.mockImplementationOnce(() => new Promise((yes) => { ok = yes; }));
    await add(name);
    return (c: Customer & { replayed?: boolean }) => act(async () => ok(c));
  }
  const cancel = async () => fireEvent.click(within(await sheetNow()).getByRole('button', { name: 'Cancel' }));
  const chosen = () => screen.getByTestId('chosen').textContent;

  it('a late answer neither chooses its customer over another open add nor ends the id of that one', async () => {
    open(list);
    const first = await waiting('Test Customer 08');
    await cancel();
    lost();
    await add('Test Customer 09');
    await screen.findByText('Failed to fetch');
    await first({ id: 'b8', name: 'Test Customer 08' });
    expect(chosen()).toBe('');
    expect(screen.getByRole('dialog', { name: 'Add a customer' })).toBeTruthy();
    expect(toast).toHaveBeenCalledWith('Test Customer 08 is now in your customers, but not chosen here.', 'info');
    createCustomer.mockResolvedValueOnce({ id: 'b9', name: 'Test Customer 09' });
    await add('Test Customer 09');
    await waitFor(() => expect(chosen()).toBe('b9'));
    expect(refs()[2]).toBe(refs()[1]);
    expect(refs()[1]).not.toBe(refs()[0]);
  });

  it('a late answer leaves the customer chosen from the list meanwhile', async () => {
    open(list);
    const first = await waiting('Test Customer 08');
    await cancel();
    fireEvent.change(screen.getByLabelText(/^Customer/), { target: { value: 'b1' } });
    await first({ id: 'b8', name: 'Test Customer 08' });
    expect(chosen()).toBe('b1');
  });

  it('of one add sent from two sheets the first answer is silent, and the second asks', async () => {
    open(list);
    const first = await waiting('Test Customer 08');
    await cancel();
    const again = await waiting('Test Customer 08');
    await first({ id: 'b8', name: 'Test Customer 08', replayed: false });
    expect(chosen()).toBe('');
    expect(toast).not.toHaveBeenCalled();
    await again({ id: 'b8', name: 'Test Customer 08', replayed: true });
    fireEvent.click(within(await screen.findByTestId('customer-found')).getByRole('button', { name: 'Use this customer' }));
    await waitFor(() => expect(chosen()).toBe('b8'));
    expect(toast.mock.calls).toEqual([['Chose the customer Test Customer 08.', 'success']]);
    expect(refs()[1]).toBe(refs()[0]);
  });

  it.each(['chosen after the question', 'chosen from the list'])('a late answer never says "not chosen" about the customer that is %s', async (how) => {
    open([...list, { id: 'b8', name: 'Test Customer 08' }]);
    const first = await waiting('Test Customer 08');
    await cancel();
    if (how === 'chosen from the list') fireEvent.change(screen.getByLabelText(/^Customer/), { target: { value: 'b8' } });
    else {
      createCustomer.mockResolvedValueOnce({ id: 'b8', name: 'Test Customer 08', replayed: true });
      await add('Test Customer 08');
      fireEvent.click(within(await screen.findByTestId('customer-found')).getByRole('button', { name: 'Use this customer' }));
      await waitFor(() => expect(chosen()).toBe('b8'));
    }
    toast.mockReset();
    await first({ id: 'b8', name: 'Test Customer 08', replayed: false });
    expect(toast).not.toHaveBeenCalled();
    expect(chosen()).toBe('b8');
  });

  it('a late answer chooses nobody on the next sale of the same form', async () => {
    open(list);
    const first = await waiting('Test Customer 08');
    fireEvent.click(screen.getByRole('button', { name: 'Next sale', hidden: true }));
    await first({ id: 'b8', name: 'Test Customer 08', replayed: false });
    expect(chosen()).toBe('');
  });

  it('a name typed on after the press is not taken over by its answer', async () => {
    open(list);
    const first = await waiting('Test Customer 08');
    const name = within(await sheetNow()).getByLabelText(/^Name of the new customer/) as HTMLInputElement;
    fireEvent.change(name, { target: { value: 'Test Customer 10' } });
    await first({ id: 'b8', name: 'Test Customer 08', replayed: false });
    expect(chosen()).toBe('');
    expect(name.value).toBe('Test Customer 10');
  });

  it.each([['Use this customer', 'b7', 2], ['Add another customer', 'b9', 3]])('asks who it is when the customer of its id has a phone: %s', async (button, id, sends) => {
    open(list);
    lost();
    await add('Test Customer 09');
    await screen.findByText('Failed to fetch');
    createCustomer.mockResolvedValueOnce({ id: 'b7', name: 'Test Customer 09', contact: '0772 000 111', replayed: true }).mockResolvedValueOnce({ id: 'b9', name: 'Test Customer 09' });
    await cancel();
    await add('Test Customer 09');
    const question = await screen.findByTestId('customer-found');
    expect(question.textContent).toContain('Already in your customers: Test Customer 09, 0772 000 111.');
    expect(question.textContent).toContain('You typed no phone. Is it the same person?');
    expect(chosen()).toBe('');
    fireEvent.click(within(question).getByRole('button', { name: button }));
    await waitFor(() => expect(chosen()).toBe(id));
    expect(createCustomer).toHaveBeenCalledTimes(sends);
    expect(new Set(refs()).size).toBe(sends - 1);
  });
});

describe('the ids of the adds with no answer (issue #1756)', () => {
  it('reads one number however it is written', () => {
    expect(samePhone('0772 000 111', '+256772000111')).toBe(true);
    expect(samePhone('0772-000-111', '772000111')).toBe(true);
    expect(samePhone('0772000111', '0701000222')).toBe(false);
    expect(samePhone('', undefined)).toBe(true);
    expect(samePhone('', '0772000111')).toBe(false);
    expect(samePhone('Shop A', 'shop a')).toBe(true);
    expect(samePhone('Shop A', 'Shop B')).toBe(false);
  });

  const NAME = 'Test Customer 09';

  it('a corrected phone goes under the same id, but not for one kept offline, where nobody can be asked', () => {
    const mine = newCustomersOf('u1');
    const { ref } = mine.press(NAME, '0772000111');
    mine.touched();
    expect(mine.press(NAME, '+256 772 000 111', true)).toMatchObject({ ref, mine: false });
    mine.touched();
    expect(mine.press(NAME, '0701000222', true).ref).not.toBe(ref);
    expect(newCustomersOf('u1').press(NAME, '0772000111', true).ref).toBe(ref);
    expect(newCustomersOf('u2').press(NAME, '0772000111').ref).not.toBe(ref);
    const other = newCustomersOf('u3');
    const sent = other.press(NAME, '0772000111').ref;
    other.touched();
    expect(other.press(NAME, '0701000222').ref).toBe(sent);
    // Sent with both: nobody knows which one the server has.
    for (const phone of ['0701000222', '0772000111']) {
      other.touched();
      expect(other.press(NAME, phone, true).ref).not.toBe(sent);
    }
  });

  it('is the same press only while the name and the phone stand untouched', () => {
    const mine = newCustomersOf('u1');
    const first = mine.press(NAME, '');
    expect(mine.press(NAME, '', true)).toBe(first);
    expect(first.mine).toBe(true);
    mine.touched();
    expect(mine.stands(first)).toBe(false);
    const next = mine.press(NAME, '');
    expect(next).toMatchObject({ ref: first.ref, mine: false });
    // Pressed again it is still the add of before, so it is still asked about.
    expect(mine.press(NAME, '')).toBe(next);
    mine.touched();
    expect(mine.press(NAME, '', true).ref).not.toBe(first.ref);
  });

  it('is kept for the page when the phone takes nothing', () => {
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full'); });
    try {
      const mine = newCustomersOf('u9');
      const press = mine.press(NAME, '');
      mine.touched();
      expect(mine.press(NAME, '').ref).toBe(press.ref);
      mine.settled(press.ref);
      expect(mine.isNews(press)).toBe(false);
      expect(mine.press(NAME, '').ref).not.toBe(press.ref);
    } finally {
      full.mockRestore();
    }
  });

  it('goes a day after the last press and at a sign-out', () => {
    vi.useFakeTimers({ now: new Date('2026-12-30T08:00:00Z') });
    try {
      const mine = newCustomersOf('u1');
      mine.press(NAME, '');
      vi.setSystemTime(new Date('2026-12-30T20:00:00Z'));
      const press = mine.press(NAME, '');
      vi.setSystemTime(new Date('2026-12-31T19:59:00Z'));
      expect(mine.isNews(press)).toBe(true);
      vi.setSystemTime(new Date('2026-12-31T20:01:00Z'));
      expect(mine.isNews(press)).toBe(false);
      expect(JSON.stringify(localStorage)).not.toContain(NAME);
      newCustomersOf('u4').press('Test Customer 04', '0772000111');
      vi.setSystemTime(new Date('2027-01-01T19:30:00Z'));
      startSweepingCustomers();
      expect(JSON.stringify(localStorage)).toContain('Test Customer 04');
      vi.advanceTimersByTime(60 * 60_000);
      expect(JSON.stringify(localStorage)).not.toContain('Test Customer 04');
      mine.press(NAME, '');
      expect(JSON.stringify(localStorage)).toContain(NAME);
      forgetUnansweredCustomers('u1');
      expect(JSON.stringify(localStorage)).not.toContain(NAME);
    } finally {
      vi.useRealTimers();
    }
  });
});
