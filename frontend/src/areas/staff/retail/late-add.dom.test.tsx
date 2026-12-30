// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { retail, type CashParty, type Category, type ExpenseCategory, type Supplier, type Unit } from '../../../api/retail';
import { markDropped } from '../../../api/client';
import { createMockRetail, mockMe } from '../../../api/retail-mock';
import { OfflineProvider } from '../../../offline/offline-context';
import { testOffline } from '../../../offline/test-kit';
import { ADD_CHOICE } from '../../../app/ui/PickerWithAdd';
import { EmptyChoice } from '../../../app/ui/EmptyChoice';
import { pickChoice } from '../../../test-utils/item-picker';
import { StaffContext } from '../context';
import { BuyerPricing } from './buyer-pricing';
import { CategoryPicker } from './category-picker';
import { ExpenseForm } from './expenses';
import { PartyPicker } from './party-picker';
import { SupplierField, useSuppliers } from './purchasing-ui';
import { RestockForm } from './restock';
import { DoneToast, ScreenToast, doneToasts } from './toast';
import { UnitPicker } from './unit-picker';
import { UsualPackSheet } from './unit-usual-pack';

// Issue #1771. A record added in place whose answer comes after its sheet was closed: it goes into the list, and the form keeps what the person chose
// or is typing since. An answer chooses only while the sheet that sent it is open. Fabricated names.

vi.setConfig({ testTimeout: 20000 });
vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return { ...real, Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a> };
});

const admin = mockMe('admin');
const me = { ...admin, module_capabilities: { ...admin.module_capabilities, retail: ['price_lists'] } };
const branch = me.branches?.[0]?.id ?? '';
const toast = vi.fn();
/** Whether the screen gives its parts a toast of its own. */
let ownToast = true;
/** The phone keeps entries, for the tests where its network goes. */
let phone: ReturnType<typeof testOffline> = null;
const row = (id: string, name: string) => ({ id, name, active: true, version: 1 });

beforeEach(() => {
  Object.assign(retail, createMockRetail());
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  toast.mockReset();
  phone = null;
  sessionStorage.clear();
  localStorage.clear();
  vi.restoreAllMocks();
});

function draw(node: ReactElement, seed: (client: QueryClient) => void = () => undefined) {
  const client = new QueryClient({ mutationCache: doneToasts(), defaultOptions: { queries: { retry: false } } });
  seed(client);
  render(
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch }}><ScreenToast.Provider value={ownToast ? toast : null}><OfflineProvider value={phone}>{node}</OfflineProvider></ScreenToast.Provider><DoneToast /></StaffContext.Provider>
    </QueryClientProvider>,
  );
}

/** The route `name` answers only when told to. */
function waiting(name: 'createCategory' | 'createUnit' | 'createSupplier' | 'createCashParty' | 'createExpenseItem' | 'createCustomerGroup') {
  const sends: { ok: (row: unknown) => void; lost: (e: Error) => void }[] = [];
  const spy = vi.spyOn(retail, name).mockImplementation((() => new Promise((ok, lost) => { sends.push({ ok, lost }); })) as never);
  const after = (act_: () => void) => act(async () => { act_(); await new Promise((r) => setTimeout(r, 0)); });
  return {
    sent: (n = 1) => waitFor(() => expect(spy).toHaveBeenCalledTimes(n)),
    /** `n`: which send is answered, the first one unless said. */
    answer: (made: unknown, n = 1) => after(() => sends[n - 1]?.ok(made)),
    lose: () => after(() => sends[0]?.lost(markDropped(new TypeError('Failed to fetch')))),
  };
}

/** What the app said, in the screen's own toast or the app's. */
const said = () => [...toast.mock.calls.map((c) => String(c[0])), document.body.textContent].join(' ');
const chosen = () => screen.getByTestId('chosen').textContent;
function Holds({ children, start = 'x1' }: { children: (value: string, set: (v: string) => void) => ReactElement; start?: string }) {
  const [value, set] = useState(start);
  return <>{children(value, set)}<output data-testid="chosen">{value}</output></>;
}
function Purchasing({ value, set }: { value: string; set: (v: string) => void }) {
  return <SupplierField id="s" value={value} suppliers={useSuppliers(value)} onChange={set} />;
}
const fromSelect = (label: RegExp) => ({
  add: async () => { fireEvent.change(await screen.findByLabelText(label), { target: { value: ADD_CHOICE } }); },
  other: async () => { fireEvent.change(await screen.findByLabelText(label), { target: { value: 'x2' } }); },
  now: chosen,
});
const fromPicker = (field: RegExp) => {
  const tap = async (option: string) => {
    fireEvent.click(await screen.findByRole('button', { name: field }));
    fireEvent.click(await screen.findByRole('option', { name: option }));
  };
  return { tap };
};

