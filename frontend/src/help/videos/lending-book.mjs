// The lending-group seed of the lending walkthroughs (walkthrough suite slice 3, issue #1197, ADR-185): Hillside Savings Group, a
// made-up savings and loans group with two branches, Hillside and Lakeside, its members, its loan products and a loan book with a
// loan in every state (a draft, an application sent, one appraised, one approved and waiting to be paid out, loans paid on time,
// loans in arrears, one closed and one written off). The retail mock holds no loans, so the server's lending screens are answered
// in the browser by a small in-memory lending server built here (`lendingServer`): every script gets a fresh copy of the book, the
// money it moves is allocated as the server does (penalties, fees, interest, then principal, oldest instalment first), and the
// balances, arrears and days past due are worked out from the schedule against today's date in Kampala. Each area of the lending
// screens adds its own answers in its own file (lending-members.mjs, lending-applications.mjs, lending-servicing.mjs,
// lending-savings.mjs, lending-investments.mjs). Every person, number and business here is invented.

/** The business date in Kampala, as the server keeps it. */
export const kampalaToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Kampala' });

const iso = (d) => d.toISOString().slice(0, 10);
const day = (s) => new Date(`${s}T00:00:00Z`);
/** The date `n` days after `s` (both yyyy-mm-dd). */
export const addDays = (s, n) => iso(new Date(day(s).getTime() + n * 86_400_000));
/** Whole days from `a` to `b`. */
export const daysBetween = (a, b) => Math.round((day(b).getTime() - day(a).getTime()) / 86_400_000);

export const BRANCHES = {
  hillside: { id: '00000000-0000-4000-8000-0000000000a1', code: 'HS', name: 'Hillside' },
  lakeside: { id: '00000000-0000-4000-8000-0000000000a2', code: 'LS', name: 'Lakeside' },
};

/** The owner (signed in in every video) and the two loan officers. */
export const PEOPLE = {
  owner: { id: '00000000-0000-4000-8000-0000000000f1', name: 'Grace Owner' },
  officerHillside: { id: '00000000-0000-4000-8000-0000000000f2', name: 'Daniel Okello' },
  officerLakeside: { id: '00000000-0000-4000-8000-0000000000f3', name: 'Patience Atim' },
};

const uuid = (prefix, n) => `00000000-0000-4000-8${prefix}-${String(n).padStart(12, '0')}`;

/**
 * The members: market and shop traders, a boda boda rider, a teacher and farmers, as a savings and loans group in a town has them.
 * [member_no, full name, first, last, gender, branch, occupation, monthly income, phone, national id, village, joined days ago]
 */
const MEMBER_ROWS = [
  ['M000101', 'Nakato Sarah', 'Sarah', 'Nakato', 'female', 'hillside', 'Sells vegetables in the market', 900_000, '+256799000021', 'CF0000000101XX', 'Kisaasi', 900],
  ['M000102', 'Okello Moses', 'Moses', 'Okello', 'male', 'hillside', 'Boda boda rider', 750_000, '+256799000022', 'CM0000000102XX', 'Kyebando', 700],
  ['M000103', 'Namubiru Florence', 'Florence', 'Namubiru', 'female', 'hillside', 'Tailor', 650_000, '+256799000023', 'CF0000000103XX', 'Kisaasi', 420],
  ['M000104', 'Ssemakula Peter', 'Peter', 'Ssemakula', 'male', 'hillside', 'Hardware shop', 2_400_000, '+256799000024', 'CM0000000104XX', 'Ntinda', 1200],
  ['M000105', 'Achieng Lillian', 'Lillian', 'Achieng', 'female', 'hillside', 'Hair salon', 800_000, '+256799000025', 'CF0000000105XX', 'Kiwatule', 300],
  ['M000106', 'Tumusiime Ronald', 'Ronald', 'Tumusiime', 'male', 'hillside', 'Primary school teacher', 1_100_000, '+256799000026', 'CM0000000106XX', 'Kyanja', 1500],
  ['M000107', 'Kyomuhendo Annet', 'Annet', 'Kyomuhendo', 'female', 'lakeside', 'Grows maize and beans', 600_000, '+256799000027', 'CF0000000107XX', 'Kigoowa', 800],
  ['M000108', 'Mugisha Brian', 'Brian', 'Mugisha', 'male', 'hillside', 'Mobile phone repairs', 700_000, '+256799000028', 'CM0000000108XX', 'Kisaasi', 120],
  ['M000109', 'Nabirye Rose', 'Rose', 'Nabirye', 'female', 'lakeside', 'Sells second-hand clothes', 500_000, '+256799000029', 'CF0000000109XX', 'Kigoowa', 1100],
  ['M000110', 'Byaruhanga Fred', 'Fred', 'Byaruhanga', 'male', 'lakeside', 'Fish trader', 1_800_000, '+256799000030', 'CM0000000110XX', 'Ggaba', 1400],
  ['M000111', 'Atuhaire Doreen', 'Doreen', 'Atuhaire', 'female', 'lakeside', 'Runs a restaurant', 1_300_000, '+256799000031', 'CF0000000111XX', 'Ggaba', 950],
  ['M000112', 'Wasswa Isaac', 'Isaac', 'Wasswa', 'male', 'hillside', 'Carpenter', 850_000, '+256799000032', 'CM0000000112XX', 'Kyanja', 600],
];

