// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { showDayMonth } from '../api/business-day';
import { showDate } from '../app/ui/PeriodPicker';
import { dateFields, entryDate } from '../areas/staff/retail/cash-state';
import { dayNote } from '../areas/staff/retail/clear-form';
import { whatItIs } from '../areas/staff/retail/entry-nouns';
import { bookedDay, offlineEntry } from './entries';
import { PERIOD_CLOSED_WORDS, classifyEntry, type EntryKind } from './outbox';

// Issue #1864, review of PR 1885: on the six forms that take an earlier day only with its reason (ADR-120), what the phone sends, what the form's note says
// and what the queue of entries says is the day the server books. Without a reason that is the day the entry was made, also when the form holds the entry's
// own day, which asks no reason. Fabricated ids and amounts.

const MADE = new Date('2026-11-03T08:00:00Z');
const MADE_DAY = '2026-11-03';
const EARLIER = '2026-11-01';
const TODAY_NOTE = 'If it was not saved before, it is recorded for today.';
const FIELDS: [EntryKind, string][] = [['banking', 'business_date'], ['withdrawal', 'business_date'], ['advance', 'business_date'], ['repayment', 'paid_on'], ['transfer', 'transfer_date'], ['purchase', 'purchased_on']];

const kept = (kind: EntryKind, body: Record<string, unknown>) =>
  offlineEntry({ kind, key: `k-${kind}`, scope: 'test.example|u1', branchId: 'b1', branchName: 'Test Branch A', body, amountMinor: 1000, now: MADE });

/** The day a note names: today is the day the entry is made. */
const noteDay = (note: string | undefined, chosen: string) => (note === TODAY_NOTE ? MADE_DAY : note === `It is for ${showDate(chosen)}.` ? chosen : `unknown: ${note}`);

describe('the day of an entry kept with no internet', () => {
  it.each(FIELDS)('%s: the note, the queue and the server agree on the day', (kind, field) => {
    const cases = {
      // The owner chose an earlier day and gave its reason: it travels and is booked on it.
      reason: dateFields(entryDate(true, EARLIER, 'Slip found late', MADE_DAY), field),
      // With the Owner's reasons off (ADR-148) the form sends the fixed words, so the day still travels.
      reasonsOff: dateFields(entryDate(true, EARLIER, '', MADE_DAY, false, false), field),
      // The form holds the entry's own day, which asks no reason: the day does not travel, and nothing says it does.
      ownDay: dateFields(entryDate(true, EARLIER, '', MADE_DAY, false, true, EARLIER), field),
    };
    for (const [name, fields] of Object.entries(cases)) {
      const body = { branch_id: 'b1', amount_minor: 1000, ...fields };
      const item = kept(kind, body);
      const booked = bookedDay(item);
      expect(noteDay(dayNote(body, EARLIER, MADE_DAY, true, field), EARLIER), `${kind} ${name}`).toBe(booked);
      expect(booked, `${kind} ${name}`).toBe(name === 'ownDay' ? MADE_DAY : EARLIER);
      expect(whatItIs(item), `${kind} ${name}`).toContain(`from ${showDayMonth(booked)}`);
    }
  });

  it('keeps a day with no reason only where the route needs it, and never books on it', () => {
    const purchase = kept('purchase', { purchased_on: EARLIER, payment_method: 'cash' });
    expect(purchase.entry?.body.purchased_on).toBe(EARLIER);
    expect(bookedDay(purchase)).toBe(MADE_DAY);
    expect(kept('banking', { business_date: EARLIER }).entry?.body.business_date).toBeUndefined();
    // An expense or savings carries its chosen recent day with no reason (ADR-137).
    expect(bookedDay(kept('expense', { business_date: EARLIER }))).toBe(EARLIER);
  });

  it('says in plain words that a day in a closed month was refused', () => {
    expect(classifyEntry(422, { code: 'period_closed', detail: 'The period 2026-9 is closed.' }, 'banking')).toEqual({ kind: 'refused', code: 'period_closed', message: PERIOD_CLOSED_WORDS });
  });
});