interface Sheet {
  route: Parameters<typeof waiting>[0]; title: string; name: RegExp; send: string; other: () => Promise<void>; add: () => Promise<void>; now: () => string | null | undefined; second: string;
  open: () => void;
}
const party = fromPicker(/Beneficiary/);
const buying = fromPicker(/^Supplier/);
const SHEETS: [string, Sheet][] = [
  ['category', {
    route: 'createCategory', title: 'Add a category', name: /^Name of the new category/, send: 'Add category', second: 'x2', now: chosen,
    open: () => draw(<Holds>{(v, set) => <CategoryPicker id="c" categories={[row('x1', 'Test One'), row('x2', 'Test Two')] as Category[]} value={v} onChange={set} keeps />}</Holds>),
    add: async () => { fireEvent.click(screen.getByRole('combobox', { name: /^Category/ })); fireEvent.click(await screen.findByRole('button', { name: '+ Add a category' })); },
    other: async () => { fireEvent.click(screen.getByRole('combobox', { name: /^Category/ })); fireEvent.click(await screen.findByRole('option', { name: 'Test Two' })); },
  }],
  ['unit', {
    route: 'createUnit', title: 'Add a unit', name: /^Name of the new unit/, send: 'Add unit', second: 'x2', ...fromSelect(/^Single unit/),
    open: () => draw(<Holds>{(v, set) => <UnitPicker id="u" units={[row('x1', 'one'), row('x2', 'two')] as Unit[]} loading={false} value={v} onChange={set} error={null} showError={false} keeps />}</Holds>),
  }],
  ['supplier of an order or invoice', {
    route: 'createSupplier', title: 'Add a supplier', name: /^Name of the new supplier/, send: 'Add supplier', second: 'x2', ...fromSelect(/^Supplier/),
    open: () => {
      vi.spyOn(retail, 'listSuppliers').mockResolvedValue([row('x1', 'Test One'), row('x2', 'Test Two')] as Supplier[]);
      draw(<Holds>{(v, set) => <Purchasing value={v} set={set} />}</Holds>, (c) => c.setQueryData(['retail', 'suppliers'], [row('x1', 'Test One'), row('x2', 'Test Two')]));
    },
  }],
  ['supplier on Buy stock', {
    route: 'createSupplier', title: 'Add a supplier', name: /^Name of the new supplier/, send: 'Add supplier', second: 'Test Two',
    now: () => screen.getByRole('button', { name: /^Supplier/, hidden: true }).textContent, add: () => buying.tap('+ Add a supplier'), other: () => buying.tap('Test Two'),
    open: () => {
      vi.spyOn(retail, 'listSuppliers').mockResolvedValue([row('x1', 'Test One'), row('x2', 'Test Two')] as Supplier[]);
      draw(<RestockForm draftName="restock-late-add:test" />);
    },
  }],
  ['beneficiary', {
    route: 'createCashParty', title: 'Add a beneficiary', name: /^Name$/, send: 'Add to the list', second: 'x2', now: chosen, add: () => party.tap('+ Add a beneficiary'), other: () => party.tap('Test Two'),
    open: () => draw(<Holds>{(v, set) => <PartyPicker id="p" label="Beneficiary" kinds={['other']} thing="beneficiary" noneLabel="No beneficiary" optional keeps value={v} onChange={set}
      parties={[{ ...row('x1', 'Test One'), kind: 'other' }, { ...row('x2', 'Test Two'), kind: 'other' }] as CashParty[]} />}</Holds>),
  }],
];