/** The loan products: a monthly business loan, a weekly boda boda loan and a short school fees loan, all at a flat rate. */
export const PRODUCTS = [
  {
    id: uuid('0d1', 1), code: 'BIZ', name: 'Business loan', frequency: 'monthly', term_unit: 'month', rate_unit: 'per_month', rate_bp: 300,
    min_principal: 300_000, max_principal: 5_000_000, min_term: 3, max_term: 12, default_term: 6, guarantor: true, collateral: false,
    fees: [{ name: 'Processing fee', fee_type: 'processing', calc_method: 'percent_of_principal', rate_bp: 200, timing: 'deducted_at_disbursement' }],
    renewal: { allowed: true, max_count: 2, fee_minor: 20_000, interest_first: true },
  },
  {
    id: uuid('0d1', 2), code: 'BODA', name: 'Boda boda loan', frequency: 'weekly', term_unit: 'week', rate_unit: 'per_week', rate_bp: 100,
    min_principal: 500_000, max_principal: 3_000_000, min_term: 10, max_term: 30, default_term: 20, guarantor: true, collateral: true,
    fees: [{ name: 'Processing fee', fee_type: 'processing', calc_method: 'flat', amount_minor: 30_000, timing: 'deducted_at_disbursement' }],
    renewal: { allowed: false },
  },
  {
    id: uuid('0d1', 3), code: 'SCH', name: 'School fees loan', frequency: 'monthly', term_unit: 'month', rate_unit: 'per_month', rate_bp: 250,
    min_principal: 100_000, max_principal: 2_000_000, min_term: 1, max_term: 4, default_term: 4, guarantor: false, collateral: false,
    fees: [],
    renewal: { allowed: false },
  },
];

/**
 * The loan book. Dates are days from today, so a video made on any day shows the same arrears. `paid` is how many instalments were
 * paid in full, each on its due date (or `paidLate` days after it), by the methods in turn.
 */
const LOAN_ROWS = [
  // Paid on time: two of six paid, the third due in 15 days.
  { no: 'LN000201', member: 'M000101', product: 'BIZ', principal: 1_200_000, term: 6, status: 'active', disbursed: -75, paid: 2, purpose: 'business', text: 'More tomatoes and onions to sell' },
  // Weekly boda boda loan, three weeks behind: 360,000 in arrears, 18 days past due.
  { no: 'LN000202', member: 'M000102', product: 'BODA', principal: 2_000_000, term: 20, status: 'active', disbursed: -60, paid: 5, purpose: 'business', text: 'A second motorcycle to rent out' },
  // Farming loan more than 30 days late: three instalments missed, 885,000 in arrears.
  { no: 'LN000203', member: 'M000107', product: 'BIZ', principal: 1_500_000, term: 6, status: 'active', disbursed: -130, paid: 1, purpose: 'agriculture', text: 'Maize seed and fertiliser' },
  // School fees, the first of four paid.
  { no: 'LN000204', member: 'M000106', product: 'SCH', principal: 800_000, term: 4, status: 'active', disbursed: -40, paid: 1, purpose: 'school_fees', text: 'Term 1 fees for two children' },
  // A good record: six of twelve paid, the next due in 10 days. Renewable.
  { no: 'LN000205', member: 'M000110', product: 'BIZ', principal: 2_400_000, term: 12, status: 'active', disbursed: -200, paid: 6, purpose: 'business', text: 'A cold box and more fish' },
  // Approved, waiting to be paid out.
  { no: 'LN000206', member: 'M000104', product: 'BIZ', principal: 3_000_000, term: 10, status: 'approved', created: -9, purpose: 'business', text: 'Cement and iron sheets for the shop' },
  // Appraised, waiting for a decision.
  { no: 'LN000207', member: 'M000105', product: 'BIZ', principal: 900_000, term: 6, status: 'appraised', created: -5, purpose: 'business', text: 'Two dryers and a chair for the salon' },
  // Sent for appraisal.
  { no: 'LN000208', member: 'M000103', product: 'BIZ', principal: 600_000, term: 6, status: 'submitted', created: -2, purpose: 'business', text: 'A second sewing machine' },
  // A draft, not sent yet.
  { no: 'LN000209', member: 'M000108', product: 'SCH', principal: 500_000, term: 3, status: 'draft', created: -1, purpose: 'school_fees', text: 'Fees for a nephew' },
  // Paid in full last year.
  { no: 'LN000150', member: 'M000106', product: 'SCH', principal: 600_000, term: 3, status: 'closed', disbursed: -400, paid: 3, purpose: 'school_fees', text: 'Term 2 fees' },
  // Written off after a year without a payment.
  { no: 'LN000120', member: 'M000109', product: 'BIZ', principal: 700_000, term: 6, status: 'written_off', disbursed: -560, paid: 1, purpose: 'business', text: 'Bales of second-hand clothes' },
];

/**
 * The group's history: loans of earlier seasons, paid in full and closed, two for most members (and one more Business loan of
 * Atuhaire Doreen's restaurant, running and paid on time). They give How my lending is doing a believable income by month, worked
 * out from these same loans. Their numbers come before the loans the videos use.
 */
