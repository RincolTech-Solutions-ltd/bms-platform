// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { businessToday, daysBefore } from '../../api/retail';
import { quickChoices } from './DaysSheet';
import { otherDays, takeDays } from './days-kit';
import { ReportTool, ReportToolsPlace, PlacedTitle, customProblem, presetRange, showDate, showRange } from './PeriodPicker';
import { PageDays, PeriodButton } from './ReportHead';

// The one way to choose days (issues #1410 and #1507, ADR-230): a button that says the days in force in words, its choices one tap
// each, and the two dates of any other days in the kit's Sheet. Dates read "23 Oct 2026" through the one formatter.

// Issue #667: the clock is pinned to 22:00 UTC on Wednesday 28 Oct 2026, when Kampala is already on Thursday 29 Oct, so a
// test that read the device's date, or a day that happened to be a preset on some weekday, fails here every run.
beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-28T22:00:00Z'));
});
afterAll(() => vi.useRealTimers());
afterEach(cleanup);

function Harness({ start }: { start: { from: string; to: string } }) {
  const [range, setRange] = useState(start);
  return <PeriodButton from={range.from} to={range.to} onChange={setRange} />;
}

describe('the date words', () => {
  it('shows a day as "23 Oct 2026" and a range with the year once', () => {
    expect(showDate('2026-10-23')).toBe('23 Oct 2026');
    expect(showRange('2026-10-17', '2026-10-24')).toBe('17 Oct to 24 Oct 2026');
    expect(showRange('2025-12-30', '2026-01-02')).toBe('30 Dec 2025 to 2 Jan 2026');
    expect(showRange('2026-10-24', '2026-10-24')).toBe('24 Oct 2026');
  });

  it('knows the presets, Monday to today for the week, and refuses days it cannot use', () => {
    expect(presetRange('week', '2026-10-24')).toEqual({ from: '2026-10-19', to: '2026-10-24' });
    expect(presetRange('month', '2026-10-24')).toEqual({ from: '2026-10-01', to: '2026-10-24' });
    expect(customProblem('2026-10-24', '2026-10-01', '2026-10-24')).toBe('The first day must not be after the last.');
    expect(customProblem('2026-10-01', '2026-10-25', '2026-10-24')).toBe('Choose days up to today.');
    expect(customProblem('2025-01-01', '2026-10-24', '2026-10-24', 366)).toBe('Choose at most 366 days.');
  });
});

