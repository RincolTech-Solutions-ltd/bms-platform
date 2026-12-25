// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { businessToday, daysBefore, setBusinessZone } from '../../api/business-day';
import { DateField, dayWords } from './DateField';
import { Field } from './Field';
import { useBusinessToday } from './useBusinessToday';
import { dateFields, entryDate } from '../../areas/staff/retail/cash-state';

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

  it('marks a day that goes wrong again while it is typed, though its words wait', () => {
    const at = (error: string | null) => <Field day label="Date given out" value="2026-12-24" error={error} onChange={() => {}} />;
    const { rerender } = render(at('Too late.'));
    const box = screen.getByLabelText<HTMLInputElement>('Date given out');
    fireEvent.blur(box);
    rerender(at(null));
    expect(box.getAttribute('aria-invalid')).toBeNull();
    fireEvent.change(box, { target: { value: '2026-12-23' } });
    rerender(at('Too early.'));
    expect(box.getAttribute('aria-invalid')).toBe('true');
    expect(screen.queryByText('Too early.')).toBeNull();
  });
});

describe('a date typed part by part', () => {
  const chosen = vi.fn();
  function Form() {
    const [day, setDay] = useState('2026-12-24');
    return <DateField label="Date" value={day} onChange={(d) => { chosen(d); setDay(d); }} />;
  }
  /** What the browser reports: an empty value, and whether some parts are typed. */
  const parts = (box: HTMLInputElement, bad: boolean) => Object.defineProperty(box, 'validity', { configurable: true, value: { badInput: bad } });
  const start = () => {
    chosen.mockReset();
    render(<Form />);
    return screen.getByLabelText<HTMLInputElement>('Date');
  };

  it('keeps the parts typed so far and the day in force, until the new day is whole', () => {
    const box = start();
    parts(box, true);
    fireEvent.change(box, { target: { value: '' } });
    // Written back here, the old day would wipe the parts typed so far.
    expect(box.value).toBe('');
    expect(words()).toBe(dayWords('2026-12-24'));
    expect(chosen).not.toHaveBeenCalled();
    parts(box, false);
    fireEvent.change(box, { target: { value: '2026-11-05' } });
    expect(chosen.mock.calls).toEqual([['2026-11-05']]);
    expect([box.value, words()]).toEqual(['2026-11-05', '5 Nov 2026']);
  });

  it('goes back to the day in force when it is left half typed', () => {
    const box = start();
    parts(box, true);
    fireEvent.change(box, { target: { value: '' } });
    fireEvent.blur(box);
    expect(box.value).toBe('2026-12-24');
    expect(chosen).not.toHaveBeenCalled();
  });

  it('has no day once the last part is cleared, of which the browser says nothing', () => {
    const box = start();
    parts(box, true);
    fireEvent.change(box, { target: { value: '' } });
    parts(box, false);
    fireEvent.keyUp(box, { key: 'Backspace' });
    expect(chosen.mock.calls).toEqual([['']]);
    expect(words()).toBe('No day chosen');
  });
});

describe('a form left open past midnight', () => {
  const nearMidnight = () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-24T20:59:30Z')); // 23:59:30 in Kampala
    setBusinessZone('Africa/Kampala');
  };

  it('no longer calls the day it was opened on Today', () => {
    nearMidnight();
    render(<DateField label="Date" value="2026-12-24" onChange={() => {}} />);
    expect(words()).toBe('Today');
    act(() => { vi.advanceTimersByTime(30_000); });
    expect(words()).toBe('Yesterday');
  });

  it('says so when a phone that slept over midnight is looked at', () => {
    nearMidnight();
    render(<DateField label="Date" value="2026-12-24" onChange={() => {}} />);
    vi.setSystemTime(new Date('2026-12-25T05:00:00Z'));
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(words()).toBe('Yesterday');
  });

  it('sends the day it shows, where today is sent as no day at all', () => {
    nearMidnight();
    let sent: Record<string, string> = {};
    function Entry() {
      const entry = entryDate(true, '2026-12-24', 'Closed late', useBusinessToday());
      sent = dateFields(entry);
      return <DateField label="Date" value={entry.day} onChange={() => {}} />;
    }
    render(<Entry />);
    expect([words(), sent]).toEqual(['Today', {}]);
    act(() => { vi.advanceTimersByTime(30_000); });
    expect([words(), sent]).toEqual(['Yesterday', { business_date: '2026-12-24', date_reason: 'Closed late' }]);
  });
});
