// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, notifyManager } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readEvents, type AskAnswer, type AskQuestion, type AskStatus, type AskWork } from '../../../api/ask-business';

// Ask your business (issue #1393, ADR-220, FR-AIA-18 to FR-AIA-23): the box with questions to begin with, the work with its ticks,
// the answer with its figure and lines that open the loan they speak of, answers still there after Back, a follow-up in the same
// conversation, a name to choose, an answer marked as wrong, and the plain word when it is off, used up or cannot be reached. The
// server is a mock; names and amounts are invented.

const server = vi.hoisted(() => ({ status: vi.fn(), ask: vi.fn(), wrong: vi.fn() }));
const staff = vi.hoisted(() => ({ branch: 'all' as string | null, me: { user_id: 'u-1' } }));

vi.mock('../../../api/ask-business', async (original) => {
  const real = await original<typeof import('../../../api/ask-business')>();
  return { ...real, askBusiness: server };
});

vi.mock('../context', async (original) => {
  const real = await original<typeof import('../context')>();
  return { ...real, useOptionalStaff: () => staff };
});

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return {
    ...real,
    Link: ({ children, to, params, search, className }: { children: unknown; to: string; params?: Record<string, string>; search?: Record<string, string>; className?: string }) => {
      const path = Object.entries(params ?? {}).reduce((at, [k, v]) => at.replace(`$${k}`, v), to);
      return <a className={className} href={search ? `${path}?${new URLSearchParams(search)}` : path}>{children as never}</a>;
    },
  };
});

const { AskBusiness, UNDO_MS, sidesClass } = await import('./ask-business');

const LOAN = '55555555-5555-4555-8555-555555555555';

const on: AskStatus = { on: true, reason: null, text: null, left: 40, examples: ['How is my business doing?', 'Who should I call first today?'], covers: 'All your branches' };

const answer = (over: Partial<AskAnswer> = {}): AskAnswer => ({
  kind: 'answered',
  question_id: 'q-1',
  conversation_id: 'c-1',
  figure: 'UGX 910,000 late',
  covers: 'All your branches',
  lines: [
    { text: '3 of your 9 running loans are late: UGX 910,000, or 12% of what is owed on the 9.', rows: [], link: { screen: 'late' } },
    { text: 'Call these first, the most late money on top:', call: true, rows: [{ text: 'Test Borrower 01: UGX 650,000 late, the oldest by 12 days', link: { screen: 'loan', id: LOAN } }], link: null },
    { text: 'You could say to Test Borrower 01: "Good day. When can you pay?"', copy: 'Good day. When can you pay?', rows: [], link: { screen: 'loan', id: LOAN } },
  ],
  step: { text: 'Call Test Borrower 01 today and agree a day to pay.', link: { screen: 'loan', id: LOAN } },
  notes: ['From your records now. Penalties are not counted in what is owed. Check before you act.'],
  next: ['Is late money growing?', 'Who has not paid this month?'],
  left: 39,
  ...over,
});

let client: QueryClient;

function show(place: 'home' | 'insights' = 'insights') {
  return render(<QueryClientProvider client={client}><AskBusiness place={place} /></QueryClientProvider>);
}

const box = () => screen.getByRole('textbox') as HTMLInputElement;