const HISTORY = (() => {
  const who = ['M000101', 'M000102', 'M000103', 'M000105', 'M000106', 'M000107', 'M000110', 'M000111', 'M000104'];
  const sizes = [800_000, 1_000_000, 1_200_000, 1_500_000, 600_000, 900_000, 2_000_000, 1_400_000, 2_500_000];
  const what = ['Stock for the stall', 'A bigger stock of goods', 'Materials for the season', 'Repairs to the business'];
  const rows = [];
  let n = 100;
  for (const round of [0, 1]) {
    who.forEach((member, i) => {
      n += 1;
      if (n === 120) n += 1;
      rows.push({
        no: `LN000${n}`, member, product: 'BIZ', principal: sizes[(i + round * 4) % sizes.length], term: 6, status: 'closed',
        disbursed: (round === 0 ? -720 : -440) + i * 21, paid: 6, purpose: 'business', text: what[(i + round) % what.length],
      });
    });
  }
  return rows;
})();

/** Doreen's running loan: paid on time, the next instalment due in 12 days. */
const RUNNING = [{ no: 'LN000190', member: 'M000111', product: 'BIZ', principal: 3_000_000, term: 12, status: 'active', disbursed: -168, paid: 5, purpose: 'business', text: 'A second fridge and chairs for the restaurant' }];

/** Guarantors and collateral of the seed's loans, by loan number. */
const GUARANTORS = {
  LN000201: [['M000112', 600_000, 'friend']],
  LN000202: [['M000106', 1_000_000, 'neighbour']],
  LN000203: [['M000111', 750_000, 'friend']],
  LN000205: [['M000111', 1_200_000, 'friend']],
  LN000206: [['M000106', 1_500_000, 'friend']],
  LN000207: [['M000101', 450_000, 'friend']],
  LN000208: [['M000101', 300_000, 'friend']],
};

/** The made-up seed as plain data, for the tests that check it is fabricated. */
export const LENDING_GROUP = {
  fabricated: true,
  business: 'Hillside Savings Group',
  owner: PEOPLE.owner.name,
  officers: [PEOPLE.officerHillside.name, PEOPLE.officerLakeside.name],
  branches: Object.values(BRANCHES).map((b) => b.name),
  members: MEMBER_ROWS.map((r) => ({ member_no: r[0], full_name: r[1], phone: r[8], national_id: r[9] })),
  products: PRODUCTS.map((p) => p.name),
  loans: [...HISTORY, ...LOAN_ROWS, ...RUNNING].map((l) => ({ loan_no: l.no, member_no: l.member, status: l.status, principal: l.principal })),
};

const METHODS = ['cash', 'mtn_momo', 'cash', 'airtel_money'];
const PERIOD_DAYS = { daily: 1, weekly: 7, fortnightly: 14, monthly: 30 };

/** The instalments of a flat-rate loan: equal principal (the last takes the rounding) and the same interest each period. */
export function buildSchedule(principal, term, product, firstDue) {
  const each = Math.floor(principal / term / 1000) * 1000;
  const interest = Math.round((principal * product.rate_bp) / 10_000);
  const step = PERIOD_DAYS[product.frequency];
  return Array.from({ length: term }, (_, i) => ({
    no: i + 1,
    due_date: addDays(firstDue, i * step),
    principal_due: i === term - 1 ? principal - each * (term - 1) : each,
    interest_due: interest,
    fees_due: 0,
    penalties_due: 0,
    principal_paid: 0, interest_paid: 0, fees_paid: 0, penalties_paid: 0, waived: 0, written_off: 0, paid_on: undefined,
  }));
}

const itemDue = (it) => it.principal_due + it.interest_due + it.fees_due + it.penalties_due;
const itemPaid = (it) => it.principal_paid + it.interest_paid + it.fees_paid + it.penalties_paid;
/** What is still owed on an instalment. */
export const itemLeft = (it) => Math.max(0, itemDue(it) - itemPaid(it) - it.waived - it.written_off);

/** An instalment as the schedule screen shows it, with its status today. */
export function scheduleRow(it, today = kampalaToday()) {
  const left = itemLeft(it);
  const status = left === 0 ? (it.written_off > 0 ? 'written_off' : itemPaid(it) === 0 && it.waived > 0 ? 'waived' : 'paid')
    : it.due_date < today ? 'overdue' : it.due_date === today ? 'due' : itemPaid(it) > 0 ? 'partially_paid' : 'pending';
  return {
    no: it.no, due_date: it.due_date, status, paid_on: it.paid_on,
    principal_due_minor: it.principal_due, interest_due_minor: it.interest_due, fees_due_minor: it.fees_due, penalties_due_minor: it.penalties_due,
    principal_paid_minor: it.principal_paid, interest_paid_minor: it.interest_paid, fees_paid_minor: it.fees_paid, penalties_paid_minor: it.penalties_paid,
    interest_outstanding_minor: Math.max(0, it.interest_due - it.interest_paid - (it.interest_waived ?? 0)),
    fees_outstanding_minor: Math.max(0, it.fees_due - it.fees_paid - (it.fees_waived ?? 0)),
    total_due_minor: itemDue(it), total_paid_minor: itemPaid(it), outstanding_minor: left,
    waived_minor: it.waived, written_off_minor: it.written_off, restructured_minor: 0,
  };
}

