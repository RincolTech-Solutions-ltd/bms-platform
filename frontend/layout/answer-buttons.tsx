import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import type { Me } from '../src/api/client';
import type { Loan } from '../src/api/lending';
import { ActionBar, Answers } from '../src/app/ui/ActionBar';
import { BusyButton } from '../src/app/ui/BusyButton';
import { Sheet } from '../src/app/ui/Sheet';
import { StaffContext } from '../src/areas/staff/context';
import { RenewPanel } from '../src/areas/staff/lending/renew';
import { Amounts } from '../src/components/Amounts';
import { layoutRouter } from './router';
import '../src/app/theme.css';
import '../src/app/ui/index.css';

// The page answer-buttons.layout.test.ts measures (issue #1774): the two buttons under a review, "Change it" and the one that does it with
// its amount. ?show=renew is the real last step of Renew a loan, its quotes answered by the test; ?show=places draws the same two in every
// shared place such a pair stands, and ?show=sheet in a sheet. Invented figures.

const show = new URLSearchParams(window.location.search).get('show') ?? 'places';
const me = { user_id: 'u1', kind: 'user', full_name: 'Test Officer 01', modules: ['lending'], permissions: ['lending.loans.read', 'lending.loans.renew_request', 'lending.repayments.create'], branches: [{ id: 'b1', name: 'Test Branch A', code: 'TBA' }] } as unknown as Me;
const loan = { id: 'l1', loan_no: 'LN000205', member_no: 'M000110', status: 'active', currency: 'UGX', approved_term_count: 6, term_unit: 'month', interest_rate_bp: 300, rate_unit: 'per_month' } as Loan;

const pair = (
  <>
    <button type="button">Change it</button>
    <BusyButton busy={false} notReady={false} type="button" className="rt-primary"><Amounts>Take UGX 999,999,999 and send the renewal</Amounts></BusyButton>
  </>
);
const place = (name: string, body: ReactNode) => <section className="rt-card" aria-label={name}>{body}</section>;

const pages: Record<string, () => ReactNode> = {
  renew: () => <section className="rt-card"><h2>Renew</h2><RenewPanel loan={loan} memberName="Test Borrower 01" held={0} onClose={() => undefined} /></section>,
  sheet: () => <Sheet open onClose={() => undefined} title="Check the renewal" actions={pair}><p>One question</p></Sheet>,
  places: () => (
    <>
      {place('Actions', <div className="ln-actions">{pair}</div>)}
      {place('Actions alone', <div className="ln-actions"><button type="button" className="rt-primary">Collect another payment</button></div>)}
      {place('Pair', <div className="button-pair">{pair}</div>)}
      {place('Answers', <Answers>{pair}</Answers>)}
      {place('Form', <div className="form-actions">{pair}</div>)}
      {place('Alert', <p className="alert alert-info"><Amounts>The borrower still owes UGX 999,999,999 on the loan after this payment is taken.</Amounts></p>)}
      <ActionBar>{pair}</ActionBar>
    </>
  ),
};

createRoot(document.getElementById('root') as HTMLElement).render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <RouterContextProvider router={layoutRouter('/staff/lending') as never}>
      <StaffContext.Provider value={{ me, branch: null }}>
        <div className="app-content"><main className="rt ln"><h1>Renew a loan</h1>{pages[show]?.()}</main></div>
      </StaffContext.Provider>
    </RouterContextProvider>
  </QueryClientProvider>,
);
