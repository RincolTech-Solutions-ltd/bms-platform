// The investments screens of the lending-group seed, answered in the browser by its in-memory lending server (lending-book.mjs;
// walkthrough suite slice 3, issue #1197, ADR-185). Two fixed deposit products, a 6-month one paid at maturity and a 12-month one
// that pays its return every month, and the fixed deposits of four Hillside members: one paying a monthly return that is due now,
// one that matured two days ago and waits for the member's choice, one maturing this week and one a member may withdraw early.
// Returns are flat on the amount invested and earned month by month, so what was earned, paid and is due always add up. Every
// person and figure here is invented.

import { Refusal, addDays, daysBetween } from './lending-book.mjs';

const uuid = (n) => `00000000-0000-4000-80f1-${String(n).padStart(12, '0')}`;

/** The same day `months` months later (the last day of a shorter month), as the server dates a term. */
export function addMonths(date, months) {
  const [y, m, d] = date.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + months, Math.min(d, last))).toISOString().slice(0, 10);
}

/** The investment products: a 6-month deposit paid at maturity and a 12-month deposit that pays its return monthly. */
export const INVESTMENT_PRODUCTS = [
  {
    id: uuid(1), code: 'FD6', name: '6-month fixed deposit', product_type: 'fixed_term', allowed_terms_months: [6], return_rate_bp: 1000,
    return_method: 'flat', payout_frequency: 'at_maturity', min_amount_minor: 500_000, max_amount_minor: 50_000_000,
    early_withdrawal_allowed: true, early_withdrawal_rule: 'reduced_rate', early_withdrawal_rate_bp: 500, early_withdrawal_penalty_bp: 100,
  },
  {
    id: uuid(2), code: 'FD12', name: '12-month fixed deposit', product_type: 'fixed_term', allowed_terms_months: [12], return_rate_bp: 1300,
    return_method: 'flat', payout_frequency: 'monthly', min_amount_minor: 1_000_000, max_amount_minor: 100_000_000,
    early_withdrawal_allowed: true, early_withdrawal_rule: 'forfeit_return', early_withdrawal_penalty_bp: 200,
  },
];

/** [member_no, product code, amount, months since it started (or days before today it matured), maturity choice, returns paid] */
const SEED = [
  // 10,000,000 at 13 percent a year: 108,333 a month. Four months earned, three paid, one due now.
  { no: 'IV000001', member: 'M000104', product: 'FD12', amount: 10_000_000, startMonthsAgo: 4, startDaysExtra: 3, instruction: 'payout', paidMonths: 3 },
  // 3,000,000 for 6 months at 10 percent: 150,000 at maturity, two days ago. The member asked to roll it all over.
  { no: 'IV000002', member: 'M000106', product: 'FD6', amount: 3_000_000, maturedDaysAgo: 2, instruction: 'rollover_all', paidMonths: 0 },
  // 2,000,000 for 6 months, maturing in four days.
  { no: 'IV000003', member: 'M000101', product: 'FD6', amount: 2_000_000, maturesInDays: 4, instruction: 'payout', paidMonths: 0 },
  // 1,500,000 for 6 months, two months in: the member may need it back early.
  { no: 'IV000004', member: 'M000112', product: 'FD6', amount: 1_500_000, startMonthsAgo: 2, startDaysExtra: 5, paidMonths: 0 },
];

const monthly = (inv) => Math.round((inv.principal * inv.product.return_rate_bp) / 10_000 / 12);
const agreed = (inv) => Math.round((inv.principal * inv.product.return_rate_bp * inv.term) / 10_000 / 12);

/** The months of the term with their end dates, the return of each and whether it is paid out then. */
function periods(inv) {
  return Array.from({ length: inv.term }, (_, i) => ({
    period_no: i + 1,
    period_start: addMonths(inv.start, i),
    period_end: addMonths(inv.start, i + 1),
    opening_balance_minor: inv.principal,
    return_minor: i === inv.term - 1 ? agreed(inv) - monthly(inv) * (inv.term - 1) : monthly(inv),
    payout: inv.product.payout_frequency === 'monthly' || i === inv.term - 1,
  }));
}

/** The return earned up to `today`: the months whose end has passed. */
function earned(inv, today) {
  if (!inv.start) return 0;
  return periods(inv).filter((p) => p.period_end <= today).reduce((s, p) => s + p.return_minor, 0);
}

