// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import { retail, type Product } from '../../../api/retail';
import { createMockRetail, mockMe } from '../../../api/retail-mock';
import { OfflineProvider, type Offline } from '../../../offline/offline-context';
import { PICKER_LABEL, pickItem } from '../../../test-utils/item-picker';
import { StaffContext } from '../context';
import { PACK_UNUSABLE } from './barcode-state';
import { RestockForm } from './restock';
import { TransferForm } from './transfer';
import { UsageForm } from './usage';

// Issue #1508: Buy stock, Move stock and Usage work like Sell. The search says the price and what the branch holds, a line has the same
// head and cross, and what is needed now and then is one row each. On the retail mock; every item is fabricated.

vi.setConfig({ testTimeout: 30000 });

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return { ...real, Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a> };
});

const ADMIN = mockMe('admin');
const BRANCH = ADMIN.branches?.[0]?.id ?? '';
const LAMP = '00000000-0000-4000-8000-0000000b0003';
const BULB = 'LED bulb 9W screw';

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  Object.assign(retail, createMockRetail());
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function open(node: ReactElement, me: Me = ADMIN, branch: string = BRANCH, offline?: Offline) {
  const screenOf = <StaffContext.Provider value={{ me, branch }}>{node}</StaffContext.Provider>;
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      {offline ? <OfflineProvider value={offline}>{screenOf}</OfflineProvider> : screenOf}
    </QueryClientProvider>,
  );
}

async function search(text: string) {
  const boxes = await screen.findAllByRole('combobox', { name: PICKER_LABEL });
  fireEvent.change(boxes[boxes.length - 1] as HTMLElement, { target: { value: text } });
  return screen.findByRole('option', { name: new RegExp(`^${text}`) }, { timeout: 4000 });
}