describe.each(SHEETS)('the add sheet of a %s, answered after it was closed', (_, s) => {
  beforeEach(() => { ownToast = true; });
  const sheet = () => screen.findByRole('dialog', { name: s.title });
  async function send(route: ReturnType<typeof waiting>, n: number) {
    await s.add();
    fireEvent.change(within(await sheet()).getByLabelText(s.name), { target: { value: 'Test Nine' } });
    fireEvent.click(within(await sheet()).getByRole('button', { name: s.send }));
    await route.sent(n);
  }
  async function closedAfter(route: ReturnType<typeof waiting>) {
    s.open();
    await send(route, 1);
    fireEvent.click(within(await sheet()).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: s.title })).toBeNull());
  }
  async function sentAndClosed() {
    const route = waiting(s.route);
    await closedAfter(route);
    return () => route.answer(row('x9', 'Test Nine'));
  }

  it.each([true, false])('leaves what was chosen from the list meanwhile, and says so (the screen has its own toast: %s)', async (own) => {
    ownToast = own;
    const answer = await sentAndClosed();
    await s.other();
    await waitFor(() => expect(s.now()).toContain(s.second));
    await answer();
    expect(s.now()).toContain(s.second);
    expect(said()).toMatch(/Test Nine is now in your \w+, but not chosen here\./);
    expect(said()).not.toMatch(/Test Nine added|Added the/);
    // Never with the green check of something chosen.
    expect(own ? toast.mock.calls.at(-1)?.[1] : document.querySelector('.toast')?.className).toContain('info');
    expect(said()).not.toContain('Added the');
  });

  it.each([true, false])('says nothing of the record that was chosen meanwhile (the screen has its own toast: %s)', async (own) => {
    ownToast = own;
    const route = waiting(s.route);
    await closedAfter(route);
    await send(route, 2);
    await route.answer(row('x9', 'Test Nine'), 2);
    await waitFor(() => expect(s.now()).toMatch(/x9|Test Nine/));
    await route.answer(row('x9', 'Test Nine'));
    expect(s.now()).toMatch(/x9|Test Nine/);
    expect(said()).not.toMatch(/not chosen here|is now in your/);
  });

  // The supplier of an order or invoice is only ever added online.
  if (!(s.route === 'createSupplier' && s.now === chosen)) it('kept on the phone once the network has gone, says it was not chosen', async () => {
    phone = testOffline(me, { online: true });
    const route = waiting(s.route);
    await closedAfter(route);
    await s.other();
    act(() => phone?.connectivity.set(false));
    await route.lose();
    await waitFor(() => expect(phone?.engine.snapshot().items).toHaveLength(1));
    await waitFor(() => expect(said()).toContain('Test Nine is saved on this phone, but not chosen here.'));
    expect(said()).not.toContain('Test Nine saved on this phone.');
    expect(s.now()).toContain(s.second);
  });

  it('leaves the sheet that was opened again, with what is typed in it', async () => {
    const answer = await sentAndClosed();
    await s.add();
    fireEvent.change(within(await sheet()).getByLabelText(s.name), { target: { value: 'Test Ten' } });
    await answer();
    expect((within(await sheet()).getByLabelText(s.name) as HTMLInputElement).value).toBe('Test Ten');
    expect(s.now()).not.toContain('x9');
    // A sheet that keeps its name over a sign-in still keeps it.
    if (s.route === 'createSupplier') expect(Object.values({ ...sessionStorage })).toContain('Test Ten');
  });
});

