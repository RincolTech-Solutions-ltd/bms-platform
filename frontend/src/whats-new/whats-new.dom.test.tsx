// @vitest-environment jsdom
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../api/client';
import { businessToday } from '../api/business-day';
import { mockMe } from '../api/retail-mock';
import { router as appRouter } from '../app/router';
import { StaffContext } from '../areas/staff/context';
import { WhatsNewPage } from '../areas/staff/whats-new';
import type { NewEntry } from './entries';
import { noteFirstVisit, unseen } from './seen';
import { WhatsNewLine } from './WhatsNewLine';

// Issue #1623: one quiet line on Home after an update that brought something for this person, gone for good once opened or closed; the
// list behind it; and nothing on a first visit, after an update that brought nothing, or for a person who may not do it.

const testRouter = (at: string) => createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: [at] }) });
const today = businessToday();
const news = (slug: string, over: Partial<NewEntry> = {}): NewEntry => ({ id: `${today}-${slug}`, date: today, text: `Test ${slug}.`, everyone: true, ...over });
const used = { welcome: { status: 'completed', version: 1 } };
const person = (over: Partial<Me> = {}) => ({ ...mockMe('admin'), user_id: 'u1', modules: ['retail'], tours: used, ...over }) as unknown as Me;
const FIRST = news('one');
const SECOND = news('two');

const shell = (me: Me, entries: NewEntry[], over = '') => (
  <RouterContextProvider router={testRouter('/staff')}>
    <StaffContext.Provider value={{ me, branch: null }}>
      <div className="nav-layout-main">
        {over && <p className="alert">{over}</p>}
        <main><WhatsNewLine me={me} entries={entries} /></main>
      </div>
    </StaffContext.Provider>
  </RouterContextProvider>
);
/** Home, as a person opens it. */
const open = (me: Me, entries: NewEntry[]) => {
  cleanup();
  noteFirstVisit(me);
  return render(shell(me, entries));
};
const line = () => screen.queryByTestId('whats-new-line')?.querySelector('p')?.textContent ?? null;

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('the line on Home', () => {
  it('is not there on the first visit ever, and is after the next update that brings something', () => {
    const me = person({ tours: {} });
    open(me, [FIRST]);
    expect(line()).toBeNull();
    // The welcome tour is done by now: the person is still new, and what the app had on the first day is no news.
    open(person(), [FIRST]);
    expect(line()).toBeNull();
    open(person(), [SECOND, FIRST]);
    expect(line()).toBe('New: Test two.');
  });

  it('a person who used the app before there was a list gets the newest change', () => {
    open(person(), [SECOND, FIRST]);
    expect(line()).toBe('New: Test two.');
    expect(screen.getByRole('link', { name: 'See what is new' }).getAttribute('href')).toBe('/staff/whats-new');
  });

  it('closed once it never comes back, also after an update without news, until there is something new', () => {
    open(person(), [FIRST]);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(line()).toBeNull();
    open(person(), [FIRST]);
    expect(line()).toBeNull();
    // One merged later under an earlier day is news all the same.
    open(person(), [FIRST, news('late', { id: '2026-12-01-late' })]);
    expect(line()).toBe('New: Test late.');
  });

  it('is gone once the list was opened, from anywhere', () => {
    render(<RouterContextProvider router={testRouter('/staff/whats-new')}><StaffContext.Provider value={{ me: person(), branch: null }}><WhatsNewPage entries={[FIRST]} /></StaffContext.Provider></RouterContextProvider>);
    open(person(), [FIRST]);
    expect(line()).toBeNull();
  });

  it('is of the person, not of the phone', () => {
    open(person(), [FIRST]);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    open(person({ user_id: 'u2' }), [FIRST]);
    expect(line()).toBe('New: Test one.');
  });

  it('says nothing of what the person may not do', () => {
    const profit = news('profit', { everyone: undefined, module: 'retail', needs: ['retail.profit.read'] });
    open(person({ permissions: ['retail.sale.create'] }), [profit]);
    expect(line()).toBeNull();
    open(person({ permissions: ['retail.sale.create'] }), [profit, FIRST]);
    expect(line()).toBe('New: Test one.');
    open(person({ user_id: 'u3', permissions: ['retail.profit.read'] }), [profit]);
    expect(line()).toBe('New: Test profit.');
  });

  it('comes last: not beside a notice, nor with a sheet open or a form in progress', () => {
    render(shell(person(), [FIRST], 'Your bill is due.'));
    expect(line()).toBeNull();
    const sheet = document.createElement('div');
    sheet.setAttribute('role', 'dialog');
    document.body.append(sheet);
    open(person(), [FIRST]);
    expect(line()).toBeNull();
    sheet.remove();
    sessionStorage.setItem('retail-draft-busy:sale', '1');
    open(person(), [FIRST]);
    expect(line()).toBeNull();
    sessionStorage.clear();
    open(person(), [FIRST]);
    expect(line()).not.toBeNull();
  });

  it('gives way when a notice comes, and is back only when Home opens again: it never pushes the page down', async () => {
    const { rerender } = open(person(), [FIRST]);
    await act(async () => rerender(shell(person(), [FIRST], 'Your bill is due.')));
    expect(line()).toBeNull();
    await act(async () => rerender(shell(person(), [FIRST])));
    expect(line()).toBeNull();
    open(person(), [FIRST]);
    expect(line()).not.toBeNull();
  });

  it('closed in one tab, it stays closed when a tab on the version before closes or opens its own list', () => {
    open(person(), [SECOND, FIRST]);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    cleanup();
    render(<RouterContextProvider router={testRouter('/staff/whats-new')}><StaffContext.Provider value={{ me: person(), branch: null }}><WhatsNewPage entries={[FIRST]} /></StaffContext.Provider></RouterContextProvider>);
    open(person(), [SECOND, FIRST]);
    expect(line()).toBeNull();
  });

  it('a phone that keeps nothing shows no line, since Close could not hold', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    open(person(), [FIRST]);
    expect(line()).toBeNull();
  });

  it('what it kept and cannot read counts as nothing kept', () => {
    localStorage.setItem('bms.whatsNew.u1', '{broken');
    expect(unseen('u1', ['a'])).toEqual(['a']);
  });
});

describe('the page What is new', () => {
  const page = (entries: NewEntry[], me = person()) => render(
    <RouterContextProvider router={testRouter('/staff/whats-new')}><StaffContext.Provider value={{ me, branch: null }}><WhatsNewPage entries={entries} /></StaffContext.Provider></RouterContextProvider>,
  );

  it('lists each change with its day, and leads to its screen when there is one', () => {
    page([{ ...SECOND, date: today, to: '/staff/notifications' }, FIRST]);
    const rows = screen.getAllByRole('listitem');
    expect(rows.map((row) => row.querySelector('.list-row-title')?.textContent)).toEqual(['Test two.', 'Test one.']);
    expect(rows[0]?.querySelector('a')?.getAttribute('href')).toBe('/staff/notifications');
    expect(rows[1]?.querySelector('a')).toBeNull();
    expect(rows[1]?.querySelector('.list-row-meta')?.textContent).toMatch(/^\d{1,2} [A-Z][a-z]{2} \d{4}$/);
  });

  it('says so when there is nothing for this person', () => {
    page([news('profit', { needs: ['retail.profit.read'] })], person({ permissions: ['retail.sale.create'] }));
    expect(screen.getByText(/^Nothing new right now\./)).toBeTruthy();
  });
});
