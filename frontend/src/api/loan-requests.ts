import { api, problemOf } from './client';
import { FormError, formMessage, fieldMessages, guarded, unwrapForm } from './lending-forms';
import type { components } from './schema';

// What customers asked for on the page the business shares, for its staff (issue #1823, ADR-256, chapter 7 section 7.11.13a). The
// customer's own side is ask-for-a-loan.ts. Screens use only `LoanRequestsApi`, so a test's stand-in can take its place through
// LendingApiContext.

type S = components['schemas'];

export type LoanRequest = S['LoanRequest'];
export type LoanRequestListItem = S['LoanRequestListItem'];
export type LoanRequestPage = S['LoanRequestPage'];
export type LoanRequestSummary = S['LoanRequestSummary'];
export type BlockedPhone = S['BlockedLoanRequestPhone'];
export type LoanRequestStatus = 'new' | 'taken' | 'refused';

export interface LoanRequestsApi {
  list(status: LoanRequestStatus, cursor?: string, signal?: AbortSignal): Promise<LoanRequestPage>;
  /** Whether the link takes requests, the link, and how many wait for an answer. */
  summary(): Promise<LoanRequestSummary>;
  setOpen(open: boolean): Promise<LoanRequestSummary>;
  get(id: string): Promise<LoanRequest>;
  refuse(id: string, blockPhone: boolean): Promise<LoanRequest>;
  blocked(): Promise<BlockedPhone[]>;
  unblock(id: string): Promise<void>;
}

const one = (id: string) => ({ path: { request_id: id } });

const raw: LoanRequestsApi = {
  async list(status, cursor, signal) {
    return unwrapForm(await api.GET('/api/v1/lending/loan-requests', { params: { query: { status, cursor, limit: 25 } }, signal }));
  },

  async summary() {
    return unwrapForm(await api.GET('/api/v1/lending/loan-requests/summary'));
  },

  async setOpen(open) {
    return unwrapForm(await api.PUT('/api/v1/lending/loan-requests/settings', { body: { open } }));
  },

  async get(id) {
    return unwrapForm(await api.GET('/api/v1/lending/loan-requests/{request_id}', { params: one(id) }));
  },

  async refuse(id, blockPhone) {
    return unwrapForm(await api.POST('/api/v1/lending/loan-requests/{request_id}/refuse', { params: one(id), body: { block_phone: blockPhone } }));
  },

  async blocked() {
    return unwrapForm(await api.GET('/api/v1/lending/loan-requests/blocked')).items ?? [];
  },

  async unblock(id) {
    const { error, response } = await api.DELETE('/api/v1/lending/loan-requests/blocked/{block_id}', { params: { path: { block_id: id } } });
    // The answer has no body. A block somebody else took away already is gone all the same.
    if (response.ok || response.status === 404) return;
    const problem = problemOf(error);
    throw new FormError(formMessage(problem, response.status), response.status, problem.code, fieldMessages(problem), problem.detail);
  },
};

export const realLoanRequests: LoanRequestsApi = guarded(raw);
