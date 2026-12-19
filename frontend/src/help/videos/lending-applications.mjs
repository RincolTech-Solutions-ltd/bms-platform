// The loan application screens of the lending-group seed, answered in the browser by its in-memory lending server (lending-book.mjs;
// walkthrough suite slice 3, issue #1197, ADR-185): a new application is a draft, changed and sent for appraisal, appraised with a
// score, approved or declined, and paid out, which sets its schedule from the day it is paid out and records the disbursement and
// the product's processing fee, as the server does. Every person and figure here is invented.

import { Refusal, addDays, buildSchedule, loanJson } from './lending-book.mjs';

/** The parts of a score, as the server's appraisal gives them: points out of the most each part can give. */
const parts = (history, afford, cover, exposure) => ({
  repayment_history: { points: history, max: 30 },
  affordability: { points: afford, max: 35 },
  collateral_cover: { points: cover, max: 20 },
  exposure: { points: exposure, max: 15 },
});

const PERIOD_DAYS = { daily: 1, weekly: 7, fortnightly: 14, monthly: 30 };

/** Adds this area's answers to the lending server of one script. */
export function answer(server) {
  const { book, on } = server;
  const owner = book.people.owner.id;
  const at = () => `${book.today}T${new Date().toISOString().slice(11, 19)}Z`;
  let next = 210;

  // The seed's appraisal of the salon loan shows its score in parts.
  for (const loan of book.loans) {
    for (const a of loan.appraisals) a.components = parts(22, 26, 10, 14);
  }

  const loanOf = (id) => {
    const loan = book.loan(id);
    if (!loan) throw new Refusal(404, 'not_found', 'No such loan.');
    return loan;
  };
  const changed = (loan) => {
    loan.version += 1;
    return loanJson(book, loan);
  };
  const move = (loan, to, reason) => {
    loan.history.push({ from_status: loan.status, to_status: to, at: at(), changed_by: owner, reason });
    loan.status = to;
  };
  const guarantorsOf = (list) => (list ?? []).map((g) => ({
    member_id: g.member_id, member_no: book.member(g.member_id)?.member_no, guaranteed_amount_minor: g.guaranteed_amount_minor, relationship: g.relationship, status: 'proposed',
  }));

  // The member's collateral, for the application's Collateral part.
  on('GET', /^\/api\/v1\/lending\/collateral$/, ({ q }) => {
    const member = q.get('member_id');
    return { items: book.collateral.filter((c) => !member || c.member_id === member) };
  });

  // A new application: a draft with the next loan number.
  on('POST', /^\/api\/v1\/lending\/loans$/, ({ body }) => {
    const member = book.member(body.member_id);
    const product = book.products.find((p) => p.id === body.product_id);
    if (!member || !product) throw new Refusal(422, 'validation_failed', 'Choose the member and the product.');
    const loan = {
      id: `00000000-0000-4000-80b2-${String(next).padStart(12, '0')}`, loan_no: `LN000${next++}`, member_id: member.id, member_no: member.member_no,
      member_name: member.full_name, branch_id: member.branch_id, product, principal: body.requested_principal_minor, term: body.requested_term_count ?? product.default_term,
      status: 'draft', purpose_category: body.purpose_category, purpose_text: body.purpose_text, proposed_disbursement_date: body.proposed_disbursement_date,
      officer_user_id: owner, created_at: at(), version: 1, txns: [], history: [], appraisals: [], guarantors: [], collateral: [],
    };
    book.loans.push(loan);
    return { status: 201, json: loanJson(book, loan) };
  });

  // A draft changed: only what was sent.
  on('PATCH', /^\/api\/v1\/lending\/loans\/([^/]+)$/, ({ m, body }) => {
    const loan = loanOf(m[1]);
    if (loan.status !== 'draft') throw new Refusal(409, 'invalid_status_transition', 'Only a draft can be changed.');
    if (body.requested_principal_minor !== undefined) loan.principal = body.requested_principal_minor;
    if (body.requested_term_count !== undefined) loan.term = body.requested_term_count;
    for (const k of ['purpose_category', 'purpose_text', 'proposed_disbursement_date']) if (body[k] !== undefined) loan[k] = body[k];
    return changed(loan);
  });
  on('PUT', /^\/api\/v1\/lending\/loans\/([^/]+)\/guarantors$/, ({ m, body }) => {
    const loan = loanOf(m[1]);
    loan.guarantors = guarantorsOf(body.guarantors);
    return changed(loan);
  });
  on('PUT', /^\/api\/v1\/lending\/loans\/([^/]+)\/collateral$/, ({ m, body }) => {
    const loan = loanOf(m[1]);
    loan.collateral = (body.collateral ?? []).map((p) => {
      const item = book.collateral.find((c) => c.id === p.collateral_id);
      return { collateral_id: p.collateral_id, collateral_type: item?.collateral_type, collateral_value_minor: item?.collateral_value_minor, pledged_value_minor: p.pledged_value_minor };
    });
    return changed(loan);
  });

  // Sent for appraisal; sent back; cancelled.
  on('POST', /^\/api\/v1\/lending\/loans\/([^/]+)\/submit$/, ({ m }) => {
    const loan = loanOf(m[1]);
    if (loan.status !== 'draft') throw new Refusal(409, 'invalid_status_transition', 'Only a draft is sent for appraisal.');
    move(loan, 'submitted');
    return changed(loan);
  });
  on('POST', /^\/api\/v1\/lending\/loans\/([^/]+)\/return$/, ({ m, body }) => {
    const loan = loanOf(m[1]);
    move(loan, 'draft', body?.note);
    return changed(loan);
  });
  on('POST', /^\/api\/v1\/lending\/loans\/([^/]+)\/cancel$/, ({ m, body }) => {
    const loan = loanOf(m[1]);
    loan.cancelled_reason = body?.note;
    move(loan, 'cancelled', body?.note);
    return changed(loan);
  });

  // The appraisal: what the member earns and pays against the largest instalment gives the score.
  on('POST', /^\/api\/v1\/lending\/loans\/([^/]+)\/appraisals$/, ({ m, body }) => {
    const loan = loanOf(m[1]);
    if (!['submitted', 'appraised'].includes(loan.status)) throw new Refusal(409, 'invalid_status_transition', 'Only an application sent for appraisal is appraised.');
    const member = book.member(loan.member_id);
    const income = body.declared_monthly_income_minor ?? member.monthly_income_minor;
    const obligations = body.monthly_obligations_minor ?? 0;
    const each = Math.ceil(loan.principal / loan.term) + Math.round((loan.principal * loan.product.rate_bp) / 10_000);
    const monthly = each * (30 / PERIOD_DAYS[loan.product.frequency]);
    const spare = income - obligations;
    const afford = spare >= monthly * 3 ? 32 : spare >= monthly * 2 ? 26 : spare >= monthly ? 16 : 6;
    const components = parts(20, afford, loan.collateral.length ? 16 : 8, 14);
    const score = Object.values(components).reduce((s, p) => s + p.points, 0);
    const appraisal = {
      id: `00000000-0000-4000-80c2-${String(loan.appraisals.length + 1).padStart(6, '0')}${loan.loan_no.slice(-6)}`, loan_id: loan.id, created_at: at(),
      appraised_by: owner, declared_monthly_income_minor: income, monthly_obligations_minor: obligations, visit_notes: body.visit_notes,
      score, band: score >= 75 ? 'A' : score >= 60 ? 'B' : score >= 45 ? 'C' : 'D', recommendation: score >= 60 ? 'approve' : score >= 45 ? 'review' : 'decline',
      flags: [], components, exposure: { own_loans: [], guaranteed_loans: [], linked_party_loans: [] },
    };
    loan.appraisals.unshift(appraisal);
    if (loan.status === 'submitted') move(loan, 'appraised');
    loan.version += 1;
    return { status: 201, json: appraisal };
  });

  // The decision: approved for what is asked or less, or declined with its reason.
  on('POST', /^\/api\/v1\/lending\/loans\/([^/]+)\/decision$/, ({ m, body }) => {
    const loan = loanOf(m[1]);
    if (loan.status !== 'appraised') throw new Refusal(409, 'invalid_status_transition', 'Only an appraised application is decided.');
    if (body.decision === 'reject') {
      loan.rejected_reason = body.note;
      move(loan, 'rejected', body.note);
    } else {
      loan.approved_principal = body.approved_principal_minor ?? loan.principal;
      loan.approved_term = body.approved_term_count ?? loan.term;
      loan.approved_at = at();
      loan.approved_by = owner;
      move(loan, 'approved', body.note);
    }
    return changed(loan);
  });

  // Paid out: the schedule starts one period after the day the money went out; the processing fee is taken from it.
  on('POST', /^\/api\/v1\/lending\/loans\/([^/]+)\/disbursements$/, ({ m, body }) => {
    const loan = loanOf(m[1]);
    if (loan.status !== 'approved') throw new Refusal(409, 'invalid_status_transition', 'Only an approved loan is paid out.');
    const principal = loan.approved_principal ?? loan.principal;
    const term = loan.approved_term ?? loan.term;
    loan.principal = principal;
    loan.term = term;
    loan.disbursed_on = body.disbursement_date;
    loan.items = buildSchedule(principal, term, loan.product, addDays(body.disbursement_date, PERIOD_DAYS[loan.product.frequency]));
    loan.txns.push({
      id: book.nextTxnId(), txn_type: 'disbursement', amount_minor: principal, currency: 'UGX', value_date: body.disbursement_date,
      payment_method_key: body.payment_method_key, external_reference: body.external_reference, receipt_no: book.nextReceipt(), recorded_by: owner, created_at: at(),
    });
    for (const fee of loan.product.fees.filter((f) => f.timing === 'deducted_at_disbursement')) {
      const amount = fee.calc_method === 'flat' ? fee.amount_minor : Math.round((principal * fee.rate_bp) / 10_000);
      loan.txns.push({ id: book.nextTxnId(), txn_type: 'fee_upfront', amount_minor: amount, currency: 'UGX', value_date: body.disbursement_date, reason: fee.name, recorded_by: owner, created_at: at() });
    }
    move(loan, 'active');
    loan.version += 1;
    return { status: 201, json: { executed: true, loan_id: loan.id, loan_status: 'active' } };
  });
}
