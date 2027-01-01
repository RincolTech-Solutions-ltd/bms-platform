// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import { businessToday, daysBefore, retail } from '../../../api/retail';
import { createMockRetail, mockMe } from '../../../api/retail-mock';
import { offendingWords } from '../../../app/glossary';
import { pickChoice, pickData, pickItem } from '../../../test-utils/item-picker';
import { StaffContext } from '../context';
import { AdvanceForm, RepaymentForm } from './advances';
import { BankingForm } from './banking';
import { ExpenseForm } from './expenses';
import { BACKDATE } from './permissions';
import { RestockForm } from './restock';
import { SavingsForm } from './savings';
import { TransferForm } from './transfer';
import { WithdrawalForm } from './withdrawals';

// Issue #811, ADR-120: the app sets the date of every entry. Nobody without the owner's permission sees a date box on
// banking, withdrawals, advances, repayments, Buy stock or Move stock, and nothing they save carries a
// date (the server dates it today). The owner sees the box; an earlier day asks why and saves only with a reason, which is
// sent with the date. The retail adapter is the fabricated mock.

vi.setConfig({ testTimeout: 20000 });

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return { ...real, Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a> };
});

const owner = mockMe('admin');
const branch = owner.branches?.[0]?.id ?? '';
/** The administrator without the owner's permission: everything else, so only the date rule is tested. */
const notOwner: Me = { ...owner, permissions: (owner.permissions ?? []).filter((p) => p !== BACKDATE) };
const seller = mockMe('cashier');
const today = businessToday();
const earlier = daysBefore(today, 2);

beforeEach(() => {
  Object.assign(retail, createMockRetail());
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  localStorage.clear();
  vi.restoreAllMocks();
});

function open(me: Me, node: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch }}>{node}</StaffContext.Provider>
    </QueryClientProvider>,
  );
}

const box = (id: string) => document.getElementById(id);
const type = (id: string, value: string) => fireEvent.change(box(id) as HTMLElement, { target: { value } });
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });

describe('nobody without the owner\'s permission sees a date box', () => {
  const forms: [string, string, Me, () => ReactElement][] = [
    ['banking', 'banking-date', seller, () => <BankingForm branchId={branch} />],
    ['withdrawals', 'withdrawal-date', notOwner, () => <WithdrawalForm branchId={branch} />],
    ['advances', 'advance-date', notOwner, () => <AdvanceForm branchId={branch} />],
    ['repayments', 'repay-date', notOwner, () => <RepaymentForm branchId={branch} />],
    ['Buy stock', 'bought-on', notOwner, () => <RestockForm />],
    ['Move stock', 'transfer-date', notOwner, () => <TransferForm fromBranchId={branch} />],
  ];

  it.each(forms)('%s: no box for them, a box for the owner', (_name, id, me, form) => {
    open(me, form());
    expect(box(id)).toBeNull();
    expect(screen.queryByText('Why an earlier date')).toBeNull();
    cleanup();
    open(owner, form());
    expect((box(id) as HTMLInputElement).value).toBe(today);
    expect((box(id) as HTMLInputElement).max).toBe(today);
  });
});

