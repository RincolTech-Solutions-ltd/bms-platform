// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RangePicker } from './range-ui';
import type { RangeChoice } from './range-state';

// The range picker of the shop Home (issue #988): its chips are its own, and Choose days opens the one days chooser, the same
// Choose the days sheet as the PeriodPicker, with From above To and no raw date field of its own. Fabricated days.

afterEach(cleanup);

const TODAY = '2026-11-30';

function Harness({ start, spy }: { start: RangeChoice; spy: (c: RangeChoice) => void }) {
  const [value, setValue] = useState(start);
  return <RangePicker value={value} today={TODAY} onChange={(c) => { spy(c); setValue(c); }} />;
}

// While the sheet is open the page under it is hidden from a screen reader, so the chips are found with hidden: true.
const chip = (name: string) => screen.getByRole('button', { name, hidden: true });

describe('the shop Home range picker (#988)', () => {
  it('draws no date field until Choose days, then opens the shared sheet', () => {
    render(<Harness start={{ period: '30d' }} spy={vi.fn()} />);
    expect(document.querySelector('input[type="date"]')).toBeNull();
    expect(document.querySelector('.rc-custom')).toBeNull();
    fireEvent.click(chip('Choose days'));
    const sheet = screen.getByRole('dialog', { name: 'Choose the days' });
    const fields = sheet.querySelectorAll('.date-range-fields .date-field input[type="date"]');
    expect(fields).toHaveLength(2);
    expect(within(sheet).getByLabelText('From')).toBe(fields[0]);
    expect(within(sheet).getByLabelText('To')).toBe(fields[1]);
    expect((fields[1] as HTMLInputElement).max).toBe(TODAY);
    // A choice with no days of its own starts the sheet on today, shown in words on each field (issue #1249).
    expect((fields[0] as HTMLInputElement).value).toBe(TODAY);
    expect(within(sheet).getAllByText('30 Nov 2026')).toHaveLength(2);
    // Until the days are applied, the chip in force stays 30 days.
    expect(chip('30 days').getAttribute('aria-pressed')).toBe('true');
  });

  it('applies the days on Show these days as a custom choice and closes the sheet', () => {
    const spy = vi.fn();
    render(<Harness start={{ period: '7d' }} spy={spy} />);
    fireEvent.click(chip('Choose days'));
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-11-01' } });
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-11-15' } });
    fireEvent.click(screen.getByRole('button', { name: 'Show these days' }));
    expect(spy).toHaveBeenLastCalledWith({ period: 'custom', from: '2026-11-01', to: '2026-11-15' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(chip('Choose days').getAttribute('aria-pressed')).toBe('true');
    // Opened again, the sheet shows the days in force.
    fireEvent.click(chip('Choose days'));
    expect((screen.getByLabelText('From') as HTMLInputElement).value).toBe('2026-11-01');
    expect((screen.getByLabelText('To') as HTMLInputElement).value).toBe('2026-11-15');
  });

  it('keeps the sheet open with the reason when the days cannot be used', () => {
    const spy = vi.fn();
    render(<Harness start={{ period: '7d' }} spy={spy} />);
    fireEvent.click(chip('Choose days'));
    const sheet = screen.getByRole('dialog');
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Show these days' }));
    expect(within(sheet).getByText('Choose both days.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-11-20' } });
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-12-02' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Show these days' }));
    expect(within(sheet).getByText('Choose days up to today.').getAttribute('role')).toBe('alert');
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2025-01-01' } });
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-11-30' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Show these days' }));
    expect(within(sheet).getByText('Choose at most 366 days.')).toBeTruthy();
    expect(spy).not.toHaveBeenCalled();
    expect(chip('7 days').getAttribute('aria-pressed')).toBe('true');
  });

  it('keeps every other chip as before: one tap, no sheet', () => {
    const spy = vi.fn();
    render(<Harness start={{ period: 'custom', from: '2026-11-01', to: '2026-11-15' }} spy={spy} />);
    for (const [label, period] of [['Today', 'today'], ['7 days', '7d'], ['30 days', '30d'], ['This year', 'ytd'], ['1 year', '1y'], ['All', 'all']] as const) {
      fireEvent.click(chip(label));
      expect(spy).toHaveBeenLastCalledWith({ period });
      expect(chip(label).getAttribute('aria-pressed')).toBe('true');
      expect(screen.queryByRole('dialog')).toBeNull();
    }
  });
});
