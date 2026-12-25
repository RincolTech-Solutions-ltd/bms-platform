import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import type { ReactNode } from 'react';
import type { Me } from '../src/api/client';
import { businessToday, daysBefore, retail } from '../src/api/retail';
import { createMockRetail, mockMe } from '../src/api/retail-mock';
import { PeriodButton } from '../src/app/ui/ReportHead';
import { ALL_BRANCHES } from '../src/auth/branch';
import { StaffContext } from '../src/areas/staff/context';
import { BankingReportScreen } from '../src/areas/staff/retail/banking';
import { CashSummary } from '../src/areas/staff/retail/cash-summary';
import { ExpensesReportScreen } from '../src/areas/staff/retail/expenses';
import { Gate } from '../src/areas/staff/retail/ui';
import { UsageHistoryPage } from '../src/areas/staff/retail/usage-history';
import '../src/app/theme.css';
import '../src/app/ui/index.css';
import { layoutRouter } from './router';

// The page period-picker.layout.test.ts lays out in a real browser (issues #971 and #1507, ADR-230): the one days button, where the
// pages put it. `?host=` picks the page:
//   alone      a page whose days are any two dates, the longest words the button says, with an open start (the default);
//   cash       the real Cash book, expenses the real Expenses report (Totals beside the days), banking the real Banking report;
//   usage      the real Past usage and damage, whose title leaves the button no room beside it on a phone.
// The kept file name is the one the WebKit step of CI runs. Nothing is fetched from a server; every figure is invented.

Object.assign(retail, createMockRetail());
const me = { ...mockMe('admin'), module_capabilities: { retail: [] }, tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
const today = businessToday();
const host = new URLSearchParams(location.search).get('host') ?? 'alone';
const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });

const screens: Record<string, ReactNode> = {
  alone: <Gate screen="stock" title="Test list" head={<PeriodButton from={daysBefore(today, 400)} to={daysBefore(today, 12)} openStart onChange={() => undefined} />}>{null}</Gate>,
  cash: <CashSummary />,
  expenses: <ExpensesReportScreen />,
  banking: <BankingReportScreen />,
  usage: <UsageHistoryPage />,
};

createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterContextProvider router={layoutRouter('/staff/retail/cash-summary')}>
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch: ALL_BRANCHES }}>
        <div className="app-shell"><div className="app-content">{screens[host]}</div></div>
      </StaffContext.Provider>
    </QueryClientProvider>
  </RouterContextProvider>,
);