describe('what is sent', () => {
  it('a withdrawal by someone without the permission carries no date, so the server dates it today', async () => {
    const create = vi.spyOn(retail, 'createWithdrawal');
    // A draft kept from an earlier day does not bring its date back.
    sessionStorage.setItem(`retail-draft:withdrawal:${notOwner.user_id ?? ''}:${branch}`, JSON.stringify({ key: 'k1', draft: { date: earlier, amount: '', purpose: '' } }));
    open(notOwner, <WithdrawalForm branchId={branch} />);
    type('withdrawal-amount', '5000');
    fireEvent.click(screen.getByRole('button', { name: /^Save withdrawal/ }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    const body = create.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(body).not.toHaveProperty('business_date');
    expect(body).not.toHaveProperty('date_reason');
  });

  it('the owner\'s earlier day asks why, saves nothing without a reason, then sends the date with the reason', async () => {
    const create = vi.spyOn(retail, 'createWithdrawal');
    open(owner, <WithdrawalForm branchId={branch} />);
    type('withdrawal-amount', '5000');
    type('withdrawal-date', earlier);
    const why = await screen.findByLabelText('Why an earlier date');
    expect(offendingWords(why.closest('form')?.textContent ?? '')).toEqual([]);
    const dashes = [0x2013, 0x2014].map((c) => String.fromCharCode(c));
    expect(dashes.some((d) => (why.closest('form')?.textContent ?? '').includes(d))).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: /^Save withdrawal/ }));
    await settle();
    expect(create).not.toHaveBeenCalled();
    type('withdrawal-date-reason', 'Slip found in the drawer');
    await settle();
    fireEvent.click(screen.getByRole('button', { name: /^Save withdrawal/ }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0]?.[0]).toMatchObject({ business_date: earlier, date_reason: 'Slip found in the drawer' });
  });

  // Review of #831: the same on every form, since each wires the reason into its own save.
  // JUSTIFICATION-A3: new test cases the review asked for, one row per form; no existing test covers them.
  type Api = typeof retail;
  const OTHER = owner.branches?.[1]?.id ?? '';
  const forms: [string, () => ReactElement, string, string | RegExp, string, keyof Api, () => Promise<void>, number?, (() => Promise<unknown>)?][] = [
    ['savings', () => <SavingsForm branchId={branch} />, 'savings-date', 'Save savings', 'business_date', 'createSavings', async () => {
      // The chosen day's suggestion has loaded: its token goes with the save.
      await screen.findByText(new RegExp(`Sold on ${Number(earlier.slice(8))} `));
    }],
    // A repayment's body is the second argument (the advance comes first); the advance is made before the form opens.
    ['repayments', () => <RepaymentForm branchId={branch} />, 'repay-date', 'Save repayment UGX 1,000$', 'paid_on', 'createRepayment', async () => {
      const advance = (await screen.findAllByRole('option', { name: /Test Owner 01/ }))[0] as HTMLOptionElement;
      fireEvent.change(box('repay-advance') as HTMLElement, { target: { value: advance.value } });
      type('repay-amount', '1000');
    }, 1, () => retail.createAdvance({ branch_id: branch, business_date: daysBefore(today, 5), date_reason: 'Older advance', party_id: 'a0000000-0000-4000-8000-000000000001', principal_minor: 5000 }, 'advance-for-repayment')],
    ['expenses', () => <ExpenseForm branchId={branch} />, 'expense-date', 'Save expense', 'business_date', 'createExpense', async () => {
      await pickChoice('Category', 'Transport');
      await pickChoice('Item', 'Fuel');
      type('expense-amount', '5000');
    }],
    ['banking', () => <BankingForm branchId={branch} />, 'banking-date', 'Save banking', 'business_date', 'createBanking', async () => {
      // The chosen day's expected figures have loaded (the form waits for them before it saves).
      await screen.findByText(/Already banked on/);
      type('banking-amount', '5000');
    }],
    ['advances', () => <AdvanceForm branchId={branch} />, 'advance-date', 'Save advance', 'business_date', 'createAdvance', async () => {
      await pickData('Who is the advance for?', 'Test Owner 01');
      type('advance-principal', '5000');
    }],
    ['Buy stock', () => <RestockForm />, 'bought-on', 'Save the purchase', 'purchased_on', 'createPurchase', async () => {
      await pickItem('LED bulb 9W screw');
      type(`q-0-${branch}`, '2');
      // Issue #1045: the supplier comes last and is needed to save; the mock's first one.
      await pickData('Supplier', 'Test Supplier 01');
    }],
    ['Move stock', () => <TransferForm fromBranchId={branch} />, 'transfer-date', 'Move stock', 'transfer_date', 'createTransfer', async () => {
      fireEvent.change(screen.getByLabelText('To branch'), { target: { value: OTHER } });
      await pickItem('LED bulb 9W screw');
      type('tq-0', '1');
    }],
  ];

  it.each(forms)('%s: the owner\'s earlier day saves only with a reason, which is sent with the date', async (_name, form, id, save, field, create, fill, arg = 0, setup) => {
    await setup?.();
    const sent = vi.spyOn(retail, create as 'createWithdrawal') as unknown as { mock: { calls: unknown[][] } } & Parameters<typeof expect>[0];
    open(owner, form());
    // The date first: a new day empties what depends on it (banking takes the new day's expected amount).
    type(id, earlier);
    await fill();
    await screen.findByLabelText('Why an earlier date');
    await settle();
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${save}`) }));
    await settle();
    expect(sent).not.toHaveBeenCalled();
    type(`${id}-reason`, 'Slip found in the drawer');
    await settle();
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${save}`) }));
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
    expect(sent.mock.calls[0]?.[arg]).toMatchObject({ [field]: earlier, date_reason: 'Slip found in the drawer', ...(create === 'createRepayment' ? { amount_minor: 1000 } : {}) });
  });

  it('the owner saving today sends no date and no reason', async () => {
    const create = vi.spyOn(retail, 'createWithdrawal');
    open(owner, <WithdrawalForm branchId={branch} />);
    type('withdrawal-amount', '5000');
    expect(screen.queryByLabelText('Why an earlier date')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Save withdrawal/ }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0]?.[0]).not.toHaveProperty('business_date');
  });
});

