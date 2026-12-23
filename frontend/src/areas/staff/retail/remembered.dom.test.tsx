// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import { periodName, reportChoices } from '../../../app/ui/ReportHead';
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
    act(() => result.current.set({ from: '2026-12-08', to: '2026-12-14' }));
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
