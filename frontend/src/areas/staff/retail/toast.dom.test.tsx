// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, useMutation } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { showsFor, signedOutOnPurpose } from '../../../auth/session';
import { DoneToast, type DoneWords, TOAST_MS, Toast, doneToasts, sayDone, useSayDone, useToast } from './toast';

// The dark toast (#508, docs/ui-rules.md rule 15): a leading icon for its kind, announced by kind, gone after about four seconds.

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('Toast', () => {
  it('leads with the check icon and is a polite status for a success', () => {
    render(<Toast message="Sale recorded." tone="success" />);
    const toast = screen.getByRole('status');
    expect(toast.className).toBe('toast toast-success');
    expect(toast.firstElementChild?.className).toBe('toast-icon');
    expect(toast.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(toast.textContent).toBe('Sale recorded.');
  });

  it('is an alert with the error icon for a failure, and hidden when the screen already says it', () => {
    render(<Toast message="Could not save." tone="error" />);
    expect(screen.getByRole('alert').className).toBe('toast toast-error');
    cleanup();
    const { container } = render(<Toast message="Saved." tone="success" silent />);
    expect(container.querySelector('.toast')?.getAttribute('aria-hidden')).toBe('true');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('lets a first Enter and a Space through to its button, and stops only an Enter held down (#1695)', () => {
    render(<Toast message="Pack switched off" tone="success" action={{ label: 'Undo', run: () => undefined }} />);
    const press = (key: string, repeat = false) => fireEvent.keyDown(screen.getByRole('button', { name: 'Undo' }), { key, repeat });
    expect([press('Enter'), press(' '), press('Enter', true)]).toEqual([true, true, false]);
  });

  it('shows for about four seconds, then goes (#824)', () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useToast());
    act(() => result.current.show('Saved.', 'info'));
    const { container, unmount } = render(<>{result.current.toast}</>);
    expect(container.querySelector('.toast-info')).not.toBeNull();
    unmount();
    expect(TOAST_MS).toBe(4000);
    act(() => vi.advanceTimersByTime(TOAST_MS));
    expect(result.current.toast).toBeNull();
  });

  it('stays twice as long, 8 seconds, when it carries an Undo (D79)', () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useToast());
    act(() => result.current.show('Pack switched off', 'success', { label: 'Undo', run: () => undefined }));
    act(() => vi.advanceTimersByTime(TOAST_MS * 2 - 1));
    expect(result.current.toast).not.toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(result.current.toast).toBeNull();
    vi.useRealTimers();
  });

  it('has no default tone, so a refusal can never draw the success check by omission', () => {
    const { result } = renderHook(() => useToast());
    // @ts-expect-error the tone is required
    act(() => result.current.show('Already on the sale.'));
    act(() => result.current.show('Already on the sale.', 'info'));
    const { container } = render(<>{result.current.toast}</>);
    expect(container.querySelector('.toast')?.className).toBe('toast toast-info');
  });

  it('never lets an info hide an error still showing: it is said after it, in the error toast (review of #616)', () => {
    const { result } = renderHook(() => useToast());
    act(() => result.current.show('Test duvet cover is saved, but its count is not.', 'error'));
    act(() => result.current.show('The photo was not saved.', 'info'));
    const { container } = render(<>{result.current.toast}</>);
    expect(container.querySelector('.toast')?.className).toBe('toast toast-error');
    expect(container.querySelector('.toast')?.textContent).toBe('Test duvet cover is saved, but its count is not. The photo was not saved.');
    // A second info replaces the first after the error; it never piles up.
    act(() => result.current.show('Already on the sale.', 'info'));
    expect(render(<>{result.current.toast}</>).container.querySelector('.toast')?.textContent).toBe('Test duvet cover is saved, but its count is not. Already on the sale.');
    cleanup();
    const other = renderHook(() => useToast()).result;
    act(() => other.current.show('Saved.', 'success'));
    act(() => other.current.show('Already on the sale.', 'info'));
    expect(render(<>{other.current.toast}</>).container.querySelector('.toast')?.className).toBe('toast toast-info');
  });
});