// Issue #1007, ADR-137: an expense or savings may be entered for today or one of the last 7 days by anyone who records them, with no
// reason, and the form says which day the entry is for. The owner keeps every earlier day with a reason (the tests above).
describe('recent days for expenses and savings (ADR-137)', () => {
  const yesterday = daysBefore(today, 1);

  it.each([
    ['expense-date', () => <ExpenseForm branchId={branch} />],
    ['savings-date', () => <SavingsForm branchId={branch} />],
  ] as [string, () => ReactElement][])('%s: a seller sees the box, limited to the last 7 days, and the day the entry is for', (id, form) => {
    open(seller, form());
    const field = box(id) as HTMLInputElement;
    expect(field.value).toBe(today);
    expect(field.max).toBe(today);
    expect(field.min).toBe(daysBefore(today, 7));
    expect(screen.getByTestId(`${id}-for`).textContent).toMatch(/^Entry for .* \(today\)$/);
    // Issue #1507: one row, "Today", on a laptop too; the line about the days shows once another day is chosen.
    expect(field.closest('.date-field-row')?.querySelector('.date-face-text')?.textContent).toBe('Today');
    expect(screen.queryByText(/You can enter today or any of the last 7 days/)).toBeNull();
    type(id, yesterday);
    expect(screen.getByText(/You can enter today or any of the last 7 days/)).toBeTruthy();
    expect(screen.getByTestId(`${id}-for`).textContent).toMatch(/^Entry for .* \(yesterday\)$/);
    // A recent day asks no reason, and shows a way to its Cash summary.
    expect(screen.queryByText('Why an earlier date')).toBeNull();
    expect(screen.getByRole('link', { name: /Cash book for/ })).toBeTruthy();
  });

  it('says why when a day older than 7 days is typed, and dates the entry for what it will be', () => {
    open(seller, <ExpenseForm branchId={branch} />);
    type('expense-date', daysBefore(today, 10));
    expect(screen.getByRole('alert').textContent).toMatch(/Older days are the owner's, so this entry is for/);
    expect(screen.getByTestId('expense-date-for').textContent).toMatch(/\(today\)$/);
  });

  it('an expense for yesterday is sent with its date and no reason', async () => {
    const create = vi.spyOn(retail, 'createExpense');
    open(seller, <ExpenseForm branchId={branch} />);
    type('expense-date', yesterday);
    await pickChoice('Category', 'Transport');
    await pickChoice('Item', 'Fuel');
    type('expense-amount', '5000');
    fireEvent.click(screen.getByRole('button', { name: /^Save expense/ }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    const body = create.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(body).toMatchObject({ business_date: yesterday });
    expect(body).not.toHaveProperty('date_reason');
  });

  it('a draft kept from a day older than 7 days does not bring that day back: the entry is for today and sends no date', async () => {
    const create = vi.spyOn(retail, 'createExpense');
    sessionStorage.setItem(`retail-draft:expense:${seller.user_id ?? ''}:${branch}`, JSON.stringify({ key: 'k2', draft: { date: daysBefore(today, 10), categoryId: '', itemId: '', partyId: '', amount: '', explanation: '' } }));
    open(seller, <ExpenseForm branchId={branch} />);
    expect(screen.getByTestId('expense-date-for').textContent).toMatch(/\(today\)$/);
    await pickChoice('Category', 'Transport');
    await pickChoice('Item', 'Fuel');
    type('expense-amount', '5000');
    fireEvent.click(screen.getByRole('button', { name: /^Save expense/ }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0]?.[0]).not.toHaveProperty('business_date');
  });

  it('savings follow the chosen day: its suggestion and its sold total are read for that day, and the save is dated that day', async () => {
    const suggestion = vi.spyOn(retail, 'savingsSuggestion');
    const create = vi.spyOn(retail, 'createSavings');
    open(seller, <SavingsForm branchId={branch} />);
    await screen.findByText(new RegExp(`Sold on ${Number(today.slice(8))} `));
    type('savings-date', yesterday);
    await screen.findByText(new RegExp(`Sold on ${Number(yesterday.slice(8))} `));
    expect(suggestion).toHaveBeenCalledWith(expect.objectContaining({ date: yesterday }));
    fireEvent.click(screen.getByRole('button', { name: /^Save savings/ }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    const body = create.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(body).toMatchObject({ business_date: yesterday });
    expect(body).not.toHaveProperty('date_reason');
  });
});

describe('on a phone (issue #1407)', () => {
  beforeEach(() => vi.stubGlobal('matchMedia', (media: string) => ({ matches: media === '(max-width: 719px)', media, addEventListener: () => undefined, removeEventListener: () => undefined })));
  afterEach(() => vi.unstubAllGlobals());
  const words = () => document.querySelector('.date-field-row .date-face-text')?.textContent;

  it('folds the day to Today in one row over the same date box, and says the day once another is chosen', async () => {
    const create = vi.spyOn(retail, 'createWithdrawal');
    open(owner, <WithdrawalForm branchId={branch} />);
    expect(words()).toBe('Today');
    expect(screen.getByLabelText('Date')).toBe(box('withdrawal-date'));
    expect((box('withdrawal-date') as HTMLInputElement).value).toBe(today);
    expect(screen.getByTestId('withdrawal-date-for').className).toBe('visually-hidden');
    type('withdrawal-date', daysBefore(today, 1));
    expect(words()).toBe('Yesterday');
    expect(screen.getByTestId('withdrawal-date-for').className).toBe('entry-for');
    expect(box('withdrawal-date-reason')).not.toBeNull();
    // Back to today: the entry goes with no date, as before, and the server dates it.
    type('withdrawal-date', today);
    expect(words()).toBe('Today');
    type('withdrawal-amount', '5000');
    fireEvent.click(screen.getByRole('button', { name: /^Save withdrawal/ }));
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0]?.[0]).not.toHaveProperty('business_date');
  });

  it('puts the amount banked before what was expected', async () => {
    open(owner, <BankingForm branchId={branch} />);
    const figures = await screen.findByLabelText('What to expect');
    expect((box('banking-amount') as HTMLElement).compareDocumentPosition(figures) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe('an amount is wrong only once the person has left the box (issue #1407)', () => {
  it('says nothing as Add banking opens on 0 and while it is typed in, then says it on leaving', async () => {
    const real = await retail.bankingExpected({ branchId: branch, date: today });
    retail.bankingExpected = () => Promise.resolve({ ...real, expected_minor: 0, expected_after_savings_minor: undefined, banked_so_far_minor: 0 });
    open(owner, <BankingForm branchId={branch} />);
    await waitFor(() => expect((box('banking-amount') as HTMLInputElement).value).toBe('0'));
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.blur(box('banking-amount') as HTMLElement);
    expect(screen.getByRole('alert').textContent).toBe('Enter the amount in whole shillings.');
  });

  it('says it on Save too', () => {
    open(owner, <WithdrawalForm branchId={branch} />);
    type('withdrawal-amount', '0');
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Save withdrawal/ }));
    expect(screen.getByRole('alert').textContent).toBe('Enter the amount in whole shillings.');
  });

  it.each([['slides off Save', 'pointerUp'], ['turns into a scroll', 'pointerCancel']] as const)('says it when the press %s, as the box was left', (_how, end) => {
    open(owner, <WithdrawalForm branchId={branch} />);
    type('withdrawal-amount', '0');
    box('withdrawal-amount')?.focus();
    const save = screen.getByRole('button', { name: /^Save withdrawal/ });
    fireEvent.pointerDown(save);
    save.focus();
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent[end](document.body);
    expect(screen.getByRole('alert').textContent).toBe('Enter the amount in whole shillings.');
  });

  // Review of #1486: the mark on a wrong amount waited for a second render, so the first press of Save found nothing to go to.
  const forms: [string, string, string, () => ReactElement][] = [
    ['Add banking', 'banking-amount', 'Save banking', () => <BankingForm branchId={branch} />],
    ['Add withdrawal', 'withdrawal-amount', 'Save withdrawal', () => <WithdrawalForm branchId={branch} />],
    ['New advance', 'advance-principal', 'Save advance', () => <AdvanceForm branchId={branch} />],
    ['Repay an advance', 'repay-amount', 'Save repayment', () => <RepaymentForm branchId={branch} />],
    ['Add savings', 'savings-amount', 'Save savings', () => <SavingsForm branchId={branch} />],
  ];
  describe.each([['with the box left first', true], ['with the cursor still in it', false]])('%s', (_how, leftFirst) => {
    it.each(forms)('one press of Save goes to the wrong amount and says it: %s', async (name, id, save, form) => {
      open(owner, form());
      await waitFor(() => expect(box(id)).not.toBeNull());
      if (name === 'New advance') await pickData('Who is the advance for?', 'Test Owner 01');
      await settle();
      // Far above anything the day can hold for savings; no amount at all for the others.
      type(id, id === 'savings-amount' ? '999999999999' : '0');
      if (leftFirst) fireEvent.blur(box(id) as HTMLElement);
      const button = screen.getByRole('button', { name: new RegExp(`^${save}`) });
      // The press as a browser sends it: the pointer goes down, the box is left, the button is pressed.
      box(id)?.focus();
      fireEvent.pointerDown(button);
      button.focus();
      // Nothing is drawn between the two, or the button would move from under the finger and the press be lost.
      if (!leftFirst) expect(box(id)?.getAttribute('aria-invalid')).not.toBe('true');
      fireEvent.click(button);
      expect(document.activeElement).toBe(box(id));
      expect(box(id)?.getAttribute('aria-invalid')).toBe('true');
      expect(screen.getAllByRole('alert').length).toBeGreaterThan(0);
    });
  });
});

// Issue #1507 (review of #1534): today is sent as no day at all, so a form left open past midnight would be saved on a day its row
// does not show. Each form is worked out again when the day changes. A day nobody chose is the new today (issue #1842); one chosen stays.
describe('a form left open past midnight', () => {
  afterEach(() => { vi.useRealTimers(); });

  it.each<[string, string, () => ReactElement]>([
    ['banking', 'banking-date', () => <BankingForm branchId={branch} />],
    ['withdrawals', 'withdrawal-date', () => <WithdrawalForm branchId={branch} />],
    ['advances', 'advance-date', () => <AdvanceForm branchId={branch} />],
    ['repayments', 'repay-date', () => <RepaymentForm branchId={branch} />],
    ['Buy stock', 'bought-on', () => <RestockForm />],
    ['Move stock', 'transfer-date', () => <TransferForm fromBranchId={branch} />],
  ])('%s: a day nobody chose goes on to today, and nobody is asked why', async (_name, id, form) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-24T20:59:30Z')); // 23:59:30 at the shop
    open(owner, form());
    const said = () => box(id)?.parentElement?.textContent;
    expect(said()).toBe('Today');
    expect(screen.queryByText(/^Why an earlier date/)).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(31_000); });
    expect(said()).toBe('Today');
    expect((box(id) as HTMLInputElement).value).toBe('2026-12-25');
    expect(screen.queryByText(/^Why an earlier date/)).toBeNull();
    // The same day, chosen now: then it is an earlier day, and it is asked for.
    fireEvent.change(box(id)!, { target: { value: '2026-12-24' } });
    expect(said()).toBe('Yesterday');
    expect(screen.getByText(/^Why an earlier date/)).toBeTruthy();
  });

  it('a withdrawal is saved on the day shown, left alone', async () => {
    const create = vi.spyOn(retail, 'createWithdrawal');
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(new Date('2026-12-24T20:59:30Z'));
    open(owner, <WithdrawalForm branchId={branch} />);
    type('withdrawal-amount', '5000');
    await act(async () => { await vi.advanceTimersByTimeAsync(31_000); });
    fireEvent.click(screen.getByRole('button', { name: /^Save withdrawal/ }));
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(create.mock.calls[0]?.[0]).toMatchObject({ amount_minor: 5000 });
    expect(create.mock.calls[0]?.[0]).not.toHaveProperty('business_date');
  });

  it('a withdrawal is saved on the day shown, chosen after midnight', async () => {
    const create = vi.spyOn(retail, 'createWithdrawal');
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(new Date('2026-12-24T20:59:30Z'));
    open(owner, <WithdrawalForm branchId={branch} />);
    type('withdrawal-amount', '5000');
    await act(async () => { await vi.advanceTimersByTimeAsync(31_000); });
    type('withdrawal-date', '2026-12-24');
    type('withdrawal-date-reason', 'Closed after midnight');
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    fireEvent.click(screen.getByRole('button', { name: /^Save withdrawal/ }));
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(create.mock.calls[0]?.[0]).toMatchObject({ business_date: '2026-12-24', date_reason: 'Closed after midnight' });
  });
});
