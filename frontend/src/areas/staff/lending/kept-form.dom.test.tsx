// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import { LendingApiContext } from '../../../api/lending-context';
import { FormError } from '../../../api/lending-forms';
import { createCollateralMock, createMembersMock } from '../../../api/members-mock';
import { router as appRouter } from '../../../app/router';
import { hasUnsavedWork } from '../../../app/unsaved-work';
import { StaffContext } from '../context';
import { KEPT_FOR_MS, dropKeptFor, keptKey, writeKept } from './kept-form';
import { MemberForm } from './member-form';
import { blankMember } from './member-state';

// An unfinished new member kept on the phone (issue #1013, ADR-137): saved while typing, offered again after a reload, removed on
// save, on Start again, on sign-out and after 24 hours, kept apart per person, and held against the app's own update. The new
// loan application behaves the same and is tested in application.dom.test.tsx. All names, numbers and IDs are fabricated.

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const BRANCH = '00000000-0000-4000-8000-0000000000b1';
const staff = (id: string): Me => ({
  user_id: id, full_name: 'Test Officer 01', kind: 'staff', all_branches: false,
  permissions: ['lending.members.read', 'lending.members.create', 'lending.members.update'],
  branches: [{ id: BRANCH, code: 'BR1', name: 'Test Branch A' }],
});
const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff/lending/members/new'] }) });
const KEY = keptKey(window.location.host, 'u1', 'member');

function mount(who: Me = staff('u1'), onSaved?: () => void, mock = createMembersMock()) {
  render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <LendingApiContext.Provider value={{ members: mock.api, collateral: createCollateralMock().api }}>
          <StaffContext.Provider value={{ me: who, branch: BRANCH }}>
            <MemberForm onSaved={onSaved} />
          </StaffContext.Provider>
        </LendingApiContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>,
  );
  return mock;
}

