// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import { businessToday, retail, RetailError, type Sale, type SavingsSuggestion, type Stocktake } from '../../../api/retail';
import { createMockRetail, mockMe } from '../../../api/retail-mock';
import { savings } from '../../../api/savings';
import type { StaffUser } from '../../../api/users';
import { barButton, later, openedFromElsewhere, tapBar } from '../../../test-utils/bar-press';
import { pickData, pickItem } from '../../../test-utils/item-picker';
import { StaffContext } from '../context';
import { CloseForm } from '../lending/savings-forms';
import { RoleEditor } from '../users/role-editor';
import { EditSaleAction } from './edit-sale';
import { SaleForm } from './sale';
import { SavingsForm } from './savings';
import { StocktakePage } from './stocktake';
import { WaitingReview } from './stocktake-waiting';

vi.unmock('../../../app/ui/bar-wait');
vi.setConfig({ testTimeout: 30_000 });

// A question that the first press opens is never answered by the second of two quick presses (issue #1506, ADR-229 point 8): the
// button that asks may keep its words, and the button that answers may stand in the page and not in the bar. On the fabricated
// in-memory API; every name and amount is invented.

vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a>,
}));

const admin = mockMe('admin');
const BRANCH = admin.default_branch_id ?? '';
const today = businessToday();
const wait = { timeout: 6000 };
const mayBelowCost = {
  ...admin,
  permissions: [...(admin.permissions ?? []), 'retail.price.below_cost'],
  permission_scopes: { ...admin.permission_scopes, 'retail.price.below_cost': { all_branches: true, branch_ids: [] } },
};

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  Object.assign(retail, createMockRetail());
  openedFromElsewhere();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function show(node: ReactElement, me: Me = admin) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me, branch: BRANCH }}>{node}</StaffContext.Provider>
    </QueryClientProvider>,
  );
}

/** Enter in a field: the browser presses the form's first submit button, with no point on the screen. */
function enterIn(field: HTMLElement) {
  fireEvent.keyDown(field, { key: 'Enter' });
  const send = field.closest('form')?.querySelector<HTMLButtonElement>('button[type="submit"]');
  if (send && !send.disabled) fireEvent.click(send);
  fireEvent.keyUp(field, { key: 'Enter' });
}
/** One whole tap on a button of the page. */
function tap(name: string | RegExp) {
  const button = screen.getByRole('button', { name });
  fireEvent.pointerDown(button);
  fireEvent.pointerUp(button);
  fireEvent.click(button);
}
/** Each press is a second one, `ms` after the question came: nothing is sent. After the wait one press sends once. */
async function neverUnread(ms: number, press: () => void, sent: { mock: { calls: unknown[][] } }, before = 0) {
  if (ms > 0) await later(ms);
  press();
  await later(30);
  expect(sent.mock.calls).toHaveLength(before);
  await later(650);
  press();
  await waitFor(() => expect(sent.mock.calls).toHaveLength(before + 1), wait);
}

