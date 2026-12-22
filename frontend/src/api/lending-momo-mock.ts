import type { LendingMomoMatch } from './lending';

// Issue #1355 (FR-SAV-09): a fabricated answer of POST /lending/momo-match for the screen's tests and its page tour, one line
// of each kind: a mobile money repayment in the books, a cash savings deposit that may have been mobile money, a payment
// nothing matches, a repayment saved as mobile money that is not on the statement and two lines not read. Every name, number,
// id and amount is invented.

export const MOMO_LOAN = 'c0000000-0000-4000-8000-000000000001';
export const MOMO_ACCOUNT = 'c0000000-0000-4000-8000-000000000002';

export function lendingMomoAnswer(): LendingMomoMatch {
  return {
    currency: 'UGX',
    format: 'sms',
    from: '2026-12-14',
    to: '2026-12-15',
    matched: 1,
    wrong_method: 1,
    unmatched: 1,
    lines: [
      {
        line: 1, provider: 'mtn', transaction_id: 'TEST00000001', amount_minor: 50000, paid_at: '2026-12-14T09:05:00',
        sender_name: 'TEST BORROWER ONE', sender_phone: '********0101', status: 'matched', reasons: ['amount', 'day', 'phone'],
        record: {
          kind: 'loan_repayment', id: 'c0000000-0000-4000-8000-000000000011', parent_id: MOMO_LOAN, ref: 'RC-000001',
          payment_method_key: 'mtn_momo', amount_minor: 50000, value_date: '2026-12-14', member_no: 'M000001', member_name: 'Test Borrower 01',
        },
      },
      {
        line: 2, provider: 'airtel', amount_minor: 20000, paid_at: '2026-12-15T10:30:00', sender_name: 'TEST SAVER TWO',
        status: 'wrong_method', reasons: ['amount', 'day', 'time'],
        record: {
          kind: 'savings_deposit', id: 'c0000000-0000-4000-8000-000000000012', parent_id: MOMO_ACCOUNT, ref: 'SV000002',
          payment_method_key: 'cash', amount_minor: 20000, value_date: '2026-12-15', member_no: 'M000002', member_name: 'Test Saver 02',
        },
      },
      { line: 3, provider: 'mtn', amount_minor: 15000, paid_at: '2026-12-15T16:45:00', sender_name: 'TEST PAYER THREE', status: 'unmatched', reasons: [] },
    ],
    not_on_statement: [
      {
        kind: 'loan_repayment', id: 'c0000000-0000-4000-8000-000000000013', parent_id: MOMO_LOAN, ref: 'RC-000002',
        payment_method_key: 'airtel_money', amount_minor: 30000, value_date: '2026-12-15', member_no: 'M000001', member_name: 'Test Borrower 01',
      },
    ],
    skipped: [{ line: 4, reason: 'not_money_in' }, { line: 5, reason: 'unreadable' }],
  };
}