describe('the search on the stock forms (issue #1508)', () => {
  it.each([
    ['Buy stock', <RestockForm key="b" />],
    ['Move stock', <TransferForm key="m" fromBranchId={BRANCH} />],
    ['Usage and damage', <UsageForm key="u" branchId={BRANCH} />],
  ])('says the price and what the branch holds: %s', async (_name, form) => {
    open(form);
    const option = await search(BULB);
    expect(option.textContent).toMatch(/UGX [\d,]+ each/);
    expect(option.textContent).toMatch(/in stock here: \d/);
  });

  it('asks for no branch stock on Buy stock where the person may not read it, which the server would refuse', async () => {
    const list = vi.spyOn(retail, 'listProducts');
    open(<RestockForm />, { ...ADMIN, permissions: (ADMIN.permissions ?? []).filter((p) => p !== 'retail.stock.read') });
    const option = await search(BULB);
    expect(option.textContent).toMatch(/UGX [\d,]+ each/);
    expect(option.textContent).not.toContain('in stock');
    expect(list.mock.calls.length).toBeGreaterThan(0);
    for (const [asked] of list.mock.calls) expect(asked?.branchId).toBeUndefined();
  });

  // Buy stock writes the selling price it was given back to the item, so an old price kept on the phone must not reach the form.
  const NEW = 6_000;
  const OLD = 100;
  const priceOnForm = () => (document.getElementById('sell-0') as HTMLInputElement | null)?.value.replace(/,/g, '');
  /** The server says NEW; the copy on the phone, read `age` ms ago, says OLD. `drop` takes the internet away. */
  async function copyAtOldPrice(age: number, phone = true) {
    if (phone) vi.stubGlobal('matchMedia', vi.fn((query: string) => ({ matches: query.includes('max-width: 719px'), media: query, addEventListener: () => undefined, removeEventListener: () => undefined })));
    const read = retail.listProducts;
    const priced = (rows: Product[]) => rows.map((p) => (p.id === LAMP ? { ...p, sell_minor: NEW } : p));
    retail.listProducts = (q) => read(q).then(priced);
    retail.listAllProducts = ({ branchId }) => read({ branchId }).then(priced);
    const rows = (await read({ branchId: BRANCH })).map((p) => (p.id === LAMP ? { ...p, sell_minor: OLD } : p));
    const quiet = { items: [], syncing: false, needsSignIn: false };
    let online = true;
    const listeners = new Set<() => void>();
    const offline = {
      manager: false, othersWaiting: 0, refresh: () => Promise.resolve(),
      // The server's clock is an hour ahead of the phone's: only the phone's own times are compared.
      catalogue: { pricesAsOf: new Date(Date.now() + 3_600_000).toISOString(), readAt: Date.now() - age, products: { [BRANCH]: rows }, customers: [] },
      connectivity: { online: () => online, subscribe: (f: () => void) => { listeners.add(f); return () => listeners.delete(f); } },
      engine: { subscribe: () => () => undefined, snapshot: () => quiet },
    } as unknown as Offline;
    return { offline, drop: () => act(() => { online = false; listeners.forEach((f) => f()); }) };
  }
  async function openPicker() {
    fireEvent.click(await waitFor(() => document.getElementById('restock-search-open') as HTMLElement));
    const picker = await screen.findByRole('dialog');
    return {
      type: (text: string) => fireEvent.change(within(picker).getByRole('combobox'), { target: { value: text } }),
      option: () => within(picker).findByRole('option', { name: new RegExp(`^${BULB}`) }, { timeout: 4000 }),
    };
  }

  it('takes the price of Buy stock from the server while online, never from the copy on the phone', async () => {
    const { offline } = await copyAtOldPrice(0);
    open(<RestockForm />, ADMIN, BRANCH, offline);
    const picker = await openPicker();
    picker.type(BULB);
    fireEvent.click(await picker.option());
    await waitFor(() => expect(priceOnForm()).toBe(String(NEW)));
  });

  it('keeps the newer price when the internet drops after the list was read (review of #1556)', async () => {
    const { offline, drop } = await copyAtOldPrice(600_000);
    open(<RestockForm />, ADMIN, BRANCH, offline);
    const picker = await openPicker();
    picker.type(BULB);
    await picker.option();
    drop();
    fireEvent.click(await picker.option());
    await waitFor(() => expect(priceOnForm()).toBe(String(NEW)));
  });

  it('uses the copy offline when it is the newer of the two, or the only one', async () => {
    const { offline, drop } = await copyAtOldPrice(-600_000);
    open(<RestockForm />, ADMIN, BRANCH, offline);
    const picker = await openPicker();
    picker.type(BULB);
    await picker.option();
    drop();
    fireEvent.click(await picker.option());
    await waitFor(() => expect(priceOnForm()).toBe(String(OLD)));
  });

  it('brings the newer price to another search on a laptop, and to a scan, once the internet is gone', async () => {
    const { offline, drop } = await copyAtOldPrice(600_000, false);
    await retail.addBarcode(LAMP, { code: 'TEST-LAMP' });
    const [coded] = await retail.listProducts({ query: BULB, branchId: BRANCH });
    offline.catalogue!.products[BRANCH] = offline.catalogue!.products[BRANCH]!.map((p) => (p.id === LAMP ? { ...p, barcodes: coded?.barcodes } : p));
    open(<RestockForm />, ADMIN, BRANCH, offline);
    await search(BULB);
    drop();
    fireEvent.click(await search(BULB.slice(0, 10)));
    await waitFor(() => expect(priceOnForm()).toBe(String(NEW)));
    fireEvent.click(screen.getByRole('button', { name: `Remove ${BULB}` }));
    vi.spyOn(retail, 'findByBarcode').mockRejectedValue(new TypeError('Failed to fetch'));
    const box = document.getElementById('restock-scan') as HTMLInputElement;
    fireEvent.change(box, { target: { value: 'TEST-LAMP' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(priceOnForm()).toBe(String(NEW)));
  });
});

let clock = 5000;
/** As a hand scanner does over the field or button in focus: each key and what it types, 10 ms apart, then Enter. True when that Enter was taken. */
function scanOver(at: () => HTMLElement, code: string): boolean {
  clock += 1000;
  const key = (k: string) => {
    const down = createEvent.keyDown(at(), { key: k });
    Object.defineProperty(down, 'timeStamp', { value: (clock += 10) });
    fireEvent(at(), down);
    return down.defaultPrevented;
  };
  for (const k of code) {
    key(k);
    const field = at();
    if (field instanceof HTMLInputElement) fireEvent.change(field, { target: { value: field.value + k } });
  }
  return key('Enter');
}

describe('a line of the stock forms (issue #1508)', () => {
  it('chooses the unit a purchase was bought in as Sell does, with the last buying price of each', async () => {
    const unit = (await retail.createUnit('Test Roll')).id ?? '';
    await retail.addPack(LAMP, { unit_id: unit, factor: '24.000' });
    const [lamp] = await retail.listProducts({ query: BULB, branchId: BRANCH });
    open(<RestockForm />, { ...ADMIN, module_capabilities: { retail: ['units'] } });
    await pickItem(BULB);
    const units = within(await screen.findByRole('radiogroup', { name: `Bought by, ${BULB}` }));
    const roll = units.getByRole('radio', { name: /^By the test roll \(24 /i });
    expect(roll.textContent).toContain(`Last paid UGX ${((lamp?.cost_minor ?? 0) * 24).toLocaleString('en-US')}`);
    fireEvent.click(roll);
    expect(await screen.findByLabelText(/^How many .* in each test roll/i)).toBeTruthy();
    expect((document.getElementById('cost-0') as HTMLInputElement).value).toBe(((lamp?.cost_minor ?? 0) * 24).toLocaleString('en-US'));
  });

  it('steps and removes an item of a move, and keeps the note while its row is folded', async () => {
    open(<TransferForm fromBranchId={BRANCH} />);
    await pickItem(BULB);
    fireEvent.click(screen.getByRole('button', { name: `One more ${BULB}` }));
    expect((document.getElementById('tq-0') as HTMLInputElement).value).toBe('2');
    fireEvent.click(screen.getByRole('button', { name: 'Note None' }));
    fireEvent.change(screen.getByLabelText('Note (optional)'), { target: { value: 'Test note' } });
    fireEvent.click(screen.getByRole('button', { name: /^Note/ }));
    expect(screen.getByRole('button', { name: 'Note Test note' }).getAttribute('aria-expanded')).toBe('false');
    expect((document.getElementById('transfer-note') as HTMLInputElement).value).toBe('Test note');
    fireEvent.click(screen.getByRole('button', { name: `Remove ${BULB}` }));
    expect(document.querySelector('.line-card')).toBeNull();
  });

  it('counts what is scanned on Usage, a pack as what it holds, and never takes a pack it cannot use as one piece', async () => {
    const unit = (await retail.createUnit('Test Roll')).id ?? '';
    await retail.addPack(LAMP, { unit_id: unit, factor: '24.000' });
    await retail.addBarcode(LAMP, { code: 'TEST-LAMP-ROLL', unit_id: unit });
    const scan = () => {
      const box = document.getElementById('usage-scan') as HTMLInputElement;
      fireEvent.change(box, { target: { value: 'TEST-LAMP-ROLL' } });
      fireEvent.keyDown(box, { key: 'Enter' });
    };
    open(<UsageForm branchId={BRANCH} />, { ...ADMIN, module_capabilities: { retail: ['units'] } });
    scan();
    await waitFor(() => expect((document.getElementById('uq-0') as HTMLInputElement | null)?.value).toBe('24'));
    cleanup();
    sessionStorage.clear();
    open(<UsageForm branchId={BRANCH} />, { ...ADMIN, module_capabilities: { retail: [] } });
    scan();
    expect(await screen.findByText(PACK_UNUSABLE)).toBeTruthy();
    expect(document.querySelector('.line-card')).toBeNull();
  });

  it('never saves a barcode as a quantity on Usage: what a scanner types into the box is looked up, and a long number is refused (review of #1556)', async () => {
    await retail.addBarcode(LAMP, { code: '96385074' });
    const create = vi.spyOn(retail, 'createUsage');
    open(<UsageForm branchId={BRANCH} />, { ...ADMIN, require_change_reasons: false } as Me);
    await pickItem(BULB);
    const qty = () => document.getElementById('uq-0') as HTMLInputElement;
    fireEvent.change(qty(), { target: { value: '3' } });
    expect(scanOver(qty, '96385074')).toBe(true);
    // The quantity it had, and one more for the item that was scanned.
    await waitFor(() => expect(qty().value).toBe('4'));
    expect(create).not.toHaveBeenCalled();
    // A scanner that types slowly, or sends no Enter: the number stays in the box and is refused.
    fireEvent.change(qty(), { target: { value: '496385074' } });
    expect(screen.getByText('This looks like a barcode, not a quantity. Type how many.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Record usage' }));
    fireEvent.submit(document.querySelector('form') as HTMLFormElement);
    expect(create).not.toHaveBeenCalled();
    // Plus on an empty quantity gives the first one.
    fireEvent.change(qty(), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: `One more ${BULB}` }));
    expect(qty().value).toBe('1');
  });

  it('looks up a barcode scanned over Reason or a button of a line, and saves and presses nothing (second review of #1556)', async () => {
    await retail.addBarcode(LAMP, { code: '96385074' });
    const create = vi.spyOn(retail, 'createUsage');
    open(<UsageForm branchId={BRANCH} />, { ...ADMIN, require_change_reasons: true } as Me);
    await pickItem(BULB);
    const qty = () => (document.getElementById('uq-0') as HTMLInputElement).value;
    const reason = () => screen.getByLabelText('Reason') as HTMLInputElement;
    fireEvent.change(reason(), { target: { value: 'Test breakage' } });
    expect(scanOver(reason, '96385074')).toBe(true);
    // One more for the item that was scanned, and the reason as it was.
    await waitFor(() => expect(qty()).toBe('2'));
    expect(reason().value).toBe('Test breakage');
    // Enter by hand there does not save either.
    const enter = createEvent.keyDown(reason(), { key: 'Enter' });
    fireEvent(reason(), enter);
    expect(enter.defaultPrevented).toBe(true);
    // The Enter of a scan never presses the button in focus; an Enter by hand still does.
    const plus = () => screen.getByRole('button', { name: `One more ${BULB}` });
    expect(scanOver(plus, '96385074')).toBe(true);
    await waitFor(() => expect(qty()).toBe('3'));
    const pressed = createEvent.keyDown(plus(), { key: 'Enter' });
    fireEvent(plus(), pressed);
    expect(pressed.defaultPrevented).toBe(false);
    expect(create).not.toHaveBeenCalled();
  });

  it('names the button of Usage for what it records, and sends the kind that was chosen', async () => {
    const create = vi.spyOn(retail, 'createUsage');
    open(<UsageForm branchId={BRANCH} />, { ...ADMIN, require_change_reasons: true } as Me);
    await pickItem(BULB);
    expect(screen.getByRole('button', { name: 'Record usage' })).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'Damaged or lost' }));
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Test breakage' } });
    fireEvent.click(screen.getByRole('button', { name: 'Record damage' }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0]?.[0]).toMatchObject({ kind: 'damaged', reason: 'Test breakage', lines: [{ qty: '1.000' }] });
  });
});