/** A loan's balances today, worked out from its instalments, as the server's LoanBalances. */
export function balancesOf(loan, today = kampalaToday()) {
  if (!loan.items) return undefined;
  const open = loan.items.filter((it) => itemLeft(it) > 0);
  const sum = (f) => loan.items.reduce((s, it) => s + f(it), 0);
  const principalLeft = sum((it) => Math.max(0, it.principal_due - it.principal_paid - (it.principal_written_off ?? 0)));
  const interestLeft = sum((it) => Math.max(0, it.interest_due - it.interest_paid - (it.interest_waived ?? 0) - (it.interest_written_off ?? 0)));
  const feesLeft = sum((it) => Math.max(0, it.fees_due - it.fees_paid - (it.fees_waived ?? 0)));
  const penaltiesLeft = sum((it) => Math.max(0, it.penalties_due - it.penalties_paid));
  const late = open.filter((it) => it.due_date < today);
  const ended = ['closed', 'written_off'].includes(loan.status);
  const dpd = !ended && late.length ? daysBetween(late[0].due_date, today) : 0;
  const next = open.find((it) => it.due_date >= today) ?? open[0];
  const paidTxns = loan.txns.filter((t) => ['repayment', 'recovery'].includes(t.txn_type) && !t.reversed_by_txn_id);
  const total = ended && loan.status === 'closed' ? 0 : principalLeft + interestLeft + feesLeft + penaltiesLeft;
  return {
    principal_disbursed_minor: loan.principal,
    principal_outstanding_minor: loan.status === 'written_off' ? 0 : principalLeft,
    interest_outstanding_minor: loan.status === 'written_off' ? 0 : interestLeft,
    fees_outstanding_minor: loan.status === 'written_off' ? 0 : feesLeft,
    penalties_outstanding_minor: loan.status === 'written_off' ? 0 : penaltiesLeft,
    penalties_assessed_minor: sum((it) => it.penalties_due),
    total_outstanding_minor: loan.status === 'written_off' ? 0 : total,
    arrears_minor: ended ? 0 : late.reduce((s, it) => s + itemLeft(it), 0),
    days_past_due: dpd,
    par_bucket: dpd === 0 ? 'current' : dpd <= 30 ? '1_30' : dpd <= 60 ? '31_60' : dpd <= 90 ? '61_90' : 'over_90',
    next_due_date: ended ? undefined : next?.due_date,
    maturity_date: loan.items.at(-1)?.due_date,
    disbursed_on: loan.disbursed_on,
    last_repayment_on: paidTxns.at(-1)?.value_date,
    total_paid_minor: paidTxns.reduce((s, t) => s + t.amount_minor, 0),
    credit_balance_minor: loan.credit ?? 0,
    closed_on: loan.closed_on,
    written_off_on: loan.written_off_on,
  };
}

/**
 * Puts `amount` on the loan's instalments, oldest first, penalties then fees then interest then principal, as the server does;
 * what is left over is a credit balance. Returns the allocations by part.
 */
export function allocate(loan, amount, date) {
  let left = amount;
  const parts = { penalties: 0, fees: 0, interest: 0, principal: 0 };
  for (const it of loan.items) {
    for (const part of ['penalties', 'fees', 'interest', 'principal']) {
      const owed = Math.max(0, it[`${part}_due`] - it[`${part}_paid`] - (it[`${part}_waived`] ?? 0));
      const take = Math.min(owed, left);
      it[`${part}_paid`] += take;
      parts[part] += take;
      left -= take;
    }
    if (itemLeft(it) === 0 && !it.paid_on) it.paid_on = date;
    if (left === 0) break;
  }
  if (left > 0) loan.credit = (loan.credit ?? 0) + left;
  if (loan.items.every((it) => itemLeft(it) === 0) && loan.status === 'active') {
    loan.status = 'closed';
    loan.closed_on = date;
  }
  return Object.entries(parts).filter(([, v]) => v > 0).map(([component, amount_minor]) => ({ component, amount_minor }));
}

