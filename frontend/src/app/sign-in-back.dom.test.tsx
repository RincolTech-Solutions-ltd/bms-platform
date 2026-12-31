// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RENEWALS_REFUSED_MOST, refreshSession, setAccessToken, signInPause, signInRefused, signInTaken } from '../auth/session';
import { Problem } from '../areas/staff/retail/ui';
import { SIGN_IN_READ } from '../api/client';
import { readAgainOnceSignedIn } from './sign-in-back';

// Issue #1816, seen in the live check of #1813: while the sign-in could not be checked a list under the notice kept a red box of its own,
// and it stayed there after Try again had worked. Every value is invented.

let stop = () => {};
afterEach(() => {
  stop();
  cleanup();
  vi.unstubAllGlobals();
  setAccessToken(null);
});

/** The server gives tokens out and refuses them until renewing waits. */
async function wait() {
  let n = 0;
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ access_token: `h.e30.s${++n}` }), { status: 200, headers: { 'Bms-Build': 'x' } })));
  setAccessToken('h.e30.first');
  for (let i = 1; i <= RENEWALS_REFUSED_MOST; i++) {
    await refreshSession();
    signInRefused(`h.e30.s${i}`);
  }
  expect(signInPause()).not.toBeNull();
}

function Rows({ read, name = 'rows' }: { read: () => Promise<string>; name?: string }) {
  const q = useQuery({ queryKey: [name], queryFn: read });
  return <div>{q.data && <p>{q.data}</p>}<Problem error={q.error} retry={() => void q.refetch()} /></div>;
}
const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
const show = (qc: QueryClient, node: React.ReactNode) => render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>);
const settle = () => act(() => new Promise<void>((done) => setTimeout(done, 20)));

describe('a page under the notice that the sign-in could not be checked (issue #1816)', () => {
  it('does not say it a second time, still says any other fault, and reads what failed once the server takes the sign-in', async () => {
    const qc = client();
    stop = readAgainOnceSignedIn(qc);
    let good = false;
    const list = vi.fn(async () => { if (!good) throw new Error(SIGN_IN_READ); return 'The rows'; });
    const other = vi.fn(async (): Promise<string> => { throw new Error('Test other fault'); });
    const fine = vi.fn(async () => 'Fine rows');
    show(qc, <><Rows read={list} /><Rows read={other} name="other" /><Rows read={fine} name="fine" /></>);
    // Before the wait there is no notice yet, so the list says it itself.
    expect(await screen.findByText(SIGN_IN_READ)).toBeTruthy();
    await act(wait);
    expect(screen.queryByText(SIGN_IN_READ)).toBeNull();
    expect(screen.getByText('Test other fault')).toBeTruthy();

    good = true;
    act(() => signInTaken());
    expect(await screen.findByText('The rows')).toBeTruthy();
    expect(fine).toHaveBeenCalledTimes(1);
  });

  it('reads nothing when the person signed out, and nothing while the wait goes on', async () => {
    const qc = client();
    stop = readAgainOnceSignedIn(qc);
    const list = vi.fn(async (): Promise<string> => { throw new Error(SIGN_IN_READ); });
    show(qc, <Rows read={list} />);
    await act(wait);
    await settle();
    expect(list).toHaveBeenCalledTimes(1);
    act(() => setAccessToken(null));
    await settle();
    expect(list).toHaveBeenCalledTimes(1);
  });

  const buttons = () => screen.queryAllByRole('button', { name: 'Try again' });

  it('leaves out the button with the words, and keeps both for what is not read again by itself', async () => {
    const qc = client();
    stop = readAgainOnceSignedIn(qc);
    const list = vi.fn(async (): Promise<string> => { throw new Error(SIGN_IN_READ); });
    show(qc, <><Rows read={list} /><Problem error={new Error(SIGN_IN_READ)} retry={() => {}} /></>);
    await settle();
    expect(buttons()).toHaveLength(2);
    await act(wait);
    // The list's are gone; the failure that is of no list stays whole.
    expect(screen.getAllByText(SIGN_IN_READ)).toHaveLength(1);
    expect(buttons()).toHaveLength(1);
  });

  it('reads a list by itself once: refused again, it keeps its words and its button and waits for the person', async () => {
    const qc = client();
    stop = readAgainOnceSignedIn(qc);
    let good = false;
    const list = vi.fn(async () => { if (!good) throw new Error(SIGN_IN_READ); return 'The rows'; });
    show(qc, <Rows read={list} />);
    await settle();
    // The server takes the profile and refuses the lists, minute after minute.
    for (let i = 0; i < 4; i++) {
      await act(wait);
      act(() => signInTaken());
      await settle();
    }
    expect(list).toHaveBeenCalledTimes(2);
    await act(wait);
    expect(screen.getByText(SIGN_IN_READ)).toBeTruthy();
    expect(buttons()).toHaveLength(1);

    // The person's own Try again reads, and a list that loaded well since is read by itself another time.
    good = true;
    await act(async () => { buttons()[0]?.click(); });
    expect(await screen.findByText('The rows')).toBeTruthy();
    good = false;
    await act(() => qc.refetchQueries());
    act(() => signInTaken());
    await act(wait);
    good = true;
    const before = list.mock.calls.length;
    act(() => signInTaken());
    await settle();
    expect(list).toHaveBeenCalledTimes(before + 1);
  });
});
