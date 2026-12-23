// The loan servicing screens of the lending-group seed, answered in the browser by its in-memory lending server (lending-book.mjs;
// walkthrough suite slice 3, issue #1197, ADR-185): a repayment, a collection by mobile money or card, a reversal, a payoff quote
// and an early payoff, a renewal (sent for a branch manager's approval), a waiver of interest, a write-off request and a renewal fee
// handed back. Money is put on the loan as the server does it (penalties, fees, interest, principal, oldest instalment first). Every
// person and figure here is invented.

import { BRANCHES, Refusal, addDays, allocate, balancesOf, itemLeft } from './lending-book.mjs';

/** The allocation parts as the server names them. */
const PART = { penalties: 'penalty', fees: 'fee', interest: 'interest', principal: 'principal' };

const loanOf = (book, id) => {
  const loan = book.loan(id);
  if (!loan) throw new Refusal(404, 'not_found', 'No such loan.');
  return loan;
};

const mustBeActive = (loan) => {
  if (loan.status !== 'active') throw new Refusal(409, 'invalid_status_transition', 'The loan is not active.');
};

/** The instalment that is current on `date`: the first one still owed that falls due on or after it, else the last one owed. */
const currentItem = (loan, date) => {
  const open = loan.items.filter((it) => itemLeft(it) > 0);
  return open.find((it) => it.due_date >= date) ?? open.at(-1);
};

/**
 * The payoff on `date`, exactly as the server's Servicing.payoff (R-PAYOFF) works it out for a flat loan whose product rebates
 * early settlement: every unpaid principal, fee and penalty; the unpaid interest of the instalments due on or before the date and
 * of the first instalment after it (`charged`); the unpaid interest of the later ones given back as the rebate. `interest` is the
 * interest still charged and `total` is principal + interest + fees + penalties, as the server's PayoffQuote.
 */
export function payoffOf(loan, date) {
  let principal = 0;
  let interest = 0;
  let rebate = 0;
  let fees = 0;
  let penalties = 0;
  const rebated = new Map();
  let nextTaken = false;
  for (const it of [...loan.items].sort((x, y) => x.due_date.localeCompare(y.due_date))) {
    principal += Math.max(0, it.principal_due - it.principal_paid);
    fees += Math.max(0, it.fees_due - it.fees_paid - (it.fees_waived ?? 0));
    if (it.due_date <= date) penalties += Math.max(0, it.penalties_due - it.penalties_paid);
    const left = Math.max(0, it.interest_due - it.interest_paid - (it.interest_waived ?? 0));
    const charged = it.due_date <= date || !nextTaken;
    if (it.due_date > date) nextTaken = true;
    if (charged) interest += left;
    else if (left > 0) {
      rebate += left;
      rebated.set(it.no, left);
    }
  }
  return { principal, interest, fees, penalties, rebate, rebated, total: principal + interest + fees + penalties };
}

/** Gives back the rebated interest of an early payoff, item by item as the quote names it, so the payoff amount closes the loan. */
function applyRebate(loan, date) {
  const { rebated } = payoffOf(loan, date);
  for (const it of loan.items) {
    const left = rebated.get(it.no) ?? 0;
    if (left === 0) continue;
    it.interest_waived = (it.interest_waived ?? 0) + left;
    it.waived += left;
  }
}

/** Records a repayment (or a recovery on a written-off loan) and returns the server's RepaymentResult. */
export function recordRepayment(book, loan, { amount, date, method, reference, type = 'repayment' }) {
  if (!(amount > 0)) throw new Refusal(422, 'validation_failed', 'Enter an amount above zero.');
  if (date > book.today) throw new Refusal(422, 'value_date_in_future', 'The date must be today or earlier.');
  if (loan.status === 'active' && amount >= payoffOf(loan, date).total) applyRebate(loan, date);
  const parts = loan.status === 'written_off' ? [{ component: 'recovery', amount_minor: amount }] : allocate(loan, amount, date);
  const txn = {
    id: book.nextTxnId(), txn_type: loan.status === 'written_off' ? 'recovery' : type, amount_minor: amount, currency: 'UGX', value_date: date,
    payment_method_key: method, receipt_no: book.nextReceipt(), recorded_by: book.people.owner.id, external_reference: reference || undefined,
    allocations: parts.map((p) => ({ component: PART[p.component] ?? p.component, amount_minor: p.amount_minor })), created_at: new Date().toISOString(),
  };
  loan.txns.push(txn);
  if (loan.status === 'closed' && !loan.history.some((h) => h.to_status === 'closed')) {
    loan.history.push({ from_status: 'active', to_status: 'closed', at: new Date().toISOString(), changed_by: book.people.owner.id });
  }
  return { transaction: txn, balances: balancesOf(loan, book.today), loan_status: loan.status };
}