function investmentJson(book, inv) {
  const today = book.today;
  const p = inv.product;
  const member = book.member(inv.member_id);
  const accrued = inv.closedReturn ?? earned(inv, today);
  const due = p.payout_frequency === 'monthly' || (inv.maturity && inv.maturity <= today) ? accrued : 0;
  let status = inv.status;
  if (status === 'active' && inv.maturity <= today) status = 'matured';
  return {
    id: inv.id, account_no: inv.no, certificate_no: inv.certificate, status, member_id: member.id, member_name: member.full_name,
    member_no: member.member_no, branch_id: member.branch_id, product_id: p.id, product_code: p.code, product_name: p.name,
    product_type: p.product_type, currency: 'UGX', channel: 'staff', principal_minor: inv.principal,
    principal_held_minor: ['active', 'matured'].includes(status) ? inv.principal : 0, return_rate_bp: p.return_rate_bp,
    return_method: p.return_method, payout_frequency: p.payout_frequency, term_months: inv.term, start_date: inv.start,
    maturity_date: inv.maturity, agreed_return_minor: inv.start ? agreed(inv) : undefined, return_accrued_minor: accrued,
    return_due_minor: due, return_paid_minor: inv.paid, return_available_minor: ['active', 'matured'].includes(status) ? Math.max(0, due - inv.paid) : 0,
    maturity_instruction: inv.instruction, early_withdrawal_allowed: p.early_withdrawal_allowed, early_withdrawal_rule: p.early_withdrawal_rule,
    early_withdrawal_rate_bp: p.early_withdrawal_rate_bp, early_withdrawal_penalty_bp: p.early_withdrawal_penalty_bp,
    rolled_over_from_id: inv.from, rolled_over_to_id: inv.to, closed_on: inv.closed_on, created_at: `${inv.created}T09:00:00Z`, version: inv.version,
  };
}

/** Every money event with the principal and the return payable after it, oldest first. */
function statementLines(book, inv) {
  let principal = 0;
  let payable = 0;
  return inv.txns.map((t) => {
    if (t.txn_type === 'funding' || t.txn_type === 'rollover_in') principal += t.principal_minor ?? t.amount_minor;
    if (t.txn_type === 'return_accrual') payable += t.amount_minor;
    if (t.txn_type === 'rollover_in') payable += t.return_minor ?? 0;
    if (t.txn_type === 'return_payout') payable -= t.amount_minor;
    if (['maturity_payout', 'early_withdrawal', 'rollover_out'].includes(t.txn_type)) {
      principal = 0;
      payable = 0;
    }
    return { transaction: { currency: 'UGX', investment_id: inv.id, ...t }, principal_balance_minor: principal, return_payable_minor: payable };
  });
}

/** Writes each month's earned return up to today as a "Return earned" line, once. */
function accrue(book, inv) {
  if (!inv.start || inv.status !== 'active') return;
  for (const p of periods(inv)) {
    if (p.period_end > book.today || inv.txns.some((t) => t.txn_type === 'return_accrual' && t.period_no === p.period_no)) continue;
    inv.txns.push({ id: book.nextTxnId(), txn_type: 'return_accrual', amount_minor: p.return_minor, return_minor: p.return_minor, period_no: p.period_no, value_date: p.period_end, created_at: `${p.period_end}T23:00:00Z` });
  }
  inv.txns.sort((a, b) => a.value_date.localeCompare(b.value_date));
}

function productJson(p) {
  return { currency: 'UGX', status: 'active', version: 1, created_at: '2025-03-03T09:00:00Z', ...p };
}

