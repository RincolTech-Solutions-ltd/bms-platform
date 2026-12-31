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
  return <div>{q.data && <p>{q.data}</p>}<Problem error={q.error} /></div>;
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
});
