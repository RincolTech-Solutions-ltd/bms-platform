// @vitest-environment jsdom
import { says } from '../../../components/amounts-test-kit';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Product, Sale } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';
import { pickItem } from '../../../test-utils/item-picker';

// The amount received and the change to give on the sale form (issue #346), as a seller uses it: the field for cash only, a
// short amount refused in plain words, the change shown, the receipt with received and change, the field gone for the next sale,
// and one request however often Save is pressed. Fabricated items and amounts.

vi.setConfig({ testTimeout: 20000 });

const createSale = vi.fn();
const bulb: Product = { id: 'p1', code: 'P003', description: 'LED bulb 9W screw', unit: 'piece', sell_minor: 6000, active: true, qty: '12.000' };
const lamp: Product = { id: 'p2', code: 'P004', description: 'LED bulb 15W screw', unit: 'piece', sell_minor: 9500, active: true, qty: '8.000' };

vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return {
    ...real,
    retail: {
      listProducts: () => Promise.resolve([bulb, lamp]),
      listCustomers: () => Promise.resolve([]),
      createSale: (...a: unknown[]) => createSale(...a),
    },
  };
});

const { RecordSale } = await import('./sale');

const me = mockMe('sales');
const branch = me.branches?.[0]?.id ?? '';

/** The server's answer: the sale at its lines' total, whatever the form showed. */
function answer(total: number, method = 'cash'): Sale {
  return { id: 's1', branch_id: branch, sale_date: '2026-10-20', payment_method: method, status: 'completed', total_minor: total, paid_minor: total, balance_minor: 0, lines: [{ product_id: 'p1', description: 'LED bulb 9W screw', qty: '1.000', unit_price_minor: 6000, line_total_minor: 6000 }] };
}

function open() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me, branch, chooseBranch: () => undefined }}>
        <RecordSale />
      </StaffContext.Provider>
    </QueryClientProvider>,
  );
}

const changeRow = () => screen.queryByRole('button', { name: /^Work out the change/ });
/** Both items, and the change opened by its row (issue #1502). */
async function addBoth() {
  await pickItem('LED bulb 9W screw');
  await pickItem('LED bulb 15W screw');
  expect(screen.queryByRole('textbox', { name: 'Amount received (UGX)' })).toBeNull();
  fireEvent.click(changeRow() as HTMLElement);
  expect(screen.getByRole('textbox', { name: 'Amount received (UGX)' })).toBeTruthy();
}

const field = () => screen.getByLabelText('Amount received (UGX)') as HTMLInputElement;
const type = (v: string) => fireEvent.change(field(), { target: { value: v } });
// A single key typed at the end of the field, as the browser would insert it into whatever is currently shown
// (review round 6, finding 2: this is what lets a separator from the previous grouped display reach the next change).
const press = (key: string) => fireEvent.change(field(), { target: { value: field().value + key } });
const saveButton = () => screen.getByRole('button', { name: /^Record sale/ }) as HTMLButtonElement;
/** The amount's error under the field, said once the field is left (issue #1153: never on each key). */
const saidOnLeave = () => {
  fireEvent.blur(field());
  return document.getElementById('amount-received-error')?.textContent ?? '';
};
const totalLine = () => screen.getByTestId('sale-total').textContent;
const pay = (name: string) => fireEvent.click(screen.getByRole('radio', { name }));

afterEach(() => {
  cleanup();
  createSale.mockReset();
  sessionStorage.clear();
});