/** A fresh copy of the whole book for one script: members, products, loans with their instalments and transactions. */
export function createBook(today = kampalaToday()) {
  let receipt = 1040;
  const nextReceipt = () => `RC${String(++receipt).padStart(8, '0')}`;
  let txnNo = 0;
  const members = MEMBER_ROWS.map((r, i) => {
    const branch = BRANCHES[r[5]];
    return {
      id: uuid('0a1', i + 1), member_no: r[0], full_name: r[1], first_name: r[2], last_name: r[3], gender: r[4], branch_id: branch.id,
      occupation: r[6], monthly_income_minor: r[7], phone_e164: r[8], id_type: 'nin', national_id: r[9], village: r[10], location: `Near ${r[10]} market`,
      district: 'Kampala', sub_county: r[5] === 'lakeside' ? 'Makindye' : 'Nakawa', date_of_birth: `19${80 + (i % 15)}-0${1 + (i % 9)}-1${i % 9}`,
      marital_status: i % 3 === 0 ? 'single' : 'married', status: 'active', kyc_status: 'verified', currency: 'UGX', source: 'staff',
      is_blacklisted: false, officer_user_id: r[5] === 'lakeside' ? PEOPLE.officerLakeside.id : PEOPLE.officerHillside.id,
      created_at: `${addDays(today, -r[11])}T09:00:00Z`, updated_at: `${addDays(today, -r[11])}T09:00:00Z`, version: 1,
    };
  });
  const memberByNo = (no) => members.find((m) => m.member_no === no);
  const productByCode = (code) => PRODUCTS.find((p) => p.code === code);
  const loans = [...HISTORY, ...LOAN_ROWS, ...RUNNING].map((row, i) => {
    const product = productByCode(row.product);
    const member = memberByNo(row.member);
    const created = row.disbursed !== undefined ? row.disbursed - 7 : row.created;
    const loan = {
      id: uuid('0b1', i + 1), loan_no: row.no, member_id: member.id, member_no: member.member_no, member_name: member.full_name, branch_id: member.branch_id,
      product, principal: row.principal, term: row.term, status: row.status, purpose_category: row.purpose, purpose_text: row.text,
      officer_user_id: member.officer_user_id, created_at: `${addDays(today, created)}T10:00:00Z`, version: 1, txns: [], history: [], appraisals: [],
      guarantors: (GUARANTORS[row.no] ?? []).map(([no, amount, relationship]) => ({ member_id: memberByNo(no).id, member_no: no, guaranteed_amount_minor: amount, relationship, status: 'accepted' })),
      collateral: [],
    };
    const move = (from, to, at, by = PEOPLE.officerHillside.id, reason) => loan.history.push({ from_status: from, to_status: to, at: `${addDays(today, at)}T11:00:00Z`, changed_by: by, reason });
    if (row.status !== 'draft') move('draft', 'submitted', created, member.officer_user_id);
    if (!['draft', 'submitted'].includes(row.status)) {
      loan.appraisals.push({
        id: uuid('0c1', i + 1), loan_id: loan.id, created_at: `${addDays(today, created + 1)}T12:00:00Z`, appraised_by: member.officer_user_id,
        declared_monthly_income_minor: member.monthly_income_minor, monthly_obligations_minor: Math.round(member.monthly_income_minor * 0.25),
        score: 72, band: 'B', recommendation: 'approve', visit_notes: 'Visited the business. Stock and customers seen; the neighbours know the member well.', flags: [],
      });
      move('submitted', 'appraised', created + 1, member.officer_user_id);
    }
    if (!['draft', 'submitted', 'appraised'].includes(row.status)) {
      Object.assign(loan, { approved_principal: row.principal, approved_term: row.term, approved_at: `${addDays(today, created + 2)}T12:00:00Z`, approved_by: PEOPLE.owner.id });
      move('appraised', 'approved', created + 2, PEOPLE.owner.id);
    }
    if (row.disbursed !== undefined) {
      loan.disbursed_on = addDays(today, row.disbursed);
      loan.items = buildSchedule(row.principal, row.term, product, addDays(loan.disbursed_on, PERIOD_DAYS[product.frequency]));
      move('approved', 'active', row.disbursed, PEOPLE.owner.id);
      loan.txns.push({ id: uuid('0e1', ++txnNo), txn_type: 'disbursement', amount_minor: row.principal, currency: 'UGX', value_date: loan.disbursed_on, payment_method_key: 'cash', receipt_no: nextReceipt(), recorded_by: PEOPLE.owner.id, created_at: `${loan.disbursed_on}T12:00:00Z` });
      for (let k = 0; k < row.paid; k++) {
        const it = loan.items[k];
        const amount = itemLeft(it);
        const at = it.due_date;
        const method = METHODS[(k + i) % METHODS.length];
        const allocations = allocate(loan, amount, at);
        loan.txns.push({ id: uuid('0e1', ++txnNo), txn_type: 'repayment', amount_minor: amount, currency: 'UGX', value_date: at, payment_method_key: method, receipt_no: nextReceipt(), recorded_by: member.officer_user_id, allocations, created_at: `${at}T15:00:00Z`, external_reference: method === 'cash' ? undefined : `MP${String(240_000 + txnNo * 37)}` });
      }
      if (row.status === 'closed') move('active', 'closed', daysBetween(today, loan.items.at(-1).due_date), member.officer_user_id);
      if (row.status === 'written_off') {
        loan.status = 'written_off';
        loan.written_off_on = addDays(today, -200);
        for (const it of loan.items) {
          it.principal_written_off = Math.max(0, it.principal_due - it.principal_paid);
          it.interest_written_off = Math.max(0, it.interest_due - it.interest_paid);
          it.written_off = itemLeft(it);
        }
        loan.txns.push({ id: uuid('0e1', ++txnNo), txn_type: 'write_off', amount_minor: loan.items.reduce((s, it) => s + it.written_off, 0), currency: 'UGX', value_date: loan.written_off_on, reason: 'No payment for a year; the member moved away.', recorded_by: PEOPLE.owner.id, created_at: `${loan.written_off_on}T12:00:00Z` });
        move('active', 'written_off', -200, PEOPLE.owner.id, 'No payment for a year; the member moved away.');
      }
    }
    return loan;
  });
  return {
    today, members, loans, products: PRODUCTS, people: PEOPLE, branches: BRANCHES,
    kin: [], documents: [], collateral: [], savings: [], investments: [],
    nextReceipt,
    nextTxnId: () => uuid('0e1', ++txnNo),
    memberByNo, productByCode,
    member: (id) => members.find((m) => m.id === id),
    loan: (id) => loans.find((l) => l.id === id || l.loan_no === id),
  };
}

