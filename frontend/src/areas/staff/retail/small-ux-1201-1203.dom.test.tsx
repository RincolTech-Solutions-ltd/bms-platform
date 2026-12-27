// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Product } from '../../../api/retail';
import { businessToday, retail } from '../../../api/retail';
import { createMockRetail, mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';
import { RestockForm } from './restock';
import { PickerRow } from './ui';

// Issues #1201 and #1203, met while recording the clothes-shop walkthrough videos. The item picker writes "2 pieces", never
// "2 piece"; Buy stock says "Enter a quantity for at least one branch." only once the line is left or Save is pressed, never the
// moment the line is added while its boxes are still to be typed. Fabricated items, on the retail mock.

vi.setConfig({ testTimeout: 30000 });

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return { ...real, Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a> };
});

const ADMIN = mockMe('admin');
const BRANCH = ADMIN.branches?.[0]?.id ?? '';
const BULB = 'LED bulb 9W screw';
const WAIT = { timeout: 8000 };
const NO_QTY = 'Enter a quantity for at least one branch.';
const SUPPLIER = 's0000000-0000-4000-8000-000000000001';

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  Object.assign(retail, createMockRetail());
  vi.stubGlobal('matchMedia', vi.fn((query: string) => ({ matches: query.includes('max-width: 719px'), media: query, addEventListener: () => undefined, removeEventListener: () => undefined })));
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.unstubAllGlobals();
});

describe('the item picker row (issue #1201)', () => {
  const row = (qty: string, unit = 'piece') => {
    const p: Product = { id: 'p1', code: 'TSH-M-BLK', description: 'T-shirt (M, Black)', qty, unit, sell_minor: 25000 };
    return render(
      <QueryClientProvider client={new QueryClient()}>
        <PickerRow product={p} term="" showPrice={false} showStock warnStock={false} />
      </QueryClientProvider>,
    );
  };

  it('makes the unit plural after a count other than one', () => {
    expect(row('2.000').container.textContent).toContain('2 pieces');
    cleanup();
    expect(row('28.000').container.textContent).toContain('28 pieces');
    cleanup();
    expect(row('1.000').container.textContent).toContain('1 piece');
    expect(screen.queryByText(/1 pieces/)).toBeNull();
  });

  it('reads a short code as its word, as My stock does', () => {
    expect(row('3.000', 'pc').container.textContent).toContain('3 pieces');
  });
});

describe('Buy stock flags a line without a quantity only when it is left or saved (issue #1203)', () => {
  function open(supplierId = '') {
    return render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <StaffContext.Provider value={{ me: ADMIN, branch: BRANCH }}>
          <RestockForm initial={supplierId ? { supplierId, purchasedOn: businessToday(), method: 'cash', lines: [] } : undefined} />
        </StaffContext.Provider>
      </QueryClientProvider>,
    );
  }

  async function addBulb() {
    await waitFor(() => expect(document.getElementById('restock-search-open')).not.toBeNull(), WAIT);
    fireEvent.click(document.getElementById('restock-search-open') as HTMLElement);
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    fireEvent.change(within(dialog).getByRole('combobox'), { target: { value: BULB } });
    fireEvent.click(await within(dialog).findByRole('option', { name: new RegExp(`^${BULB}`) }, WAIT));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await screen.findByRole('heading', { name: /^Items/ });
    await waitFor(() => expect(document.querySelector('.line-card')).not.toBeNull(), WAIT);
  }

  const qtyBox = () => document.getElementById(`q-0-${BRANCH}`) as HTMLInputElement;

  it('says nothing when the line is added and while its boxes are filled in', async () => {
    open();
    await addBulb();
    expect(screen.queryByText(NO_QTY)).toBeNull();
    // Moving between the line's own boxes is not leaving it.
    fireEvent.focus(qtyBox());
    fireEvent.blur(qtyBox(), { relatedTarget: document.getElementById('cost-0') });
    expect(screen.queryByText(NO_QTY)).toBeNull();
  });

  it('says nothing for a line only passed by, and says so once a line typed in is left with no quantity', async () => {
    open();
    await addBulb();
    // Tapping on (Add an item under it) without typing is not a mistake.
    fireEvent.blur(qtyBox(), { relatedTarget: document.body });
    expect(screen.queryByText(NO_QTY)).toBeNull();
    fireEvent.change(qtyBox(), { target: { value: '5' } });
    fireEvent.change(qtyBox(), { target: { value: '' } });
    expect(screen.queryByText(NO_QTY)).toBeNull();
    fireEvent.blur(qtyBox(), { relatedTarget: document.body });
    expect(await screen.findByText(NO_QTY)).toBeTruthy();
    // Typed, it goes.
    fireEvent.change(qtyBox(), { target: { value: '5' } });
    await waitFor(() => expect(screen.queryByText(NO_QTY)).toBeNull());
  });

  // Review of #1208, must-fix 2: the "left" state belongs to the line, so Remove takes it away; the same item added again is a
  // new line that says nothing until it is left too.
  it('forgets a removed line: the same item added again shows no error', async () => {
    open();
    await addBulb();
    fireEvent.change(qtyBox(), { target: { value: '0' } });
    fireEvent.blur(qtyBox(), { relatedTarget: document.body });
    expect(await screen.findByText(NO_QTY)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: `Remove ${BULB}` }));
    await waitFor(() => expect(document.querySelector('.line-card')).toBeNull());
    await addBulb();
    expect(screen.queryByText(NO_QTY)).toBeNull();
  });

  // Review of #1208, confirm A: every Save flags the line, a supplier chosen or not, and leads to it in the same press (the box
  // is data-needed before the flag is drawn, so focusFirstMissing finds it during the click).
  it('with a supplier chosen, Save flags the line and puts the cursor in its quantity', async () => {
    // Issue #1234: the draft's day is the business's today. Taken in UTC it was yesterday in Kampala between 21:00 and 24:00
    // UTC (CI at 21:54), so the form rightly asked why an earlier date and Save led there first. Pinned to that hour.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-17T21:54:00Z') });
    open(SUPPLIER);
    await addBulb();
    expect(screen.queryByText('Choose the supplier.')).toBeNull();
    (document.querySelector('[data-restock-save]') as HTMLElement).focus();
    expect(qtyBox().hasAttribute('data-needed')).toBe(true);
    expect(qtyBox().getAttribute('aria-invalid')).toBe('false');
    fireEvent.click(document.querySelector('[data-restock-save]') as HTMLButtonElement);
    expect(screen.getByText(NO_QTY)).toBeTruthy();
    expect(document.activeElement).toBe(qtyBox());
    expect(qtyBox().getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(qtyBox().getAttribute('aria-describedby') ?? '')?.textContent).toBe(NO_QTY);
    expect(screen.queryByText('Choose the supplier.')).toBeNull();
  });

  it('says so when Save is pressed with no quantity', async () => {
    open();
    await addBulb();
    expect(screen.queryByText(NO_QTY)).toBeNull();
    fireEvent.click(document.querySelector('[data-restock-save]') as HTMLButtonElement);
    expect(await screen.findByText(NO_QTY)).toBeTruthy();
  });
});
