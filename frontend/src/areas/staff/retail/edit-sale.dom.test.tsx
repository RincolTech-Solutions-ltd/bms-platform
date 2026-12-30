// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { Sale } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';

/** A button that may be pressed: not disabled, and not a primary button whose form is still not ready (issue #526). */
const ready = (b: unknown) => !(b as HTMLButtonElement).disabled && (b as HTMLElement).getAttribute('data-not-ready') !== 'true';

// Edit this sale (issue #1010) as a person uses it: who sees it, what the form shows and refuses, one request however often the button
// is pressed, the request that goes out for the gg2 case, and each refusal in plain words. Fabricated names and amounts.

vi.setConfig({ testTimeout: 20000 });
// The action reads the shop's day itself (review of #1534), so the clock stands on the day of these fabricated records.
vi.useFakeTimers({ toFake: ['Date'] });
vi.setSystemTime(new Date('2026-12-04T09:00:00Z'));
afterAll(() => vi.useRealTimers());

const editSale = vi.fn();
// Issue #1022: the live floor check is a separate route, mocked on its own so a test controls exactly which line fails.
// Resolves ok:true by default (the common case), so a test that does not care about the floor sees no message.
const checkPriceFloor = vi.fn().mockResolvedValue({ ok: true });

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return { ...real, Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a> };
});

vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return { ...real, retail: { editSale: (...a: unknown[]) => editSale(...a), checkPriceFloor: (...a: unknown[]) => checkPriceFloor(...a) } };
});

const { RetailError } = await import('../../../api/retail');
const { retailMessage } = await import('../../../api/retail-errors');
const { EditSaleAction } = await import('./edit-sale');
const { SaleDetail } = await import('./sales');
const { DoneToast, doneToasts } = await import('./toast');

afterEach(() => {
  cleanup();
  editSale.mockReset();
  checkPriceFloor.mockReset().mockResolvedValue({ ok: true });
  sessionStorage.clear();
});

const admin = mockMe('admin');
const seller = mockMe('sales');
const branch = admin.branches?.[0]?.id ?? '';
const today = '2026-12-04';
const gg2: Sale = {
  id: 's1',
  sale_no: 'RS00000001',
  branch_id: branch,
  sale_date: '2026-12-03',
  payment_method: 'cash',
  status: 'completed',
  total_minor: 20000,
  paid_minor: 20000,
  balance_minor: 0,
  lines: [{ id: 'l1', line_no: 1, product_id: 'p1', description: 'Test Item gg2', qty: '1.000', unit_price_minor: 20000, line_total_minor: 20000 }],
};
const refusal = (code: string, status = 422) => new RetailError(retailMessage({ code }, status), status, code);

function screenOf(me: ReturnType<typeof mockMe>, node: ReactElement) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } }, mutationCache: doneToasts() })}>
      <StaffContext.Provider value={{ me, branch }}>{node}</StaffContext.Provider>
      <DoneToast />
    </QueryClientProvider>,
  );
}

const toastText = () => document.querySelector('.toast-success')?.textContent ?? null;
const open = () => fireEvent.click(screen.getByRole('button', { name: 'Edit this sale' }));
const save = () => screen.getByRole('button', { name: /^Save the corrected sale/ }) as HTMLButtonElement;
const price = () => screen.getByLabelText('Selling price') as HTMLInputElement;
const why = () => screen.getByLabelText('Why is it being changed?') as HTMLInputElement;

describe('who is offered Edit this sale', () => {
  it('shows the button to a holder of retail.sale.void and retail.sale.create at the branch, on a completed sale', () => {
    screenOf(admin, <EditSaleAction sale={gg2} />);
    expect(screen.getByRole('button', { name: 'Edit this sale' })).toBeTruthy();
  });

  it('shows nothing to a seller, on a deleted sale, or at another branch', () => {
    screenOf(seller, <EditSaleAction sale={gg2} />);
    expect(screen.queryByRole('button', { name: 'Edit this sale' })).toBeNull();
    cleanup();
    screenOf(admin, <EditSaleAction sale={{ ...gg2, status: 'voided' }} />);
    expect(screen.queryByRole('button', { name: 'Edit this sale' })).toBeNull();
    cleanup();
    const otherBranch = { ...admin, permission_scopes: { ...admin.permission_scopes, 'retail.sale.void': { all_branches: false, branch_ids: ['some-other-branch'] } } };
    screenOf(otherBranch, <EditSaleAction sale={gg2} />);
    expect(screen.queryByRole('button', { name: 'Edit this sale' })).toBeNull();
  });

  it('says why a credit sale with a payment, an imported sale and a written-off sale cannot be edited', () => {
    screenOf(admin, <EditSaleAction sale={{ ...gg2, payment_method: 'credit', paid_minor: 2000 }} />);
    expect(screen.queryByRole('button', { name: 'Edit this sale' })).toBeNull();
    expect(screen.getByTestId('edit-blocked').textContent).toMatch(/had a payment or a return/);
    cleanup();
    screenOf(admin, <EditSaleAction sale={{ ...gg2, historical: true }} />);
    expect(screen.getByTestId('edit-blocked').textContent).toMatch(/imported from the old records/);
    cleanup();
    screenOf(admin, <EditSaleAction sale={{ ...gg2, write_off: { unpaid_minor: 500 } }} />);
    expect(screen.getByTestId('edit-blocked').textContent).toMatch(/written off/);
  });
});

