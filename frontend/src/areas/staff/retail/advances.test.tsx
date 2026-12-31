import { QueryClient } from '@tanstack/react-query';
import { beforeEach, describe, expect, it } from 'vitest';
import { RetailError, businessToday, daysBefore, type Advance, type AdvanceReport } from '../../../api/retail';
import { createMockRetail, setMockProfitAccess } from '../../../api/retail-mock';
import { AdvanceDetailView, AdvanceForm, AdvanceList, AllAdvances, OutstandingView, RepaymentForm, advanceLabel, repaymentProblem } from './advances';
import { branch, page } from './cashbook-test-utils';
import { canUse } from './permissions';
import { sessionOf } from './cashbook-test-utils';

const today = businessToday();
const owing: Advance = { id: 'a1', advance_no: 'ADV-000001', branch_id: branch, business_date: today, party_id: 'p1', party_name: 'Test Owner 01', principal_minor: 500000, repaid_minor: 100000, balance_minor: 400000, voided: false };
const settled: Advance = { ...owing, id: 'a2', advance_no: 'ADV-000002', repaid_minor: 500000, balance_minor: 0 };
const parties = [
  { id: 'p1', name: 'Test Owner 01', kind: 'owner', active: true },
  { id: 'p2', name: 'Test Company 01', kind: 'related_entity', active: true },
  { id: 'p3', name: 'Test Vendor 01', kind: 'supplier', active: true },
];

describe('advances gating', () => {
  it('opens for a recorder of advances or of repayments, and for nobody else', () => {
    expect(canUse({ permissions: ['retail.advance.create'] }, 'advances')).toBe(true);
    expect(canUse({ permissions: ['retail.advance.repay'] }, 'advances')).toBe(true);
    expect(canUse({ permissions: ['retail.cashbook.read'] }, 'advances')).toBe(false);
    expect(canUse(sessionOf('cashier'), 'advances')).toBe(false);
    expect(canUse(sessionOf('admin'), 'advances')).toBe(true);
  });

  it('guards New advance and Repay on their own pages as their tabs were (issue #1142)', () => {
    expect(canUse({ permissions: ['retail.advance.create'] }, 'recordAdvance')).toBe(true);
    expect(canUse({ permissions: ['retail.advance.create'] }, 'repayAdvance')).toBe(false);
    expect(canUse({ permissions: ['retail.advance.repay'] }, 'repayAdvance')).toBe(true);
    expect(canUse({ permissions: ['retail.advance.repay'] }, 'recordAdvance')).toBe(false);
    expect(canUse({ permissions: ['retail.cashbook.read'] }, 'recordAdvance')).toBe(false);
    expect(canUse(sessionOf('cashier'), 'repayAdvance')).toBe(false);
  });
});

describe('advance form', () => {
  it('labels every input, the party fields the shared picker (issue #1030), closed on first render', () => {
    const client = new QueryClient();
    client.setQueryData(['retail', 'cash-parties'], parties);
    const out = page('admin', <AdvanceForm branchId={branch} />, client);
    for (const id of ['advance-date', 'advance-principal', 'advance-purpose']) expect(out).toContain(`for="${id}"`);
    for (const id of ['advance-party-open', 'advance-taken-by-open']) expect(out).toContain(`for="${id}"`);
    expect(out).toContain('Choose who it is for');
    expect(out).toContain('Not recorded');
    // Owners, staff and related companies only, never a supplier, and no second, separate add button: both are only ever
    // visible once the picker is open, so advances-form.dom.test.tsx and party-picker.dom.test.tsx prove them, not this
    // closed, static render.
  });
});

describe('repayment form', () => {
  it('lists the advances with a balance, with what is owed, and the three methods', () => {
    const client = new QueryClient();
    client.setQueryData(['retail', 'advances', 'open'], [owing]);
    const out = page('admin', <RepaymentForm branchId={branch} />, client);
    expect(out).toContain('ADV-000001, Test Owner 01, owes UGX 400,000');
    expect(out).toContain('Cash');
    expect(out).toContain('Mobile money');
    expect(out).toContain('Bank');
    for (const id of ['repay-advance', 'repay-amount', 'repay-date']) expect(out).toContain(`for="${id}"`);
  });

  it('says so when no advance has a balance', () => {
    const client = new QueryClient();
    client.setQueryData(['retail', 'advances', 'open'], []);
    expect(page('admin', <RepaymentForm branchId={branch} />, client)).toContain('No advance has a balance');
  });

  it('stops a repayment above the balance, in words, before the server is asked', () => {
    expect(advanceLabel(owing)).toBe('ADV-000001, Test Owner 01, owes UGX 400,000');
    expect(repaymentProblem(undefined, '1000')).toMatch(/choose the advance/i);
    expect(repaymentProblem(owing, '')).toMatch(/whole shillings/);
    expect(repaymentProblem(owing, '400,001')).toMatch(/more than the UGX 400,000 still owed/);
    expect(repaymentProblem(owing, '400000')).toBeNull();
  });
});

