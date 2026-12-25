// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import { retail } from '../../../api/retail';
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
  it('takes the price of Buy stock from the server while online, never from the copy on the phone', async () => {
    vi.stubGlobal('matchMedia', vi.fn((query: string) => ({ matches: query.includes('max-width: 719px'), media: query, addEventListener: () => undefined, removeEventListener: () => undefined })));
    const [now] = await retail.listProducts({ query: BULB, branchId: BRANCH });
    const quiet = { items: [], syncing: false, needsSignIn: false };
    const offline = {
      manager: false, othersWaiting: 0, refresh: () => Promise.resolve(),
      catalogue: { pricesAsOf: new Date().toISOString(), products: { [BRANCH]: [{ ...now, sell_minor: 1 }] }, customers: [] },
      connectivity: { online: () => true, subscribe: () => () => undefined }, engine: { subscribe: () => () => undefined, snapshot: () => quiet },
    } as unknown as Offline;
    open(<RestockForm />, ADMIN, BRANCH, offline);
    fireEvent.click(await waitFor(() => document.getElementById('restock-search-open') as HTMLElement));
    const picker = await screen.findByRole('dialog');
    fireEvent.change(within(picker).getByRole('combobox'), { target: { value: BULB } });
    fireEvent.click(await within(picker).findByRole('option', { name: new RegExp(`^${BULB}`) }, { timeout: 4000 }));
    await waitFor(() => expect((document.getElementById('sell-0') as HTMLInputElement | null)?.value.replace(/,/g, '')).toBe(String(now?.sell_minor)));
  });
});

describe('a line of the stock forms (issue #1508)', () => {
  it('chooses the unit a purchase was bought in as Sell does, with the last buying price of each', async () => {
    const unit = (await retail.createUnit('Test Roll')).id ?? '';
    await retail.addPack(LAMP, { unit_id: unit, factor: '24.000' });
    const [lamp] = await retail.listProducts({ query: BULB, branchId: BRANCH });
    open(<RestockForm />, { ...ADMIN, module_capabilities: { retail: ['units'] } });
    await pickItem(BULB);
    const units = within(await screen.findByRole('radiogroup', { name: `Bought by, ${BULB}` }));
    const roll = units.getByRole('radio', { name: /^By the test roll \(24 /i });
    expect(roll.textContent).toContain(`UGX ${((lamp?.cost_minor ?? 0) * 24).toLocaleString('en-US')}`);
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