/** Adds the investments area's answers and seed to the lending server of one script. */
export function answer(server) {
  const book = server.book;
  const today = book.today;
  const products = INVESTMENT_PRODUCTS.map((p) => ({ ...p }));
  book.investmentProducts = products;
  let n = 0;
  let cert = 0;
  const make = (row) => {
    const product = products.find((p) => p.code === row.product);
    const term = product.allowed_terms_months[0];
    let start;
    if (row.maturedDaysAgo !== undefined) start = addMonths(addDays(today, -row.maturedDaysAgo), -term);
    else if (row.maturesInDays !== undefined) start = addMonths(addDays(today, row.maturesInDays), -term);
    else start = addDays(addMonths(today, -row.startMonthsAgo), -row.startDaysExtra);
    const member = book.memberByNo(row.member);
    const inv = {
      id: uuid(100 + ++n), no: row.no, certificate: `IC${String(++cert).padStart(6, '0')}`, member_id: member.id, product, term,
      principal: row.amount, start, maturity: addMonths(start, term), instruction: row.instruction, status: 'active', paid: 0, txns: [],
      created: addDays(start, -1), version: 1,
    };
    inv.txns.push({ id: book.nextTxnId(), txn_type: 'funding', amount_minor: row.amount, principal_minor: row.amount, value_date: start, payment_method_key: n % 2 ? 'bank' : 'cash', receipt_no: book.nextReceipt(), created_at: `${start}T10:00:00Z` });
    accrue(book, inv);
    for (const t of inv.txns.filter((x) => x.txn_type === 'return_accrual').slice(0, row.paidMonths)) {
      inv.paid += t.amount_minor;
      inv.txns.push({ id: book.nextTxnId(), txn_type: 'return_payout', amount_minor: t.amount_minor, return_minor: t.amount_minor, value_date: addDays(t.value_date, 1), payment_method_key: 'mtn_momo', receipt_no: book.nextReceipt(), created_at: `${addDays(t.value_date, 1)}T11:00:00Z` });
    }
    inv.txns.sort((a, b) => a.value_date.localeCompare(b.value_date));
    return inv;
  };
  book.investments = SEED.map(make);
  const nextNo = () => `IV${String(book.investments.length + 1).padStart(6, '0')}`;

  const find = (id) => {
    const inv = book.investments.find((x) => x.id === id);
    if (!inv) throw new Refusal(404, 'not_found', 'No such investment.');
    accrue(book, inv);
    return inv;
  };
  const json = (inv) => investmentJson(book, inv);
  const statusOf = (inv) => json(inv).status;
  const branchOk = (q, inv) => {
    const wanted = q.getAll('branch_id');
    return wanted.length === 0 || wanted.includes(book.member(inv.member_id).branch_id);
  };

  // The list: search by account number, member name, number or phone; by status, member and branch.
  server.on('GET', /^\/api\/v1\/lending\/investments$/, ({ q }) => {
    const term = (q.get('q') ?? '').toLowerCase();
    const statuses = q.getAll('status');
    const member = q.get('member_id');
    const items = book.investments
      .filter((inv) => branchOk(q, inv) && (!member || inv.member_id === member))
      .map(json)
      .filter((j) => statuses.length === 0 || statuses.includes(j.status))
      .filter((j) => !term || [j.account_no, j.member_name, j.member_no, book.member(j.member_id).phone_e164].some((f) => (f ?? '').toLowerCase().includes(term)))
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
    return { items };
  });

  // What matures in the next 90 days and what has matured unpaid, and the month's figures.
  server.on('GET', /^\/api\/v1\/lending\/investments\/maturities$/, ({ q }) => {
    const items = book.investments.filter((inv) => branchOk(q, inv)).map(json)
      .filter((j) => ['active', 'matured'].includes(j.status) && daysBetween(today, j.maturity_date) <= 90)
      .map((j) => {
        const unpaid = j.agreed_return_minor - j.return_paid_minor;
        return { investment_id: j.id, account_no: j.account_no, member_name: j.member_name, product_name: j.product_name, status: j.status, maturity_date: j.maturity_date, days_to_maturity: daysBetween(today, j.maturity_date), maturity_instruction: j.maturity_instruction, principal_minor: j.principal_minor, return_minor: unpaid, total_minor: j.principal_minor + unpaid };
      })
      .sort((a, b) => a.maturity_date.localeCompare(b.maturity_date));
    const bucket = (name, f) => {
      const these = items.filter(f);
      const sum = (k) => these.reduce((s, x) => s + x[k], 0);
      return { bucket: name, count: these.length, principal_minor: sum('principal_minor'), return_minor: sum('return_minor'), total_minor: sum('total_minor') };
    };
    const ladder = [
      bucket('overdue', (x) => x.days_to_maturity < 0),
      bucket('0_7', (x) => x.days_to_maturity >= 0 && x.days_to_maturity <= 7),
      bucket('8_30', (x) => x.days_to_maturity > 7 && x.days_to_maturity <= 30),
      bucket('31_90', (x) => x.days_to_maturity > 30),
    ];
    return { as_of: today, currency: 'UGX', items, ladder };
  });
  server.on('GET', /^\/api\/v1\/lending\/investments\/metrics$/, ({ q }) => {
    const open = book.investments.filter((inv) => branchOk(q, inv)).map(json).filter((j) => ['active', 'matured'].includes(j.status));
    const total = open.reduce((s, j) => s + j.principal_minor, 0);
    const share = (v) => (total ? Math.round((v * 10_000) / total) : 0);
    return {
      from: `${today.slice(0, 7)}-01`, to: today, total_principal_minor: total,
      metrics: [
        { key: 'held', label: 'Held now', kind: 'money', currency: 'UGX', value: total, definition: 'The principal of every open investment.' },
        { key: 'open', label: 'Open investments', kind: 'count', value: open.length, definition: 'Active or matured, not yet paid out.' },
        { key: 'rate', label: 'Average rate', kind: 'basis_points', value: total ? Math.round(open.reduce((s, j) => s + j.principal_minor * j.return_rate_bp, 0) / total) : 0, definition: 'Weighted by the amount invested.' },
      ],
      top_investors: open.sort((a, b) => b.principal_minor - a.principal_minor).map((j) => ({ id: j.member_id, label: j.member_name, principal_minor: j.principal_minor, share_bp: share(j.principal_minor) })),
      products: products.map((p) => {
        const v = open.filter((j) => j.product_id === p.id).reduce((s, j) => s + j.principal_minor, 0);
        return { id: p.id, label: p.name, principal_minor: v, share_bp: share(v) };
      }),
    };
  });

  // One investment, its schedule, statement and certificate.
  server.on('GET', /^\/api\/v1\/lending\/investments\/(?!maturities$|metrics$)([^/]+)$/, ({ m }) => json(find(m[1])));
  server.on('GET', /^\/api\/v1\/lending\/investments\/([^/]+)\/schedule$/, ({ m }) => {
    const inv = find(m[1]);
    let cumulative = 0;
    const rows = inv.start ? periods(inv).map((p) => {
      cumulative += p.return_minor;
      return { ...p, cumulative_return_minor: cumulative, status: p.period_end <= today ? 'accrued' : 'scheduled' };
    }) : [];
    return { investment_id: inv.id, currency: 'UGX', periods: rows, total_return_minor: inv.start ? agreed(inv) : 0 };
  });
  server.on('GET', /^\/api\/v1\/lending\/investments\/([^/]+)\/statement$/, ({ m }) => {
    const inv = find(m[1]);
    const lines = statementLines(book, inv);
    return { investment: json(inv), lines, principal_balance_minor: lines.at(-1)?.principal_balance_minor ?? 0, return_payable_minor: lines.at(-1)?.return_payable_minor ?? 0 };
  });
  server.on('GET', /^\/api\/v1\/lending\/investments\/([^/]+)\/certificate$/, ({ m }) => {
    const inv = find(m[1]);
    if (!inv.start) throw new Refusal(409, 'not_funded', 'The certificate is issued once the investment is funded.');
    const j = json(inv);
    const member = book.member(inv.member_id);
    return {
      certificate_no: j.certificate_no, account_no: j.account_no, tenant_name: 'Hillside Savings Group', branch_name: member.branch_id === book.branches.lakeside.id ? 'Lakeside' : 'Hillside',
      member_name: j.member_name, member_no: j.member_no, product_name: j.product_name, currency: 'UGX', principal_minor: j.principal_minor,
      return_rate_bp: j.return_rate_bp, return_method: j.return_method, payout_frequency: j.payout_frequency, term_months: j.term_months,
      start_date: j.start_date, maturity_date: j.maturity_date, agreed_return_minor: j.agreed_return_minor, maturity_value_minor: j.principal_minor + j.agreed_return_minor,
      maturity_instruction: j.maturity_instruction, early_withdrawal_allowed: j.early_withdrawal_allowed, early_withdrawal_rule: j.early_withdrawal_rule,
      early_withdrawal_rate_bp: j.early_withdrawal_rate_bp, early_withdrawal_penalty_bp: j.early_withdrawal_penalty_bp, issued_on: inv.start,
    };
  });

  // Opening an investment: it waits for its money (pending funding).
  server.on('POST', /^\/api\/v1\/lending\/investments$/, ({ body }) => {
    const product = products.find((p) => p.id === body.product_id);
    if (!product || product.status === 'archived') throw new Refusal(422, 'product_archived', 'The product is archived. Choose another product.');
    if (!product.allowed_terms_months.includes(body.term_months)) throw new Refusal(422, 'term_not_offered', 'The product does not offer this term.');
    if (body.amount_minor < product.min_amount_minor || (product.max_amount_minor && body.amount_minor > product.max_amount_minor)) throw new Refusal(422, 'amount_out_of_range', 'The amount is outside the product\'s minimum and maximum.');
    const inv = {
      id: uuid(200 + book.investments.length), no: nextNo(), member_id: body.member_id, product, term: body.term_months, principal: body.amount_minor,
      instruction: body.maturity_instruction, status: 'pending_funding', paid: 0, txns: [], created: today, version: 1,
    };
    book.investments.push(inv);
    return { status: 201, json: json(inv) };
  });
  server.on('PUT', /^\/api\/v1\/lending\/investments\/([^/]+)\/maturity-instruction$/, ({ m, body }) => {
    const inv = find(m[1]);
    inv.instruction = body.instruction;
    inv.version++;
    return json(inv);
  });

  // The money: funding, a return payout, the payout at maturity, a rollover and an early withdrawal.
  server.on('POST', /^\/api\/v1\/lending\/investments\/([^/]+)\/funding$/, ({ m, body }) => {
    const inv = find(m[1]);
    if (inv.status !== 'pending_funding') throw new Refusal(409, 'invalid_status_transition', 'Already funded.');
    inv.status = 'active';
    inv.start = body.value_date ?? today;
    inv.maturity = addMonths(inv.start, inv.term);
    inv.certificate = `IC${String(++cert).padStart(6, '0')}`;
    inv.txns.push({ id: book.nextTxnId(), txn_type: 'funding', amount_minor: inv.principal, principal_minor: inv.principal, value_date: inv.start, payment_method_key: body.payment_method_key, external_reference: body.external_reference, receipt_no: book.nextReceipt(), created_at: `${today}T10:00:00Z` });
    inv.version++;
    return { status: 201, json: { executed: true, investment_id: inv.id, investment_status: 'active' } };
  });
  const pay = (inv, type, amount, body, extra = {}) => {
    const t = { id: book.nextTxnId(), txn_type: type, amount_minor: amount, value_date: today, payment_method_key: body.payment_method_key, external_reference: body.external_reference, receipt_no: book.nextReceipt(), created_at: `${today}T12:00:00Z`, ...extra };
    inv.txns.push(t);
    inv.version++;
    return t;
  };
  server.on('POST', /^\/api\/v1\/lending\/investments\/([^/]+)\/return-payouts$/, ({ m, body }) => {
    const inv = find(m[1]);
    const amount = json(inv).return_available_minor;
    if (amount <= 0) throw new Refusal(409, 'no_return_due', 'No return is due for payout yet.');
    inv.paid += amount;
    const transaction = pay(inv, 'return_payout', amount, body, { return_minor: amount });
    return { status: 201, json: { investment: json(inv), transaction } };
  });
  server.on('POST', /^\/api\/v1\/lending\/investments\/([^/]+)\/payout$/, ({ m, body }) => {
    const inv = find(m[1]);
    if (statusOf(inv) !== 'matured') throw new Refusal(409, 'invalid_status_transition', 'The investment has not matured.');
    const unpaid = agreed(inv) - inv.paid;
    inv.closedReturn = agreed(inv);
    inv.paid += unpaid;
    const transaction = pay(inv, 'maturity_payout', inv.principal + unpaid, body, { principal_minor: inv.principal, return_minor: unpaid });
    inv.status = 'paid_out';
    inv.closed_on = today;
    return { status: 201, json: { investment: json(inv), transaction } };
  });
  server.on('POST', /^\/api\/v1\/lending\/investments\/([^/]+)\/rollover$/, ({ m, body }) => {
    const inv = find(m[1]);
    if (statusOf(inv) !== 'matured') throw new Refusal(409, 'invalid_status_transition', 'The investment has not matured.');
    const unpaid = agreed(inv) - inv.paid;
    const all = body.mode === 'rollover_all';
    const amount = inv.principal + (all ? unpaid : 0);
    const next = {
      id: uuid(300 + book.investments.length), no: nextNo(), certificate: `IC${String(++cert).padStart(6, '0')}`, member_id: inv.member_id,
      product: inv.product, term: inv.term, principal: amount, start: inv.maturity, maturity: addMonths(inv.maturity, inv.term),
      instruction: inv.instruction, status: 'active', paid: 0, from: inv.id, created: today, version: 1,
      txns: [{ id: book.nextTxnId(), txn_type: 'rollover_in', amount_minor: amount, principal_minor: amount, value_date: inv.maturity, receipt_no: book.nextReceipt(), created_at: `${today}T12:00:00Z` }],
    };
    inv.closedReturn = agreed(inv);
    pay(inv, 'rollover_out', inv.principal + unpaid, {}, { principal_minor: inv.principal, return_minor: unpaid, value_date: inv.maturity });
    inv.status = 'rolled_over';
    inv.to = next.id;
    inv.closed_on = today;
    book.investments.push(next);
    return { status: 201, json: { previous: json(inv), next: json(next) } };
  });
  const quoteOf = (inv) => {
    const p = inv.product;
    const held = daysBetween(inv.start, today);
    const earnedNow = p.early_withdrawal_rule === 'reduced_rate' ? Math.round((inv.principal * p.early_withdrawal_rate_bp * held) / 10_000 / 365) : 0;
    const penalty = Math.round((inv.principal * (p.early_withdrawal_penalty_bp ?? 0)) / 10_000);
    return {
      investment_id: inv.id, value_date: today, currency: 'UGX', rule: p.early_withdrawal_rule, principal_minor: inv.principal,
      return_accrued_minor: earned(inv, today), earned_return_minor: earnedNow, return_paid_minor: inv.paid, penalty_minor: penalty,
      cash_minor: inv.principal + earnedNow - inv.paid - penalty,
    };
  };
  server.on('GET', /^\/api\/v1\/lending\/investments\/([^/]+)\/early-withdrawal-quote$/, ({ m }) => quoteOf(find(m[1])));
  server.on('POST', /^\/api\/v1\/lending\/investments\/([^/]+)\/early-withdrawal$/, ({ m, body }) => {
    const inv = find(m[1]);
    if (statusOf(inv) !== 'active') throw new Refusal(409, 'investment_matured', 'The investment has matured: pay it out or roll it over instead.');
    const qt = quoteOf(inv);
    pay(inv, 'early_withdrawal', qt.cash_minor, body, { principal_minor: inv.principal, return_minor: qt.earned_return_minor - inv.paid, penalty_minor: qt.penalty_minor, reason: body.reason });
    inv.closedReturn = qt.earned_return_minor;
    inv.status = 'withdrawn_early';
    inv.closed_on = today;
    return { status: 201, json: { executed: true, investment_id: inv.id, investment_status: 'withdrawn_early' } };
  });

  // The products: the list, a new one, a change, archiving, and the return a deposit would earn.
  server.on('GET', /^\/api\/v1\/lending\/investment-products$/, () => ({ items: products.map(productJson) }));
  server.on('POST', /^\/api\/v1\/lending\/investment-products$/, ({ body }) => {
    if (products.some((p) => p.code === body.code)) throw new Refusal(409, 'duplicate_code', 'Another product already uses this code.');
    const p = { id: uuid(10 + products.length), code: body.code, name: body.name, ...body.terms };
    products.push(p);
    return { status: 201, json: productJson(p) };
  });
  server.on('PUT', /^\/api\/v1\/lending\/investment-products\/([^/]+)$/, ({ m, body }) => {
    const p = products.find((x) => x.id === m[1]);
    Object.assign(p, { name: body.name, ...body.terms, version: (p.version ?? 1) + 1 });
    return productJson(p);
  });
  server.on('POST', /^\/api\/v1\/lending\/investment-products\/([^/]+)\/archive$/, ({ m }) => {
    const p = products.find((x) => x.id === m[1]);
    p.status = 'archived';
    return productJson(p);
  });
  server.on('POST', /^\/api\/v1\/lending\/investment-products\/return-preview$/, ({ body }) => {
    const product = products.find((p) => p.id === body.product_id);
    const inv = { product, principal: body.amount_minor, term: body.term_months, start: body.start_date ?? today };
    const total = agreed(inv);
    return {
      amount_minor: body.amount_minor, currency: 'UGX', start_date: inv.start, maturity_date: addMonths(inv.start, inv.term), term_months: inv.term,
      return_rate_bp: product.return_rate_bp, return_method: product.return_method, payout_frequency: product.payout_frequency,
      agreed_return_minor: total, maturity_value_minor: body.amount_minor + total, periods: periods(inv).map((p) => ({ ...p, status: 'scheduled' })),
    };
  });
}

/** The row of an investment on the Investments or Maturities list, by its account number. */
export const investmentRow = (page, accountNo) => page.locator('main a.ln-item').filter({ hasText: accountNo }).first();

/** A link of the Investments screens' own menu: All, Maturities, New investment, Products setup. */
export const investmentsNav = (page, label) => page.getByRole('navigation', { name: 'Investments' }).getByRole('link', { name: label, exact: true });

/** A button of the investment's actions (Record funding, Pay return due, Roll over, Early withdrawal). */
export const investmentAction = (page, label) => page.getByRole('group', { name: 'Actions' }).getByRole('button', { name: label, exact: true });