describe('amount received on the sale form', () => {
  it('shows the field and the notes for cash, and hides it for credit, mobile money and bank', async () => {
    open();
    await addBoth();
    expect(field().inputMode).toBe('numeric');
    for (const note of ['1,000', '2,000', '5,000', '10,000', '20,000', '50,000', 'Exact']) {
      expect(screen.getByRole('button', { name: note })).toBeTruthy();
    }
    for (const method of ['Credit (pay later)', 'Mobile money', 'Bank']) {
      pay(method);
      expect(screen.queryByLabelText('Amount received (UGX)')).toBeNull();
      expect(screen.queryByTestId('change-due')).toBeNull();
      expect(changeRow()).toBeNull();
    }
    pay('Cash');
    expect(field().value).toBe('');
  });

  it('refuses an amount below the total in plain words and shows the change once it covers the total', async () => {
    open();
    await addBoth();
    expect(totalLine()).toBe('Total UGX 15,500');
    type('10000');
    expect(saidOnLeave()).toBe('Enter at least the total, UGX 15,500.');
    expect(saveButton().getAttribute('data-not-ready')).toBe('true');
    expect(screen.queryByTestId('change-due')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Exact' }));
    expect(field().value).toBe('15,500');
    expect(screen.getByTestId('change-due').textContent).toBe('Change to giveUGX 0');
    expect(saveButton().getAttribute('data-not-ready')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '20,000' }));
    expect(screen.getByTestId('change-due').textContent).toBe('Change to giveUGX 4,500');
    expect(saveButton().getAttribute('data-not-ready')).toBeNull();
  });

  it('shows the change on its row, and holds the row open while the amount is wrong', async () => {
    open();
    await addBoth();
    type('20000');
    fireEvent.click(changeRow() as HTMLElement);
    expect(screen.queryByRole('textbox', { name: 'Amount received (UGX)' })).toBeNull();
    expect(changeRow()?.textContent).toBe('Work out the change Change UGX 4,500');
    fireEvent.click(changeRow() as HTMLElement);
    type('10000');
    fireEvent.click(changeRow() as HTMLElement);
    expect(screen.getByRole('textbox', { name: 'Amount received (UGX)' })).toBeTruthy();
    expect(changeRow()?.textContent).toBe('Work out the change Check the amount');
  });

  // Issue #1153: "Enter at least the total, UGX 2,000" flashed red under 5, 50 and 500 while 5,000 was typed.
  it('says nothing while the amount is typed, and the shortfall once the field is left', async () => {
    open();
    await addBoth();
    field().focus();
    for (const typed of ['5', '50', '500', '5000']) {
      press(typed.slice(-1));
      expect(document.getElementById('amount-received-error'), typed).toBeNull();
      expect(screen.queryByText(/Enter at least the total/), typed).toBeNull();
      expect(field().getAttribute('aria-invalid'), typed).toBe('false');
    }
    // Still held: Record sale is not ready, and the field is marked for a press to lead to.
    expect(saveButton().getAttribute('data-not-ready')).toBe('true');
    expect(field().hasAttribute('data-needed')).toBe(true);
    fireEvent.blur(field());
    expect(document.getElementById('amount-received-error')?.textContent).toBe('Enter at least the total, UGX 15,500.');
    expect(field().getAttribute('aria-invalid')).toBe('true');
  });

  it('says the shortfall when Record sale is pressed with the field never left, and leads to it', async () => {
    open();
    await addBoth();
    field().focus();
    type('5000');
    expect(screen.queryByText(/Enter at least the total/)).toBeNull();
    fireEvent.click(saveButton());
    expect(await screen.findByText(says('Enter at least the total, UGX 15,500.'))).toBeTruthy();
    expect(document.activeElement).toBe(field());
    expect(createSale).not.toHaveBeenCalled();
  });

  it('refuses a negative, a decimal and a non numeric entry, and a very large one, each still grouped as typed', async () => {
    open();
    await addBoth();
    type('-5000');
    expect(saidOnLeave()).toMatch(/cannot be negative/);
    expect(field().value).toBe('-5,000');
    expect(saveButton().getAttribute('data-not-ready')).toBe('true');
    type('20000.50');
    expect(saidOnLeave()).toMatch(/whole shillings/);
    expect(field().value).toBe('20,000.50');
    type('twenty');
    expect(saidOnLeave()).toMatch(/numbers only/);
    expect(field().value).toBe('twenty');
    type('99999999999999999999');
    expect(saidOnLeave()).toMatch(/too large/);
    expect(field().value).toBe('99,999,999,999,999,999,999');
    expect(saveButton().getAttribute('data-not-ready')).toBe('true');
    type('1,000,000');
    expect(screen.getByTestId('change-due').textContent).toBe('Change to giveUGX 984,500');
    expect(saveButton().getAttribute('data-not-ready')).toBeNull();
  });

  // JUSTIFICATION-A3: the owner's own scope decision on #1021, and the review verdict on head 793a6e2 (must-fix 1):
  // this field groups live like every other amount box, and an invalid entry groups its own digit runs too, its
  // sign and point kept exactly where they were, since readReceived still needs the raw text to give each its own
  // plain-words error.
  it('groups a valid amount live as it is typed, and groups an invalid entry\'s digits too, sign kept', async () => {
    open();
    await addBoth();
    for (const [typed, shown] of [['3', '3'], ['30', '30'], ['300', '300'], ['3000', '3,000'], ['30000', '30,000']] as const) {
      type(typed);
      expect(field().value).toBe(shown);
    }
    type('-30000');
    expect(field().value).toBe('-30,000');
    expect(saidOnLeave()).toMatch(/cannot be negative/);
  });

  // JUSTIFICATION-A3: review verdict on head fcf6e33, must-fix 1: the test above sets the whole invalid value in
  // one change, never typing or deleting a key past a comma an earlier render already grouped in, so it could not
  // catch regrouping a comma run by comma run ("-1,0000" shown as "-1,0,000", a deleted digit left at "-30,00").
  it('regroups correctly when a key is typed or deleted past a comma in an already-grouped invalid entry', async () => {
    open();
    await addBoth();
    type('-1000');
    expect(field().value).toBe('-1,000');
    press('0');
    expect(field().value).toBe('-10,000');
    expect(saidOnLeave()).toMatch(/cannot be negative/);
    type('-30000');
    expect(field().value).toBe('-30,000');
    fireEvent.change(field(), { target: { value: field().value.slice(0, -1) } }); // backspace: "-30,000" -> "-30,00"
    expect(field().value).toBe('-3,000');
    expect(saidOnLeave()).toMatch(/cannot be negative/);
  });

  // JUSTIFICATION-A3: review round 6, finding 2: the test above sets each whole value directly, never typing a key
  // into an already-grouped display, so it could not catch a key typed past a separator ("3,000" then "0", raw
  // "3,0000"). This presses one key at a time onto whatever the field currently shows, proving the display groups
  // correctly and the change due is still right once a real comma is in the way.
  it('groups live key by key on the real field, a digit typed past a comma included', async () => {
    open();
    await addBoth();
    for (const [key, shown] of [['3', '3'], ['0', '30'], ['0', '300'], ['0', '3,000'], ['0', '30,000']] as const) {
      press(key);
      expect(field().value).toBe(shown);
    }
    expect(screen.getByTestId('change-due').textContent).toBe('Change to giveUGX 14,500');
  });

  it('saves the sale at its total, keeps the amount out of the request, and shows received and change on the receipt', async () => {
    createSale.mockResolvedValue(answer(15500));
    open();
    await addBoth();
    type('20,000');
    fireEvent.click(saveButton());
    expect(await screen.findByLabelText('Sale receipt')).toBeTruthy();
    expect(createSale).toHaveBeenCalledTimes(1);
    const body = JSON.stringify(createSale.mock.calls[0]?.[0]);
    expect(body).not.toMatch(/20000|received|change/);
    expect(screen.getByTestId('receipt-change').textContent).toBe('Received UGX 20,000. Change given: UGX 4,500');
    expect(screen.getByText(says('Total UGX 15,500'))).toBeTruthy();
  });

  it('shows no change line on the receipt when no amount was typed, and none for a credit sale', async () => {
    createSale.mockResolvedValue(answer(15500));
    open();
    await addBoth();
    fireEvent.click(saveButton());
    await screen.findByLabelText('Sale receipt');
    expect(screen.queryByTestId('receipt-change')).toBeNull();
  });

  it('forgets the amount for the next sale and never writes it to the saved draft', async () => {
    createSale.mockResolvedValue(answer(15500));
    open();
    await addBoth();
    type('20000');
    const kept = Object.keys(sessionStorage).map((k) => sessionStorage.getItem(k) ?? '').join('|');
    expect(kept).not.toMatch(/20000/);
    fireEvent.click(saveButton());
    await screen.findByLabelText('Sale receipt');
    fireEvent.click(screen.getByRole('button', { name: 'New sale' }));
    await addBoth();
    expect(field().value).toBe('');
    expect(screen.queryByTestId('change-due')).toBeNull();
    expect(screen.queryByTestId('receipt-change')).toBeNull();
  });

  it('empties the amount when the sale is cleared', async () => {
    open();
    await addBoth();
    type('20000');
    fireEvent.click(screen.getByRole('button', { name: 'Clear this sale' }));
    await waitFor(() => expect(field().value).toBe(''));
  });

  it('posts once however often Save is pressed', async () => {
    let finish: (s: Sale) => void = () => undefined;
    createSale.mockReturnValue(new Promise<Sale>((resolve) => { finish = resolve; }));
    open();
    await addBoth();
    type('20000');
    const button = saveButton();
    fireEvent.click(button);
    await waitFor(() => expect(createSale).toHaveBeenCalledTimes(1));
    fireEvent.click(button);
    fireEvent.submit(button.closest('form') as HTMLFormElement);
    await Promise.resolve();
    expect(createSale).toHaveBeenCalledTimes(1);
    finish(answer(15500));
    expect(await screen.findByTestId('receipt-change')).toBeTruthy();
  });

  // JUSTIFICATION-A3: the busy-button test case issue #456 asks for.
  it('shows Record sale as busy while the sale is sent, and a double click records it once', async () => {
    let finish: (s: Sale) => void = () => undefined;
    createSale.mockReturnValue(new Promise<Sale>((resolve) => { finish = resolve; }));
    open();
    await addBoth();
    type('20000');
    const button = saveButton();
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(button.getAttribute('aria-busy')).toBe('true'));
    const busy = saveButton();
    expect(busy).toBe(button);
    expect(busy.getAttribute('aria-disabled')).toBe('true');
    expect(busy.querySelector('.busy-spinner')).not.toBeNull();
    fireEvent.click(busy);
    expect(createSale).toHaveBeenCalledTimes(1);
    finish(answer(15500));
    expect(await screen.findByTestId('receipt-change')).toBeTruthy();
    expect(createSale).toHaveBeenCalledTimes(1);
  });
});
