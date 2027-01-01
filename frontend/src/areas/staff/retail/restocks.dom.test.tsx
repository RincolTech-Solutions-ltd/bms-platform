// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Product, Purchase } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';

/** A button that may be pressed: not disabled, and not a primary button whose form is still not ready (issue #526). */
const ready = (b: unknown) => !(b as HTMLButtonElement).disabled && (b as HTMLElement).getAttribute('data-not-ready') !== 'true';

// Correcting a mistaken restock as a person does it (issue #351): who is offered the button, the reason it needs, one request
// however often it is pressed, a retry that repeats its Idempotency-Key, "void and enter it again" opening the form with the same
// lines, a voided restock shown as voided, the hint about a unit, and each refusal in plain words. Fabricated names and amounts.

vi.setConfig({ testTimeout: 20000 });

const voidPurchase = vi.fn();
const navigate = vi.fn();

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return { ...real, useNavigate: () => navigate, Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a> };
});

vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return {
    ...real,
    retail: {
      ...real.retail,
      voidPurchase: (...a: unknown[]) => voidPurchase(...a),
      listProducts: () => Promise.resolve([]),
      listSuppliers: () => Promise.resolve([]),
    },
  };
});

const { RetailError } = await import('../../../api/retail');
const { retailMessage } = await import('../../../api/retail-errors');
const { CorrectPanel, RestockCard } = await import('./restocks');
const { RestockForm } = await import('./restock');
const { DoneToast, doneToasts } = await import('./toast');
const { chosenUnitHint, redraftOf, unitHint, voidReasonOf } = await import('./restock-correct-state');

afterEach(() => {
  cleanup();
  voidPurchase.mockReset();
  navigate.mockReset();
  sessionStorage.clear();
});

const admin = mockMe('admin');
/** The same person where the business asks for no reasons, the default (ADR-148). */
const easy = { ...admin, require_change_reasons: false };
const seller = mockMe('sales');
const branch = admin.branches?.[0]?.id ?? '';
const other = admin.branches?.[1]?.id ?? '';
const restock: Purchase = {
  id: 'r1', purchase_no: 'RP00000001', purchased_on: '2026-10-05', payment_method: 'cash', currency: 'UGX', total_minor: 20000, status: 'posted',
  lines: [{ id: 'l1', line_no: 1, product_id: 'p1', code: 'CB-25', description: 'Cable 2.5mm', cost_minor: 1000, sell_minor: 1500, qty_total: '20.000', line_total_minor: 20000, base_unit: 'roll', qty_by_branch: [{ branch_id: branch, qty: '20.000' }] }],
};
const refusal = (code: string, detail: string, status = 422) => new RetailError(retailMessage({ code, detail }, status), status, code);

function screenOf(me: ReturnType<typeof mockMe>, node: ReactElement) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me, branch }}>{node}</StaffContext.Provider>
    </QueryClientProvider>,
  );
}

/** As screenOf, with the app's success toast: one success signal per action (review of #685). */
function toastScreenOf(me: ReturnType<typeof mockMe>, node: ReactElement) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } }, mutationCache: doneToasts() })}>
      <StaffContext.Provider value={{ me, branch }}>{node}</StaffContext.Provider>
      <DoneToast />
    </QueryClientProvider>,
  );
}

const toasts = () => Array.from(document.querySelectorAll('.toast')).map((t) => t.textContent ?? '');

const reason = () => screen.getByLabelText(/Why is it being corrected/) as HTMLInputElement;
const again = () => screen.getByRole('button', { name: 'Void and enter it again' }) as HTMLButtonElement;
const only = () => screen.getByRole('button', { name: 'Void only' }) as HTMLButtonElement;

