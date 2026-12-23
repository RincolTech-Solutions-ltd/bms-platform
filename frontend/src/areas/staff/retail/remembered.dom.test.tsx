// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import { PeriodPicker } from '../../../app/ui/PeriodPicker';
import { PeriodButton, periodName, reportChoices } from '../../../app/ui/ReportHead';
import { StaffContext } from '../context';
import { useRemembered, useReportDays } from './remembered';

// The choices of a report kept for each person on this phone (issue #1410): a choice of days by its name, so it follows today, never
// days picked by hand, and never another person's.

const as = (user: string) => ({ wrapper: ({ children }: { children: ReactNode }) => <StaffContext.Provider value={{ me: { user_id: user } as Me, branch: null }}>{children}</StaffContext.Provider> });
const OPTIONS = [{ value: 10 }, { value: 20 }];

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-14T09:00:00Z'));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('the days of a report', () => {
  it('are kept by their name, so the next day they have moved on, and only for that person', () => {
    const { result } = renderHook(() => useReportDays('test', 'Last 30 days'), as('one'));
    expect(result.current).toMatchObject({ from: '2026-11-15', to: '2026-12-14' });
    act(() => result.current.set({ from: '2026-12-08', to: '2026-12-14' }, 'Last 7 days'));
    vi.setSystemTime(new Date('2026-12-15T09:00:00Z'));
    expect(renderHook(() => useReportDays('test', 'Last 30 days'), as('one')).result.current).toMatchObject({ from: '2026-12-09', to: '2026-12-15' });
    expect(renderHook(() => useReportDays('test', 'Last 30 days'), as('two')).result.current).toMatchObject({ from: '2026-11-16', to: '2026-12-15' });
  });

  it('picked by hand show, and are not kept', () => {
    const { result } = renderHook(() => useReportDays('test', 'This week'), as('one'));
    act(() => result.current.set({ from: '2026-12-02', to: '2026-12-05' }));
    expect(result.current).toMatchObject({ from: '2026-12-02', to: '2026-12-05' });
    expect(localStorage.length).toBe(0);
  });

  it('are kept by the name that was tapped where two choices are the same days: the 1st of a month, a Monday, 1 January', () => {
    for (const [first, next, name, from] of [
      ['2026-12-01', '2026-12-02', 'This month', '2026-12-01'], ['2026-12-14', '2026-12-15', 'This week', '2026-12-14'],
      ['2026-12-07', '2026-12-08', 'This month', '2026-12-01'], ['2027-01-01', '2027-01-02', 'This year', '2027-01-01'],
    ] as const) {
      localStorage.clear();
      vi.setSystemTime(new Date(`${first}T09:00:00Z`));
      const { result, unmount } = renderHook(() => useReportDays('test', 'Last 30 days'), as('one'));
      act(() => result.current.set({ from, to: first }, name));
      expect(result.current.name).toBe(name);
      unmount();
      vi.setSystemTime(new Date(`${next}T09:00:00Z`));
      expect(renderHook(() => useReportDays('test', 'Last 30 days'), as('one')).result.current, name).toMatchObject({ from, to: next, name });
    }
  });

  it('picked by hand that happen to be a choice are still days, and are not kept', () => {
    const { result } = renderHook(() => useReportDays('test', 'Last 30 days'), as('one'));
    act(() => result.current.set({ from: '2026-12-14', to: '2026-12-14' }));
    expect(result.current).toMatchObject({ from: '2026-12-14', name: undefined });
    expect(localStorage.length).toBe(0);
  });

  it('say the choice tapped in the button and send its name, on a Monday too', () => {
    const taken = vi.fn();
    const page = render(<PeriodButton from="2026-11-15" to="2026-12-14" onChange={taken} />);
    fireEvent.click(screen.getByRole('button', { name: 'Days: Last 30 days' }));
    fireEvent.click(screen.getByRole('button', { name: 'This week' }));
    expect(taken).toHaveBeenLastCalledWith({ from: '2026-12-14', to: '2026-12-14' }, 'This week');
    page.rerender(<PeriodButton from="2026-12-14" to="2026-12-14" onChange={taken} />);
    expect(screen.getByRole('button', { name: 'Days: This week' })).toBeTruthy();
    page.unmount();
    render(<PeriodPicker from="2026-12-14" to="2026-12-14" onChange={taken} named="This week" />);
    expect(screen.getByRole('radio', { name: 'This week' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('radio', { name: 'This month' }));
    expect(taken).toHaveBeenLastCalledWith({ from: '2026-12-01', to: '2026-12-14' }, 'This month');
  });

  it('are named as they are', () => {
    expect(periodName('2026-12-08', '2026-12-14', '2026-12-14')).toBe('Last 7 days');
    expect(periodName('', '2026-12-14', '2026-12-14')).toBe('Every day');
    expect(periodName('2026-12-02', '2026-12-05', '2026-12-14')).toBe('2 to 5 Dec');
    expect(periodName('2026-11-28', '2026-12-05', '2026-12-14')).toBe('28 Nov to 5 Dec');
    expect(periodName('2025-12-28', '2026-12-05', '2026-12-14')).toBe('28 Dec 2025 to 5 Dec 2026');
    for (const c of reportChoices('2026-12-14')) expect(c.from <= c.to && c.to <= '2026-12-14', c.label).toBe(true);
  });
});

it('keeps a choice for the person who took it, and drops one that is no longer offered', () => {
  const { result } = renderHook(() => useRemembered('test.top', 10, OPTIONS), as('one'));
  act(() => result.current[1](20));
  expect(renderHook(() => useRemembered('test.top', 10, OPTIONS), as('one')).result.current[0]).toBe(20);
  expect(renderHook(() => useRemembered('test.top', 10, OPTIONS), as('two')).result.current[0]).toBe(10);
  expect(renderHook(() => useRemembered('test.top', 10, [{ value: 10 }]), as('one')).result.current[0]).toBe(10);
});
