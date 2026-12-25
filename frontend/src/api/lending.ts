import { api, problemOf } from './client';
import { retailMessage, type RetailProblem } from './retail-errors';
import type { components } from './schema';

// The loan servicing client for the staff lending screens (increment 5: disbursement and
// repayments, chapter 7 section 7.11.13), typed by the generated schema like retail.ts. Money is
// integer minor units in the loan's currency. Every money-moving call carries the Idempotency-Key
// the form generated for its draft (chapter 7 section 7.8). A disbursement, a reversal and a
// write-off answer 201 when executed and 202 when they wait for a checker (`executed` says which).

type S = components['schemas'];

export type LoanListItem = S['LoanListItem'];
export type LoanPage = S['LoanPage'];
export type LoanTotals = S['LoanTotals'];
export type MemberLoanPosition = S['MemberLoanPosition'];
export type Loan = S['Loan'];
export type LoanBalances = S['LoanBalances'];
export type LoanSchedule = S['LoanSchedule'];
export type LoanScheduleRow = S['LoanScheduleRow'];
export type LoanTransaction = S['LoanTransaction'];
export type LoanAllocation = S['LoanAllocation'];
export type RepaymentRequest = S['RepaymentRequest'];
export type RepaymentResult = S['RepaymentResult'];
export type DisbursementRequest = S['DisbursementRequest'];
export type LoanActionOutcome = S['LoanActionOutcome'];
export type ScheduleItemWaiverRequest = S['ScheduleItemWaiverRequest'];
export type PayoffQuote = S['PayoffQuote'];
export type LoanRenewalQuote = S['LoanRenewalQuote'];
export type LoanRenewalRequest = S['LoanRenewalRequest'];
export type LoanRenewalLinks = S['LoanRenewalLinks'];
export type LoanHomeSummary = S['LoanHomeSummary'];
export type LoanWatch = S['LoanWatch'];
export type LoanWatchFinding = S['LoanWatchFinding'];
export type LendingMomoMatch = S['LendingMomoMatch'];
export type LendingMomoLine = S['LendingMomoLine'];
export type LendingMomoRecord = S['LendingMomoRecord'];

/** The payment methods the server maps to an account (payment_method_key). */
export const PAYMENT_METHODS = [
  { value: 'cash', label: 'Cash' },
  { value: 'bank', label: 'Bank' },
  { value: 'mtn_momo', label: 'MTN Mobile Money', short: 'MTN' },
  { value: 'airtel_money', label: 'Airtel Money', short: 'Airtel' },
] as const;

export type PaymentMethod = (typeof PAYMENT_METHODS)[number]['value'];

// Lending refusals in plain words. Codes shared with retail (permission, idempotency key reused or
// missing, validation fields, expired session) fall through to retailMessage, which also shows the
// server's own message for a code neither list knows.
const BY_CODE: Record<string, string> = {
  invalid_status_transition: 'The loan is not in a state that allows this. Reload the loan to see its status.',
  value_date_in_future: 'The date must be today or earlier.',
  before_disbursement: 'The date is before the loan was disbursed.',
  before_last_repayment: 'The date is before the latest repayment on this loan. Use that date or a later one.',
  payment_method_unmapped: 'This payment method is not set up for the business yet. Choose another, or ask an admin.',
  approval_already_pending: 'A request for this is already waiting for a checker in the approvals inbox.',
  already_reversed: 'This payment has already been reversed.',
  not_reversible: 'Only a repayment or a recovery can be reversed.',
  nothing_to_write_off: 'There is nothing outstanding to write off.',
  self_approval_forbidden: 'Someone else must approve this.',
  principal_not_waivable: 'Principal is never waived. A loan that will not be repaid is written off.',
  waiver_exceeds_due: 'That is more than is still due. Reload the loan to see what is left.',
  nothing_to_waive: 'Nothing of this is still due on the item. Reload the loan to see what is left.',
  lending_chart_missing: 'The lending accounts are not set up in the ledger yet. Ask an admin.',
  idempotency_in_progress: 'This is still being saved. Wait a moment and reload the loan before trying again.',
  module_not_enabled: 'Lending is not switched on for this business.',
  renewal_not_allowed: 'This loan product does not allow renewals.',
  renewal_limit_reached: 'This loan has been renewed as many times as its product allows.',
  renewal_interest_unpaid: 'The interest due must be paid before the loan is renewed. Collect at least the amount shown.',
  renewal_settles_loan: 'That amount pays the whole loan off, so there is nothing to renew. Record it as a repayment instead.',
  renewal_term_out_of_range: 'That term is outside what the loan product allows.',
  renewal_rate_above_loan: 'The new rate can be the same or lower, never higher than the loan has now.',
  renewal_pending: 'A renewal of this loan is already waiting for approval.',
  renewal_changed: 'The loan changed while the renewal waited. Ask for it again.',
  renewal_fee_not_held: 'The renewal fee is no longer held on the loan. Ask for the renewal again.',
  nothing_held: 'The loan holds no renewal fee to give back.',
  // Check mobile money (issue #1355, ADR-175): the lender's words, never the retail report's "range".
  statement_too_long: 'The statement covers more than two months. Paste up to two months at a time.',
  statement_too_large: 'That is too much text to check at once. Paste a shorter part of the statement.',
  statement_empty: 'Nothing was pasted. Paste the statement or the payment messages.',
};