const type = (label: RegExp | string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const fill = () => {
  type(/^Full name/, 'Test Borrower 99');
  type(/^Phone number/, '0700000099');
  type(/^National ID number/, 'CM000000000099');
};
const kept = () => localStorage.getItem(KEY);
const keptText = async () => {
  await waitFor(() => expect(kept()).toContain('Test Borrower 99'), { timeout: 2000 });
  return kept() ?? '';
};
const offer = () => screen.queryByTestId('kept-form-offer');

describe('keeping the new member form', () => {
  it('writes what is typed after a short pause, and nothing for a form nobody has typed in', async () => {
    mount();
    await new Promise((r) => setTimeout(r, 700));
    expect(kept()).toBeNull();
    fill();
    // Not at once: the pause lets a burst of keys make one write.
    expect(kept()).toBeNull();
    expect(JSON.parse(await keptText())).toMatchObject({ draft: { fullName: 'Test Borrower 99', phone: '0700000099', nationalId: 'CM000000000099' } });
  });

  it('keeps the draft when the page is hidden, at once, since a phone may discard a page that went to the camera', async () => {
    mount();
    fill();
    expect(kept()).toBeNull();
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    delete (document as { visibilityState?: unknown }).visibilityState;
    expect(kept()).toContain('Test Borrower 99');
  });

  it('keeps the draft when the form closes, as a return to the home page does', () => {
    mount();
    fill();
    cleanup();
    expect(kept()).toContain('Test Borrower 99');
  });

  it('offers the draft after a reload, with the time and what is not kept, and Continue puts it back', async () => {
    mount();
    fill();
    await keptText();
    cleanup();
    mount();
    expect(offer()).not.toBeNull();
    expect(screen.queryByLabelText(/^Full name/)).toBeNull();
    expect(offer()?.textContent).toMatch(/You have an unfinished new member from \d\d:\d\d\. Continue or start again\?/);
    expect(offer()?.textContent).toMatch(/ID photos are not kept/);
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(offer()).toBeNull();
    expect((screen.getByLabelText(/^Full name/) as HTMLInputElement).value).toBe('Test Borrower 99');
    expect((screen.getByLabelText(/^Phone number/) as HTMLInputElement).value).toBe('0700000099');
    expect((screen.getByLabelText(/^National ID number/) as HTMLInputElement).value).toBe('CM000000000099');
    // The draft is still there after Continue: it is the form's own now and is written again as it changes.
    expect(kept()).toContain('Test Borrower 99');
  });

  it('Start again removes the draft and shows a blank form', async () => {
    mount();
    fill();
    await keptText();
    cleanup();
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Start again' }));
    expect(offer()).toBeNull();
    expect(kept()).toBeNull();
    expect((screen.getByLabelText(/^Full name/) as HTMLInputElement).value).toBe('');
    await new Promise((r) => setTimeout(r, 700));
    expect(kept()).toBeNull();
  });

  it('removes the draft when the member is saved, and a closing form does not write it back', async () => {
    const saved = vi.fn();
    const mock = mount(staff('u1'), saved);
    fill();
    await keptText();
    fireEvent.click(screen.getByRole('button', { name: 'Save member' }));
    await waitFor(() => expect(saved).toHaveBeenCalled());
    expect(mock.calls.create).toHaveLength(1);
    expect(kept()).toBeNull();
    cleanup();
    expect(kept()).toBeNull();
  });

  it('removes the draft when a lost answer is found to have saved the member, and the closing form does not write it back', async () => {
    const mock = createMembersMock();
    mock.failNextCreate(new FormError('The upload did not reach the server.', 0, 'network'), true);
    mount(staff('u1'), undefined, mock);
    fill();
    await keptText();
    fireEvent.click(screen.getByRole('button', { name: 'Save member' }));
    expect(await screen.findByText(/already saved/i, undefined, { timeout: 2000 })).toBeTruthy();
    expect(mock.members).toHaveLength(1);
    expect(kept()).toBeNull();
    cleanup();
    expect(kept()).toBeNull();
  });

  it('removes the draft on sign-out', async () => {
    mount();
    fill();
    await keptText();
    cleanup();
    dropKeptFor('u1');
    expect(kept()).toBeNull();
    mount();
    expect(offer()).toBeNull();
  });

  // JUSTIFICATION-A3: the two tests review must-fix 1 and 4 of #1016 ask for; the old sign-out test only dropped after cleanup().
  it('keeps a form that is still open from writing itself back when the person signs out', async () => {
    mount();
    fill();
    await keptText();
    dropKeptFor('u1');
    expect(kept()).toBeNull();
    // The layout tears down and the form closes, and the page is hidden on the redirect: neither writes the draft back.
    window.dispatchEvent(new Event('pagehide'));
    cleanup();
    expect(kept()).toBeNull();
    // The next person to open the form on this key finds it usable again.
    mount();
    fill();
    await keptText();
  });

  it('keeps the time the draft was first written through later keys and Continue, so 24 hours is a hard limit', async () => {
    const first = Date.now() - 3 * 60 * 60_000;
    writeKept(localStorage, KEY, { ...blankMember(BRANCH), fullName: 'Test Borrower 99' }, first);
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    type(/^Phone number/, '0700000099');
    await waitFor(() => expect(kept()).toContain('0700000099'), { timeout: 2000 });
    expect(JSON.parse(kept() ?? '{}').at).toBe(first);
    cleanup();
    expect(JSON.parse(kept() ?? '{}').at).toBe(first);
  });

  it('forgets a draft after 24 hours and offers one kept just under', () => {
    writeKept(localStorage, KEY, { ...blankMember(BRANCH), fullName: 'Test Borrower 99' }, Date.now() - KEPT_FOR_MS - 1000);
    mount();
    expect(offer()).toBeNull();
    expect(kept()).toBeNull();
    cleanup();
    writeKept(localStorage, KEY, { ...blankMember(BRANCH), fullName: 'Test Borrower 99' }, Date.now() - KEPT_FOR_MS + 60_000);
    mount();
    expect(offer()).not.toBeNull();
  });

  it('never offers one person\'s draft to another person on the same phone', async () => {
    mount();
    fill();
    await keptText();
    cleanup();
    mount(staff('u2'));
    expect(offer()).toBeNull();
    expect(screen.getByLabelText(/^Full name/)).toBeTruthy();
  });

  it('does not carry over the tick that a shared phone is a different person', async () => {
    writeKept(localStorage, KEY, { ...blankMember(BRANCH), fullName: 'Test Borrower 99', confirmedNotDuplicate: true });
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(kept()).toContain('"confirmedNotDuplicate":false'));
  });

  it('holds the app\'s own update back while something is typed, and not once it is saved or the form closes', async () => {
    const saved = vi.fn();
    mount(staff('u1'), saved);
    expect(hasUnsavedWork()).toBe(false);
    fill();
    expect(hasUnsavedWork()).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Save member' }));
    await waitFor(() => expect(saved).toHaveBeenCalled());
    expect(hasUnsavedWork()).toBe(false);
    cleanup();
    mount();
    fill();
    expect(hasUnsavedWork()).toBe(true);
    cleanup();
    expect(hasUnsavedWork()).toBe(false);
  });

  it('keeps nothing for a form that changes a member', async () => {
    const mock = createMembersMock();
    render(
      <RouterContextProvider router={router}>
        <QueryClientProvider client={new QueryClient()}>
          <LendingApiContext.Provider value={{ members: mock.api, collateral: createCollateralMock().api }}>
            <StaffContext.Provider value={{ me: staff('u1'), branch: BRANCH }}>
              <MemberForm member={{ id: 'm1', branch_id: BRANCH, member_no: 'M000001', full_name: 'Test Holder 01', kyc_status: 'verified', status: 'active', id_type: 'nin', national_id: 'CM000000000001', version: 1 }} />
            </StaffContext.Provider>
          </LendingApiContext.Provider>
        </QueryClientProvider>
      </RouterContextProvider>,
    );
    type(/^Full name/, 'Test Holder 02');
    await new Promise((r) => setTimeout(r, 700));
    cleanup();
    expect(kept()).toBeNull();
  });
});