describe('the restock card', () => {
  it('offers Correct this restock to someone who manages every branch it touched, and to nobody else', () => {
    screenOf(admin, <ul><RestockCard purchase={restock} supplier="Test Supplier 01" onDone={() => undefined} /></ul>);
    expect(screen.getByRole('button', { name: 'Correct this purchase' })).toBeTruthy();
    expect(screen.getByText(/Test Supplier 01/)).toBeTruthy();
    cleanup();
    const twoBranches: Purchase = { ...restock, lines: [{ ...(restock.lines?.[0] ?? {}), qty_by_branch: [{ branch_id: branch, qty: '10.000' }, { branch_id: other, qty: '10.000' }] }] };
    const oneBranch = { ...admin, permission_scopes: { ...admin.permission_scopes, 'retail.purchase.create': { all_branches: false, branch_ids: [branch] } } };
    screenOf(oneBranch, <ul><RestockCard purchase={twoBranches} onDone={() => undefined} /></ul>);
    expect(screen.queryByRole('button', { name: 'Correct this purchase' })).toBeNull();
    expect(screen.getByText(/Only someone who manages every branch/)).toBeTruthy();
    cleanup();
    screenOf(seller, <ul><RestockCard purchase={restock} onDone={() => undefined} /></ul>);
    expect(screen.queryByRole('button', { name: 'Correct this purchase' })).toBeNull();
  });

  it('offers no button on a copy that hides other branches, since the server would refuse the void', () => {
    screenOf(admin, <ul><RestockCard purchase={{ ...restock, partial: true }} onDone={() => undefined} /></ul>);
    expect(screen.queryByRole('button', { name: 'Correct this purchase' })).toBeNull();
    expect(screen.getByText(/Only someone who manages every branch/)).toBeTruthy();
  });

  it('shows a voided restock as voided with its reason and offers nothing', () => {
    const voided: Purchase = { ...restock, status: 'voided', voided_on: '2026-10-06', void_reason: 'Entered twenty, there were ten' };
    screenOf(admin, <ul><RestockCard purchase={voided} onDone={() => undefined} /></ul>);
    expect(screen.getByTestId('void-note').textContent).toContain('Entered twenty, there were ten');
    expect(screen.queryByRole('button', { name: 'Correct this purchase' })).toBeNull();
  });

  // Issue #1083 (review of #1082): the server names a saved line's unit only with the pack it was bought by (unit_id), an active
  // pack, so a past purchase in another unit was bought by a pack that was set up: the card never doubts its unit.
  it('never doubts the unit of a past purchase, which was bought by a pack that was set up', () => {
    const line = restock.lines?.[0] ?? {};
    const boxes: Purchase = { ...restock, lines: [{ ...line, unit_id: 'u-box', unit: 'box', unit_qty_total: '2.000', base_unit: 'pc' }] };
    screenOf(admin, <ul><RestockCard purchase={boxes} onDone={() => undefined} /></ul>);
    expect(screen.queryByTestId('unit-hint')).toBeNull();
    expect(screen.queryByText(/but this item is kept in/)).toBeNull();
    expect(screen.getByText('2 boxes')).toBeTruthy();
    // One bought by its own unit says that one, never a bare number.
    cleanup();
    screenOf(admin, <RestockCard purchase={{ ...restock, lines: [{ ...line, base_unit: 'pc' }] }} onDone={() => undefined} />);
    expect(screen.getByText('20 pieces')).toBeTruthy();
    expect(unitHint({ unit: 'roll', base_unit: 'roll' })).toBeNull();
    expect(unitHint({ base_unit: 'roll' })).toBeNull();
    // Review of #687: a short code a shop typed reads as its full word.
    expect(unitHint({ unit: 'ctn', base_unit: 'pc' })).toBe('Entered in cartons but this item is kept in pieces? If that is wrong, choose the right unit for this line.');
  });
});

// Issue #1080: on Buy stock the hint shows only when the item has no pack of the chosen unit; a box that is set up is never doubted.
describe('the unit hint on Buy stock (issue #1080)', () => {
  const packed = (active: boolean): Product => ({
    id: 'p2', code: 'TP-01', description: 'Test pens', unit: 'pc', sell_minor: 500, cost_minor: 300, active: true, version: 1,
    packs: [{ id: 'k1', product_id: 'p2', unit_id: 'u-box', unit: 'box', factor: '12.000', active, version: 1 }],
  });
  const withUnits = { ...admin, module_capabilities: { retail: ['units'] } };
  const draft = (product: Product) => ({ supplierId: '', purchasedOn: '2026-10-05', method: 'cash' as const, lines: [{ product, cost: '3600', sell: '500', qtyByBranch: { [branch]: '2' }, unitId: 'u-box' }] });

  it('never shows the hint when the item has the box set up, and shows it when the item has no such box', () => {
    expect(chosenUnitHint(packed(true), 'u-box')).toBeNull();
    expect(chosenUnitHint(packed(true), undefined)).toBeNull();
    expect(chosenUnitHint(packed(false), 'u-box')).toBe('Entered in boxes but this item is kept in pieces? If that is wrong, choose the right unit for this line.');
    expect(chosenUnitHint({ unit: 'pc', packs: [] }, 'u-gone')).toBeNull();
  });

  it('draws no hint on a line bought by a box the item has', async () => {
    screenOf(withUnits, <RestockForm initial={draft(packed(true))} />);
    const units = within(await screen.findByRole('radiogroup', { name: /^Bought by, / }));
    expect(units.getByRole('radio', { checked: true }).textContent).toMatch(/^By the box/);
    expect(screen.queryByTestId('unit-hint')).toBeNull();
  });
});

