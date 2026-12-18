import { api } from './client';
import { unwrap } from './retail';
import type { components } from './schema';

// Where money is leaking (issue #1152, ADR-193): findings from fixed rules over the shop's own records, and the top three in
// plain words (the AI assistant's when it is on, else the rules' own). Read only; the owner and retail.profit.read only.

type S = components['schemas'];

export type LeakageReport = S['RetailLeakageReport'];
export type LeakageFinding = S['RetailLeakageFinding'];
export type LeakageWriteUp = S['RetailLeakageWriteUp'];
export type LeakageLine = S['RetailLeakageLine'];

export const retailLeakage = {
  /** `branchId` absent means every shop the caller may read profit for. */
  async report(branchId?: string): Promise<LeakageReport> {
    return unwrap(await api.GET('/api/v1/retail/leakage', { params: { query: { branch_id: branchId ? [branchId] : undefined } } }));
  },
  async writeUp(branchId?: string): Promise<LeakageWriteUp> {
    return unwrap(await api.GET('/api/v1/retail/leakage/write-up', { params: { query: { branch_id: branchId ? [branchId] : undefined } } }));
  },
};