/** Takes a repayment back off the instalments, the latest paid part first, for a reversal. */
function unallocate(loan, txn) {
  for (const a of txn.allocations ?? []) {
    const part = { penalty: 'penalties', fee: 'fees', interest: 'interest', principal: 'principal' }[a.component];
    if (!part) continue;
    let left = a.amount_minor;
    for (const it of [...loan.items].reverse()) {
      const take = Math.min(it[`${part}_paid`], left);
      it[`${part}_paid`] -= take;
      left -= take;
      if (itemLeft(it) > 0) it.paid_on = undefined;
      if (left === 0) break;
    }
  }
  if (loan.status === 'closed') {
    loan.status = 'active';
    loan.closed_on = undefined;
  }
}

/**
 * Moves every date of a loan `days` back, for a script that needs an older loan (a write-off after months without a payment).
 */
export function olderBy(loan, days) {
  loan.disbursed_on = addDays(loan.disbursed_on, -days);
  for (const it of loan.items) {
    it.due_date = addDays(it.due_date, -days);
    if (it.paid_on) it.paid_on = addDays(it.paid_on, -days);
  }
  for (const t of loan.txns) t.value_date = addDays(t.value_date, -days);
}

/** A repayment entered by mistake today, for the reversal video. */
export function wrongRepayment(book, loanNo, amount) {
  return recordRepayment(book, book.loan(loanNo), { amount, date: book.today, method: 'cash' }).transaction;
}

/** A renewal fee taken for a renewal the branch manager did not approve, still held on the loan, for the hand-back video. */
export function heldRenewalFee(book, loanNo, amount, daysAgo) {
  const loan = book.loan(loanNo);
  const on = addDays(book.today, -daysAgo);
  loan.txns.push({ id: book.nextTxnId(), txn_type: 'renewal_fee_held', amount_minor: amount, currency: 'UGX', value_date: on, payment_method_key: 'cash', receipt_no: book.nextReceipt(), recorded_by: book.people.owner.id, created_at: `${on}T10:00:00Z` });
  loan.renewal = { fee_held_minor: amount, fee_taken_on: on };
}

/** The renewal quote of a loan: the interest of the current instalment is due first; the rest of the principal moves. */
function renewalQuote(book, loan, q) {
  const p = loan.product;
  if (!p.renewal?.allowed) throw new Refusal(409, 'renewal_not_allowed', 'This loan product does not allow renewals.');
  const date = q.get('value_date') ?? book.today;
  const current = currentItem(loan, date);
  const late = loan.items.filter((it) => it.due_date < date && itemLeft(it) > 0);
  const interestDue = [...late, current].filter(Boolean).reduce((s, it) => s + Math.max(0, it.interest_due - it.interest_paid - (it.interest_waived ?? 0)), 0);
  const principal = loan.items.reduce((s, it) => s + Math.max(0, it.principal_due - it.principal_paid), 0);
  const collect = q.has('collect_minor') ? Number(q.get('collect_minor')) : 0;
  const term = q.has('term_count') ? Number(q.get('term_count')) : loan.approved_term ?? loan.term;
  const rate = q.has('interest_rate_bp') ? Number(q.get('interest_rate_bp')) : p.rate_bp;
  const moved = principal - Math.max(0, collect - interestDue);
  const interestNew = Math.round((moved * rate) / 10_000) * term;
  const step = p.frequency === 'weekly' ? 7 : 30;
  const renewals = loan.renewal?.renewal_no ?? 0;
  return {
    loan_id: loan.id, loan_no: loan.loan_no, currency: 'UGX', value_date: date,
    interest_due_minor: interestDue, fees_due_minor: 0, penalties_due_minor: 0, principal_outstanding_minor: principal,
    minimum_collect_minor: interestDue, suggested_collect_minor: interestDue, interest_first: true,
    collect_minor: collect, principal_moved_minor: moved, carried_minor: 0, rebated_minor: 0,
    term_count: term, term_unit: p.term_unit, min_term_count: p.min_term, max_term_count: p.max_term, instalment_frequency: p.frequency,
    interest_rate_bp: rate, rate_unit: p.rate_unit, interest_method: 'flat', repayment_pattern: 'instalments',
    renewal_fee_minor: p.renewal.fee_minor, renewal_no: renewals + 1, max_renewals: p.renewal.max_count,
    first_due_date: addDays(date, step), new_due_date: addDays(date, step * term),
    first_instalment_minor: Math.round(moved / term) + Math.round((moved * rate) / 10_000),
    new_total_interest_minor: interestNew, new_total_due_minor: moved + interestNew,
  };
}