describe('correcting a restock', () => {
  // Issue #1865 (ADR-148): the reason only says why, so it is a note while the business does not ask for reasons.
  it('voids with nothing typed while the business asks for no reasons, and sends a note when one is typed', async () => {
    voidPurchase.mockResolvedValue({ ...restock, status: 'voided' });
    const done = vi.fn();
    screenOf(easy, <CorrectPanel purchase={restock} onDone={done} onCancel={() => undefined} />);
    expect(screen.queryByLabelText(/Why is it being corrected/)).toBeNull();
    expect(again().disabled).toBe(false);
    fireEvent.click(only());
    await waitFor(() => expect(voidPurchase).toHaveBeenCalledTimes(1));
    expect(voidPurchase.mock.calls[0]?.slice(0, 2)).toEqual(['r1', '']);
    await waitFor(() => expect(done).toHaveBeenCalledWith(null));
    cleanup();
    screenOf(easy, <CorrectPanel purchase={restock} onDone={done} onCancel={() => undefined} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add a note' }));
    fireEvent.change(screen.getByLabelText('Note (optional)'), { target: { value: ' ten ' } });
    fireEvent.click(again());
    await waitFor(() => expect(voidPurchase).toHaveBeenCalledTimes(2));
    expect(voidPurchase.mock.calls[1]?.slice(0, 2)).toEqual(['r1', 'ten']);
  });

  it('needs a reason of at least five characters before either button works', () => {
    screenOf(admin, <CorrectPanel purchase={restock} onDone={() => undefined} onCancel={() => undefined} />);
    expect(again().disabled).toBe(true);
    expect(only().disabled).toBe(true);
    fireEvent.change(reason(), { target: { value: 'no' } });
    expect(again().disabled).toBe(true);
    fireEvent.change(reason(), { target: { value: 'Entered twenty, there were ten' } });
    expect(again().disabled).toBe(false);
    expect(ready(only())).toBe(true);
    expect(voidReasonOf('  abcde ')).toBe('abcde');
    expect(voidReasonOf('abcd')).toBeNull();
  });

  it('voids once however often the button is pressed, says so in one toast, and keeps one key for a retry', async () => {
    let finish: (v: unknown) => void = () => undefined;
    voidPurchase.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const done = vi.fn();
    toastScreenOf(admin, <CorrectPanel purchase={restock} onDone={done} onCancel={() => undefined} />);
    fireEvent.change(reason(), { target: { value: 'Entered twenty, there were ten' } });
    fireEvent.click(only());
    fireEvent.click(only());
    fireEvent.submit(screen.getByRole('form', { name: 'Correct this purchase' }));
    await waitFor(() => expect(voidPurchase).toHaveBeenCalledTimes(1));
    expect(voidPurchase.mock.calls[0]?.slice(0, 2)).toEqual(['r1', 'Entered twenty, there were ten']);
    const firstKey = voidPurchase.mock.calls[0]?.[2];
    expect(typeof firstKey).toBe('string');
    finish({ ...restock, status: 'voided' });
    await waitFor(() => expect(toasts()).toEqual(['Purchase RP00000001 voided']));
    // The panel closes with no words of its own: the toast is the one success signal.
    expect(done).toHaveBeenCalledWith(null);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('opens the restock form again with this restock when asked to void and enter it again', async () => {
    voidPurchase.mockResolvedValue({ ...restock, status: 'voided' });
    screenOf(admin, <CorrectPanel purchase={restock} onDone={() => undefined} onCancel={() => undefined} />);
    fireEvent.change(reason(), { target: { value: 'Entered twenty, there were ten' } });
    fireEvent.click(again());
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ to: '/staff/retail/restock', search: { again: 'r1' } }));
  });

  it('says a refusal in the server\'s plain words and lets the person try again', async () => {
    voidPurchase.mockRejectedValueOnce(refusal('purchase_stock_moved', 'Cable 2.5mm: this restock added 20 roll but only 12 are in stock there now. Use Change on the item in My stock.'));
    screenOf(admin, <CorrectPanel purchase={restock} onDone={() => undefined} onCancel={() => undefined} />);
    fireEvent.change(reason(), { target: { value: 'Entered twenty, there were ten' } });
    fireEvent.click(only());
    expect((await screen.findByRole('alert')).textContent).toContain('only 12 are in stock there now');
    voidPurchase.mockResolvedValueOnce({ ...restock, status: 'voided' });
    await new Promise((r) => setTimeout(r));
    await new Promise((r) => setTimeout(r));
    fireEvent.click(only());

    await waitFor(() => expect(voidPurchase).toHaveBeenCalledTimes(2));
    expect(voidPurchase.mock.calls[1]?.[2]).toBe(voidPurchase.mock.calls[0]?.[2]);
  });

  it('treats a restock found voided already as done', async () => {
    voidPurchase.mockRejectedValue(refusal('purchase_voided', 'This restock has been voided already.', 409));
    const done = vi.fn();
    screenOf(admin, <CorrectPanel purchase={restock} onDone={done} onCancel={() => undefined} />);
    fireEvent.change(reason(), { target: { value: 'Entered twenty, there were ten' } });
    fireEvent.click(only());
    await waitFor(() => expect(done).toHaveBeenCalledWith(expect.stringContaining('was voided already')));
  });
});

