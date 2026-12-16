import { describe, expect, it } from 'vitest';
import { changeWords, longDay, percentChange, salesWord, weekdayOf } from './evening-state';
import { TIMES, phonesOf } from './evening-settings';

// The Evening report's words (issue #1144, FR-RET-121): the same as the WhatsApp picture draws them. Fabricated figures.

describe('a change in words', () => {
  it('rounds half up in whole percent and says more, less or the same', () => {
    expect(changeWords(1730000, 1635000)).toBe('6% more');
    expect(changeWords(1730000, 2100000)).toBe('18% less');
    expect(changeWords(480000, 800000)).toBe('40% less');
    expect(changeWords(1000, 1000)).toBe('the same');
    expect(percentChange(1005, 1000)).toBe(1);
    expect(percentChange(1004, 1000)).toBe(0);
    expect(percentChange(995, 1000)).toBe(-1);
  });

  it('says nothing against a day with no sales', () => {
    expect(changeWords(5000, 0)).toBeNull();
    expect(percentChange(5000, 0)).toBeNull();
  });
});

describe('days and counts', () => {
  it('names the weekday and the long date on the calendar', () => {
    expect(weekdayOf('2026-12-14')).toBe('Monday');
    expect(longDay('2026-12-15')).toBe('Tuesday 15 December 2026');
    expect(salesWord(1)).toBe('1 sale');
    expect(salesWord(69)).toBe('69 sales');
  });
});

describe('the settings card', () => {
  it('offers every half hour of the evening', () => {
    expect(TIMES).toHaveLength(16);
    expect(TIMES[0]).toBe('16:00');
    expect(TIMES).toContain('21:30');
    expect(TIMES[15]).toBe('23:30');
  });

  it('sends the numbers typed, trimmed, without the empty boxes', () => {
    expect(phonesOf([' 0700000041 ', '', '+256700000042'])).toEqual(['0700000041', '+256700000042']);
  });
});