/** Adds the servicing answers to the lending server of one script. */
export function answer(server) {
  const { on } = server;

  // A repayment by hand: cash, bank or mobile money with its reference.
  on('POST', /^\/api\/v1\/lending\/loans\/([^/]+)\/repayments$/, ({ m, body, book }) => {
    const loan = loanOf(book, m[1]);
    if (!['active', 'written_off'].includes(loan.status)) throw new Refusal(409, 'invalid_status_transition', 'The loan does not take repayments.');
    return { status: 201, json: recordRepayment(book, loan, { amount: body.amount_minor, date: body.value_date ?? book.today, method: body.payment_method_key, reference: body.external_reference }) };
  });

  // The payoff quote on a date.
  on('GET', /^\/api\/v1\/lending\/loans\/([^/]+)\/payoff-quote$/, ({ m, q, book }) => {
    const loan = loanOf(book, m[1]);
    mustBeActive(loan);
    const date = q.get('value_date') ?? book.today;
    const p = payoffOf(loan, date);
    return { loan_id: loan.id, currency: 'UGX', value_date: date, principal_minor: p.principal, interest_minor: p.interest, fees_minor: p.fees, penalties_minor: p.penalties, rebate_minor: p.rebate, total_minor: p.total };
  });

  // A reversal of a repayment entered wrongly: below the approval amount it is done at once.
  on('POST', /^\/api\/v1\/lending\/loans\/([^/]+)\/transactions\/([^/]+)\/reverse$/, ({ m, body, book }) => {
    const loan = loanOf(book, m[1]);
    const txn = loan.txns.find((t) => t.id === m[2]);
    if (!txn) throw new Refusal(404, 'not_found', 'No such payment.');
    if (txn.reversed_by_txn_id) throw new Refusal(409, 'already_reversed', 'This payment has already been reversed.');
    unallocate(loan, txn);
    const reversal = { id: book.nextTxnId(), txn_type: 'reversal', amount_minor: txn.amount_minor, currency: 'UGX', value_date: book.today, reverses_txn_id: txn.id, reason: body?.reason, recorded_by: book.people.owner.id, created_at: new Date().toISOString() };
    txn.reversed_by_txn_id = reversal.id;
    loan.txns.push(reversal);
    return { status: 201, json: { executed: true, loan_id: loan.id, loan_status: loan.status } };
  });

  // A waiver of interest or fees on one instalment: the owner holds the accountant's permission, and it is below the approval amount.
  on('POST', /^\/api\/v1\/lending\/loans\/([^/]+)\/schedule\/(\d+)\/waive$/, ({ m, body, book }) => {
    // The component first, as the server checks it: principal is never waived (it is written off), and only a fee or interest is.
    if (body?.component === 'principal') throw new Refusal(422, 'principal_not_waivable', 'Principal is never waived.');
    if (!['fee', 'interest'].includes(body?.component)) {
      return { status: 400, json: { code: 'validation_failed', detail: 'Choose fee or interest.', status: 400, fields: { component: 'Choose fee or interest.' } } };
    }
    const loan = loanOf(book, m[1]);
    mustBeActive(loan);
    const it = loan.items.find((x) => x.no === Number(m[2]));
    const part = body.component === 'fee' ? 'fees' : 'interest';
    const left = Math.max(0, it[`${part}_due`] - it[`${part}_paid`] - (it[`${part}_waived`] ?? 0));
    if (body.amount_minor > left) throw new Refusal(422, 'waiver_exceeds_due', 'That is more than is still due.');
    it[`${part}_waived`] = (it[`${part}_waived`] ?? 0) + body.amount_minor;
    it.waived += body.amount_minor;
    loan.txns.push({ id: book.nextTxnId(), txn_type: 'waiver', amount_minor: body.amount_minor, currency: 'UGX', value_date: book.today, reason: body.reason, recorded_by: book.people.owner.id, created_at: new Date().toISOString() });
    return { status: 201, json: { executed: true, loan_id: loan.id, loan_status: loan.status } };
  });

  // A write-off is asked for and waits for a second person on Approvals.
  on('POST', /^\/api\/v1\/lending\/loans\/([^/]+)\/write-off$/, ({ m, body, book }) => {
    const loan = loanOf(book, m[1]);
    mustBeActive(loan);
    loan.pendingWriteOff = { reason: body?.reason };
    return { status: 202, json: { executed: false, loan_id: loan.id, loan_status: loan.status, approval_request_id: book.nextTxnId() } };
  });

  // A renewal: what it would do, then the interest collected now as a repayment, the fee held, and the move waiting for approval.
  on('GET', /^\/api\/v1\/lending\/loans\/([^/]+)\/renewal-quote$/, ({ m, q, book }) => {
    const loan = loanOf(book, m[1]);
    mustBeActive(loan);
    return renewalQuote(book, loan, q);
  });
  on('POST', /^\/api\/v1\/lending\/loans\/([^/]+)\/renewals$/, ({ m, body, book }) => {
    const loan = loanOf(book, m[1]);
    mustBeActive(loan);
    const date = body.value_date ?? book.today;
    if ((body.collect_minor ?? 0) > 0) recordRepayment(book, loan, { amount: body.collect_minor, date, method: body.payment_method_key ?? 'cash' });
    const fee = loan.product.renewal.fee_minor - (loan.renewal?.fee_held_minor ?? 0);
    if (fee > 0) loan.txns.push({ id: book.nextTxnId(), txn_type: 'renewal_fee_held', amount_minor: fee, currency: 'UGX', value_date: date, payment_method_key: body.payment_method_key ?? 'cash', receipt_no: book.nextReceipt(), recorded_by: book.people.owner.id, created_at: new Date().toISOString() });
    const pending = book.nextTxnId();
    loan.renewal = { ...(loan.renewal ?? {}), fee_held_minor: loan.product.renewal.fee_minor, pending_approval_id: pending };
    return { status: 202, json: { executed: false, loan_id: loan.id, loan_status: loan.status, approval_request_id: pending } };
  });

  // Renewal fees no renewal used: Home's list, and the hand-back with its own receipt.
  on('GET', /^\/api\/v1\/lending\/renewal-fees\/held$/, ({ q, book }) => {
    const branches = q.getAll('branch_id');
    const items = book.loans
      .filter((l) => branches.length === 0 || branches.includes(l.branch_id))
      .filter((l) => (l.renewal?.fee_held_minor ?? 0) > 0 && !l.renewal.pending_approval_id)
      .map((l) => ({ loan_id: l.id, loan_no: l.loan_no, loan_status: l.status, member_no: l.member_no, branch_id: l.branch_id, currency: 'UGX', held_minor: l.renewal.fee_held_minor, taken_on: l.renewal.fee_taken_on }));
    return { items, balanced: true, difference_minor: 0, ledger_minor: items.reduce((s, i) => s + i.held_minor, 0), more: false };
  });
  on('POST', /^\/api\/v1\/lending\/loans\/([^/]+)\/renewal-fee\/refund$/, ({ m, body, book }) => {
    const loan = loanOf(book, m[1]);
    const held = loan.renewal?.fee_held_minor ?? 0;
    if (held <= 0) throw new Refusal(409, 'nothing_held', 'The loan holds no renewal fee to give back.');
    const txn = { id: book.nextTxnId(), txn_type: 'renewal_fee_refund', amount_minor: held, currency: 'UGX', value_date: body.value_date ?? book.today, payment_method_key: body.payment_method_key, receipt_no: book.nextReceipt(), recorded_by: book.people.owner.id, created_at: new Date().toISOString() };
    loan.txns.push(txn);
    loan.renewal = { ...loan.renewal, fee_held_minor: 0 };
    return { status: 201, json: { transaction: txn, balances: balancesOf(loan, book.today), loan_status: loan.status } };
  });

  // Collect by mobile money or card: a payment link that is paid a few seconds later on the payer's phone, then booked as a repayment.
  const intents = new Map();
  const view = (book, i) => {
    // She pays a few seconds after the link reaches her phone by text message (or a while after it was made, if it was not sent).
    if (i.status === 'pending' && (i.texted ? Date.now() - i.texted >= 4000 : Date.now() - i.made >= 20_000)) {
      const loan = book.loan(i.subject_id);
      const r = recordRepayment(book, loan, { amount: i.amount_minor, date: book.today, method: 'gateway', reference: i.merchant_reference });
      Object.assign(i, { status: 'booked', paid_amount_minor: i.amount_minor, paid_at: new Date().toISOString(), booked_transaction_id: r.transaction.id, confirmation_code: 'QK7H2M' });
    }
    const { made, texted, ...json } = i;
    void made;
    void texted;
    return json;
  };
  on('POST', /^\/api\/v1\/payments\/intents$/, ({ body, book }) => {
    const loan = loanOf(book, body.subject_id);
    mustBeActive(loan);
    const n = intents.size + 1;
    const local = String(body.payer_phone).replace(/[\s-]/g, '').replace(/^\+?256/, '0');
    const i = {
      id: `00000000-0000-4000-8f00-${String(n).padStart(12, '0')}`, made: Date.now(), status: 'pending', purpose: body.purpose, subject_type: 'loan', subject_id: loan.id,
      amount_minor: body.amount_minor, currency: 'UGX', payer_phone: `${local.slice(0, 4)}***${local.slice(-3)}`, merchant_reference: `HSG-${loan.loan_no}-${n}`,
      redirect_url: `https://pay.hillsidesavings.example/p/${loan.loan_no.toLowerCase()}${n}`, created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 30 * 60_000).toISOString(), flags: [],
    };
    intents.set(i.id, i);
    return { status: 201, json: view(book, i) };
  });
  on('GET', /^\/api\/v1\/payments\/intents\/([^/]+)$/, ({ m, book }) => {
    const i = intents.get(m[1]);
    if (!i) throw new Refusal(404, 'not_found', 'No such payment.');
    return view(book, i);
  });
  on('POST', /^\/api\/v1\/payments\/intents\/([^/]+)\/sms$/, ({ m }) => {
    const i = intents.get(m[1]);
    const again = !!i?.texted;
    if (i && !again) i.texted = Date.now();
    return { intent_id: m[1], already_sent: again, text_status: 'sent', expires_at: i?.expires_at };
  });
  on('POST', /^\/api\/v1\/payments\/intents\/([^/]+)\/cancel$/, ({ m, book }) => {
    const i = intents.get(m[1]);
    i.status = 'cancelled';
    return view(book, i);
  });
}

