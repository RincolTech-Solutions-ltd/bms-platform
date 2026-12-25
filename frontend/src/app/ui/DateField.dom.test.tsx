// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { businessToday, daysBefore, setBusinessZone } from '../../api/business-day';
import { DateField, dayWords } from './DateField';
import { Field } from './Field';

// Issue #1507: every date in a form is one row, its name and the day in words, and never the browser's own order of day and month.

const words = () => document.querySelector('.date-field-row .date-face-text')?.textContent;

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  setBusinessZone(null);
});

describe('a date in a form', () => {
  it.each([
    ['2026-12-25', 'Today'],
    ['2026-12-24', 'Yesterday'],
    ['2026-12-26', 'Tomorrow'],
    ['2026-12-05', '5 Dec 2026'],
    ['', 'No day chosen'],
  ])('says %s as %s', (day, said) => {
    expect(dayWords(day, '2026-12-25')).toBe(said);
  });

  it("goes by the shop's day, not the phone's clock", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-24T22:30:00Z'));
    setBusinessZone('Africa/Kampala');
    expect(dayWords('2026-12-25')).toBe('Today');
    setBusinessZone('America/New_York');
    expect(dayWords('2026-12-25')).toBe('Tomorrow');
  });

  it('is one row that keeps its limits and hands on the day chosen', () => {
    const chosen = vi.fn();
    const today = businessToday();
    render(<DateField label="Date" value={today} min={daysBefore(today, 7)} max={today} required onChange={(d) => chosen(d)} />);
    const box = screen.getByLabelText<HTMLInputElement>('Date');
    expect(words()).toBe('Today');
    expect([box.min, box.max, box.getAttribute('aria-required')]).toEqual([daysBefore(today, 7), today, 'true']);
    fireEvent.change(box, { target: { value: daysBefore(today, 1) } });
    expect(chosen).toHaveBeenCalledWith(daysBefore(today, 1));
  });

  it('is a plain line with no arrow when the day cannot be changed', () => {
    render(<DateField label="Date received" value={businessToday()} readOnly onChange={() => {}} />);
    expect(screen.getByLabelText<HTMLInputElement>('Date received').readOnly).toBe(true);
    expect(document.querySelector('.date-field-fixed svg')).toBeNull();
  });

  it('says what is wrong only once it was left, as every field does', () => {
    render(<Field day label="Date given out" value="" required error="Add the date the money was given out." onChange={() => {}} />);
    const box = screen.getByLabelText(/^Date given out/);
    expect(screen.queryByText('Add the date the money was given out.')).toBeNull();
    fireEvent.blur(box);
    expect(screen.getByRole('alert').textContent).toContain('Add the date the money was given out.');
    expect(box.getAttribute('aria-describedby')).toBe(`${box.id}-error`);
  });
});
