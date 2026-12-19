// The member savings screens of the lending-group seed, answered in the browser by its in-memory lending server (lending-book.mjs;
// walkthrough suite slice 3, issue #1197, ADR-185): two savings products, Ordinary savings and School fees savings, and an account
// for most members with a believable history (a deposit every two weeks, a withdrawal now and then with its fee, interest added on
// the first of each month), every balance the running sum of its movements. Deposits, withdrawals, opening, closing, freezing and
// the statement are worked out here the way the server does them. Every person and figure here is invented.

import { Refusal, addDays, kampalaToday } from './lending-book.mjs';

const uuid = (n) => `00000000-0000-4000-80f1-${String(n).padStart(12, '0')}`;

/** The savings products: an ordinary account with a small fee and a school fees account kept for the term. */
export const SAVINGS_PRODUCTS = [
  {
    id: uuid(901), code: 'ORD', name: 'Ordinary savings', currency: 'UGX', status: 'active', version: 1,
    interest_calc: 'minimum_monthly_balance', interest_posting: 'monthly', interest_rate_bp: 300, min_balance_for_interest_minor: 50_000,
    min_opening_balance_minor: 20_000, min_balance_minor: 10_000, withdrawal_fee_minor: 1_000, max_withdrawal_minor: 2_000_000,
    max_withdrawals_per_month: 4, dormancy_days: 180,
  },
  {
    id: uuid(902), code: 'SCHF', name: 'School fees savings', currency: 'UGX', status: 'active', version: 1,
    interest_calc: 'minimum_monthly_balance', interest_posting: 'quarterly', interest_rate_bp: 500, min_balance_for_interest_minor: 100_000,
    min_opening_balance_minor: 50_000, min_balance_minor: 0, withdrawal_fee_minor: 0, max_withdrawals_per_month: 1, dormancy_days: 365,
  },
];

/**
 * The seed's accounts: [member_no, product code, opened days ago, deposit every two weeks, withdrawal every 60 days]. Mugisha Brian
 * and Wasswa Isaac have no account yet (the open a savings account video opens Wasswa Isaac's).
 */
const ACCOUNT_ROWS = [
  ['M000101', 'ORD', 250, 50_000, 120_000],
  ['M000102', 'ORD', 240, 20_000, 60_000],
  ['M000103', 'ORD', 200, 30_000, 0],
  ['M000104', 'ORD', 260, 100_000, 300_000],
  ['M000105', 'ORD', 150, 25_000, 0],
  ['M000106', 'SCHF', 230, 60_000, 0],
  ['M000107', 'ORD', 220, 30_000, 80_000],
  ['M000110', 'ORD', 250, 80_000, 150_000],
  ['M000111', 'ORD', 245, 70_000, 100_000],
];

const METHODS = ['cash', 'mtn_momo', 'cash', 'airtel_money'];

function balanceOf(acc) {
  return acc.txns.filter((t) => !t.reversed_by_txn_id).reduce((s, t) => s + (t.credit ? t.amount_minor : -t.amount_minor), 0);
}

/** An account as the server's SavingsAccount. */
export function accountJson(book, acc) {
  const p = acc.product;
  const m = book.member(acc.member_id);
  const balance = balanceOf(acc);
  const memberTxns = acc.txns.filter((t) => ['deposit', 'withdrawal'].includes(t.txn_type));
  const posted = acc.txns.filter((t) => t.txn_type === 'interest').at(-1);
  const available = acc.status === 'active' ? Math.max(0, balance - (p.min_balance_minor ?? 0) - (p.withdrawal_fee_minor ?? 0)) : 0;
  return {
    id: acc.id, account_no: acc.account_no, member_id: m.id, member_name: m.full_name, member_no: m.member_no, branch_id: m.branch_id,
    product_id: p.id, product_code: p.code, product_name: p.name, currency: 'UGX', status: acc.status, status_reason: acc.status_reason,
    balance_minor: balance, available_minor: available, hold_minor: 0, min_balance_minor: p.min_balance_minor ?? 0,
    withdrawal_fee_minor: p.withdrawal_fee_minor ?? 0, interest_calc: p.interest_calc, interest_posting: p.interest_posting,
    interest_rate_bp: p.interest_rate_bp, accrued_interest_minor: Math.round(((balance * p.interest_rate_bp) / 10_000 / 365) * (Number(book.today.slice(8, 10)) - 1) / 100) * 100,
    last_interest_posted_to: posted ? addDays(posted.value_date, -1) : undefined, opened_on: acc.opened_on,
    last_member_txn_on: memberTxns.at(-1)?.value_date, balances_through: book.today, closed_on: acc.closed_on, version: acc.version,
  };
}