/** On Loans, types `search` in the search box and opens the loan numbered `loanNo`. */
export async function openLoan(d, search, loanNo) {
  await d.type(d.page.getByLabel('Loan number, member number, name or phone'), search);
  const row = d.page.locator('main a.ln-item').filter({ hasText: loanNo }).first();
  await d.see(row, `loan ${loanNo} is found`);
  await d.tap(row);
  await d.see(d.page.getByRole('group', { name: 'Actions' }), 'the loan opens with its actions');
}

/** Opens More on a loan and taps one of the rarer actions in it (Renew, Payoff quote, ...). */
export async function tapMore(d, name) {
  await d.tap(action(d.page, 'More'));
  await d.tap(d.page.getByRole('dialog', { name: 'More for this loan' }).getByRole('button', { name, exact: true }), { scroll: false });
}

/** One of the loan's two buttons at the top: the main action (Record repayment) or More. */
export const action = (page, name) => page.getByRole('group', { name: 'Actions' }).getByRole('button', { name, exact: true });

/** A fact of the loan's Balances card, by its label. */
export const fact = (page, label) => page.getByRole('region', { name: 'Balances' }).locator('dt', { hasText: new RegExp(`^${label}$`) }).locator('xpath=following-sibling::dd[1]');

/** Opens the app at the Lakeside branch, where the member's loan is, as the owner chose it there before (the branch at the top). */
export async function atLakeside(context) {
  await context.addInitScript(([key, id]) => {
    try {
      if (!localStorage.getItem(key)) localStorage.setItem(key, id);
    } catch {
      // A page that keeps nothing opens at its default branch.
    }
  }, ['bms.activeBranch.demo.00000000-0000-4000-8000-0000000000f1', BRANCHES.lakeside.id]);
}