// JUSTIFICATION-A3: the tests of the new shared success toast of #682; no existing test covers mutation meta.
describe('DoneToast (#682)', () => {
  function Write({ words, send }: { words: DoneWords; send: () => Promise<{ name: string; executed: boolean }> }) {
    const save = useMutation({ mutationFn: send, meta: { success: words } });
    return <button type="button" onClick={() => save.mutate()}>Save</button>;
  }
  const app = (ui: JSX.Element) => render(<QueryClientProvider client={new QueryClient({ mutationCache: doneToasts() })}>{ui}<DoneToast /></QueryClientProvider>);

  it('says the words of meta.success in the one success toast when the write works', async () => {
    app(<Write words="Item added" send={() => Promise.resolve({ name: 'Test Bulb', executed: true })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const toast = await screen.findByRole('status');
    expect(toast.className).toBe('toast toast-success');
    expect(toast.textContent).toBe('Item added');
  });

  it('builds the words from the result, and says nothing for null or a failure', async () => {
    const words = (r: { name: string; executed: boolean }) => (r.executed ? `Stock moved to ${r.name}` : null);
    app(<Write words={words} send={() => Promise.resolve({ name: 'Test Store', executed: true })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('status')).textContent).toBe('Stock moved to Test Store');
    cleanup();
    app(<Write words={words} send={() => Promise.resolve({ name: 'Test Store', executed: false })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(screen.queryByRole('status')).toBeNull();
    cleanup();
    app(<Write words="Item added" send={() => Promise.reject(new Error('refused'))} />);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(screen.queryByRole('status')).toBeNull();
  });

  // JUSTIFICATION-A3: the review of #685 asks for Undo, sayDone and words that throw; these are their tests.
  it('keeps a write the server took a success when its words throw, and says nothing', async () => {
    const after = vi.fn();
    function Throws() {
      const save = useMutation({ mutationFn: () => Promise.resolve(undefined), onSuccess: after, meta: { success: (r: { name: string }) => `${r.name} added` } });
      return <button type="button" onClick={() => save.mutate()}>Save</button>;
    }
    app(<Throws />);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(after).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('carries Undo when the write names how to take it back, runs it once and says what it undid', async () => {
    const back = vi.fn(() => Promise.resolve());
    function Toggle() {
      const save = useMutation({ mutationFn: () => Promise.resolve({ name: 'Test Pack', executed: true }), meta: { success: 'Pack switched off', undo: () => back } });
      return <button type="button" onClick={() => save.mutate()}>Switch off</button>;
    }
    app(<Toggle />);
    fireEvent.click(screen.getByRole('button', { name: 'Switch off' }));
    const undo = await screen.findByRole('button', { name: 'Undo' });
    expect(undo.closest('.toast')?.textContent).toBe('Pack switched offUndo');
    fireEvent.click(undo);
    fireEvent.click(undo);
    expect(back).toHaveBeenCalledTimes(1);
    expect((await screen.findByText('Undone: Pack switched off')).closest('.toast')?.className).toBe('toast toast-success');
  });

  it('shows Undo busy while its request runs, and keeps the toast up until it answers (review of #685)', async () => {
    let answer: () => void = () => undefined;
    const back = vi.fn(() => new Promise<void>((resolve) => (answer = resolve)));
    app(<></>);
    act(() => sayDone('Pack switched off', back));
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    const undo = screen.getByRole('button', { name: 'Undo' });
    expect(undo.getAttribute('aria-busy')).toBe('true');
    act(() => vi.advanceTimersByTime(TOAST_MS * 3));
    expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy();
    vi.useRealTimers();
    await act(async () => answer());
    expect((await screen.findByText('Undone: Pack switched off')).closest('.toast')?.className).toBe('toast toast-success');
    expect(back).toHaveBeenCalledTimes(1);
  });

  // JUSTIFICATION-A3: two tests the round 3 review of #685 asks for (a sheet that closes on save, an Undo that throws).
  it('moves to its new home when the page changes under it, so a sheet that closes on save does not take it away (review of #685)', async () => {
    app(<></>);
    act(() => sayDone('Pack switched off'));
    expect(screen.getByRole('status').parentElement).toBe(document.body);
    const layout = document.createElement('div');
    layout.className = 'nav-layout';
    await act(async () => {
      document.body.append(layout);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.getByRole('status').parentElement).toBe(layout);
    layout.remove();
  });

  it('ends an Undo that throws at once on its error words, never stuck on Working (review of #685)', async () => {
    app(<></>);
    act(() =>
      sayDone('Price list saved', () => {
        throw new Error('no version');
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect((await screen.findByText('Could not undo. Try again from the screen.')).closest('.toast')?.className).toBe('toast toast-error');
  });

  it('says a write by hand with sayDone', () => {
    app(<></>);
    act(() => sayDone('Member saved'));
    expect(screen.getByRole('status').textContent).toBe('Member saved');
  });
});

// Issue #1203: "Added Baby bodysuit (0-3m, White). Type how many." sat over that very Counted box for its whole life, and on a
// phone over the box just above the keyboard. A toast at the bottom that would cover the focused field shows at the top instead.
// Issue #1568: a write whose form has left the screen.
describe('a write answered after its form is gone', () => {
  let answer: { give: (v: unknown) => void; refuse: (e: unknown) => void };
  const start = async (meta: object, variables?: unknown) => {
    const client = new QueryClient({ mutationCache: doneToasts() });
    const mutationFn = () => new Promise((give, refuse) => { answer = { give, refuse }; });
    render(<QueryClientProvider client={client}><DoneToast /></QueryClientProvider>);
    const form = renderHook((props: { meta: object }) => useMutation({ mutationFn, meta: props.meta }), { initialProps: { meta }, wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
    await act(async () => form.result.current.mutate(variables as never));
    return form;
  };
  const refusal = (code: string) => Object.assign(new Error('The server said no.'), { status: 422, code });
  const late = () => [...document.querySelectorAll('.toast-late .toast > span:not(.toast-icon)')].map((s) => s.textContent);
  afterEach(() => { for (let b; (b = document.querySelector('.toast-late button')) !== null;) fireEvent.click(b); });

  it('keeps its failure on the screen until it is closed, whatever else is said and however long it takes', async () => {
    const { unmount } = await start({ what: 'The payment to Test Supplier 01' });
    unmount();
    vi.useFakeTimers();
    await act(async () => answer.refuse(refusal('refused')));
    act(() => sayDone('Sale saved'));
    const other = renderHook(() => useToast());
    act(() => other.result.current.show('You are now in Test Shop 02.', 'info'));
    act(() => { vi.advanceTimersByTime(TOAST_MS * 100); });
    vi.useRealTimers();
    expect(late()).toEqual(['The payment to Test Supplier 01 was not saved. The server said no.']);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(late()).toEqual([]);
  });

  it('keeps every failure, the newest shown with how many more there are, and Close shows the one before it', async () => {
    (await start({ what: 'The payment to Test Supplier 01' })).unmount();
    const one = answer;
    (await start({ what: 'The payment to Test Supplier 02' })).unmount();
    cleanup();
    render(<QueryClientProvider client={new QueryClient()}><DoneToast /></QueryClientProvider>);
    await act(async () => { one.refuse(refusal('refused')); answer.refuse(refusal('refused')); });
    expect(late()).toEqual(['The payment to Test Supplier 02 was not saved. The server said no.', '1 more']);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(late()).toEqual(['The payment to Test Supplier 01 was not saved. The server said no.']);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(late()).toEqual([]);
  });

  it('takes its words and its key once, as it is sent', async () => {
    const form = await start({ what: 'The purchase from Test Supplier 01', key: 'key-1' });
    form.rerender({ meta: { what: 'The purchase from Test Supplier 02', key: 'key-2' } });
    form.unmount();
    await act(async () => answer.refuse(refusal('refused')));
    expect(late()).toEqual(['The purchase from Test Supplier 01 was not saved. The server said no.']);
  });

  it('says nothing for a refusal that means it was done already', async () => {
    (await start({ what: 'The deletion of sale RS-1', doneCode: 'sale_voided' })).unmount();
    await act(async () => answer.refuse(refusal('sale_voided')));
    expect(late()).toEqual([]);
  });

  it('never tells its success, nor leaves its failure, to the next person at a shared phone', async () => {
    showsFor('person-1');
    (await start({ success: 'Payment recorded', what: 'The payment' })).unmount();
    const sent = answer;
    (await start({ what: 'The purchase' })).unmount();
    await act(async () => answer.refuse(refusal('refused')));
    expect(late().length).toBeGreaterThan(0);
    act(() => showsFor('person-2'));
    await act(async () => sent.give({}));
    expect(document.querySelector('.toast')).toBeNull();
  });
});

it('a form that saves by hand stays its own person\'s, also when it is drawn again as they sign out (#1568)', () => {
  render(<QueryClientProvider client={new QueryClient()}><DoneToast /></QueryClientProvider>);
  const form = renderHook(() => useSayDone());
  act(() => signedOutOnPurpose());
  form.rerender();
  act(() => form.result.current('Payment recorded'));
  expect(document.querySelector('.toast')).toBeNull();
});

describe('a toast clear of the field being typed in', () => {
  const box = (top: number, height: number) => ({ top, bottom: top + height, left: 16, right: 396, width: 380, height, x: 16, y: top, toJSON: () => ({}) }) as DOMRect;
  /** The toast at the bottom of a 900 high phone screen, and each field where its data-top says. */
  function layout() {
    return vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains('toast')) return this.classList.contains('toast-top') ? box(24, 48) : box(820, 48);
      const top = Number(this.dataset.top ?? -1);
      return top < 0 ? box(0, 0) : box(top, 48);
    });
  }

  it('moves to the top when the focused box sits where the toast would be, and stays at the bottom otherwise', () => {
    const rects = layout();
    render(
      <>
        <label>Counted <input data-top="830" /></label>
        <label>Search <input data-top="120" /></label>
      </>,
    );
    (screen.getByLabelText('Counted') as HTMLInputElement).focus();
    const { unmount } = render(<Toast message="Added Baby bodysuit (0-3m, White). Type how many." tone="success" />);
    const toast = screen.getByRole('status');
    expect(toast.classList.contains('toast-top')).toBe(true);
    // The person goes on to a box clear of the bottom: the toast goes back down.
    act(() => (screen.getByLabelText('Search') as HTMLInputElement).focus());
    expect(toast.classList.contains('toast-top')).toBe(false);
    // And up again when the focus comes back to the covered box.
    act(() => (screen.getByLabelText('Counted') as HTMLInputElement).focus());
    expect(toast.classList.contains('toast-top')).toBe(true);
    unmount();
    // With the focus on the box at the top, the toast stays at the bottom as always.
    (screen.getByLabelText('Search') as HTMLInputElement).focus();
    render(<Toast message="Added LED bulb 9W screw. Type how many." tone="success" />);
    expect(screen.getByRole('status').className).toBe('toast toast-success');
    rects.mockRestore();
  });

  it('stays at the bottom for a field so tall the top would cover it too', () => {
    const rects = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains('toast')) return box(820, 48);
      return this.tagName === 'TEXTAREA' ? box(10, 880) : box(0, 0);
    });
    render(<label>Note <textarea /></label>);
    (screen.getByLabelText('Note') as HTMLTextAreaElement).focus();
    render(<Toast message="Saved" tone="success" />);
    expect(screen.getByRole('status').classList.contains('toast-top')).toBe(false);
    rects.mockRestore();
  });

  it('checks again when a box inside the page scrolls the field under it', () => {
    let fieldTop = 300;
    const rects = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains('toast')) return this.classList.contains('toast-top') ? box(24, 48) : box(820, 48);
      return this.tagName === 'INPUT' ? box(fieldTop, 48) : box(0, 0);
    });
    render(<div data-testid="scroller"><label>Counted <input /></label></div>);
    (screen.getByLabelText('Counted') as HTMLInputElement).focus();
    render(<Toast message="Added Test Soap. Type how many." tone="success" />);
    const toast = screen.getByRole('status');
    expect(toast.classList.contains('toast-top')).toBe(false);
    fieldTop = 830;
    act(() => { fireEvent.scroll(screen.getByTestId('scroller')); });
    expect(toast.classList.contains('toast-top')).toBe(true);
    rects.mockRestore();
  });

  it('never moves for a focused button, only for a box being typed in', () => {
    const rects = layout();
    render(<button type="button" data-top="830">Record sale</button>);
    screen.getByRole('button', { name: 'Record sale' }).focus();
    render(<Toast message="Sale saved" tone="success" />);
    expect(screen.getByRole('status').classList.contains('toast-top')).toBe(false);
    rects.mockRestore();
  });

  it('stays at the top when the focus goes to a button, so it never drops onto the button being pressed (#1502)', () => {
    const rects = layout();
    render(
      <>
        <label>Quantity <input data-top="826" /></label>
        <button type="button" data-top="820">Add an item</button>
      </>,
    );
    (screen.getByLabelText('Quantity') as HTMLInputElement).focus();
    render(<Toast message="Added LED bulb 9W screw, now 1" tone="success" />);
    const toast = screen.getByRole('status');
    expect(toast.classList.contains('toast-top')).toBe(true);
    act(() => screen.getByRole('button', { name: 'Add an item' }).focus());
    expect(toast.classList.contains('toast-top')).toBe(true);
    rects.mockRestore();
  });

  it('moves when the focus lands on the new line a moment after the toast is raised', async () => {
    const rects = layout();
    render(<label>Quantity <input data-top="826" /></label>);
    render(<Toast message="Added T-shirt (M, Black). Type how many." tone="success" />);
    const toast = screen.getByRole('status');
    expect(toast.classList.contains('toast-top')).toBe(false);
    act(() => (screen.getByLabelText('Quantity') as HTMLInputElement).focus());
    expect(toast.classList.contains('toast-top')).toBe(true);
    rects.mockRestore();
  });
});

