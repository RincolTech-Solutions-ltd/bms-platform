import { describe, expect, it } from 'vitest';
import { retailMessage } from '../../../api/retail-errors';
import { amountOrNull, clockTime, dateFields, enteredBy, entryDate, flagWords, gapFix, groupByShopMonth, looksWrong, monthLabel, signalWords, voidLandsOn, warningWords } from './cash-state';

describe('cash book plain logic', () => {
  it("says which day a void corrects from the server's void_lands_on (issue #1132)", () => {
    expect(voidLandsOn('2026-11-30', '2026-11-30')).toBe('It comes off the cash book of 30 Nov 2026, the day it is dated.');
    expect(voidLandsOn('2026-12-15', '2026-11-30')).toBe("It comes off today's cash book (15 Dec 2026), not that of 30 Nov 2026: that day's cash is banked, it is too far back to change, or its month is closed.");
    expect(voidLandsOn(undefined, '2026-11-30')).toBeNull();
    expect(voidLandsOn('2026-11-30', '2026-11-30', 'cash')).toBe('It comes off the cash book of 30 Nov 2026, the day it is dated.');
    expect(voidLandsOn('2026-11-30', '2026-11-30', 'savings')).toBe("It comes off the shop's savings on 30 Nov 2026.");
    expect(voidLandsOn('2026-12-15', '2026-11-30', 'bank')).toBe('It comes off the bank on 15 Dec 2026.');
    expect(voidLandsOn('2026-11-30', '2026-11-30', 'mobile_money')).toBe('It is corrected on 30 Nov 2026.');
    expect(voidLandsOn(undefined, '2026-11-30', 'savings')).toBeNull();
  });

  it('reads an amount in whole shillings and refuses anything else', () => {
    expect(amountOrNull('12,500')).toBe(12500);
    expect(amountOrNull('0')).toBeNull();
    expect(amountOrNull('-5')).toBeNull();
    expect(amountOrNull('1.5')).toBeNull();
    expect(amountOrNull('')).toBeNull();
  });

  it('names a month from a date', () => {
    expect(monthLabel('2026-10-06')).toBe('October 2026');
    expect(monthLabel('2026-01')).toBe('January 2026');
    expect(monthLabel(undefined)).toBe('');
  });

  it('groups records by shop, then months newest first, shops by name', () => {
    const rows = [
      { id: '1', branch_id: 'b', business_date: '2026-09-30' },
      { id: '2', branch_id: 'a', business_date: '2026-10-02' },
      { id: '3', branch_id: 'b', business_date: '2026-10-01' },
      { id: '4', branch_id: 'b', business_date: '2025-12-31' },
    ];
    const groups = groupByShopMonth(rows, (id) => (id === 'a' ? 'Shop A' : 'Shop B'));
    expect(groups.map((g) => g.shop)).toEqual(['Shop A', 'Shop B']);
    expect(groups[1]?.months.map((m) => m.label)).toEqual(['October 2026', 'September 2026', 'December 2025']);
    expect(groups[1]?.months[0]?.rows.map((r) => r.id)).toEqual(['3']);
  });

  it('shows the time in the business zone and who entered a record', () => {
    expect(clockTime('2026-10-06T11:05:00Z')).toBe('14:05');
    expect(clockTime('nonsense')).toBe('');
    expect(enteredBy('Test User 01', '2026-10-06T11:05:00Z')).toBe('by Test User 01 at 14:05');
    expect(enteredBy(undefined, undefined)).toBe('');
  });

  it('puts the banking flag and the warnings in words', () => {
    const show = (m: number) => `UGX ${m}`;
    expect(flagWords('shortfall', -5000, show)).toBe('Shortfall: UGX 5000 less than expected');
    expect(flagWords('surplus', 2000, show)).toBe('Surplus: UGX 2000 more than expected');
    expect(flagWords('ok', 0, show)).toMatch(/matches/i);
    expect(flagWords('not_banked', undefined, show)).toMatch(/not banked/i);
    expect(flagWords(undefined, undefined, show)).toBe('');
    expect(warningWords('cash_below_banked')).toMatch(/more than the cash/);
    expect(warningWords('bank_balance_negative')).toMatch(/bank balance/);
    expect(warningWords('something_new')).toBeNull();
  });
});