/** A loan as the server's Loan. */
export function loanJson(book, loan) {
  const p = loan.product;
  return {
    id: loan.id, loan_no: loan.loan_no, status: loan.status, member_id: loan.member_id, member_no: loan.member_no, branch_id: loan.branch_id,
    product_id: p.id, product_code: p.code, product_version_id: `${p.id}-v1`, currency: 'UGX', channel: 'staff',
    requested_principal_minor: loan.principal, requested_term_count: loan.term, approved_principal_minor: loan.approved_principal,
    approved_term_count: loan.approved_term, term_unit: p.term_unit, instalment_frequency: p.frequency, interest_method: 'flat',
    interest_rate_bp: p.rate_bp, rate_unit: p.rate_unit, repayment_pattern: 'instalments', purpose_category: loan.purpose_category,
    purpose_text: loan.purpose_text, proposed_disbursement_date: loan.proposed_disbursement_date, officer_user_id: loan.officer_user_id,
    guarantors: loan.guarantors, collateral: loan.collateral, balances: balancesOf(loan, book.today),
    provisional_schedule: loan.items ? undefined : buildSchedule(loan.approved_principal ?? loan.principal, loan.approved_term ?? loan.term, p, addDays(book.today, 30))
      .map((it) => ({ no: it.no, due_date: it.due_date, principal_minor: it.principal_due, interest_minor: it.interest_due, fee_minor: 0, total_minor: it.principal_due + it.interest_due })),
    submitted_at: loan.history.find((h) => h.to_status === 'submitted')?.at, submitted_by: loan.history.find((h) => h.to_status === 'submitted')?.changed_by,
    appraised_by: loan.appraisals[0]?.appraised_by, approved_at: loan.approved_at, approved_by: loan.approved_by,
    rejected_reason: loan.rejected_reason, cancelled_reason: loan.cancelled_reason, renewal: loan.renewal,
    created_at: loan.created_at, created_by: loan.officer_user_id, updated_at: loan.created_at, version: loan.version,
  };
}

/** A loan as a row of the loans list. */
export function loanListItem(book, loan) {
  const b = balancesOf(loan, book.today);
  return {
    id: loan.id, loan_no: loan.loan_no, status: loan.status, member_id: loan.member_id, member_name: loan.member_name, member_no: loan.member_no,
    branch_id: loan.branch_id, currency: 'UGX', requested_principal_minor: loan.principal, requested_term_count: loan.term,
    approved_principal_minor: loan.approved_principal, disbursed_on: loan.disbursed_on, purpose_category: loan.purpose_category,
    officer_user_id: loan.officer_user_id, created_at: loan.created_at, total_outstanding_minor: b?.total_outstanding_minor ?? 0,
    days_past_due: b?.days_past_due ?? 0, next_due_date: b?.next_due_date,
  };
}

/** A loan product as the server's LoanProduct, its one version current. */
export function productJson(p) {
  const version = {
    id: `${p.id}-v1`, version_no: 1, currency: 'UGX', instalment_frequency: p.frequency, term_unit: p.term_unit, rate_unit: p.rate_unit,
    interest_method: 'flat', interest_rate_bp: p.rate_bp, repayment_pattern: 'instalments', min_principal_minor: p.min_principal,
    max_principal_minor: p.max_principal, min_term_count: p.min_term, max_term_count: p.max_term, default_term_count: p.default_term,
    requires_guarantor: p.guarantor, requires_collateral: p.collateral, min_collateral_cover_bp: p.collateral ? 10_000 : 0, fees: p.fees,
    allocation_order: ['penalties', 'fees', 'interest', 'principal'], penalty_method: 'none', penalty_grace_days: 0,
    flat_early_settlement_rebate: true, renewal: p.renewal, created_at: '2025-01-06T09:00:00Z',
  };
  return { id: p.id, code: p.code, name: p.name, status: 'active', current_version: version, versions: [version], version: 1, created_at: '2025-01-06T09:00:00Z', updated_at: '2025-01-06T09:00:00Z' };
}

const mask = (s) => (s ? `***${s.slice(-4)}` : undefined);

/** A member as a row of the members list. */
export function memberListItem(m) {
  return { id: m.id, member_no: m.member_no, full_name: m.full_name, branch_id: m.branch_id, status: m.status, kyc_status: m.kyc_status, is_blacklisted: m.is_blacklisted, national_id_masked: mask(m.national_id), phone_e164_masked: mask(m.phone_e164) };
}

/** A failure as the server answers it (the client shows `detail`, or its own words for a known `code`). */
export class Refusal extends Error {
  constructor(status, code, detail) {
    super(detail);
    this.status = status;
    this.code = code;
  }
}