describe('entering a voided restock again', () => {
  const cable: Product = { id: 'p1', code: 'CB-25', description: 'Cable 2.5mm', unit: 'roll', unit_id: 'u1', sell_minor: 1500, cost_minor: 1000, active: true };

  it('fills the form with the same supplier, date, payment, items and quantities', () => {
    const draft = redraftOf({ ...restock, supplier_id: 's1', payment_method: 'credit' }, [cable], '2026-10-20');
    // Dated today, not on the day of the voided restock, which may be banked in the cash book already.
    expect(draft).toMatchObject({ supplierId: 's1', purchasedOn: '2026-10-20', method: 'credit' });
    expect(draft.lines).toHaveLength(1);
    expect(draft.lines[0]).toMatchObject({ cost: '1000', sell: '1500', qtyByBranch: { [branch]: '20' } });
    expect(draft.lines[0]?.unitId).toBeUndefined();
  });

  it('keeps the unit and its quantity for a line entered in a pack, and leaves out an item that is gone', () => {
    const inPack: Purchase = {
      ...restock,
      lines: [
        { ...(restock.lines?.[0] ?? {}), unit_id: 'u2', unit: 'metre', unit_cost_minor: 10, unit_qty_total: '200.000', qty_by_branch: [{ branch_id: branch, qty: '2.000', unit_qty: '200.000' }] },
        { id: 'l2', line_no: 2, product_id: 'gone', description: 'Gone', cost_minor: 5, qty_by_branch: [] },
      ],
    };
    const draft = redraftOf(inPack, [cable], '2026-10-20');
    expect(draft.lines).toHaveLength(1);
    expect(draft.lines[0]).toMatchObject({ unitId: 'u2', cost: '10', qtyByBranch: { [branch]: '200' } });
  });
});

describe('the date of a restock entered again', () => {
  const draft = { supplierId: '', purchasedOn: '2020-01-01', method: 'cash' as const, lines: [] };

  it('warns in plain words when it is dated before today', () => {
    screenOf(admin, <RestockForm draftName="restock-again:test:r1" initial={draft} again />);
    expect(screen.getByTestId('date-warning').textContent).toMatch(/banked already/);
    expect(screen.getByTestId('date-warning').textContent).toContain('Use today\'s date');
  });

  it('is quiet for a new restock and for today', () => {
    screenOf(admin, <RestockForm draftName="restock-plain:test" initial={draft} />);
    expect(screen.queryByTestId('date-warning')).toBeNull();
  });
});