describe('the date of a new entry (ADR-120)', () => {
  const today = '2026-11-03';
  it('is today, with nothing to send, for someone who may not choose it, whatever a kept draft says', () => {
    expect(entryDate(false, '2026-10-30', 'old reason', today)).toEqual({ mayChoose: false, day: today, earlier: false, reasonMissing: false, sent: null, reasonAsked: true });
    expect(dateFields(entryDate(false, '2026-10-30', '', today))).toEqual({});
  });
  it('lets the owner choose an earlier day, only with a reason, and sends both', () => {
    expect(entryDate(true, '2026-10-30', ' ', today)).toMatchObject({ day: '2026-10-30', earlier: true, reasonMissing: true });
    const dated = entryDate(true, '2026-10-30', ' Slip found ', today);
    expect(dated.reasonMissing).toBe(false);
    expect(dateFields(dated, 'paid_on')).toEqual({ paid_on: '2026-10-30', date_reason: 'Slip found' });
  });
  // ADR-137 (issue #1007): an expense or savings, any recorder, today or the last 7 days, no reason asked.
  it('lets anyone choose a recent day for an expense or savings, with no reason, and sends only the date', () => {
    const recent = entryDate(false, '2026-11-02', '', today, true);
    expect(recent).toMatchObject({ mayChoose: true, day: '2026-11-02', earlier: true, reasonAsked: false, reasonMissing: false, oldest: '2026-10-27' });
    expect(dateFields(recent)).toEqual({ business_date: '2026-11-02' });
    expect(dateFields(entryDate(false, '2026-11-02', ' Closed late ', today, true))).toEqual({ business_date: '2026-11-02', date_reason: 'Closed late' });
  });
  it('is today for a day older than 7 days or after today, unless the owner chooses it', () => {
    expect(entryDate(false, '2026-10-26', '', today, true)).toMatchObject({ day: today, sent: null });
    expect(entryDate(false, '2026-10-27', '', today, true)).toMatchObject({ day: '2026-10-27' });
    expect(entryDate(false, '2026-11-09', '', today, true)).toMatchObject({ day: today, sent: null });
    expect(entryDate(true, '2026-09-01', ' ', today, true)).toMatchObject({ day: '2026-09-01', reasonAsked: true, reasonMissing: true, oldest: undefined });
  });
  it('sends nothing for today or a day after it, even for the owner', () => {
    expect(entryDate(true, today, '', today).sent).toBeNull();
    expect(entryDate(true, '2026-11-09', '', today)).toMatchObject({ day: today, sent: null });
  });
});

describe('cash book refusals in plain words', () => {
  it.each([
    ['suggestion_changed', 409, /sales changed/i],
    ['savings_exists', 409, /already recorded/i],
    ['reason_required', 422, /reason/i],
    ['amount_requires_profit_access', 422, /standard amount/i],
    ['cash_record_voided', 409, /already been voided/i],
    ['explanation_required', 422, /explanation/i],
    ['repayment_exceeds_balance', 422, /more than the advance/i],
    ['advance_settled', 422, /fully repaid/i],
    ['advance_has_repayments', 409, /repayments/i],
    ['version_conflict', 409, /changed by someone else/i],
    ['duplicate_party', 409, /already someone/i],
    ['party_switched_off', 409, /switched off\. Only the owner can switch it back on/],
  ])('maps %s', (code, status, text) => {
    expect(retailMessage({ code, detail: 'internal 00000000-0000-4000-8000-000000000001' }, status)).toMatch(text);
  });

  it('says a future date plainly', () => {
    expect(retailMessage({ code: 'validation_failed', errors: [{ field: 'business_date', code: 'future_date', message: 'x' }] }, 422)).toBe('The date cannot be in the future.');
  });
});

describe('why the cash looks wrong (issue #1146)', () => {
  const show = (minor: number) => `UGX ${minor.toLocaleString('en-US')}`;

  it('shows the one small Why? only when the server found something', () => {
    expect(looksWrong(['opening_below_zero'])).toBe(true);
    expect(looksWrong([])).toBe(false);
    expect(looksWrong(undefined)).toBe(false);
  });

  it('says each signal in plain words from the figures sent, and leaves out one it does not know', () => {
    expect(signalWords({ code: 'opening_below_zero', amount_minor: -400000, since: '2026-03-06' }, show)).toBe('Opening cash is below zero, minus UGX 400,000. It went below zero on 6 Mar 2026.');
    expect(signalWords({ code: 'opening_below_zero', amount_minor: -400000 }, show)).toBe('Opening cash is below zero, minus UGX 400,000.');
    expect(signalWords({ code: 'banked_differs', amount_minor: -2500 }, show)).toBe('UGX 2,500 less was banked than expected.');
    expect(signalWords({ code: 'banked_differs', amount_minor: 3000 }, show)).toBe('UGX 3,000 more was banked than expected.');
    expect(signalWords({ code: 'unbanked_growing', amount_minor: 90000, days: 5 }, show)).toBe('Nothing banked for 5 days. UGX 90,000 is waiting to be banked.');
    expect(signalWords({ code: 'something_new', amount_minor: 1 }, show)).toBeNull();
  });

  it('opens the record a cause names, one tap away', () => {
    const shop = 'b0000000-0000-4000-8000-000000000001';
    expect(gapFix({ record_kind: 'expense', record_id: 'e1', business_date: '2026-03-06' }, shop)).toEqual({ screen: 'recordExpense', to: '/staff/retail/expenses/new', search: { edit: 'e1', branch: shop, day: '2026-03-06' }, label: 'Change the expense' });
    expect(gapFix({ record_kind: 'restock', record_id: 'p1' }, shop)).toMatchObject({ screen: 'restock', to: '/staff/retail/restocks/p1' });
    expect(gapFix({ record_kind: 'sale', record_id: 's1' }, shop)).toMatchObject({ screen: 'salesHistory', to: '/staff/retail/sales/s1' });
    expect(gapFix({ record_kind: 'banking' }, shop)).toMatchObject({ screen: 'recordBanking', to: '/staff/retail/banking/new', label: 'Add banking' });
    expect(gapFix({ record_kind: 'banking', record_id: 'k1' }, shop)).toMatchObject({ screen: 'banking', label: 'Open banking' });
    expect(gapFix({ record_kind: 'savings', record_id: 'v1' }, shop)).toMatchObject({ screen: 'savings' });
    expect(gapFix({ record_kind: 'withdrawal', record_id: 'w1' }, shop)).toBeNull();
    expect(gapFix({ record_kind: 'expense' }, shop)).toBeNull();
    expect(gapFix({ record_kind: 'unknown', record_id: 'x' }, shop)).toBeNull();
  });
});