describe('advance list, detail and outstanding report', () => {
  it('shows the balance of each advance and the filter', () => {
    const client = new QueryClient();
    client.setQueryData(['retail', 'advances', undefined, false, daysBefore(today, 29), today], [owing, settled]);
    const out = page('admin', <AllAdvances onOpen={() => undefined} onOwing={() => undefined} />, client, null);
    expect(out.indexOf('rh-days')).toBeGreaterThan(-1);
    expect(out.indexOf('rh-days')).toBeLessThan(out.indexOf('key-figure'));
    expect(out).not.toContain('advances-owing-outside');
    // The check of older advances says so while it runs, never nothing.
    expect(out).toContain('Checking older advances');
    expect(out).toContain('owes UGX 400,000');
    expect(out).toContain('fully repaid');
    expect(out).not.toContain('<form');
  });

  it('opens on Who owes, with the other lists one tap away (issue #1513)', () => {
    const out = page('admin', <AdvanceList onOpen={() => undefined} />, new QueryClient(), null);
    expect(out).toMatch(/aria-checked="true"[^>]*>Who owes</);
    for (const label of ['Still owing', 'All advances', 'Repayments']) expect(out).toMatch(new RegExp(`aria-checked="false"[^>]*>${label}<`));
  });

  it('says under All advances what older advances outside the days still owe, with a way to Still owing (issue #1139)', () => {
    const client = new QueryClient();
    const old1: Advance = { ...owing, id: 'a3', advance_no: 'ADV-000003', business_date: daysBefore(today, 90), balance_minor: 70000 };
    const old2: Advance = { ...owing, id: 'a4', advance_no: 'ADV-000004', business_date: daysBefore(today, 60), balance_minor: 30000 };
    const voidedOld: Advance = { ...old2, id: 'a5', voided: true };
    client.setQueryData(['retail', 'advances', undefined, false, daysBefore(today, 29), today], [owing]);
    client.setQueryData(['retail', 'advances', undefined, true, undefined, undefined], [owing, old1, old2, voidedOld]);
    const out = page('admin', <AllAdvances onOpen={() => undefined} onOwing={() => undefined} />, client, null);
    expect(out).toContain('2 advances from other days still owe');
    expect(out).toContain('UGX 100,000');
    expect(out).toContain('See Still owing');
  });

  it('says plainly when older advances could not be checked, with a way to Still owing', () => {
    // A failed check stays failed on this render (no retry when the screen mounts), as after a real failure.
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } });
    client.setQueryData(['retail', 'advances', undefined, false, daysBefore(today, 29), today], [owing]);
    client.getQueryCache().build(client, { queryKey: ['retail', 'advances', undefined, true, undefined, undefined] }).setState({ status: 'error', error: new Error('offline'), fetchStatus: 'idle' });
    const out = page('admin', <AllAdvances onOpen={() => undefined} onOwing={() => undefined} />, client, null);
    expect(out).toContain('Could not check older advances<');
    expect(out).toContain('See Still owing');
    expect(out).not.toContain('Checking older advances');
  });

  const detail: Advance = { ...owing, by_name: 'Test Admin 01', repayments: [
    { id: 'r1', advance_id: 'a1', amount_minor: 100000, method: 'mobile_money', paid_on: today, by_name: 'Test Admin 01', voided: false },
    { id: 'r2', advance_id: 'a1', amount_minor: 5000, method: 'cash', paid_on: daysBefore(today, 1), voided: true, void_reason: 'Typing error' },
  ] };

  it('shows the repayments, and Void only to a holder of the void permission', () => {
    const admin = page('admin', <AdvanceDetailView advance={detail} />);
    expect(admin).toContain('Mobile money');
    expect(admin).toContain('Typing error');
    expect(admin).toContain('Void them first');
    // The advance and its one live repayment, each a folded row at the end.
    expect((admin.match(/list-row-title">Void (this|the)/g) ?? []).length).toBe(2);
    expect(page('cashier', <AdvanceDetailView advance={detail} />)).not.toContain('Void th');
  });

  it('offers Repay on an advance that still owes, to a person who may take repayments (issue #1142)', () => {
    expect(page('admin', <AdvanceDetailView advance={detail} />)).toContain('>Repay<');
    expect(page('admin', <AdvanceDetailView advance={{ ...detail, balance_minor: 0 }} />)).not.toContain('>Repay<');
    expect(page('admin', <AdvanceDetailView advance={{ ...detail, voided: true }} />)).not.toContain('>Repay<');
    expect(page('admin', <AdvanceDetailView advance={{ ...detail, repaid_minor: 500000, balance_minor: 0 }} />)).not.toContain('>Repay<');
    expect(page('cashier', <AdvanceDetailView advance={detail} />)).not.toContain('>Repay<');
  });

  it('shows who owes what, with the oldest date and the total', () => {
    const report: AdvanceReport = { balance_minor: 400000, items: [{ party_id: 'p1', party_name: 'Test Owner 01', count: 2, principal_minor: 600000, repaid_minor: 200000, balance_minor: 400000, oldest_advance_date: '2026-09-01' }] };
    const out = page('admin', <OutstandingView report={report} />);
    expect(out).toContain('Test Owner 01');
    expect(out).toContain('2 advances');
    expect(out).toMatch(/UGX 400,000(<[^>]*>|\s)*since 1 Sep/);
    expect(out).toMatch(/Still owed to you by 1 person or company.*UGX 400,000/);
    expect(page('admin', <OutstandingView report={{ items: [] }} />)).toContain('No advance has a balance');
  });
});

describe('advances against the mock', () => {
  beforeEach(() => setMockProfitAccess(true));
  const code = async (p: Promise<unknown>) => ((await p.catch((e: unknown) => e)) as RetailError).code;

  it('keeps the balance, refuses too much, refuses a settled advance and numbers advances', async () => {
    const mock = createMockRetail();
    const owner = (await mock.listCashParties({ kind: 'owner' }))[0]!;
    const a = await mock.createAdvance({ branch_id: branch, party_id: owner.id!, principal_minor: 300000, purpose: 'Rent' }, 'a1');
    const b = await mock.createAdvance({ branch_id: branch, party_id: owner.id!, principal_minor: 100000 }, 'a2');
    expect(a.advance_no).not.toBe(b.advance_no);
    expect(a.balance_minor).toBe(300000);
    expect(await code(mock.createRepayment(a.id!, { amount_minor: 300001, method: 'cash' }, 'p1'))).toBe('repayment_exceeds_balance');
    const part = await mock.createRepayment(a.id!, { amount_minor: 100000, method: 'mobile_money' }, 'p2');
    expect(part.balance_minor).toBe(200000);
    await mock.createRepayment(a.id!, { amount_minor: 200000, method: 'bank' }, 'p3');
    expect(await code(mock.createRepayment(a.id!, { amount_minor: 1, method: 'cash' }, 'p4'))).toBe('advance_settled');
    const open = await mock.listAdvances({ openOnly: true });
    expect(open.some((x) => x.id === a.id)).toBe(false);
    expect(open.some((x) => x.id === b.id)).toBe(true);
    expect((await mock.getAdvance(a.id!)).repayments).toHaveLength(2);
  });

  it('refuses a party that cannot take an advance, and voiding an advance that has repayments', async () => {
    const mock = createMockRetail();
    const vendor = (await mock.listCashParties({ kind: 'supplier' }))[0]!;
    expect(await code(mock.createAdvance({ branch_id: branch, party_id: vendor.id!, principal_minor: 1000 }, 'b1'))).toBe('party_kind_not_allowed');
    const staff = (await mock.listCashParties({ kind: 'staff' }))[0]!;
    const adv = await mock.createAdvance({ branch_id: branch, party_id: staff.id!, principal_minor: 50000 }, 'b2');
    const rep = await mock.createRepayment(adv.id!, { amount_minor: 10000, method: 'cash' }, 'b3');
    expect(await code(mock.voidAdvance(adv.id!, 'Wrong person', 'bv1'))).toBe('advance_has_repayments');
    await mock.voidRepayment(adv.id!, rep.id!, 'Typing error', 'bv2');
    expect((await mock.voidAdvance(adv.id!, 'Wrong person', 'bv3')).voided).toBe(true);
  });

  it('reports outstanding balances by party', async () => {
    const mock = createMockRetail();
    const owner = (await mock.listCashParties({ kind: 'owner' }))[0]!;
    const a = await mock.createAdvance({ branch_id: branch, party_id: owner.id!, principal_minor: 70000 }, 'c1');
    await mock.createRepayment(a.id!, { amount_minor: 20000, method: 'cash' }, 'c2');
    const report = await mock.advancesReport({});
    const row = report.items?.find((p) => p.party_id === owner.id);
    expect(row?.balance_minor).toBe(50000);
    expect(report.balance_minor).toBe(50000);
  });
});