/** The message to show a person for a failed lending call. */
export function lendingMessage(problem: RetailProblem | undefined, status: number): string {
  const known = problem?.code ? BY_CODE[problem.code] : undefined;
  return known ?? retailMessage(problem, status);
}

/** A failed lending call: `message` is plain words for people, `code` is the server's identifier. */
export class LendingError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

function unwrap<T>(result: { data?: T; error?: unknown; response: Response }): T {
  if (result.data === undefined || result.error !== undefined || !result.response.ok) {
    const problem = problemOf(result.error);
    throw new LendingError(lendingMessage(problem, result.response.status), result.response.status, problem.code);
  }
  return result.data;
}

/** True when the action ran now (201), false when it waits for a checker (202). */
function executed(outcome: LoanActionOutcome, status: number): boolean {
  return outcome.executed ?? status === 201;
}

const key = (k: string) => ({ 'Idempotency-Key': k });

export const lending = {
  async listLoans(q: { q?: string; statuses?: string[]; late?: boolean; collect?: boolean; memberId?: string; branchIds?: string[]; cursor?: string; signal?: AbortSignal }): Promise<LoanPage> {
    return unwrap(
      await api.GET('/api/v1/lending/loans', {
        params: {
          query: { q: q.q || undefined, status: q.statuses?.length ? q.statuses : undefined, late: q.late || undefined, order: q.collect ? 'collect' : undefined, member_id: q.memberId, branch_id: q.branchIds, limit: 25, cursor: q.cursor },
        },
        signal: q.signal,
      }),
    );
  },

  /** What each of these members owes on running loans, in the branches whose loans the person may read (issue #1404). */
  async memberPositions(memberIds: string[]): Promise<MemberLoanPosition[]> {
    return unwrap(await api.GET('/api/v1/lending/loans/positions', { params: { query: { member_id: memberIds } } })).items ?? [];
  },

  /** Home's Lending card (issue #471): loans due today and in arrears in the caller's scope, read live from the schedule. */
  async homeSummary(branchIds?: string[]): Promise<LoanHomeSummary> {
    return unwrap(await api.GET('/api/v1/lending/loans/summary', { params: { query: { branch_id: branchIds } } }));
  },

  async getLoan(id: string): Promise<Loan> {
    return unwrap(await api.GET('/api/v1/lending/loans/{loan_id}', { params: { path: { loan_id: id } } }));
  },

  async getSchedule(id: string): Promise<LoanSchedule> {
    return unwrap(await api.GET('/api/v1/lending/loans/{loan_id}/schedule', { params: { path: { loan_id: id } } }));
  },

  async listTransactions(id: string): Promise<LoanTransaction[]> {
    const list = unwrap(await api.GET('/api/v1/lending/loans/{loan_id}/transactions', { params: { path: { loan_id: id } } }));
    return list.items ?? [];
  },

  /** The borrower as the member page shows them, for the name and the call button on the loan (issue #1405). */
  async getBorrower(memberId: string): Promise<{ name?: string; phone?: string }> {
    const member = unwrap(await api.GET('/api/v1/lending/members/{member_id}', { params: { path: { member_id: memberId } } }));
    return { name: member.full_name, phone: member.phone_e164 };
  },

  async repay(id: string, body: RepaymentRequest, idempotencyKey: string): Promise<RepaymentResult> {
    return unwrap(
      await api.POST('/api/v1/lending/loans/{loan_id}/repayments', { params: { path: { loan_id: id }, header: key(idempotencyKey) }, body }),
    );
  },

  async disburse(id: string, body: DisbursementRequest, idempotencyKey: string): Promise<{ executed: boolean; outcome: LoanActionOutcome }> {
    const result = await api.POST('/api/v1/lending/loans/{loan_id}/disbursements', {
      params: { path: { loan_id: id }, header: key(idempotencyKey) },
      body,
    });
    const outcome = unwrap(result);
    return { executed: executed(outcome, result.response.status), outcome };
  },

  async payoffQuote(id: string, valueDate: string): Promise<PayoffQuote> {
    return unwrap(
      await api.GET('/api/v1/lending/loans/{loan_id}/payoff-quote', { params: { path: { loan_id: id }, query: { value_date: valueDate } } }),
    );
  },

  async reverse(id: string, txnId: string, reason: string, idempotencyKey: string): Promise<{ executed: boolean; outcome: LoanActionOutcome }> {
    const result = await api.POST('/api/v1/lending/loans/{loan_id}/transactions/{txn_id}/reverse', {
      params: { path: { loan_id: id, txn_id: txnId }, header: key(idempotencyKey) },
      body: { reason },
    });
    const outcome = unwrap(result);
    return { executed: executed(outcome, result.response.status), outcome };
  },

  /** FR-ARR-04 (#265): waive part or all of a schedule item's fees or interest; 202 while it waits for the accountant. */
  async waiveItem(id: string, itemNo: number, body: ScheduleItemWaiverRequest, idempotencyKey: string): Promise<{ executed: boolean; outcome: LoanActionOutcome }> {
    const result = await api.POST('/api/v1/lending/loans/{loan_id}/schedule/{item_no}/waive', {
      params: { path: { loan_id: id, item_no: itemNo }, header: key(idempotencyKey) },
      body,
    });
    const outcome = unwrap(result);
    return { executed: executed(outcome, result.response.status), outcome };
  },

  /** Issue #918: what renewing would do on a date, with an amount collected first and a new term and rate. */
  async renewalQuote(id: string, query: { value_date?: string; collect_minor?: number; term_count?: number; interest_rate_bp?: number }): Promise<LoanRenewalQuote> {
    return unwrap(await api.GET('/api/v1/lending/loans/{loan_id}/renewal-quote', { params: { path: { loan_id: id }, query } }));
  },

  /** Issue #918: collect now as a repayment, then ask a second person to move the principal; 202 while it waits. */
  async renew(id: string, body: LoanRenewalRequest, idempotencyKey: string): Promise<{ executed: boolean; outcome: LoanActionOutcome }> {
    const result = await api.POST('/api/v1/lending/loans/{loan_id}/renewals', {
      params: { path: { loan_id: id }, header: key(idempotencyKey) },
      body,
    });
    const outcome = unwrap(result);
    return { executed: executed(outcome, result.response.status), outcome };
  },

  /** Issue #1154: Loans to watch for the caller's branches, ranked by the money at risk, with the week's note in plain words. */
  async loanWatch(branchIds?: string[]): Promise<LoanWatch> {
    return unwrap(await api.GET('/api/v1/lending/watch', { params: { query: { branch_id: branchIds } } }));
  },

  /**
   * Issue #1355 (ADR-175, FR-SAV-09): a pasted MTN MoMo or Airtel Money statement matched to the loan repayments and savings
   * deposits of one branch, or of every branch the person reads when `branchId` is left out. A read: nothing is stored.
   */
  async momoMatch({ branchId, text }: { branchId?: string; text: string }): Promise<LendingMomoMatch> {
    return unwrap(await api.POST('/api/v1/lending/momo-match', { body: { branch_id: branchId, text } }));
  },

  /** Review of #919: the cashier's list of loans holding a renewal fee to hand back, oldest first. */
  async heldRenewalFees(branchIds?: string[]): Promise<S['HeldRenewalFees']> {
    return unwrap(await api.GET('/api/v1/lending/renewal-fees/held', { params: { query: { branch_id: branchIds } } }));
  },

  /** Review of #919: give back a renewal fee the loan holds because no renewal used it; a receipt like a repayment's. */
  async refundRenewalFee(id: string, body: S['RenewalFeeRefundRequest'], idempotencyKey: string): Promise<RepaymentResult> {
    return unwrap(
      await api.POST('/api/v1/lending/loans/{loan_id}/renewal-fee/refund', {
        params: { path: { loan_id: id }, header: key(idempotencyKey) },
        body,
      }),
    );
  },

  async writeOff(id: string, reason: string, idempotencyKey: string): Promise<{ executed: boolean; outcome: LoanActionOutcome }> {
    const result = await api.POST('/api/v1/lending/loans/{loan_id}/write-off', {
      params: { path: { loan_id: id }, header: key(idempotencyKey) },
      body: { reason },
    });
    const outcome = unwrap(result);
    return { executed: executed(outcome, result.response.status), outcome };
  },
};