function push(book, acc, t) {
  const txn = { id: book.nextTxnId(), seq: acc.txns.length + 1, currency: 'UGX', source: 'staff', recorded_at: `${t.value_date}T10:00:00Z`, ...t };
  acc.txns.push(txn);
  txn.balance_after_minor = balanceOf(acc);
  return txn;
}

const DESCRIPTION = { deposit: 'Deposit', withdrawal: 'Withdrawal', fee: 'Withdrawal fee', interest: 'Interest', reversal: 'Reversal' };

/** Adds the savings products, the accounts and their history to the book, and the answers of the savings screens to the server. */
export function answer(server) {
  const book = server.book;
  const today = book.today ?? kampalaToday();
  book.savingsProducts = SAVINGS_PRODUCTS.map((p) => ({ ...p }));
  let n = 0;
  book.savings = ACCOUNT_ROWS.map(([memberNo, code, ago, each, out], i) => {
    const product = book.savingsProducts.find((p) => p.code === code);
    const acc = {
      id: uuid(i + 1), account_no: `SV${String(++n).padStart(6, '0')}`, member_id: book.memberByNo(memberNo).id, product,
      status: 'active', opened_on: addDays(today, -ago), version: 1, txns: [],
    };
    // Every two weeks a deposit, now and then a withdrawal with its fee, and the month's interest on the first of the month.
    for (let d = -ago; d <= -3; d++) {
      const date = addDays(today, d);
      const k = d + ago;
      if (date.endsWith('-01') && k > 20) {
        const interest = Math.round((balanceOf(acc) * product.interest_rate_bp) / 10_000 / 12 / 100) * 100;
        if (interest > 0 && balanceOf(acc) >= (product.min_balance_for_interest_minor ?? 0)) push(book, acc, { txn_type: 'interest', credit: true, amount_minor: interest, value_date: date, reason: `Interest for ${addDays(date, -1).slice(0, 7)}` });
      }
      if (k % 14 === 0) {
        const amount = k === 0 ? Math.max(each, product.min_opening_balance_minor) : each + (k % 28 === 0 ? 10_000 : 0);
        const method = METHODS[(k / 14 + i) % METHODS.length];
        push(book, acc, { txn_type: 'deposit', credit: true, amount_minor: amount, value_date: date, payment_method_key: method, receipt_no: book.nextReceipt(), external_reference: method === 'cash' ? undefined : `MP${String(310_000 + k * 41 + i)}` });
      }
      if (out > 0 && k % 60 === 45 && balanceOf(acc) > out + 50_000) {
        push(book, acc, { txn_type: 'withdrawal', credit: false, amount_minor: out, value_date: date, payment_method_key: 'cash', receipt_no: book.nextReceipt() });
        if (product.withdrawal_fee_minor) push(book, acc, { txn_type: 'fee', credit: false, amount_minor: product.withdrawal_fee_minor, value_date: date });
      }
    }
    return acc;
  });

  const on = server.on;
  const accountOf = (id) => {
    const acc = book.savings.find((a) => a.id === id);
    if (!acc) throw new Refusal(404, 'not_found', 'No such savings account.');
    return acc;
  };
  const productJson = (p) => ({ ...p, accounts: book.savings.filter((a) => a.product.id === p.id).length });
  const inBranches = (q, branchId) => q.getAll('branch_id').length === 0 || q.getAll('branch_id').includes(branchId);

  // Products: the list, a new one and a change.
  on('GET', /^\/api\/v1\/lending\/savings-products$/, () => ({ items: book.savingsProducts.map(productJson) }));
  on('POST', /^\/api\/v1\/lending\/savings-products$/, ({ body }) => {
    if (book.savingsProducts.some((p) => p.code === body.code)) throw new Refusal(409, 'duplicate_code', 'A savings product with this code already exists.');
    const p = { id: uuid(910 + book.savingsProducts.length), code: body.code, currency: 'UGX', status: 'active', version: 1, ...body.terms };
    book.savingsProducts.push(p);
    return { status: 201, json: productJson(p) };
  });
  on('PUT', /^\/api\/v1\/lending\/savings-products\/([^/]+)$/, ({ m, body }) => {
    const p = book.savingsProducts.find((x) => x.id === m[1]);
    if (!p) throw new Refusal(404, 'not_found', 'No such product.');
    Object.assign(p, body.terms, { status: body.status, version: p.version + 1 });
    return productJson(p);
  });

  // Accounts: the list (search, status, member, branch), one account, opening one.
  on('GET', /^\/api\/v1\/lending\/savings-accounts$/, ({ q }) => {
    const term = (q.get('q') ?? '').toLowerCase();
    const statuses = q.getAll('status');
    const member = q.get('member_id');
    const items = book.savings
      .map((a) => accountJson(book, a))
      .filter((a) => inBranches(q, a.branch_id) && (statuses.length === 0 || statuses.includes(a.status)) && (!member || a.member_id === member))
      .filter((a) => !term || [a.account_no, a.member_name, a.member_no, book.member(a.member_id).phone_e164].some((f) => (f ?? '').toLowerCase().includes(term)));
    return { items };
  });
  on('GET', /^\/api\/v1\/lending\/savings-accounts\/([^/]+)$/, ({ m }) => accountJson(book, accountOf(m[1])));
  on('POST', /^\/api\/v1\/lending\/savings-accounts$/, ({ body }) => {
    const product = book.savingsProducts.find((p) => p.id === body.product_id && p.status === 'active');
    if (!product) throw new Refusal(422, 'product_not_active', 'This product is archived.');
    const acc = { id: uuid(book.savings.length + 1), account_no: `SV${String(book.savings.length + 1).padStart(6, '0')}`, member_id: body.member_id, product, status: 'active', opened_on: today, version: 1, txns: [] };
    book.savings.push(acc);
    return { status: 201, json: accountJson(book, acc) };
  });

  // Movements, newest first, and the statement of a range.
  on('GET', /^\/api\/v1\/lending\/savings-accounts\/([^/]+)\/transactions$/, ({ m }) => ({ items: [...accountOf(m[1]).txns].reverse() }));
  on('GET', /^\/api\/v1\/lending\/savings-accounts\/([^/]+)\/statement$/, ({ m, q }) => {
    const acc = accountOf(m[1]);
    const a = accountJson(book, acc);
    const from = q.get('from') ?? acc.opened_on;
    const to = q.get('to') ?? today;
    const before = acc.txns.filter((t) => t.value_date < from && !t.reversed_by_txn_id);
    const opening = before.reduce((s, t) => s + (t.credit ? t.amount_minor : -t.amount_minor), 0);
    let running = opening;
    const lines = acc.txns.filter((t) => t.value_date >= from && t.value_date <= to && !t.reversed_by_txn_id).map((t) => {
      running += t.credit ? t.amount_minor : -t.amount_minor;
      return { seq: t.seq, value_date: t.value_date, txn_type: t.txn_type, description: DESCRIPTION[t.txn_type] ?? t.txn_type, receipt_no: t.receipt_no, credit_minor: t.credit ? t.amount_minor : 0, debit_minor: t.credit ? 0 : t.amount_minor, balance_minor: running };
    });
    return {
      account_id: acc.id, account_no: acc.account_no, member_name: a.member_name, member_no: a.member_no, product_name: a.product_name, currency: 'UGX', from, to,
      opening_balance_minor: opening, closing_balance_minor: running,
      total_credits_minor: lines.reduce((s, l) => s + l.credit_minor, 0), total_debits_minor: lines.reduce((s, l) => s + l.debit_minor, 0), lines,
    };
  });

  // A deposit (the first must reach the product's opening minimum), a withdrawal with its fee, and closing the account.
  on('POST', /^\/api\/v1\/lending\/savings-accounts\/([^/]+)\/deposits$/, ({ m, body }) => {
    const acc = accountOf(m[1]);
    if (acc.status === 'closed') throw new Refusal(422, 'account_closed', 'The account is closed.');
    if (acc.txns.length === 0 && body.amount_minor < (acc.product.min_opening_balance_minor ?? 0)) throw new Refusal(422, 'below_minimum_opening', 'Below the minimum opening balance.');
    const transaction = push(book, acc, { txn_type: 'deposit', credit: true, amount_minor: body.amount_minor, value_date: today, payment_method_key: body.payment_method_key, external_reference: body.external_reference, receipt_no: book.nextReceipt() });
    return { status: 201, json: { account: accountJson(book, acc), transaction } };
  });
  on('POST', /^\/api\/v1\/lending\/savings-accounts\/([^/]+)\/withdrawals$/, ({ m, body }) => {
    const acc = accountOf(m[1]);
    if (acc.status === 'frozen') throw new Refusal(422, 'account_frozen', 'The account is frozen.');
    if (body.amount_minor > accountJson(book, acc).available_minor) throw new Refusal(422, 'insufficient_balance', 'Not enough in the account.');
    const transaction = push(book, acc, { txn_type: 'withdrawal', credit: false, amount_minor: body.amount_minor, value_date: today, payment_method_key: body.payment_method_key, external_reference: body.external_reference, receipt_no: book.nextReceipt() });
    if (acc.product.withdrawal_fee_minor) push(book, acc, { txn_type: 'fee', credit: false, amount_minor: acc.product.withdrawal_fee_minor, value_date: today, related_txn_id: transaction.id });
    return { status: 201, json: { executed: true, account_id: acc.id, account: accountJson(book, acc), transaction } };
  });
  on('POST', /^\/api\/v1\/lending\/savings-accounts\/([^/]+)\/close$/, ({ m, body }) => {
    const acc = accountOf(m[1]);
    const transaction = push(book, acc, { txn_type: 'withdrawal', credit: false, amount_minor: balanceOf(acc), value_date: today, payment_method_key: body.payment_method_key, reason: body.reason, receipt_no: book.nextReceipt() });
    Object.assign(acc, { status: 'closed', closed_on: today, status_reason: body.reason, version: acc.version + 1 });
    return { status: 201, json: { executed: true, account_id: acc.id, account: accountJson(book, acc), transaction } };
  });

  // Freezing, unfreezing and reactivating, each with its reason.
  for (const [change, to] of [['freeze', 'frozen'], ['unfreeze', 'active'], ['reactivate', 'active']]) {
    on('POST', new RegExp(`^/api/v1/lending/savings-accounts/([^/]+)/${change}$`), ({ m, body }) => {
      const acc = accountOf(m[1]);
      Object.assign(acc, { status: to, status_reason: body?.reason, version: acc.version + 1 });
      return accountJson(book, acc);
    });
  }
}

/** The row of a savings account on the Savings list, by its number. */
export const savingsRow = (page, accountNo) => page.locator('main a.ln-item').filter({ hasText: accountNo }).first();

/** The account's card at the top of its page. */
export const accountCard = (page) => page.getByRole('region', { name: 'Savings account' });

/** Opens Savings from More, finds a member's account by `search` and opens account `accountNo`. */
export async function openSavingsAccount(d, openFromMore, search, accountNo) {
  await openFromMore(d, 'Savings');
  await d.type(d.page.getByLabel('Account number, member number, name or phone'), search);
  await d.see(savingsRow(d.page, accountNo), `account ${accountNo} is found`);
  await d.tap(savingsRow(d.page, accountNo));
  await d.see(accountCard(d.page).getByText(accountNo), `account ${accountNo} opens`);
}