/**
 * Loans to watch over the book: the boda boda loan slipping (paid later each week, now three weeks behind), the farming loan more
 * than 30 days late, Lakeside collecting less of what was due than Hillside, and a cash payment entered days after its date.
 */
export function watchOf(book) {
  const late = (no) => balancesOf(book.loan(no), book.today);
  const okello = book.loan('LN000202');
  const annet = book.loan('LN000203');
  const findings = [
    {
      kind: 'slipping', check: 'payments_later_each_time', severity: 'medium', link_kind: 'loan', link_id: okello.id, count: 1,
      at_risk_minor: late('LN000202').total_outstanding_minor,
      sentence: `Okello Moses paid later each week and has now missed ${late('LN000202').arrears_minor / 120_000} weekly instalments of the Boda boda loan LN000202.`,
    },
    {
      kind: 'slipping', check: 'missed_in_a_row', severity: 'high', link_kind: 'loan', link_id: annet.id, count: 1,
      at_risk_minor: late('LN000203').total_outstanding_minor,
      sentence: `Kyomuhendo Annet has missed three monthly instalments in a row on LN000203, ${late('LN000203').days_past_due} days past due.`,
    },
    {
      kind: 'officer', check: 'collection_rate', severity: 'medium', link_kind: 'insights', count: 1, at_risk_minor: 885_000,
      sentence: 'Lakeside collected 64 percent of what fell due in the last 30 days, against 93 percent at Hillside.',
    },
    {
      kind: 'cash', check: 'entered_late', severity: 'low', link_kind: 'loan', link_id: book.loan('LN000201').id, count: 1, at_risk_minor: 236_000,
      sentence: 'A cash repayment of 236,000 on LN000201 was entered 6 days after the date it carries.',
    },
  ].sort((a, b) => b.at_risk_minor - a.at_risk_minor);
  return { as_of: book.today, currency: 'UGX', findings, more: 0 };
}

const inBranches = (q, branchId) => {
  const wanted = q.getAll('branch_id');
  return wanted.length === 0 || wanted.includes(branchId);
};
const matches = (term, ...fields) => !term || fields.some((f) => (f ?? '').toLowerCase().includes(term.toLowerCase()));

/**
 * The in-memory lending server of one script: `on(method, path, handler)` adds an answer (a later one is asked first, so an area
 * may answer a path the core answers), and `install(context)` answers every lending and payments call in the browser. A handler
 * gets { m (the path's match), q (the query), body, book, req } and returns the JSON (200), or { status, json }, or throws a
 * Refusal. A call no handler answers goes on to the routes before it (the 404 of every mock run).
 */
