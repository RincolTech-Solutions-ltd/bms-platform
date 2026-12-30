import { api } from './client';
import { retailMockEnabled, unwrap } from './retail';
import type { components } from './schema';

// Where money is leaking (issue #1152, ADR-195): findings from fixed rules over the shop's own records, and the top three with
// what to do next. Our server writes every sentence; no AI is asked (ADR-212). Read only; the owner and retail.profit.read only.

type S = components['schemas'];

export type LeakageReport = S['RetailLeakageReport'];
export type LeakageFinding = S['RetailLeakageFinding'];
export type LeakageLine = S['RetailLeakageLine'];
export type LeakageOpen = S['RetailLeakageOpen'];
export type ProfitExplanation = S['RetailProfitExplanation'];

// Statically false in a build without VITE_RETAIL_MOCK, as in retail.ts: the made-up shop of the help videos and of development.
const practice = import.meta.env.VITE_RETAIL_MOCK && retailMockEnabled() ? import('./retail-parts-mock') : null;

export const retailLeakage = {
  /** `branchId` absent means every shop the caller may read profit for. */
  async report(branchId?: string): Promise<LeakageReport> {
    if (practice) return (await practice).leakageReport();
    return unwrap(await api.GET('/api/v1/retail/leakage', { params: { query: { branch_id: branchId ? [branchId] : undefined } } }));
  },
  /** Explain this (ADR-195): the period's profit against the period of the same length before it. */
  async explainProfit({ from, to, branchId }: { from: string; to: string; branchId?: string }): Promise<ProfitExplanation> {
    return unwrap(await api.GET('/api/v1/retail/leakage/explain-profit', { params: { query: { from, to, branch_id: branchId ? [branchId] : undefined } } }));
  },
};
