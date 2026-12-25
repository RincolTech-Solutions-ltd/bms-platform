import { describe, expect, it } from 'vitest';
import type { CashDailyRow } from '../../../api/retail';
import { closeSteps, justRead, savesDaily, type CloseDayReads } from './close-day-state';

// What is left to do to close the day (issue #1511, ADR-236), from the very answers the forms start from. Fabricated amounts.

const today = '2026-10-07';
const saving = { suggestion_token: 't', total_sold_minor: 90_000, suggested_minor: 12_000 };
const bank = { expected_minor: 70_000, banked_so_far_minor: 0 };
const day = (business_date: string, over: Partial<CashDailyRow> = {}): CashDailyRow => ({ branch_id: 'a', business_date, savings_minor: 0, closing_minor: 5_000, other_movements_minor: 0, ...over });
const read = (over: Partial<CloseDayReads> = {}) => closeSteps({ unsent: 0, savings: saving, banking: bank, days: [day(today)], today, ...over });
const said = (over?: Partial<CloseDayReads>) => read(over).steps.map((s) => `${s.id} ${s.state}${s.minor === undefined ? '' : ` ${s.minor}`}`);

describe('what is left to do today', () => {
  it('asks for the savings and the banking with the amounts their forms start from', () => {
    expect(said()).toEqual(['savings left 12000', 'banking left 70000']);
  });

  it('is done once both are recorded', () => {
    expect(said({ savings: { ...saving, suggested_minor: undefined, existing_id: 's1', existing_amount_minor: 12_000 }, banking: { expected_minor: 58_000, banked_so_far_minor: 58_000 } })).toEqual(['savings done 12000', 'banking done 58000']);
  });

  it('still asks for the rest of a banking, and says what was banked', () => {
    expect(read({ banking: { expected_minor: 70_000, banked_so_far_minor: 40_000 } }).steps.at(-1)).toEqual({ id: 'banking', state: 'left', minor: 30_000, part: 40_000 });
  });

  it('asks for nothing on a day with no sale', () => {
    expect(said({ savings: { suggestion_token: 't', total_sold_minor: 0, suggested_minor: 0 }, banking: { expected_minor: 0, banked_so_far_minor: 0 } })).toEqual(['savings none', 'banking none']);
  });

  it('asks a person not shown the amount for the savings of a day with sales, with no amount', () => {
    expect(said({ savings: { suggestion_token: 't', total_sold_minor: 90_000 } })[0]).toBe('savings left');
  });

  it('only offers savings to a shop that set nothing aside all week', () => {
    const week = ['2026-10-04', '2026-10-05', '2026-10-06'].map((d) => day(d));
    expect(said({ days: [...week, day(today)] })[0]).toBe('savings free 12000');
    expect(savesDaily([...week.slice(1), day('2026-10-03', { savings_minor: 4_000 })], today)).toBe(true);
    expect(savesDaily(week.slice(1), today), 'two days say nothing').toBe(true);
  });

  it('asks for a look at a day whose cash looks wrong, or is below zero', () => {
    expect(said({ days: [day(today, { checks: ['banked_differs'] })] }).at(-1)).toBe('check left');
    expect(said({ days: [day(today, { closing_minor: -1 })] }).at(-1)).toBe('check left');
  });

  it('takes cash not banked for days as cash to bank, not as something entered wrongly', () => {
    expect(said({ days: [day(today, { checks: ['unbanked_growing'] })] })).toEqual(['savings left 12000', 'banking left 70000']);
    expect(said({ days: [day(today, { checks: ['unbanked_growing', 'banked_differs'] })] }).at(-1)).toBe('check left');
  });

  it('counts what the phone has not sent, first: what is stuck and what is of another person said apart', () => {
    expect(read({ unsent: 2 }).steps[0]).toEqual({ id: 'send', state: 'left', count: 2 });
    expect(read({ unsent: 2, stuck: 1, others: 3 }).steps.slice(0, 2)).toEqual([{ id: 'send', state: 'left', count: 2, part: 1 }, { id: 'others', state: 'left', count: 3 }]);
  });

  it('leaves out a step the person does not record and names it as not checked, and is not known while a read is missing', () => {
    expect(said({ savings: null })).toEqual(['banking left 70000']);
    expect(read({ savings: null, banking: null })).toMatchObject({ known: true, notChecked: ['savings', 'banking', 'earlier'] });
    expect(read({ days: [day(today, { unbanked_running_minor: 0 })] }).notChecked).toEqual([]);
    expect(read({ days: [] }).notChecked, 'a week with no day says nothing of the days before').toEqual(['earlier']);
    for (const missing of [{ savings: undefined }, { banking: undefined }, { days: undefined }]) expect(read(missing).known).toBe(false);
  });
});

describe('cash of the days before today (after midnight, or an evening forgotten)', () => {
  const last = (running: number) => day('2026-10-06', { unbanked_running_minor: running });
  const now = (running: number, expected: number, banked: number, voided = 0) => day(today, { unbanked_running_minor: running, expected_to_bank_minor: expected, banked_minor: banked, banking_voids_minor: voided });
  const earlier = (days: CashDailyRow[]) => read({ savings: null, banking: null, days }).steps.find((s) => s.id === 'earlier');

  it('names the last day whose cash is not all banked, on a new day with nothing in it', () => {
    expect(earlier([last(60_000)])).toEqual({ id: 'earlier', state: 'left', minor: 60_000, day: '2026-10-06' });
    expect(earlier([day('2026-10-05', { unbanked_running_minor: 90_000 }), last(0)])).toBeUndefined();
  });

  it('counts what today still has to bank apart, and takes off what today banked for the days before', () => {
    expect(earlier([last(60_000), now(130_000, 70_000, 0)])?.minor).toBe(60_000);
    expect(earlier([last(60_000), now(20_000, 70_000, 110_000)])?.minor).toBe(20_000);
    expect(earlier([last(60_000), now(0, 0, 60_000)])).toBeUndefined();
    expect(earlier([last(-5_000), now(65_000, 70_000, 0)])).toBeUndefined();
  });

  it('knows from today alone when the last day is over a week ago, and then names no day', () => {
    expect(earlier([now(70_000, 70_000, 0)])).toBeUndefined();
    expect(earlier([now(95_000, 70_000, 10_000, 10_000)])).toEqual({ id: 'earlier', state: 'left', minor: 25_000 });
  });
});

describe('an answer that says how things are now', () => {
  const at = Date.parse('2026-10-07T17:00:00Z');
  const answer = { data: {}, isError: false, failureCount: 0, fetchStatus: 'idle', dataUpdatedAt: at };
  it('is one just read, and never an old one, a kept copy, one being asked again or one that failed a try', () => {
    expect(justRead(answer, false, at + 60_000, today)).toBe(true);
    expect(justRead(answer, true, at, today)).toBe(false);
    expect(justRead(answer, false, at + 6 * 60_000, today)).toBe(false);
    expect(justRead(answer, false, at + 60_000, '2026-10-08')).toBe(false);
    for (const not of [{ data: undefined }, { isError: true }, { failureCount: 1 }, { fetchStatus: 'fetching' }, { fetchStatus: 'paused' }]) expect(justRead({ ...answer, ...not }, false, at, today)).toBe(false);
  });
});