describe('an add with no sheet of its own, answered after it was closed', () => {
  it('an expense item leaves the item chosen meanwhile', async () => {
    const route = waiting('createExpenseItem');
    const item = (id: string, name: string) => ({ ...row(id, name), requires_explanation: false });
    vi.spyOn(retail, 'listExpenseCategories').mockImplementation(() => new Promise(() => undefined));
    draw(<ExpenseForm branchId={branch} />, (c) => c.setQueryData(['retail', 'expense-categories', true], [{ ...row('c1', 'Test Transport'), items: [item('i1', 'Test Fuel')] }] as ExpenseCategory[]));
    await pickChoice('Category', 'Test Transport');
    fireEvent.click(screen.getByRole('button', { name: 'Add a new item' }));
    fireEvent.change(screen.getByLabelText(/Name of the new item/), { target: { value: 'Test Nine' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add to the list' }));
    await route.sent();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await pickChoice('Item', 'Test Fuel');
    await route.answer(item('i9', 'Test Nine'));
    expect(screen.getByTestId('expense-item-chosen').textContent).toBe('Chosen: Test Fuel');
    expect(said()).toContain('Test Nine is now in your expense items, but not chosen here.');
    await pickChoice('Item', 'Test Nine');
  });

  it('an expense item that was chosen meanwhile is not called not chosen', async () => {
    const route = waiting('createExpenseItem');
    const item = (id: string, name: string) => ({ ...row(id, name), requires_explanation: false });
    vi.spyOn(retail, 'listExpenseCategories').mockImplementation(() => new Promise(() => undefined));
    draw(<ExpenseForm branchId={branch} />, (c) => c.setQueryData(['retail', 'expense-categories', true], [{ ...row('c1', 'Test Transport'), items: [item('i1', 'Test Fuel')] }] as ExpenseCategory[]));
    await pickChoice('Category', 'Test Transport');
    const send = async (n: number) => {
      fireEvent.click(screen.getByRole('button', { name: 'Add a new item' }));
      fireEvent.change(screen.getByLabelText(/Name of the new item/), { target: { value: 'Test Nine' } });
      fireEvent.click(screen.getByRole('button', { name: 'Add to the list' }));
      await route.sent(n);
    };
    await send(1);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await send(2);
    await route.answer(item('i9', 'Test Nine'), 2);
    expect(screen.getByTestId('expense-item-chosen').textContent).toBe('Chosen: Test Nine');
    await route.answer(item('i9', 'Test Nine'));
    expect(screen.getByTestId('expense-item-chosen').textContent).toBe('Chosen: Test Nine');
    expect(said()).not.toMatch(/not chosen here|is now in your/);
  });

  it('a customer group is not chosen', async () => {
    const group = waiting('createCustomerGroup');
    vi.spyOn(retail, 'listCustomerGroups').mockResolvedValue([]);
    vi.spyOn(retail, 'listPriceLists').mockResolvedValue([]);
    draw(<BuyerPricing row={{ id: 'k1', name: 'Test Customer 01', version: 1 }} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Change the prices of Test Customer 01' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add a customer group' }));
    fireEvent.change(screen.getByLabelText(/^Name of the new group/), { target: { value: 'Test Nine' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add group' }));
    await group.sent();
    fireEvent.click(screen.getAllByRole('button', { name: 'Cancel' })[0]!);
    vi.spyOn(retail, 'listCustomerGroups').mockResolvedValue([row('x9', 'Test Nine')] as never);
    await group.answer(row('x9', 'Test Nine'));
    expect((await screen.findByRole('combobox', { name: 'Customer group' }) as HTMLSelectElement).value).toBe('');
    expect(said()).toContain('Test Nine is now in your customer groups, but not chosen here.');
  });

  it('a picker that has gone chooses nothing', async () => {
    const route = waiting('createUnit');
    const Page = () => {
      const [value, set] = useState('x1');
      const [shown, show] = useState(true);
      return (
        <>
          {shown && <UnitPicker id="u" units={[row('x1', 'one')] as Unit[]} loading={false} value={value} onChange={set} error={null} showError={false} />}
          <button type="button" onClick={() => show(false)}>Another part</button>
          <output data-testid="chosen">{value}</output>
        </>
      );
    };
    draw(<Page />);
    await fromSelect(/^Single unit/).add();
    const sheet = await screen.findByRole('dialog', { name: 'Add a unit' });
    fireEvent.change(within(sheet).getByLabelText(/^Name of the new unit/), { target: { value: 'nine' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Add unit' }));
    await route.sent();
    fireEvent.click(screen.getByRole('button', { name: 'Another part', hidden: true }));
    await route.answer(row('x9', 'nine'));
    expect(chosen()).toBe('x1');
    // The form has gone, so nothing is said of what it has chosen.
    expect(said()).toContain('nine is now in your units.');
  });

  it('the unit a pack holds stays the one chosen meanwhile', async () => {
    const route = waiting('createUnit');
    const pack = { ...row('p1', 'Test Box'), is_package: true } as Unit;
    const Page = () => {
      const [units, set] = useState<Unit[]>([pack]);
      return <><UsualPackSheet unit={pack} units={units} onClose={() => undefined} onSaved={() => undefined} /><button type="button" onClick={() => set([pack, row('x2', 'two') as Unit])}>The list came</button></>;
    };
    draw(<Page />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add a new unit' }));
    fireEvent.change(screen.getByLabelText(/^Name of the new unit/), { target: { value: 'Test Nine' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add unit' }));
    await route.sent();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'The list came', hidden: true }));
    fireEvent.change(await screen.findByLabelText(/^It holds/), { target: { value: 'x2' } });
    await route.answer(row('x9', 'Test Nine'));
    expect((screen.getByLabelText(/^It holds/) as HTMLSelectElement).value).toBe('x2');
    expect(said()).toContain('Test Nine is now in your units, but not chosen here.');
  });

  it('a line under an empty list tells its form whether it was still open', async () => {
    const onAdded = vi.fn();
    let ok: (made: string) => void = () => undefined;
    const add = { label: 'Add a group', name: 'Name of the group', send: 'Add group', create: () => new Promise<string>((yes) => { ok = yes; }), onAdded };
    render(<EmptyChoice id="g" label="Group" text="No groups yet." add={add} />);
    const send = async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add a group' }));
      fireEvent.change(screen.getByLabelText(/Name of the group/), { target: { value: 'Test Nine' } });
      fireEvent.click(screen.getByRole('button', { name: 'Add group' }));
    };
    await send();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add a group' }));
    await act(async () => ok('g9'));
    expect(onAdded).toHaveBeenLastCalledWith('g9', false);
    expect(screen.getByLabelText(/Name of the group/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await send();
    await act(async () => ok('g10'));
    expect(onAdded).toHaveBeenLastCalledWith('g10', true);
    expect(screen.queryByLabelText(/Name of the group/)).toBeNull();
  });
});