export function lendingServer(book = createBook()) {
  const handlers = [];
  const on = (method, re, fn) => handlers.push({ method, re, fn });
  const server = {
    book,
    on,
    async install(context) {
      await context.route(/\/api\/v1\/(lending|payments|documents|approvals)(\/|\?|$)/, async (route) => {
        const req = route.request();
        const url = new URL(req.url());
        for (let i = handlers.length - 1; i >= 0; i--) {
          const h = handlers[i];
          if (h.method !== req.method()) continue;
          const m = url.pathname.match(h.re);
          if (!m) continue;
          let body;
          try {
            body = req.postDataJSON();
          } catch {
            body = undefined;
          }
          try {
            const out = await h.fn({ m, q: url.searchParams, body, book, req });
            if (out && typeof out === 'object' && 'status' in out && 'json' in out) return route.fulfill({ status: out.status, json: out.json });
            return route.fulfill({ status: 200, json: out ?? {} });
          } catch (e) {
            if (e instanceof Refusal) return route.fulfill({ status: e.status, json: { code: e.code, detail: e.message, title: e.message, status: e.status } });
            throw e;
          }
        }
        return route.fallback();
      });
    },
  };

  // Members: the list (search by name, number or phone), one member.
  on('GET', /^\/api\/v1\/lending\/members$/, ({ q }) => {
    const term = q.get('q');
    const items = book.members.filter((m) => inBranches(q, m.branch_id) && matches(term, m.full_name, m.member_no, m.phone_e164)).map(memberListItem);
    return { items };
  });
  on('GET', /^\/api\/v1\/lending\/members\/([^/]+)$/, ({ m }) => {
    const member = book.member(m[1]);
    if (!member) throw new Refusal(404, 'not_found', 'No such member.');
    return member;
  });

  // Loan products.
  on('GET', /^\/api\/v1\/lending\/loan-products$/, () => ({ items: book.products.map(productJson) }));
  on('GET', /^\/api\/v1\/lending\/loan-products\/([^/]+)$/, ({ m }) => {
    const p = book.products.find((x) => x.id === m[1]);
    if (!p) throw new Refusal(404, 'not_found', 'No such product.');
    return productJson(p);
  });

  // Loans: the list (search, status, member, branch), Home's summary, one loan, its schedule, transactions and history.
  on('GET', /^\/api\/v1\/lending\/loans$/, ({ q }) => {
    const term = q.get('q');
    const statuses = q.getAll('status');
    const member = q.get('member_id');
    const items = book.loans
      .filter((l) => inBranches(q, l.branch_id) && (statuses.length === 0 || statuses.includes(l.status)) && (!member || l.member_id === member))
      .filter((l) => matches(term, l.loan_no, l.member_name, l.member_no, book.member(l.member_id)?.phone_e164))
      .map((l) => loanListItem(book, l))
      .filter((l) => q.get('late') !== 'true' || (l.status === 'active' && l.days_past_due > 0));
    if (q.get('order') !== 'collect') return { items: items.sort((a, b) => b.created_at.localeCompare(a.created_at)) };
    // The server's own order (issue #1404): running loans first, the most days late first, then applications, then ended loans.
    const group = (l) => (l.status === 'active' ? 0 : ['approved', 'appraised', 'submitted', 'draft'].includes(l.status) ? 1 : 2);
    const lateDays = (l) => (l.status === 'active' ? l.days_past_due : 0);
    items.sort((a, b) => group(a) - group(b) || lateDays(b) - lateDays(a) || (group(a) === 0 ? (a.next_due_date ?? '9').localeCompare(b.next_due_date ?? '9') : 0) || b.created_at.localeCompare(a.created_at));
    const running = book.loans.filter((l) => l.status === 'active' && inBranches(q, l.branch_id)).map((l) => balancesOf(l, book.today));
    const late = running.filter((b) => b.days_past_due > 0);
    const sum = (list, key) => list.reduce((total, b) => total + b[key], 0);
    return { items, totals: term ? undefined : [{ currency: 'UGX', loans: running.length, owed_minor: sum(running, 'total_outstanding_minor'), late_loans: late.length, late_minor: sum(late, 'arrears_minor') }] };
  });
  on('GET', /^\/api\/v1\/lending\/loans\/positions$/, ({ q }) => ({
    items: q.getAll('member_id').flatMap((id) => {
      const running = book.loans.filter((l) => l.status === 'active' && l.member_id === id).map((l) => balancesOf(l, book.today));
      if (running.length === 0) return [];
      return [{ member_id: id, currency: 'UGX', loans: running.length, owed_minor: running.reduce((t, b) => t + b.total_outstanding_minor, 0), days_past_due: Math.max(...running.map((b) => b.days_past_due)) }];
    }),
  }));
  on('GET', /^\/api\/v1\/lending\/loans\/summary$/, ({ q }) => {
    const active = book.loans.filter((l) => l.status === 'active' && inBranches(q, l.branch_id));
    const dueToday = active.filter((l) => l.items.some((it) => it.due_date === book.today && itemLeft(it) > 0));
    const late = active.filter((l) => balancesOf(l, book.today).arrears_minor > 0);
    // No instalment of the book may fall on the day of the recording; Home then says one weekly instalment of the boda boda loan.
    const due = dueToday.reduce((s, l) => s + itemLeft(l.items.find((it) => it.due_date === book.today)), 0);
    return {
      currency: 'UGX', date: book.today,
      due_today_count: Math.max(1, dueToday.length), due_today_minor: due || 120_000,
      in_arrears_count: late.length, in_arrears_minor: late.reduce((s, l) => s + balancesOf(l, book.today).arrears_minor, 0),
    };
  });
  const loanOf = (id) => {
    const loan = book.loan(id);
    if (!loan) throw new Refusal(404, 'not_found', 'No such loan.');
    return loan;
  };
  on('GET', /^\/api\/v1\/lending\/loans\/(?!summary$|positions$)([^/]+)$/, ({ m }) => loanJson(book, loanOf(m[1])));
  on('GET', /^\/api\/v1\/lending\/loans\/([^/]+)\/schedule$/, ({ m }) => {
    const loan = loanOf(m[1]);
    const items = (loan.items ?? []).map((it) => scheduleRow(it, book.today));
    const keys = ['principal_due_minor', 'interest_due_minor', 'fees_due_minor', 'penalties_due_minor', 'total_due_minor', 'total_paid_minor', 'outstanding_minor', 'principal_paid_minor', 'interest_paid_minor', 'fees_paid_minor'];
    const totals = Object.fromEntries(keys.map((k) => [k, items.reduce((s, r) => s + (r[k] ?? 0), 0)]));
    return { loan_id: loan.id, currency: 'UGX', items, totals };
  });
  on('GET', /^\/api\/v1\/lending\/loans\/([^/]+)\/transactions$/, ({ m }) => ({ items: [...loanOf(m[1]).txns].reverse() }));
  on('GET', /^\/api\/v1\/lending\/loans\/([^/]+)\/status-history$/, ({ m }) => ({ items: loanOf(m[1]).history }));
  on('GET', /^\/api\/v1\/lending\/loans\/([^/]+)\/appraisals$/, ({ m }) => ({ items: [...loanOf(m[1]).appraisals].reverse() }));

  // Loans to watch (issue #1154): the week's findings over this book, most money at risk first, each a plain sentence.
  on('GET', /^\/api\/v1\/lending\/watch$/, () => watchOf(book));

  // The approvals inbox: nothing waits, since the owner decides at once in the videos.
  on('GET', /^\/api\/v1\/approvals$/, () => ({ items: [] }));

  return server;
}