describe('the days button', () => {
  const now = () => screen.getByRole('button', { name: /^Days: / }).textContent;

  it('says a page\'s first days by their name, never Custom, and a choice moves the days', () => {
    const today = businessToday();
    render(<Harness start={{ from: daysBefore(today, 29), to: today }} />);
    expect(now()).toBe('Last 30 days');
    takeDays('Today');
    expect(now()).toBe('Today');
    expect(document.body.textContent).not.toContain('Custom');
  });

  it('asks for any other days in a sheet and applies them on Show these days', () => {
    const today = businessToday();
    expect(today).toBe('2026-10-29');
    render(<Harness start={{ from: today, to: today }} />);
    const sheet = otherDays();
    fireEvent.change(within(sheet).getByLabelText('From'), { target: { value: daysBefore(today, 4) } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Show these days' }));
    expect(screen.queryByLabelText('From')).toBeNull();
    expect(now()).toBe('25 to 29 Oct');
  });

  it('takes one step of the history from its choices to its dates, so one Back closes them and no step is left', async () => {
    window.history.replaceState({ __TSR_index: 1, at: 'the page' }, '');
    render(<Harness start={{ from: '2026-10-01', to: '2026-10-29' }} />);
    const before = window.history.length;
    otherDays();
    expect(window.history.length).toBe(before + 1);
    await new Promise((done) => setTimeout(done, 20));
    expect(screen.getByRole('dialog', { name: 'Choose the days' })).toBeTruthy();
    window.history.back();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(window.history.state).toEqual({ __TSR_index: 1, at: 'the page' });
  });

  // Review of #559: All sales and the movements of an item start with every day, and a choice goes back to it.
  it('shows an open start as every day and goes back to it', () => {
    function Open() {
      const [range, setRange] = useState({ from: '', to: businessToday() });
      return <PeriodButton from={range.from} to={range.to} onChange={setRange} openStart />;
    }
    render(<Open />);
    expect(now()).toBe('Every day');
    takeDays('Today');
    expect(now()).toBe('Today');
    takeDays('Every day');
    expect(now()).toBe('Every day');
  });
});

// Issue #1507: a list deep in the page keeps its own days, and their button still stands beside the page's one title.
describe('the days of a list further down the page', () => {
  const days = <PageDays from="2026-10-29" to="2026-10-29" onChange={() => undefined} tools={<button type="button">Totals</button>} />;

  it('stand beside the title with the icon buttons after them, and go when the list goes', () => {
    const page = (list: boolean) => (
      <ReportToolsPlace>
        <PlacedTitle title="Test list" />
        <section>{list && <>{days}<ReportTool><button type="button">Group by</button></ReportTool></>}</section>
      </ReportToolsPlace>
    );
    const { rerender } = render(page(true));
    const head = document.querySelector('.page-title') as HTMLElement;
    expect(within(head).getAllByRole('button').map((b) => b.textContent)).toEqual(['Today', 'Totals', 'Group by']);
    expect(document.querySelector('section')?.textContent).toBe('');
    rerender(page(false));
    expect(document.querySelector('.page-title-controls')).toBeNull();
  });

  it('stand where they are drawn on a page with no such place', () => {
    render(<main>{days}</main>);
    expect(document.querySelector('main > .rh-row .rh-days')?.textContent).toBe('Today');
  });
});

// Issue #1249 (an iPhone on Business evaluation): opening the days focused From, so iOS opened its calendar over the sheet at once and hid
// which day was being chosen. Now no date field takes focus on open, the quick choices fill both days, and From after To is said
// under From when the field is left or Show these days is pressed, never on a change.
describe('the days sheet (#1249)', () => {
  const openDates = (start = { from: '2026-10-01', to: '2026-10-29' }) => {
    render(<Harness start={start} />);
    return otherDays();
  };

  it('focuses the first quick choice on open, never a date field', () => {
    const sheet = openDates();
    expect(document.activeElement?.matches('input[type="date"]')).toBe(false);
    expect(sheet.querySelector('input[type="date"]:focus')).toBeNull();
    expect(document.activeElement).toBe(within(sheet).getByRole('button', { name: 'Today' }));
  });

  it('shows From and To labelled above their boxes, each day in words, prefilled with the days in force', () => {
    const sheet = openDates();
    expect((within(sheet).getByLabelText('From') as HTMLInputElement).value).toBe('2026-10-01');
    expect((within(sheet).getByLabelText('To') as HTMLInputElement).value).toBe('2026-10-29');
    expect(within(sheet).getByText('1 Oct 2026')).toBeTruthy();
    expect(within(sheet).getByText('29 Oct 2026')).toBeTruthy();
  });

  it('knows the quick choices, both ends counted', () => {
    expect(quickChoices('2026-10-29')).toEqual([
      { label: 'Today', from: '2026-10-29', to: '2026-10-29' },
      { label: 'Yesterday', from: '2026-10-28', to: '2026-10-28' },
      { label: 'Last 7 days', from: '2026-10-23', to: '2026-10-29' },
      { label: 'This month', from: '2026-10-01', to: '2026-10-29' },
      { label: 'Last month', from: '2026-09-01', to: '2026-09-30' },
      { label: 'This year', from: '2026-01-01', to: '2026-10-29' },
    ]);
    // Across a year end, Last month is December of the year before.
    expect(quickChoices('2027-01-05')[4]).toEqual({ label: 'Last month', from: '2026-12-01', to: '2026-12-31' });
  });

  it('fills both days with one tap of a quick choice, marks it, and applies on Show these days', () => {
    const sheet = openDates();
    const lastMonth = within(sheet).getByRole('button', { name: 'Last month' });
    fireEvent.click(lastMonth);
    expect(lastMonth.getAttribute('aria-pressed')).toBe('true');
    expect((within(sheet).getByLabelText('From') as HTMLInputElement).value).toBe('2026-09-01');
    expect((within(sheet).getByLabelText('To') as HTMLInputElement).value).toBe('2026-09-30');
    expect(within(sheet).getAllByRole('button', { name: 'Show these days' })).toHaveLength(1);
    fireEvent.click(within(sheet).getByRole('button', { name: 'Show these days' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Days: Last month' })).toBeTruthy();
  });

  it('says From after To under From on leave, not on the change, and clears it once right', () => {
    const sheet = openDates();
    const from = within(sheet).getByLabelText('From') as HTMLInputElement;
    fireEvent.change(from, { target: { value: '2026-10-29' } });
    fireEvent.change(within(sheet).getByLabelText('To'), { target: { value: '2026-10-20' } });
    expect(within(sheet).queryByText('From must not be after To.')).toBeNull();
    fireEvent.blur(from);
    const said = within(sheet).getByText('From must not be after To.');
    expect(said.getAttribute('role')).toBe('alert');
    expect(from.getAttribute('aria-invalid')).toBe('true');
    expect(from.getAttribute('aria-describedby')).toBe(said.id);
    fireEvent.change(from, { target: { value: '2026-10-10' } });
    expect(within(sheet).queryByText('From must not be after To.')).toBeNull();
    expect(from.getAttribute('aria-invalid')).toBeNull();
  });

  it('says From after To on Show these days and keeps the sheet open', () => {
    const sheet = openDates();
    fireEvent.change(within(sheet).getByLabelText('From'), { target: { value: '2026-10-29' } });
    fireEvent.change(within(sheet).getByLabelText('To'), { target: { value: '2026-10-20' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Show these days' }));
    expect(within(sheet).getByText('From must not be after To.')).toBeTruthy();
    expect(screen.getByRole('dialog')).toBe(sheet);
  });

  // Review of #1249: desktop Chrome and Edge open the calendar only from its icon, which the face hides, so a mouse click opens
  // it by showPicker; a touch tap is left to the browser, and a browser that refuses showPicker leaves the field as it was.
  it('opens the calendar on a mouse click of From, not on a touch tap, and survives a refused picker', () => {
    const pointer = { fine: true };
    vi.stubGlobal('matchMedia', (media: string) => ({ matches: pointer.fine && media === '(pointer: fine)', media, addEventListener: () => undefined, removeEventListener: () => undefined }));
    try {
      const sheet = openDates();
      const from = within(sheet).getByLabelText('From') as HTMLInputElement;
      const showPicker = vi.fn();
      from.showPicker = showPicker;
      expect(showPicker).not.toHaveBeenCalled();
      fireEvent.click(from);
      expect(showPicker).toHaveBeenCalledTimes(1);
      pointer.fine = false;
      fireEvent.click(from);
      expect(showPicker).toHaveBeenCalledTimes(1);
      pointer.fine = true;
      from.showPicker = () => {
        throw new DOMException('Not allowed', 'NotAllowedError');
      };
      expect(() => fireEvent.click(from)).not.toThrow();
      expect(from.value).toBe('2026-10-01');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps the day on the box while a day is half typed', () => {
    const sheet = openDates();
    const from = within(sheet).getByLabelText('From') as HTMLInputElement;
    // Chromium reports an empty value with badInput set while only some of the day is typed.
    Object.defineProperty(from, 'validity', { configurable: true, value: { badInput: true } });
    fireEvent.change(from, { target: { value: '' } });
    expect(within(sheet).getByText('1 Oct 2026')).toBeTruthy();
    expect(within(sheet).queryByText('No day chosen')).toBeNull();
  });

  it('presses only the first matching quick choice: on the 1st of a month Today, not This month', () => {
    vi.setSystemTime(new Date('2026-10-31T22:00:00Z'));
    try {
      expect(businessToday()).toBe('2026-11-01');
      const sheet = openDates({ from: '2026-11-01', to: '2026-11-01' });
      expect(within(sheet).getByRole('button', { name: 'Today' }).getAttribute('aria-pressed')).toBe('true');
      expect(within(sheet).getByRole('button', { name: 'This month' }).getAttribute('aria-pressed')).toBe('false');
      expect(within(sheet).getAllByRole('button', { pressed: true })).toHaveLength(1);
    } finally {
      vi.setSystemTime(new Date('2026-10-28T22:00:00Z'));
    }
  });

  it('closes on Escape', () => {
    openDates();
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
