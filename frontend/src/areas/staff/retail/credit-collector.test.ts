import { describe, expect, it } from 'vitest';
import {
  STOP_LINE, consentWords, owesWords, promiseProblem, promiseWords, promisesSummary, reminderBody, reminderHrefs, reminderText,
  remindBlockedWords,
} from './credit-collector-state';

// The words of Collect credit (issue #1151, ADR-179, FR-RET-126). Every name, number and amount is fabricated.

describe('the words of Collect credit (FR-RET-126)', () => {
  it('says what a buyer owes, for how long and how late', () => {
    expect(owesWords({ owed_minor: 200_000, days_owing: 60, oldest_overdue_days: 30 })).toBe('Owes UGX 200,000 for 60 days, 30 days late.');
    expect(owesWords({ owed_minor: 5_000, days_owing: 1 })).toBe('Owes UGX 5,000 for 1 day.');
    expect(owesWords({ owed_minor: 5_000, days_owing: 0 })).toBe('Owes UGX 5,000 since today.');
  });

  it('says what the buyer said about reminders', () => {
    expect(consentWords('agreed')).toBe('Agreed to reminders.');
    expect(consentWords('stopped')).toBe('Asked for no reminders.');
    expect(consentWords('number_changed')).toContain('Ask again');
    expect(consentWords('not_asked')).toBe('Not asked about reminders yet.');
  });

  it('says why a reminder cannot go, and nothing when it can', () => {
    expect(remindBlockedWords('ok')).toBeNull();
    expect(remindBlockedWords('too_soon', '2026-12-20')).toBe('Reminded recently. The next reminder can go on 20 Dec 2026.');
    expect(remindBlockedWords('stopped')).toContain('no reminders');
    expect(remindBlockedWords('not_agreed')).toContain('record their yes');
    expect(remindBlockedWords('quiet_hours')).toContain('8 in the morning');
  });

  it('says where a promise stands', () => {
    expect(promiseWords({ promised_on: '2026-12-18', amount_minor: 50_000, paid_minor: 0, state: 'waiting' })).toBe('Promised UGX 50,000 on 18 Dec 2026.');
    expect(promiseWords({ promised_on: '2026-12-17', amount_minor: 50_000, paid_minor: 10_000, state: 'due_today' })).toBe('Promised UGX 50,000 today. Paid UGX 10,000 so far.');
    expect(promiseWords({ promised_on: '2026-12-14', amount_minor: 40_000, paid_minor: 0, state: 'broken' })).toBe('Promise not kept: UGX 40,000 by 14 Dec 2026.');
    expect(promiseWords({ promised_on: '2026-12-18', amount_minor: 50_000, paid_minor: 50_000, state: 'kept' })).toBe('Kept: promised UGX 50,000 by 18 Dec 2026, paid UGX 50,000.');
    expect(promisesSummary(0, 0)).toBeNull();
    expect(promisesSummary(1, 2)).toBe('1 promise is due today. 2 promises were not kept.');
  });

  it('opens the owner\'s own WhatsApp or texts with the reminder typed in and the stop line always added', () => {
    const hrefs = reminderHrefs('0700 000 031', 'Hello Test Buyer 01 & thanks.');
    const sent = encodeURIComponent(`Hello Test Buyer 01 & thanks. ${STOP_LINE}`);
    expect(hrefs?.whatsApp).toBe(`https://wa.me/256700000031?text=${sent}`);
    expect(hrefs?.sms).toBe(`sms:+256700000031?body=${sent}`);
    expect(reminderHrefs('ask at the shop', 'Hello')).toBeNull();
    expect(reminderHrefs(undefined, 'Hello')).toBeNull();
  });

  it('keeps the stop line out of the words the owner edits, and never sends a reminder without it', () => {
    expect(reminderBody(`Hello Test Buyer 01. ${STOP_LINE}`)).toBe('Hello Test Buyer 01.');
    expect(reminderBody('Hello Test Buyer 01.')).toBe('Hello Test Buyer 01.');
    expect(reminderText('Pay me now')).toBe(`Pay me now ${STOP_LINE}`);
    // Typed in again by hand, it is still sent once.
    expect(reminderText(`Pay me now ${STOP_LINE}`)).toBe(`Pay me now ${STOP_LINE}`);
  });

  it('checks a promise like the server: today to 60 days ahead, more than zero and at most what is owed', () => {
    const today = '2026-12-17';
    expect(promiseProblem('', 10_000, 50_000, today)).toBe('Choose the day they will pay.');
    expect(promiseProblem('2026-12-16', 10_000, 50_000, today)).toBe('Choose today or a day ahead.');
    expect(promiseProblem('2027-02-16', 10_000, 50_000, today)).toBe('Choose a day at most 60 days ahead.');
    expect(promiseProblem('2027-02-15', 10_000, 50_000, today)).toBeNull();
    expect(promiseProblem('2026-12-17', null, 50_000, today)).toBe('Enter how much they will pay.');
    expect(promiseProblem('2026-12-18', 60_000, 50_000, today)).toBe('They owe UGX 50,000. A promise is at most that.');
  });
});
