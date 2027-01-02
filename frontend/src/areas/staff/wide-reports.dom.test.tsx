// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../api/client';
import { mockMe } from '../../api/retail-mock';
import { router as appRouter } from '../../app/router';
import { StaffContext } from './context';
import { recordLines, wideReports } from './wide-reports-test-data';

// Issue #1810 (docs/ui-rules.md rule 53): on a phone a wide report is rows, and nothing the table says is lost on the way: every amount,
// every name and every link of it is in the rows. How wide they stand is measured by layout/wide-reports.layout.test.ts.

vi.setConfig({ testTimeout: 30_000 });
const base = mockMe('admin');
const me = { ...base, permissions: [...(base.permissions ?? []), 'lending.loans.read', 'lending.members.read', 'lending.insights.read'], modules: ['retail', 'lending'] } as unknown as Me;
const shop = me.branches?.[0]?.id ?? '';
const reports = wideReports(shop, me.branches?.[1]?.id ?? '');

const phone = (is: boolean) => vi.stubGlobal('matchMedia', (media: string) => ({ matches: is && media === '(max-width: 719px)', media, addEventListener: () => undefined, removeEventListener: () => undefined }));
beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function show(page: ReactElement, holds = 'table'): Promise<HTMLElement> {
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff/retail'] }) });
  const { container } = render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <StaffContext.Provider value={{ me, branch: shop }}>{page}</StaffContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>,
  );
  const category = screen.queryByRole('button', { name: /expected profit/ });
  if (category) fireEvent.click(category);
  await waitFor(() => expect(container.querySelector(holds)).toBeTruthy());
  return container;
}

const said = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ');

describe.each(Object.keys(reports))('%s', (key) => {
  it('is rows on a phone, with every amount, name and link of its table', async () => {
    phone(true);
    const page = await show(reports[key] as ReactElement);
    for (const table of page.querySelectorAll('table')) {
      const wrap = table.closest('.table-wrap');
      expect(wrap?.className, said(table).slice(0, 80)).toContain('has-phone-rows');
      const rows = wrap?.previousElementSibling;
      expect(rows?.matches('.phone-rows-box'), 'the rows stand straight before the table').toBe(true);
      const words = said(rows);
      // A figure of UGX 0 is left out of the lines of Daily profit on a phone (issue #1410).
      const amounts = [...table.querySelectorAll('td, th')].flatMap((c) => [...said(c).matchAll(/UGX \d[\d,]*/g)].map((m) => m[0])).filter((a) => a !== 'UGX 0');
      expect(amounts.filter((a) => !words.includes(a)), 'amounts only on a computer').toEqual([]);
      const names = [...table.querySelectorAll('tbody tr > :first-child')].map((c) => said(c.querySelector('a') ?? c.firstChild as Element)).filter((n) => n && !/^\d+$/.test(n));
      expect(names.filter((n) => !words.includes(n)), 'names only on a computer').toEqual([]);
      const links = [...table.querySelectorAll('a')].map((a) => a.getAttribute('href'));
      const kept = [...(rows?.querySelectorAll('a') ?? [])].map((a) => a.getAttribute('href'));
      expect(links.filter((l) => !kept.includes(l)), 'links only on a computer').toEqual([]);
      // A tap on a link in the line that opens a row would do two things.
      expect(rows?.querySelectorAll('summary a, summary button').length).toBe(0);
    }
  });

  it('is its table alone on a computer', async () => {
    phone(false);
    const page = await show(reports[key] as ReactElement);
    expect(page.querySelector('.phone-rows')).toBeNull();
  });
});

describe('what a person does in a report on a phone', () => {
  it('a count with a big drop has its tick in the row, once', async () => {
    phone(true);
    const page = await show(reports.count as ReactElement);
    const ticks = page.querySelectorAll('input[type="checkbox"]');
    expect(ticks.length).toBe(1);
    expect(ticks[0]?.closest('.phone-rows')).toBeTruthy();
  });

  it('a payment that is not ours is marked from its row, in one form', async () => {
    phone(true);
    const page = await show(reports.reconciliation as ReactElement);
    fireEvent.click(screen.getByRole('button', { name: 'Not ours' }));
    expect(screen.getByLabelText('What is it').closest('.phone-rows')).toBeTruthy();
    expect(page.querySelectorAll('form').length).toBe(1);
  });

  it('a lending table led by its days has the day in words on each row, as its table (issue #1877)', async () => {
    phone(true);
    const { DrillTable } = await import('./insights/page');
    const page = await show(<DrillTable table={{ title: 'Test repayments', currency: 'UGX', columns: [{ key: 'paid_on', label: 'Day', kind: 'date' }, { key: 'amount_minor', label: 'Paid', kind: 'money' }], rows: [['2026-12-01', '500000']] } as never} />);
    const title = said(page.querySelector('.phone-row-title'));
    expect(title).not.toContain('2026-12-01');
    expect(title).toBe(said(page.querySelector('tbody td')));
  });

  it.each(['count', 'reconciliation'])('printed from a phone, the %s table keeps every line it has on a computer, without its buttons (issue #1877)', async (key) => {
    const lines = (page: HTMLElement) => [...page.querySelectorAll('.table-wrap tr')].map((tr) => said(tr).replace(/Not ours|Yes, .* is right/g, '').trim());
    phone(false);
    const wide = lines(await show(reports[key] as ReactElement));
    cleanup();
    phone(true);
    expect(lines(await show(reports[key] as ReactElement))).toEqual(wide);
  });
});

describe('the figures of a record are never one run-on sentence', () => {
  it.each(['quotation', 'order'])('a %s has each item with its quantity, price and total', async (key) => {
    phone(true);
    const page = await show(recordLines(shop)[key] as ReactElement);
    const rows = [...page.querySelectorAll('.line-table tbody tr')].map((r) => [...r.querySelectorAll('td')].map(said));
    expect(rows[0]).toEqual(['Test item 1', '2 pieces', 'UGX 987,654,001', 'UGX 987,654,002']);
    expect(rows.length).toBe(3);
    expect(said(page)).not.toContain(' = ');
  });

  it('an order has its items, delivery and total each behind its name', async () => {
    phone(true);
    const page = await show(recordLines(shop).order as ReactElement);
    expect([...page.querySelectorAll('.rt-figures > div')].map(said)).toEqual(['ItemsUGX 987,654,801', 'DeliveryUGX 987,654,802', 'TotalUGX 987,654,803']);
  });

  it('a month of a lender has its interest and its fees on a line each', async () => {
    phone(true);
    const page = await show(recordLines(shop).income as ReactElement, '.list-row');
    expect([...(page.querySelector('.list-row-figures')?.children ?? [])].map((x) => said(x).trim())).toEqual(['Interest UGX 987,654,001', 'Fees UGX 987,654,002']);
  });
});