async function type(text: string) {
  fireEvent.change(await screen.findByRole('textbox'), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
}

/** An answer that comes when the test says so. */
function later() {
  let give: (a: AskAnswer) => void = () => {};
  let fail: (e: Error) => void = () => {};
  let work: (w: AskWork) => void = () => {};
  let signal: AbortSignal | undefined;
  server.ask.mockImplementationOnce((_: AskQuestion, onWork: (w: AskWork) => void, s: AbortSignal) => {
    work = onWork;
    signal = s;
    return new Promise<AskAnswer>((resolve, reject) => { give = resolve; fail = reject; });
  });
  return { give: (a: AskAnswer) => act(async () => give(a)), fail: (e: Error) => act(async () => fail(e)), work: (w: AskWork) => act(async () => work(w)), signal: () => signal };
}

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  staff.branch = 'all';
  staff.me = { user_id: 'u-1' };
  localStorage.clear();
  server.status.mockResolvedValue(on);
  server.ask.mockResolvedValue(answer());
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

describe('Ask your business', () => {
  it('begins with questions that fit the business, and a tap asks one', async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Who should I call first today?' }));
    expect(await screen.findByRole('heading', { name: /Who should I call first today\?/ })).toBeTruthy();
    expect(server.ask.mock.calls[0]?.[0]).toEqual({ question: 'Who should I call first today?', conversation_id: undefined, chosen: undefined, branch_id: undefined });
    // They have done their work.
    expect(screen.queryByRole('list', { name: 'Questions to begin with' })).toBeNull();
  });

  it('is one line on Home until the person goes to it', async () => {
    show('home');
    expect(await screen.findByRole('textbox', { name: 'Ask your business' })).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Questions to begin with' })).toBeNull();
    fireEvent.focus(box());
    expect(screen.getByRole('list', { name: 'Questions to begin with' })).toBeTruthy();
  });

  it('ticks each lookup that is finished, once, and shows the figure over the lines', async () => {
    const one = later();
    show();
    await type('who is late');
    await one.work({ text: 'Looking at late loans' });
    expect(screen.getByText('Looking at late loans...')).toBeTruthy();
    expect(screen.queryByText('Looked at late loans')).toBeNull();
    await one.work({ done: 'Looked at late loans' });
    expect(screen.getByText('Looked at late loans').className).toBe('ask-work-done');
    // Another that could not be read is said while it is tried, and gets no tick.
    await one.work({ text: 'Comparing the months' });
    await one.work({ text: 'Going through what was found' });
    await one.work({ done: 'Looked at late loans' });
    expect(document.querySelectorAll('.ask-work-done')).toHaveLength(1);
    expect(screen.queryByText(/months/)).toBeNull();
    // One announcement at a time, of what goes on now.
    expect(screen.getAllByRole('status')[0]?.textContent).toBe('Going through what was found');
    await one.give(answer());
    const shown = within(await screen.findByRole('article', { name: 'Answer to: who is late' }));
    expect(shown.getByText('910,000')).toBeTruthy();
    expect(shown.getByRole('link', { name: /3 of your 9 running loans are late/ }).getAttribute('href')).toContain('/staff/insights?rows=');
    expect(shown.getByRole('link', { name: /^Test Borrower 01: UGX 650,000 late.*Open$/ }).getAttribute('href')).toBe(`/staff/lending/loans/${LOAN}`);
    expect(shown.getByRole('link', { name: /^Call Test Borrower 01/ }).getAttribute('href')).toBe(`/staff/lending/loans/${LOAN}`);
    expect(screen.queryByText('Looked at late loans')).toBeNull();
    await waitFor(() => expect(document.activeElement?.className).toBe('ask-question'));
  });

  it('goes to the newest answer once it is drawn, however late that is', async () => {
    // A slow phone: what the memory holds reaches the screen a while after the answer came.
    notifyManager.setScheduler((run) => setTimeout(run, 40));
    try {
      show();
      for (const question of ['who is late', 'who owes the most']) {
        await type(question);
        await screen.findByRole('article', { name: `Answer to: ${question}` });
        await waitFor(() => expect(document.activeElement?.textContent).toContain(question.slice(1)));
        expect(document.activeElement?.className).toBe('ask-question');
      }
    } finally {
      notifyManager.setScheduler((run) => setTimeout(run, 0));
    }
  });

  it('shows two periods as a small table, each named once, with the way to the page under it', async () => {
    server.ask.mockResolvedValueOnce(answer({
      figure: 'UGX 700,000 owed to you',
      lines: [{
        text: 'This is what you made:',
        table: { currency: 'UGX', heads: ['2025 up to 23 December', '2026 up to 23 December'], rows: [{ label: 'Earned', amounts: ['872,156', '42,411,145'] }, { label: 'Left over', amounts: ['-127,844', '40,411,145'] }] },
        rows: [{ text: 'Main reason: interest collected rose by UGX 41,538,989', link: null }],
        link: { screen: 'performance' },
      }],
    }));
    show();
    await type('compare 2025 with 2026');
    const table = within(await screen.findByRole('table', { name: 'This is what you made:' }));
    expect(table.getAllByRole('columnheader').map((c) => c.textContent)).toEqual(['UGX', '2025 up to 23 December', '2026 up to 23 December']);
    expect(table.getByRole('row', { name: /^Earned/ }).textContent).toBe('Earned872,15642,411,145');
    expect(table.getAllByText(/up to 23 December/)).toHaveLength(2);
    expect(screen.getByText(/^Main reason/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open How my lending is doing' }).getAttribute('href')).toBe('/staff/lending/performance');
    // One fact beside the large amount.
    expect(document.querySelector('.ask-figure')?.textContent).toBe('UGX 700,000 owed to you');
  });

  it('lays a table out by its longest amount', () => {
    const of = (heads: number, ...amounts: string[]) => sidesClass({ currency: 'UGX', heads: Array.from({ length: heads }, (_, i) => `${i}`), rows: [{ label: 'Earned', amounts }] });
    expect(of(2, '872,156', '-42,411,145')).toBe('ask-sides');
    expect(of(2, '1', '1,242,411,145')).toBe('ask-sides ask-sides-under');
    expect(of(2, '1', '-1,242,411,145')).toBe('ask-sides ask-sides-under ask-sides-long');
    expect(of(3, '1', '842,411,145', '2')).toBe('ask-sides ask-sides-under ask-sides-three');
    expect(of(3, '1', '-842,411,145', '2')).toBe('ask-sides ask-sides-lines');
  });

  it('keeps the answers and the conversation while a loan is open', async () => {
    const page = show();
    await type('who is late');
    await screen.findByRole('article', { name: 'Answer to: who is late' });
    page.unmount();
    show();
    expect(await screen.findByRole('article', { name: 'Answer to: who is late' })).toBeTruthy();
    await type('what should I tell him');
    await screen.findByRole('article', { name: 'Answer to: what should I tell him' });
    expect(server.ask.mock.calls[1]?.[0]).toMatchObject({ question: 'what should I tell him', conversation_id: 'c-1' });
    expect(screen.getAllByRole('article').map((a) => a.getAttribute('aria-label'))).toEqual(['Answer to: what should I tell him', 'Answer to: who is late']);
    // Each says when it was asked.
    expect(screen.getAllByText(/^All your branches, asked at \d\d:\d\d$/)).toHaveLength(2);
    // In memory alone, and gone with the sign out that clears it.
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain('late');
    act(() => client.clear());
  });

  it('shows nobody the answers of another person', async () => {
    const first = show();
    await type('who is late');
    await screen.findByRole('article', { name: 'Answer to: who is late' });
    first.unmount();
    // Another person at the same phone, the app not loaded again.
    staff.me = { user_id: 'u-2' };
    show();
    await screen.findByRole('textbox');
    expect(screen.queryByRole('article')).toBeNull();
    expect(document.body.textContent).not.toContain('Test Borrower');
    await type('what is due');
    expect(server.ask.mock.calls[1]?.[0]).toMatchObject({ conversation_id: undefined });
  });

  it('writes nothing back once the session has cleared what was kept', async () => {
    const page = show();
    fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'how is Test Borrower 01 paying' } });
    act(() => client.clear());
    page.unmount();
    expect(JSON.stringify(client.getQueryCache().getAll().map((q) => q.state.data))).not.toContain('Test Borrower');
  });

  it('drops the answers of an earlier day, and clears those of today on request', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-23T18:00:00Z') });
    const evening = show();
    await type('who is late');
    await screen.findByRole('article', { name: 'Answer to: who is late' });
    evening.unmount();
    vi.setSystemTime(new Date('2026-12-24T06:00:00Z'));
    show();
    await screen.findByRole('textbox');
    expect(screen.queryByRole('article')).toBeNull();
    await type('what is due');
    await screen.findByRole('article', { name: 'Answer to: what is due' });
    // A new day is a new conversation.
    expect(server.ask.mock.calls[1]?.[0]).toMatchObject({ conversation_id: undefined });
    fireEvent.click(await screen.findByRole('button', { name: 'Clear the answers' }));
    await waitFor(() => expect(screen.queryByRole('article')).toBeNull());
    vi.useRealTimers();
  });

  it('opens again as soon as the server says so, whatever the last answer was', async () => {
    server.ask.mockResolvedValueOnce(answer({ kind: 'refused', reason: 'daily_limit', question_id: null, figure: null, before: 'Your business has used all its questions for today.', lines: [], step: null, notes: [], next: [], left: 0 }));
    const late = show();
    await type('who is late');
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
    late.unmount();
    // The next morning the server has 40 left.
    await act(async () => void (await client.invalidateQueries({ queryKey: ['advisor', 'ask'] })));
    show();
    expect(await screen.findByRole('textbox')).toBeTruthy();
    expect(screen.queryByText(/questions? left today/)).toBeNull();
  });

  it('puts the question back when the person left before it was answered', async () => {
    const one = later();
    const page = show();
    await type('who is late in Lakeside');
    await waitFor(() => expect(one.signal()).toBeDefined());
    page.unmount();
    expect(one.signal()?.aborted).toBe(true);
    show();
    await screen.findByRole('textbox');
    expect(box().value).toBe('who is late in Lakeside');
  });

  it('keeps the box and the answer on its way while the branch at the top changes', async () => {
    const one = later();
    const page = show();
    await type('who is late');
    let settle: (s: AskStatus) => void = () => {};
    server.status.mockReturnValue(new Promise<AskStatus>((resolve) => { settle = resolve; }));
    staff.branch = 'b-2';
    page.rerender(<QueryClientProvider client={client}><AskBusiness place="insights" /></QueryClientProvider>);
    await waitFor(() => expect(server.status).toHaveBeenCalledWith('b-2'));
    expect(screen.getByRole('textbox')).toBeTruthy();
    // Not known yet for the new branch, so not said.
    expect(screen.queryByText(/^Answers are about/)).toBeNull();
    await one.give(answer());
    expect(await screen.findByRole('article', { name: 'Answer to: who is late' })).toBeTruthy();
    await act(async () => settle({ ...on, covers: 'Lakeside Trellin' }));
    expect(await screen.findByText('Answers are about: Lakeside Trellin')).toBeTruthy();
  });

  it('follows the branch chosen at the top and says what the answers are about', async () => {
    staff.branch = 'b-2';
    server.status.mockResolvedValue({ ...on, covers: 'Lakeside Trellin' });
    server.ask.mockResolvedValue(answer({ covers: 'Lakeside Trellin', lines: [{ text: '1 of your 4 running loans at Lakeside Trellin is late: UGX 10,000, or 1% of what is owed on the 4.', rows: [], link: { screen: 'late', branch_id: 'b-2' } }] }));
    show();
    expect(await screen.findByText('Answers are about: Lakeside Trellin')).toBeTruthy();
    expect(server.status).toHaveBeenCalledWith('b-2');
    await type('who is late');
    const shown = within(await screen.findByRole('article', { name: 'Answer to: who is late' }));
    expect(server.ask.mock.calls[0]?.[0]).toMatchObject({ branch_id: 'b-2' });
    expect(shown.getByText(/^Lakeside Trellin, asked at/)).toBeTruthy();
    // The list opens on the loans that were counted.
    expect(new URL(shown.getByRole('link', { name: /1 of your 4/ }).getAttribute('href') as string, 'https://x.test').searchParams.get('rows')).toContain('"branchIds":["b-2"]');
  });

  it('offers two questions that go on from the answer', async () => {
    show();
    await type('who is late');
    fireEvent.click(await screen.findByRole('button', { name: 'Is late money growing?' }));
    await waitFor(() => expect(server.ask.mock.calls[1]?.[0]).toMatchObject({ question: 'Is late money growing?', conversation_id: 'c-1' }));
  });

  it('copies a message made ready, and says so when the phone will not', async () => {
    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('no'));
    vi.stubGlobal('navigator', { ...navigator, onLine: true, clipboard: { writeText } });
    show();
    await type('who is late');
    fireEvent.click(await screen.findByRole('button', { name: 'Copy the message' }));
    expect(await screen.findByText('Copied. Paste it into a message.')).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith('Good day. When can you pay?');
    fireEvent.click(screen.getByRole('button', { name: 'Copy the message' }));
    expect(await screen.findByText(/Your phone would not copy it/)).toBeTruthy();
    vi.unstubAllGlobals();
  });

  it('asks for a question only when Ask is tapped with nothing typed, never while an answer is on its way', async () => {
    const wait = later();
    show();
    const field = (await screen.findByRole('textbox')) as HTMLInputElement;
    field.focus();
    fireEvent.change(field, { target: { value: 'who is late' } });
    const button = screen.getByRole('button', { name: 'Ask' });
    fireEvent.blur(field);
    fireEvent.click(button);
    expect(field.value).toBe('');
    fireEvent.blur(field);
    expect(screen.queryByText('Type your question, in your own words.')).toBeNull();
    expect(field.getAttribute('aria-invalid')).toBe('false');
    await waitFor(() => expect(server.ask).toHaveBeenCalledTimes(1));
    await wait.give(answer());
    await screen.findByRole('heading', { name: /Who is late/ });
    expect(screen.queryByText('Type your question, in your own words.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect(screen.getByText('Type your question, in your own words.')).toBeTruthy();
    fireEvent.change(box(), { target: { value: 'w' } });
    expect(screen.queryByText('Type your question, in your own words.')).toBeNull();
  });

  it('offers to call a person whose number came with the answer, and nobody else', async () => {
    const rows = [
      { text: 'Test Borrower 01: UGX 650,000 late', link: { screen: 'loan' as const, id: LOAN }, call: { name: 'Test Borrower 01', phone: '+256700000001' } },
      { text: 'Test Borrower 02: UGX 260,000 late', link: { screen: 'loan' as const, id: LOAN } },
    ];
    server.ask.mockResolvedValueOnce(answer({ lines: [{ text: 'Call these first:', call: true, rows, link: null }] }));
    show();
    await type('who should I call');
    const call = await screen.findByRole('link', { name: 'Call Test Borrower 01' });
    expect(call.getAttribute('href')).toBe('tel:+256700000001');
    expect(screen.queryByRole('link', { name: 'Call Test Borrower 02' })).toBeNull();
  });

  it('asks who is meant when a name fits several, and asks again with the one picked', async () => {
    server.ask.mockResolvedValueOnce(answer({
      kind: 'choose', question_id: null, figure: null, lines: [], step: null, notes: [], next: [], before: 'Who do you mean by "veska"?',
      choice: { word: 'veska', options: [{ id: 'm-1', name: 'Veska Mosengo', detail: 'Owes UGX 400,000' }, { id: 'm-2', name: 'Veska Harrowen', detail: 'No running loan' }] },
    }));
    show();
    await type('how is veska doing');
    fireEvent.click(await screen.findByRole('button', { name: /Veska Harrowen/ }));
    await waitFor(() => expect(server.ask).toHaveBeenCalledTimes(2));
    expect(server.ask.mock.calls[1]?.[0]).toMatchObject({ question: 'how is veska doing', chosen: { word: 'veska', id: 'm-2' } });
    // The question it asked is answered: the choice goes.
    await waitFor(() => expect(screen.queryByText('Who do you mean by "veska"?')).toBeNull());
  });

  it('marks any answer as wrong once, also one that says it cannot, and says what the server did', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      server.wrong.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      server.ask.mockResolvedValueOnce(answer({ kind: 'cannot', figure: null, before: 'I cannot find that in the records I can look up.', lines: [], step: null, notes: [], next: [] }));
      show();
      await type('who is late');
      fireEvent.click(await screen.findByRole('button', { name: 'This answer is wrong' }));
      expect(screen.getByText('Marked as wrong.')).toBeTruthy();
      expect(server.wrong).not.toHaveBeenCalled();
      await act(() => vi.advanceTimersByTimeAsync(UNDO_MS));
      expect(await screen.findByText(/We have noted that this answer is wrong/)).toBeTruthy();
      expect(server.wrong).toHaveBeenCalledWith('q-1');
      await type('and who is not');
      fireEvent.click(await screen.findByRole('button', { name: 'This answer is wrong' }));
      await act(() => vi.advanceTimersByTimeAsync(UNDO_MS));
      expect(await screen.findByText(/We could not mark this answer/)).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('takes a mark back for a few seconds, and sends it at once when the person leaves', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      server.wrong.mockResolvedValue(true);
      const page = show();
      await type('who is late');
      fireEvent.click(await screen.findByRole('button', { name: 'This answer is wrong' }));
      fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
      await act(() => vi.advanceTimersByTimeAsync(UNDO_MS * 2));
      expect(server.wrong).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'This answer is wrong' }));
      page.unmount();
      expect(server.wrong).toHaveBeenCalledTimes(1);
      window.dispatchEvent(new Event('pagehide'));
      expect(server.wrong).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the focus on Undo, on the button after it, and never drops it to the top of the page', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      server.wrong.mockResolvedValue(true);
      show();
      await type('who is late');
      const mark = () => screen.getByRole('button', { name: 'This answer is wrong' });
      await screen.findByRole('button', { name: 'This answer is wrong' });
      const press = (b: HTMLElement) => { b.focus(); fireEvent.click(b); };
      press(mark());
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Undo' }));
      press(screen.getByRole('button', { name: 'Undo' }));
      expect(document.activeElement).toBe(mark());
      press(mark());
      await act(() => vi.advanceTimersByTimeAsync(UNDO_MS));
      await screen.findByText(/We have noted that this answer is wrong/);
      expect(document.activeElement?.className).toBe('ask-wrong');
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['visibilitychange', 'pagehide'])('sends a mark once, at once, when the app is put away or closed (%s)', async (event) => {
    server.wrong.mockResolvedValue(true);
    show();
    await type('who is late');
    fireEvent.click(await screen.findByRole('button', { name: 'This answer is wrong' }));
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await act(async () => { (event === 'pagehide' ? window : document).dispatchEvent(new Event(event)); });
    await act(async () => { window.dispatchEvent(new Event('pagehide')); });
    expect(server.wrong).toHaveBeenCalledTimes(1);
    hidden.mockRestore();
  });

  it('switches off what asks or marks while a question runs, each in its place, and hears no second tap of the same finger', async () => {
    server.wrong.mockResolvedValue(true);
    show();
    await type('who is late');
    await screen.findByRole('article', { name: 'Answer to: who is late' });
    const gone = vi.fn();
    const before = window.HTMLElement.prototype.scrollIntoView;
    window.HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) { gone(this.className); };
    try {
      const two = later();
      const offered = screen.getByRole('button', { name: 'Is late money growing?' });
      fireEvent.click(offered);
      expect(gone).toHaveBeenCalledWith('ask-work');
      for (const name of ['Is late money growing?', 'Who has not paid this month?', 'This answer is wrong', 'Clear the answers']) {
        expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled, name).toBe(true);
      }
      // Under the finger there is a loan now: this tap was not meant for it. A key press on it is.
      const loan = screen.getByRole('link', { name: /^Call Test Borrower 01/ });
      expect(fireEvent.click(loan, { detail: 1 })).toBe(false);
      await waitFor(() => expect(server.ask).toHaveBeenCalledTimes(2));
      // Stop is heard from the start.
      const stop = vi.spyOn(AbortController.prototype, 'abort');
      fireEvent.click(screen.getByRole('button', { name: 'Stop' }), { detail: 1 });
      expect(stop).toHaveBeenCalled();
      stop.mockRestore();
      await two.give(answer({ question_id: 'q-2' }));
      const shown = within(await screen.findByRole('article', { name: 'Answer to: Is late money growing?' }));
      const wrong = shown.getByRole('button', { name: 'This answer is wrong' }) as HTMLButtonElement;
      await waitFor(() => expect(wrong.disabled).toBe(false));
      fireEvent.click(wrong, { detail: 2 });
      expect(screen.queryByText('Marked as wrong.')).toBeNull();
      fireEvent.click(wrong);
      expect(screen.getByText('Marked as wrong.')).toBeTruthy();
    } finally {
      window.HTMLElement.prototype.scrollIntoView = before;
    }
  });

  it('is not drawn where it is not offered, and says so plainly when the day is used up', async () => {
    server.status.mockResolvedValue({ on: false, reason: 'off', text: 'Not switched on.', left: 0, examples: [] });
    const off = show();
    await waitFor(() => expect(server.status).toHaveBeenCalled());
    expect(off.container.textContent).toBe('');
    off.unmount();

    client.clear();
    server.status.mockResolvedValue({ on: false, reason: 'daily_limit', text: 'Your business has used all its questions for today.', left: 0, examples: [] });
    show('home');
    expect(await screen.findByText('Your business has used all its questions for today.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open Insights' }).getAttribute('href')).toBe('/staff/insights');
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('says it when the questions of the day are nearly used, and when the last one is, over the answers', async () => {
    server.ask.mockResolvedValueOnce(answer({ left: 1 }));
    show();
    await type('who is late');
    expect(await screen.findByText('1 question left today.')).toBeTruthy();
    server.ask.mockResolvedValueOnce(answer({ kind: 'refused', reason: 'daily_limit', question_id: null, figure: null, before: 'Your business has used all its questions for today.', lines: [], step: null, notes: [], next: [], left: 0 }));
    await type('and last month');
    expect((await screen.findAllByText('Your business has used all its questions for today.')).length).toBeGreaterThan(0);
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByRole('article', { name: 'Answer to: who is late' })).toBeTruthy();
  });

  it('keeps the box after a short outage and offers to try again', async () => {
    server.ask.mockResolvedValueOnce(answer({ kind: 'refused', reason: 'unavailable', question_id: null, figure: null, before: 'The assistant cannot be reached right now.', lines: [], step: null, notes: [], next: [] }));
    show();
    await type('who is late');
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(server.ask).toHaveBeenCalledTimes(2));
    expect(server.ask.mock.calls[1]?.[0]).toMatchObject({ question: 'who is late' });
    expect(box()).toBeTruthy();
  });

  it('says that BMS cannot be reached only where it was offered before', async () => {
    server.status.mockRejectedValue(new Error('x'));
    const never = show();
    await waitFor(() => expect(server.status).toHaveBeenCalled());
    expect(never.container.textContent).toBe('');
    never.unmount();
    client.clear();
    localStorage.setItem('bms.ask.offered', '1');
    show();
    expect(await screen.findByText('Could not reach BMS to ask your business.')).toBeTruthy();
    server.status.mockResolvedValue(on);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('textbox')).toBeTruthy();
  });

  it('puts the question back when it cannot ask, and never over what was typed since', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    show();
    await type('who is late');
    expect((await screen.findByRole('alert')).textContent).toBe('You are offline. Your question is still here: ask again when you are connected.');
    expect(server.ask).not.toHaveBeenCalled();
    expect(box().value).toBe('who is late');
    vi.restoreAllMocks();

    server.status.mockResolvedValue(on);
    const two = later();
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    await waitFor(() => expect(box().value).toBe(''));
    fireEvent.change(box(), { target: { value: 'and what is due' } });
    await two.fail(new Error('Could not reach BMS.'));
    expect(box().value).toBe('and what is due');
  });

  it('keeps what is typed while an answer is coming', async () => {
    const one = later();
    show();
    await type('who is late');
    fireEvent.change(box(), { target: { value: 'what should I tell them' } });
    await one.give(answer());
    await screen.findByRole('article', { name: 'Answer to: who is late' });
    expect(box().value).toBe('what should I tell them');
  });

  it('stops when asked to, with the question back in the box and nothing said to be wrong', async () => {
    const { AskStopped } = await import('../../../api/ask-business');
    const one = later();
    show();
    await type('who is late');
    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));
    expect(one.signal()?.aborted).toBe(true);
    await one.fail(new AskStopped());
    expect(screen.queryByRole('alert')).toBeNull();
    expect(box().value).toBe('who is late');
  });

  it('asks for a question before it sends nothing', async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Ask' }));
    expect(screen.getByText('Type your question, in your own words.')).toBeTruthy();
    expect(server.ask).not.toHaveBeenCalled();
  });

  it('closes the request when the person leaves the page', async () => {
    const one = later();
    const page = show();
    await type('who is late');
    await waitFor(() => expect(one.signal()).toBeDefined());
    page.unmount();
    expect(one.signal()?.aborted).toBe(true);
  });
});

describe('The events of an answer', () => {
  it('reads whole events and keeps the part that has not come yet', () => {
    const { events, rest } = readEvents('event: progress\ndata: {"text":"a"}\n\nevent: answer\ndata: {"kind"');
    expect(events).toEqual([{ name: 'progress', data: '{"text":"a"}' }]);
    expect(rest).toBe('event: answer\ndata: {"kind"');
    expect(readEvents(`${rest}:"plain"}\r\n\r\n`).events).toEqual([{ name: 'answer', data: '{"kind":"plain"}' }]);
  });
});
