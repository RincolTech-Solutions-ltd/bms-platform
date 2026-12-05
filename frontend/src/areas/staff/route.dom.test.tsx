// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../api/client';
import { mockMe } from '../../api/retail-mock';
import { saveBranch } from '../../auth/branch';
import { storedOrDefaultBranch } from './branch-picker';
import { PATIENT_LOADING_MS, usePatientFallbackProfile, usePatientLabel } from './route';

// Issue #1032's must-fix: a refresh that itself succeeded, with the profile read or the stock read still hanging
// past the patient backstop, must go on with what this phone already has, not only relabel the loader forever.
// `usePatientLabel`'s own timing is `connectivity.test.ts`'s and `session.test.ts`'s pattern (fake timers, the exact
// boundary); the real gate (StaffLayout, route.tsx) and the fixture that drives it in a real browser
// (offline-start.layout.test.ts) both call these same two hooks, so this proves the piece a Playwright wait cannot
// without spending real seconds on it.

const saved = vi.hoisted(() => ({ profile: null as Me | null }));
vi.mock('../../offline/offline-context', async (original) => ({
  ...(await original<typeof import('../../offline/offline-context')>()),
  lastProfile: async () => saved.profile,
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  saved.profile = null;
  window.localStorage.clear();
});

function Harness({ blocked, have }: { blocked: boolean; have: boolean }) {
  const { label, patient } = usePatientLabel(blocked);
  const fallback = usePatientFallbackProfile(patient, have);
  return <div data-testid="state">{JSON.stringify({ label, patient, fallback: fallback?.user_id ?? null })}</div>;
}

const state = () => JSON.parse(screen.getByTestId('state').textContent ?? '{}') as { label: string; patient: boolean; fallback: string | null };

describe('the patient backstop goes on with what is saved, not only a new label (issue #1032)', () => {
  it('asks for the saved profile only once patient, and only while there still is none', async () => {
    vi.useFakeTimers();
    saved.profile = mockMe('sales');
    render(<Harness blocked have={false} />);
    expect(state()).toMatchObject({ label: 'Loading', patient: false, fallback: null });
    await act(() => vi.advanceTimersByTimeAsync(PATIENT_LOADING_MS - 1));
    expect(state().patient).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(state().patient).toBe(true);
    expect(state().label).toBe('No internet. Opening what is saved on this phone.');
    expect(state().fallback).toBe(saved.profile.user_id);
  });

  it('never asks once a real profile already arrived', async () => {
    vi.useFakeTimers();
    saved.profile = mockMe('sales');
    render(<Harness blocked have={true} />);
    await act(() => vi.advanceTimersByTimeAsync(PATIENT_LOADING_MS));
    expect(state().fallback).toBeNull();
  });

  it('clears back to "Loading" and drops the fallback the moment blocked clears', async () => {
    vi.useFakeTimers();
    saved.profile = mockMe('sales');
    const { rerender } = render(<Harness blocked have={false} />);
    await act(() => vi.advanceTimersByTimeAsync(PATIENT_LOADING_MS));
    expect(state().patient).toBe(true);
    rerender(<Harness blocked={false} have={false} />);
    expect(state()).toMatchObject({ label: 'Loading', patient: false, fallback: null });
  });

  it('has nothing to go on with when this device never saved one: the fallback stays null', async () => {
    vi.useFakeTimers();
    saved.profile = null;
    render(<Harness blocked have={false} />);
    await act(() => vi.advanceTimersByTimeAsync(PATIENT_LOADING_MS));
    expect(state().fallback).toBeNull();
  });
});

describe('the branch to go on with once patient and the stock read still has not answered (issue #1032)', () => {
  const me = mockMe('sales');

  it('is the stored choice when there is one', () => {
    saveBranch(me.user_id ?? '', me.branches?.[1]?.id ?? '');
    expect(storedOrDefaultBranch(me)).toBe(me.branches?.[1]?.id);
  });

  it('is the same best guess initialBranch already makes with no stock information, with none stored', () => {
    expect(storedOrDefaultBranch(me)).toBe(me.default_branch_id);
  });
});