describe('the form', () => {
  it('opens on the sale as it was sold and says what is allowed and what is refused', () => {
    screenOf(admin, <EditSaleAction sale={gg2} />);
    expect(screen.queryByRole('form', { name: 'Edit this sale' })).toBeNull();
    open();
    expect(screen.getByRole('form', { name: 'Edit this sale' })).toBeTruthy();
    expect((screen.getByLabelText('Quantity') as HTMLInputElement).value).toBe('1');
    expect(price().value).toBe('20,000');
    expect(screen.getByRole('radio', { checked: true }).textContent).toBe('Cash');
    const words = document.querySelector('form')!.textContent ?? '';
    expect(words).toMatch(/keeps its date/);
    expect(words).toMatch(/The money is recorded today, in today's takings and deleted sales, and the totals of the day it was sold stay as they were/);
    expect(words).not.toMatch(/as a correction/);
    expect(words).toMatch(/credit sale that has had a payment, a sale with returns/);
  });

  // JUSTIFICATION-A3: issue #1021 point 5 asks for a DOM test on Edit this sale of the live grouping and the stored integer.
  // Stepped one keystroke at a time rather than the whole value in one change (review round 7, should-fix 5); the request
  // payload itself (`unit_price_minor`) typed this same stepped way is asserted separately below ("sends the stepped,
  // grouped price..."), not only inferred from the line total here.
  it('groups the price as it is typed, key by key, and keeps the plain integer for the line total (issue #1021)', () => {
    screenOf(admin, <EditSaleAction sale={gg2} />);
    open();
    fireEvent.change(price(), { target: { value: '' } });
    expect(price().value).toBe('');
    for (const [key, expected] of [['3', '3'], ['0', '30'], ['0', '300'], ['0', '3,000'], ['0', '30,000']] as const) {
      fireEvent.change(price(), { target: { value: price().value + key } });
      expect(price().value).toBe(expected);
    }
    expect(screen.getByTestId('edit-line-total-1').textContent).toBe('Line total UGX 30,000');
  });

  // A later review's must-fix 5: the stepped, grouped typing above only proves the line total text, the same gap the
  // Sell screen's own equivalent closed (review round 8, must-fix 5, "sends the digit-only stored price..." in
  // sale-bar.dom.test.tsx): the price is typed the same key-by-key way, and the request body sent to the server is
  // asserted directly (`unit_price_minor: 30000`), not only inferred from the displayed total.
  it('sends the digit-only stored price typed key by key, not the grouped display text', async () => {
    editSale.mockResolvedValue({ ...gg2, id: 's2', sale_no: 'RS00000002', total_minor: 30000 });
    screenOf(admin, <EditSaleAction sale={gg2} />);
    open();
    fireEvent.change(price(), { target: { value: '' } });
    for (const key of ['3', '0', '0', '0', '0']) fireEvent.change(price(), { target: { value: price().value + key } });
    expect(price().value).toBe('30,000');
    fireEvent.change(why(), { target: { value: 'Wrong price typed' } });
    expect(save().textContent).toBe('Save the corrected sale UGX 30,000');
    fireEvent.click(save());
    await waitFor(() => expect(editSale).toHaveBeenCalledTimes(1));
    expect(editSale).toHaveBeenCalledWith('s1', { reason: 'Wrong price typed', lines: [{ line_no: 1, unit_price_minor: 30000 }] }, expect.any(String));
  });

  it('does not offer a way of paying for a credit sale', () => {
    screenOf(admin, <EditSaleAction sale={{ ...gg2, payment_method: 'credit', paid_minor: 0, balance_minor: 20000 }} />);
    open();
    expect(screen.queryByRole('radiogroup', { name: 'How is it paid?' })).toBeNull();
  });

  it('shows the new total, the difference and the days before anything is sent', () => {
    screenOf(admin, <EditSaleAction sale={gg2} />);
    open();
    fireEvent.change(price(), { target: { value: '25000' } });
    expect(screen.getByTestId('edit-line-total-1').textContent).toBe('Line total UGX 25,000');
    const review = screen.getByTestId('edit-sale-review').textContent ?? '';
    expect(review).toMatch(/Total was UGX 20,000, will be UGX 25,000 \(up UGX 5,000\)/);
    expect(review).toMatch(/Dated 3 Dec 2026; the money is recorded today, 4 Dec 2026, in today's takings and deleted sales; that day's totals stay as they were\./);
  });

  it('keeps the button asking for a change and a reason, and sends nothing until both are there', () => {
    screenOf(admin, <EditSaleAction sale={gg2} />);
    open();
    expect(ready(save())).toBe(false);
    expect(screen.getByRole('alert').textContent).toBe('Change a price, a quantity or how it was paid first.');
    fireEvent.change(price(), { target: { value: '25000' } });
    expect(screen.getByRole('alert').textContent).toBe('Say why, in at least 5 characters.');
    fireEvent.change(why(), { target: { value: 'Wrong price typed' } });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(ready(save())).toBe(true);
    fireEvent.change(price(), { target: { value: 'abc' } });
    expect(ready(save())).toBe(false);
    fireEvent.submit(screen.getByRole('form', { name: 'Edit this sale' }));
    expect(editSale).not.toHaveBeenCalled();
  });

  it('keeps the sale as it is when Keep the sale as it is is pressed', () => {
    screenOf(admin, <EditSaleAction sale={gg2} />);
    open();
    fireEvent.change(price(), { target: { value: '25000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Keep the sale as it is' }));
    expect(screen.queryByRole('form', { name: 'Edit this sale' })).toBeNull();
    open();
    expect(price().value).toBe('20,000');
    expect(editSale).not.toHaveBeenCalled();
  });
});

describe('saving the correction', () => {
  it('sends the gg2 case once, with the changed price and the reason, and says what replaced what', async () => {
    let finish: (v: unknown) => void = () => undefined;
    editSale.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    screenOf(admin, <EditSaleAction sale={gg2} />);
    open();
    fireEvent.change(price(), { target: { value: '25000' } });
    fireEvent.change(why(), { target: { value: '  Wrong price typed ' } });
    fireEvent.click(save());
    fireEvent.click(save());
    fireEvent.submit(screen.getByRole('form', { name: 'Edit this sale' }));
    await waitFor(() => expect(editSale).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(save().getAttribute('aria-busy')).toBe('true'));
    expect(editSale).toHaveBeenCalledWith('s1', { reason: 'Wrong price typed', lines: [{ line_no: 1, unit_price_minor: 25000 }] }, expect.any(String));
    finish({ ...gg2, id: 's2', sale_no: 'RS00000002', total_minor: 25000, edit: { replaces_sale_id: 's1', replaces_sale_no: 'RS00000001', money_day: today } });
    await waitFor(() => expect(screen.queryByRole('form', { name: 'Edit this sale' })).toBeNull());
    await waitFor(() => expect(toastText()).toBe('Sale RS00000001 was replaced by sale RS00000002, with the same date.'));
  });

  it('repeats the Idempotency-Key when a lost answer is sent again', async () => {
    editSale.mockRejectedValueOnce(new Error('network down')).mockResolvedValue({ ...gg2, id: 's2', sale_no: 'RS00000002' });
    screenOf(admin, <EditSaleAction sale={gg2} />);
    open();
    fireEvent.change(price(), { target: { value: '25000' } });
    fireEvent.change(why(), { target: { value: 'Wrong price typed' } });
    fireEvent.click(save());
    await waitFor(() => expect(editSale).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    await new Promise((r) => setTimeout(r));
    fireEvent.click(save());
    await waitFor(() => expect(editSale).toHaveBeenCalledTimes(2));
    expect(editSale.mock.calls[1]![2]).toBe(editSale.mock.calls[0]![2]);
  });

  it('says each refusal in plain words and keeps the form open', async () => {
    const send = () => fireEvent.click(save());
    editSale.mockRejectedValueOnce(refusal('sale_has_returns'));
    screenOf(admin, <EditSaleAction sale={gg2} />);
    open();
    fireEvent.change(price(), { target: { value: '25000' } });
    fireEvent.change(why(), { target: { value: 'Wrong price typed' } });
    send();
    await waitFor(() => expect(screen.getByText(/This sale changed while you were looking at it/)).toBeTruthy());
    await new Promise((r) => setTimeout(r));
    editSale.mockRejectedValueOnce(refusal('sale_from_order'));
    send();
    await waitFor(() => expect(screen.getByText('This sale was made from a customer order. Change the order instead.')).toBeTruthy());
    await new Promise((r) => setTimeout(r));
    editSale.mockRejectedValueOnce(refusal('edit_needs_approval'));
    send();
    await waitFor(() => expect(screen.getByText(/needs an administrator to approve it, so it cannot be edited in one step/)).toBeTruthy());
    expect(screen.getByRole('form', { name: 'Edit this sale' })).toBeTruthy();
  });

  it('shows a refusal of the price rule in the server words, never a cost', async () => {
    editSale.mockRejectedValueOnce(refusal('price_below_cost'));
    screenOf(admin, <EditSaleAction sale={gg2} />);
    open();
    fireEvent.change(price(), { target: { value: '100' } });
    fireEvent.change(why(), { target: { value: 'Wrong price typed' } });
    fireEvent.click(save());
    await waitFor(() => expect(screen.getByText("One of the prices is not above the item's buying price. Raise the price.")).toBeTruthy());
  });
});

// JUSTIFICATION-A3: a new describe block of issue #1022's own tests, independent of the existing ones in this file.
describe('the minimum profit floor (issue #1022)', () => {
  const belowCostHolder = {
    ...admin,
    permissions: [...(admin.permissions ?? []), 'retail.price.below_cost'],
    permission_scopes: { ...admin.permission_scopes, 'retail.price.below_cost': { all_branches: true, branch_ids: [] } },
  };

  it('shows the message under the price, never the cost, and blocks Save for someone without the permission', async () => {
    checkPriceFloor.mockResolvedValue({ ok: false });
    screenOf(admin, <EditSaleAction sale={gg2} />);
    open();
    fireEvent.change(price(), { target: { value: '100' } });
    fireEvent.change(why(), { target: { value: 'Wrong price typed' } });
    await waitFor(() => expect(checkPriceFloor).toHaveBeenCalled(), { timeout: 2000 });
    await waitFor(() => expect(screen.getByTestId('edit-price-floor-0').textContent).toBe('The selling price is too low. It must be above the buying price.'));
    expect(ready(save())).toBe(false);
    fireEvent.submit(screen.getByRole('form', { name: 'Edit this sale' }));
    expect(editSale).not.toHaveBeenCalled();
    const asked = checkPriceFloor.mock.calls[0]![0] as Record<string, unknown>;
    expect(asked).toMatchObject({ product_id: 'p1', price_minor: 100 });
    expect(JSON.stringify(asked)).not.toMatch(/cost/);
  });

  it('a holder of retail.price.below_cost sees the same message but confirms once more before it is sent', async () => {
    checkPriceFloor.mockResolvedValue({ ok: false });
    editSale.mockResolvedValue({ ...gg2, id: 's2', sale_no: 'RS00000002' });
    screenOf(belowCostHolder, <EditSaleAction sale={gg2} />);
    open();
    fireEvent.change(price(), { target: { value: '100' } });
    fireEvent.change(why(), { target: { value: 'Wrong price typed' } });
    await waitFor(() => expect(screen.getByTestId('edit-price-floor-0')).toBeTruthy());
    expect(ready(save())).toBe(true);
    fireEvent.click(save());
    expect(editSale).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId('edit-confirm-below-floor')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Sell below the buying price anyway' }));
    await waitFor(() => expect(editSale).toHaveBeenCalledTimes(1));
  });

  it('under a band says minimum profit, never the buying price, and confirms in those words (issue #1064)', async () => {
    checkPriceFloor.mockResolvedValue({ ok: false, rule: 'minimum_profit' });
    editSale.mockResolvedValue({ ...gg2, id: 's2', sale_no: 'RS00000002' });
    screenOf(belowCostHolder, <EditSaleAction sale={gg2} />);
    open();
    fireEvent.change(price(), { target: { value: '100' } });
    fireEvent.change(why(), { target: { value: 'Wrong price typed' } });
    await waitFor(() => expect(screen.getByTestId('edit-price-floor-0').textContent).toBe('The selling price is below the minimum profit set by the owner.'));
    fireEvent.click(save());
    await waitFor(() => expect(screen.getByTestId('edit-confirm-below-floor').textContent).not.toContain('buying price'));
    fireEvent.click(screen.getByRole('button', { name: 'Sell below the minimum profit anyway' }));
    await waitFor(() => expect(editSale).toHaveBeenCalledTimes(1));
  });

  it('puts right how a sale was paid without a word about its prices, whatever the price in the list is now (issue #1787)', async () => {
    checkPriceFloor.mockResolvedValue({ ok: false, rule: 'list_price', lowest_price_minor: 30_000 });
    editSale.mockResolvedValue({ ...gg2, id: 's2', sale_no: 'RS00000002' });
    screenOf(admin, <EditSaleAction sale={gg2} />);
    open();
    fireEvent.click(screen.getByRole('radio', { name: 'Bank' }));
    fireEvent.change(why(), { target: { value: 'Paid at the bank' } });
    await new Promise((done) => setTimeout(done, 500));
    expect(checkPriceFloor).not.toHaveBeenCalled();
    expect(ready(save())).toBe(true);
    fireEvent.submit(screen.getByRole('form', { name: 'Edit this sale' }));
    await waitFor(() => expect(editSale).toHaveBeenCalledTimes(1));
  });

  it('says that a price is below what the owner allows, without the figure for someone who may not see it (issue #1787)', async () => {
    checkPriceFloor.mockResolvedValue({ ok: false, rule: 'owner_price' });
    screenOf(belowCostHolder, <EditSaleAction sale={gg2} />);
    open();
    fireEvent.change(price(), { target: { value: '100' } });
    fireEvent.change(why(), { target: { value: 'Wrong price typed' } });
    await waitFor(() => expect(screen.getByTestId('edit-price-floor-0').textContent).toBe('The selling price is below the lowest price the owner allows.'));
    fireEvent.submit(screen.getByRole('form', { name: 'Edit this sale' }));
    expect(await screen.findByRole('button', { name: 'Sell below the lowest price anyway' })).toBeTruthy();
  });

  it('names the lowest price allowed when the server sends it (issue #1064)', async () => {
    checkPriceFloor.mockResolvedValue({ ok: false, rule: 'minimum_profit', lowest_price_minor: 12500 });
    screenOf(admin, <EditSaleAction sale={gg2} />);
    open();
    fireEvent.change(price(), { target: { value: '100' } });
    fireEvent.change(why(), { target: { value: 'Wrong price typed' } });
    await waitFor(() => expect(screen.getByTestId('edit-price-floor-0').textContent).toBe('The selling price is too low. The lowest price allowed is UGX 12,500.'));
  });

  it('shows no message when the check cannot be reached, as an offline clash already behaves', async () => {
    checkPriceFloor.mockRejectedValue(new Error('network down'));
    screenOf(admin, <EditSaleAction sale={gg2} />);
    open();
    fireEvent.change(price(), { target: { value: '100' } });
    fireEvent.change(why(), { target: { value: 'Wrong price typed' } });
    await waitFor(() => expect(checkPriceFloor).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByTestId('edit-price-floor-0')).toBeNull();
  });
});

describe('the sale page', () => {
  const edited: Sale = { ...gg2, status: 'voided', void_reason: 'Edited: Wrong price typed', edit: { replaced_by_sale_id: 's2', replaced_by_sale_no: 'RS00000002' } };
  const replacement: Sale = { ...gg2, id: 's2', sale_no: 'RS00000002', total_minor: 25000, edit: { replaces_sale_id: 's1', replaces_sale_no: 'RS00000001', money_day: today } };

  it('shows an edited sale as deleted and replaced, with the reason', () => {
    screenOf(admin, <SaleDetail sale={edited} today={today} />);
    const text = screen.getByRole('region', { name: 'Sale' }).textContent ?? '';
    expect(text).toMatch(/Deleted becauseEdited: Wrong price typed/);
    expect(text).toMatch(/Replaced byRS00000002/);
  });

  it('shows the replacement with the sale it replaces, its own date and the day its money counts on', () => {
    screenOf(admin, <SaleDetail sale={replacement} today={today} />);
    const text = screen.getByRole('region', { name: 'Sale' }).textContent ?? '';
    expect(text).toMatch(/Date3 Dec 2026/);
    expect(text).toMatch(/ReplacesRS00000001/);
    expect(text).toMatch(/Money counted on4 Dec 2026/);
  });
});