describe.each([0, 150, 500])('a second press %i ms after the question came', (ms) => {
  it('does not send a count with items not counted to the owner', async () => {
    const counter = { ...admin, permissions: (admin.permissions ?? []).filter((p) => p !== 'retail.stocktake.commit') };
    const create = vi.spyOn(retail, 'createStocktake');
    const item = (await retail.listProducts({ query: 'P003' }))[0]?.id ?? '';
    show(<StocktakePage />, counter);
    await screen.findByText(/^Not counted yet/, undefined, wait);
    fireEvent.change(document.getElementById(`count-${item}`) as HTMLInputElement, { target: { value: '7' } });
    await screen.findByRole('button', { name: 'Send to the owner (1 counted)' }, wait);
    tapBar();
    expect(screen.getByTestId('count-not-done').textContent).toContain('not counted. Send to the owner anyway?');
    await neverUnread(ms, tapBar, create);
  });

  it.each(['Selling price', 'Quantity'])('does not sell below cost on Enter in %s', async (field) => {
    // The lowest price allowed is the cost and 1,000 more; 4,000 is above the cost and below that.
    await retail.changeProfitBands((await retail.profitBands()).version ?? 0, { bands: [{ from_cost_minor: 0, min_profit_minor: 1000 }] });
    const create = vi.spyOn(retail, 'createSale');
    show(<SaleForm branchId={BRANCH} />, mayBelowCost);
    await pickItem('LED bulb 9W screw');
    fireEvent.change(screen.getByLabelText('Selling price'), { target: { value: '4000' } });
    await screen.findByTestId('price-floor-0', undefined, wait);
    const box = screen.getByLabelText(field === 'Quantity' ? /^Quantity/ : field);
    await waitFor(() => expect(barButton().getAttribute('data-not-ready')).toBeNull(), wait);
    enterIn(box);
    expect(screen.getByTestId('confirm-below-floor')).toBeTruthy();
    await neverUnread(ms, () => enterIn(box), create);
  });

  it.each(['Selling price', 'Quantity'])('does not save a corrected sale below cost on Enter in %s', async (field) => {
    const sale: Sale = {
      id: 's1', sale_no: 'RS00000001', branch_id: BRANCH, sale_date: today, payment_method: 'cash', status: 'completed', total_minor: 20000, paid_minor: 20000, balance_minor: 0,
      lines: [{ id: 'l1', line_no: 1, product_id: 'p1', description: 'Test Item 01', qty: '1.000', unit_price_minor: 20000, line_total_minor: 20000 }],
    };
    vi.spyOn(retail, 'checkPriceFloor').mockResolvedValue({ ok: false });
    const edit = vi.spyOn(retail, 'editSale').mockImplementation(() => new Promise(() => undefined));
    show(<EditSaleAction sale={sale} today={today} />, mayBelowCost);
    fireEvent.click(screen.getByRole('button', { name: 'Edit this sale' }));
    fireEvent.change(screen.getByLabelText('Selling price'), { target: { value: '100' } });
    fireEvent.change(screen.getByLabelText(/^Why is it being changed/), { target: { value: 'Wrong price typed' } });
    await screen.findByTestId('edit-price-floor-0', undefined, wait);
    const box = screen.getByLabelText(field);
    enterIn(box);
    expect(screen.getByTestId('edit-confirm-below-floor')).toBeTruthy();
    await neverUnread(ms, () => enterIn(box), edit);
  });

  it('does not approve a waiting count again whose answers the server just changed', async () => {
    const count = {
      id: 'c1', status: 'waiting', branch_id: BRANCH, counted_by_name: 'Test Counter 01', created_at: `${today}T08:00:00Z`,
      lines: [{ product_id: 'p1', description: 'Test Item 01', expected_qty: '10', counted_qty: '9', variance_qty: '-1' }],
    } as unknown as Stocktake;
    vi.spyOn(retail, 'getStocktake').mockResolvedValue(count);
    const commit = vi.spyOn(retail, 'commitStocktake').mockRejectedValueOnce(new RetailError('The stock moved.', 409, 'stock_moved_since_count', { product_ids: ['p1'] } as never)).mockImplementation(() => new Promise(() => undefined));
    show(<WaitingReview id="c1" onDone={() => undefined} />);
    await screen.findByRole('button', { name: 'Approve' }, wait);
    tapBar();
    await screen.findByTestId('waiting-moved', undefined, wait);
    await neverUnread(ms, tapBar, commit, 1);
  });

  it('does not save the savings again whose suggested amount just changed', async () => {
    const day = { branch_id: BRANCH, business_date: today, total_sold_minor: 50000, suggestion_token: 'tok-1', daily_profit_minor: 12000, day_expenses_minor: 4000, available_minor: 8000, suggested_minor: 4000 } satisfies SavingsSuggestion;
    vi.spyOn(retail, 'savingsSuggestion').mockResolvedValueOnce(day).mockResolvedValue({ ...day, suggestion_token: 'tok-2', suggested_minor: 6000 });
    const create = vi.spyOn(retail, 'createSavings')
      .mockRejectedValueOnce(new RetailError('The figures changed.', 409, 'suggestion_changed', { suggestion_token: 'tok-2', suggested_minor: 6000 } as never))
      .mockImplementation(() => new Promise(() => undefined));
    show(<SavingsForm branchId={BRANCH} />);
    await screen.findByRole('button', { name: 'Save savings UGX 4,000' }, wait);
    tapBar();
    await screen.findByRole('button', { name: 'Save savings UGX 6,000' }, wait);
    await neverUnread(ms, tapBar, create, 1);
  });

  it('does not close a savings account and pay it out', async () => {
    const close = vi.spyOn(savings, 'close').mockImplementation(() => new Promise(() => undefined));
    show(<CloseForm account={{ id: 'a1', account_no: 'SV000101', currency: 'UGX', balance_minor: 900_000 } as never} />);
    tap('Review closure');
    await neverUnread(ms, () => tap('Confirm closure'), close);
  });

  it('does not take the administrator role off the person who saves', async () => {
    const save = vi.fn(() => new Promise<never>(() => undefined));
    const user = { id: 'u1', full_name: 'Test Admin 01', version: 1, roles: [{ role_key: 'tenant_admin' }] } as unknown as StaffUser;
    const roles = [{ key: 'tenant_admin', label: 'Administrator' }, { key: 'accountant', label: 'Accountant' }];
    show(<RoleEditor user={user} self roles={roles as never} branches={[]} onSave={save} onRead={async () => user} onCancel={() => undefined} />);
    await pickData('Role', 'Accountant');
    await later(650);
    tap('Save the roles');
    await neverUnread(ms, () => tap('Yes, remove my administrator role'), save);
  });
});
