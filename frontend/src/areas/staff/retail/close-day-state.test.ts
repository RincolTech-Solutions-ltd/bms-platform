import { describe, expect, it } from 'vitest';
import type { CashDailyRow } from '../../../api/retail';
import { closeSteps, savesDaily, type CloseDayReads } from './close-day-state';

// What is left to do to close the day (issue #1511, ADR-233), from the very answers the forms start from. Fabricated amounts.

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

  it('counts what the phone has not sent, first', () => {
    expect(read({ unsent: 2 }).steps[0]).toEqual({ id: 'send', state: 'left', count: 2 });
  });

  it('leaves out a step the person does not record, and is not known while a read is missing', () => {
    expect(said({ savings: null })).toEqual(['banking left 70000']);
    expect(read({ savings: null, banking: null }).known).toBe(true);
    for (const missing of [{ savings: undefined }, { banking: undefined }, { days: undefined }]) expect(read(missing).known).toBe(false);
  });
});
