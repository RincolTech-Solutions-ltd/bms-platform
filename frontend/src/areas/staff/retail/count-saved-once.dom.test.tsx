// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import { RetailError, retail } from '../../../api/retail';
import { createMockRetail, mockMe } from '../../../api/retail-mock';
import { NoAnswer, rememberOnline } from '../../../offline/connectivity';
import { OfflineProvider } from '../../../offline/offline-context';
import { testOffline } from '../../../offline/test-kit';
import { StaffContext } from '../context';
import { countKey, readCount } from './count-save-state';
import { NO_TIME, StocktakePage } from './stocktake';
import { DoneToast, doneToasts } from './toast';

// Issue #1828: the person leaves Count stock while a count is being saved and comes back. What went in must leave the sheet they come back to,
// and saving the same counts a second time must never change the stock, also when something was sold in between. Through the real page, on a
// server of this test that keeps the stock as the real one does. Every name and figure is invented.

vi.setConfig({ testTimeout: 20000 });

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return { ...real, Link: ({ children, to, className }: { children: unknown; to: string; className?: string }) => <a href={to} className={className}>{children as never}</a> };
});

const owner = mockMe('admin');
const counter = mockMe('sales');
const branch = owner.branches?.[0]?.id ?? '';

type Line = { product_id: string; counted_qty: string; since?: { occurred_at: string; online_as_of: string } };
type Take = { id: string; branch_id: string; status: string; created_at: string; lines: (Line & { expected_qty: string; variance_qty: string; description: string })[] };
const q = (n: number) => n.toFixed(3);

/** The stock of one shop, moved by counts and sales alone. `mayCommit`: what the server says now, which may be more than the page was opened with. */
function shop(me: Me, mayCommit = me === owner) {
  const stock: Record<string, number> = { p1: 10, p2: 4 };
  const names: Record<string, string> = { p1: 'Test Soap', p2: 'Test Rice' };
  const takes = new Map<string, Take>();
  const keys = new Map<string, string>();
  const moved: { id: string; at: number; by: number; what: 'sale' | 'count' }[] = [];
  const commits = mayCommit;
  const move = (id: string, by: number, what: 'sale' | 'count') => {
    if (by !== 0) moved.push({ id, at: Date.now(), by, what });
    stock[id] = (stock[id] ?? 0) + by;
  };
  const take = (id: string) => {
    const t = takes.get(id);
    if (!t) throw new RetailError('That could not be found.', 404, 'not_found');
    return t;
  };
  const commit = async (id: string) => {
    const t = take(id);
    if (t.status !== 'draft') throw new RetailError('This stock count is closed.', 409, `stocktake_${t.status}`);
    for (const l of t.lines) move(l.product_id, Number(l.variance_qty), 'count');
    t.status = 'committed';
    return { ...t };
  };
  // As StockRepository.movedSince judges the moves of the counter's own, which are all there are here: of a line with its own time any move
  // since is a clash, also when they add up to nothing; of any other line of a count with its times only the sales are, by their sum.
  const clash = (l: Line, offline?: Line['since']) => {
    const since = (w: Line['since']) => moved.filter((m) => m.id === l.product_id && m.at > Date.parse(w?.online_as_of ?? ''));
    if (l.since) return since(l.since).length > 0;
    return offline !== undefined && since(offline).filter((m) => m.what === 'sale').reduce((sum, m) => sum + m.by, 0) !== 0;
  };
  const create = async (body: { lines: Line[]; commit?: boolean; offline?: Line['since'] }, key?: string) => {
    const before = key === undefined ? undefined : keys.get(key);
    if (before) return { ...take(before) };
    if (body.lines.some((l) => clash(l, body.offline))) {
      throw new RetailError('After this count was made on the phone, your own sale of Test Soap (1 out) reached the server first.', 409, 'stock_changed_since_count');
    }
    const t: Take = {
      id: `st-${takes.size + 1}`, branch_id: branch, status: commits ? 'draft' : 'waiting', created_at: new Date().toISOString(),
      lines: body.lines.map((l) => ({ ...l, description: names[l.product_id] ?? '', expected_qty: q(stock[l.product_id] ?? 0), variance_qty: q(Number(l.counted_qty) - (stock[l.product_id] ?? 0)) })),
    };
    takes.set(t.id, t);
    if (key) keys.set(key, t.id);
    return commits && body.commit ? commit(t.id) : { ...t };
  };
  const discard = async (id: string) => {
    const t = take(id);
    if (t.status === 'committed') throw new RetailError('This stock count has been committed already.', 409, 'stocktake_committed');
    t.status = 'discarded';
    return { ...t };
  };
  return { stock, takes, sell: (id: string) => move(id, -1, 'sale'), create: vi.fn(create), commit: vi.fn(commit), discard: vi.fn(discard), get: vi.fn(async (id: string) => ({ ...take(id) })) };
}

/** Holds the answer of a call back; the call itself reaches the server when `reaches`, as soon as it is made. */
function slow<A extends unknown[], R>(mock: { getMockImplementation(): ((...a: A) => Promise<R>) | undefined; mockImplementationOnce(f: (...a: A) => Promise<R>): unknown }, reaches = true) {
  const real = mock.getMockImplementation()!;
  let end: (how: 'answer' | 'lost' | Error) => void = () => undefined;
  mock.mockImplementationOnce((...a: A) => {
    const answer = reaches ? real(...a) : new Promise<R>(() => undefined);
    answer.catch(() => undefined);
    return new Promise<R>((yes, no) => { end = (how) => (how === 'answer' ? void answer.then(yes, no) : no(how === 'lost' ? new NoAnswer() : how)); });
  });
  return (how: 'answer' | 'lost' | Error) => act(async () => { end(how); await new Promise((done) => setTimeout(done, 50)); });
}

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  rememberOnline(new Date(Date.now() - 3_600_000).toUTCString());
});
afterEach(cleanup);

function start(me: Me = owner, online = true, mayCommit = me === owner) {
  const server = shop(me, mayCommit);
  Object.assign(retail, createMockRetail(), {
    listStock: async () => Object.entries(server.stock).map(([id, n]) => ({ product_id: id, code: id.toUpperCase(), description: id === 'p1' ? 'Test Soap' : 'Test Rice', unit: 'pc', qty: q(n) })),
    createStocktake: server.create, commitStocktake: server.commit, discardStocktake: server.discard, getStocktake: server.get,
    stocktakeExpected: async () => [],
    unfinishedStocktakes: async () => [...server.takes.values()].filter((t) => t.status === 'draft').map((t) => ({ id: t.id, branch_id: branch, created_at: t.created_at, created_by: me.user_id, lines: t.lines.length })),
  });
  const phone = testOffline(me, { online });
  if (!phone) throw new Error('they work offline');
  vi.spyOn(phone.engine, 'sync').mockResolvedValue(undefined as never);
  const client = new QueryClient({ mutationCache: doneToasts(), defaultOptions: { queries: { retry: false } } });
  const app = (on: boolean) => (
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch }}>
        <OfflineProvider value={phone}>{on ? <StocktakePage /> : <p>Another page</p>}<DoneToast /></OfflineProvider>
      </StaffContext.Provider>
    </QueryClientProvider>
  );
  const view = render(app(true));
  return {
    server, phone,
    leave: async () => { await act(async () => view.rerender(app(false))); await screen.findByText('Another page'); },
    back: async () => { await act(async () => view.rerender(app(true))); await screen.findByText(/^Not counted yet/); },
    items: () => phone.engine.snapshot().items,
  };
}

const box = (id: string) => document.getElementById(`count-${id}`) as HTMLInputElement | null;
const count = async (id: string, n: string) => {
  await waitFor(() => expect(box(id)).not.toBeNull());
  fireEvent.change(box(id)!, { target: { value: n } });
  fireEvent.blur(box(id)!);
};
const press = (name: string | RegExp) => act(async () => void fireEvent.click(screen.getByRole('button', { name })));
/** Review the count, or Send to the owner, with the questions about the items not counted and a number far off answered. */
async function review(word = 'Review the count') {
  await press(new RegExp(`^${word} \\(`));
  for (const name of ['Confirm', new RegExp(`^${word} \\(`), `${word} anyway`]) if (screen.queryByRole('button', { name }) && !screen.queryByRole('heading', { name: 'Review the difference' })) await press(name);
}
async function toReview() {
  await review();
  await screen.findByRole('heading', { name: 'Review the difference' });
}
const kept = () => readCount(countKey(window.location.host, branch, owner.user_id ?? ''))?.counts ?? {};
const keptOf = (me: Me) => readCount(countKey(window.location.host, branch, me.user_id ?? ''))?.counts ?? {};
const said = () => [...document.querySelectorAll('.toast-words, .toast-late')].map((t) => t.textContent).join(' ');
const SAVING = 'Your last count is still being saved.';

describe('Count stock left while a count is being saved', () => {
  it('takes what went in off the sheet the person came back to, says so, and keeps what was counted since', async () => {
    const { server, leave, back } = start();
    await count('p1', '8');
    await toReview();
    const end = slow(server.commit);
    await press('Save the count');
    await leave();
    await back();
    expect(box('p1')?.value).toBe('8');
    await count('p2', '3');
    await end('answer');
    await waitFor(() => expect(box('p1')?.value).toBe(''));
    expect(box('p2')?.value).toBe('3');
    expect(kept()).toEqual({ p2: '3' });
    expect(said()).toContain('Stock updated for 1 item');
    expect(document.body.textContent).not.toContain('in another tab');
    expect(screen.getByRole('button', { name: 'Review the count (1 counted)' })).toBeTruthy();
    expect(server.stock).toEqual({ p1: 8, p2: 4 });
  });

  it('has nothing of it left when the person comes back after the answer, and says it on the page they went to', async () => {
    const { server, leave, back } = start();
    await count('p1', '8');
    await toReview();
    const end = slow(server.commit);
    await press('Save the count');
    await leave();
    await end('answer');
    expect(said()).toContain('Stock updated for 1 item');
    await back();
    expect(box('p1')?.value).toBe('');
    expect(kept()).toEqual({});
    expect(server.stock.p1).toBe(8);
  });

  it('offers no second save until the first has ended, and says why', async () => {
    const { server, leave, back } = start();
    await count('p1', '8');
    await toReview();
    const end = slow(server.commit);
    await press('Save the count');
    await leave();
    await back();
    expect(document.body.textContent).toContain(SAVING);
    await review();
    expect(server.create).toHaveBeenCalledTimes(1);
    expect(server.discard).not.toHaveBeenCalled();
    await end('answer');
    expect(document.body.textContent).not.toContain(SAVING);
    expect(server.stock.p1).toBe(8);
  });

  it('keeps the counts when the save was refused, and the next save takes them', async () => {
    const { server, leave, back } = start();
    await count('p1', '8');
    await toReview();
    const end = slow(server.commit, false);
    await press('Save the count');
    await leave();
    await back();
    await end(new RetailError('Test refusal.', 422, 'validation_failed'));
    expect(said()).toContain('The stock count was not saved.');
    expect(box('p1')?.value).toBe('8');
    await toReview();
    await press('Save the count');
    await screen.findByRole('heading', { name: 'Stock updated for 1 item' });
    expect(server.stock.p1).toBe(8);
  });
});

describe('a save of a count whose answer was lost', () => {
  it('went in all the same: the sheet learns it when the person is back, so a sale since is never undone', async () => {
    const { server, leave, back } = start();
    await count('p1', '8');
    await toReview();
    const end = slow(server.commit);
    await press('Save the count');
    await leave();
    await end('lost');
    server.sell('p1');
    await back();
    await waitFor(() => expect(box('p1')?.value).toBe(''));
    expect(said()).toContain('Stock updated for 1 item');
    expect(server.stock.p1).toBe(7);
  });

  it('went in, and that could not be asked: the next save finds out before it sends anything', async () => {
    const { server, leave, back } = start();
    await count('p1', '8');
    await toReview();
    const end = slow(server.commit);
    await press('Save the count');
    await leave();
    await end('lost');
    server.sell('p1');
    server.get.mockRejectedValue(new NoAnswer());
    await back();
    expect(box('p1')?.value).toBe('8');
    await review();
    await waitFor(() => expect(box('p1')?.value).toBe(''));
    expect(said()).toContain('Stock updated for 1 item');
    expect(server.create).toHaveBeenCalledTimes(1);
    expect(server.stock.p1).toBe(7);
  });

  it('did not go in: the counts stay, and the next save takes them once', async () => {
    const { server, leave, back } = start();
    await count('p1', '8');
    await toReview();
    const end = slow(server.commit, false);
    await press('Save the count');
    await leave();
    await end('lost');
    await back();
    expect(box('p1')?.value).toBe('8');
    await toReview();
    expect(server.takes.get('st-1')?.status).toBe('discarded');
    await press('Save the count');
    await screen.findByRole('heading', { name: 'Stock updated for 1 item' });
    expect(server.stock.p1).toBe(8);
    expect(kept()).toEqual({});
  });

  it('asked about twice at once, by the sheet and by a review tapped meanwhile, is never saved a second time', async () => {
    const { server, leave, back } = start();
    await count('p1', '8');
    await toReview();
    const end = slow(server.commit);
    await press('Save the count');
    await leave();
    await end('lost');
    server.sell('p1');
    const read = slow(server.get);
    const discard = slow(server.discard);
    await back();
    await review();
    await waitFor(() => expect(server.discard).toHaveBeenCalledTimes(1));
    await read('answer');
    await discard('answer');
    expect(screen.queryByRole('heading', { name: 'Review the difference' })).toBeNull();
    expect(box('p1')?.value).toBe('');
    expect(server.create).toHaveBeenCalledTimes(1);
    expect(server.stock.p1).toBe(7);
  });

  it('ends the review also when what it learns came from the sheet and its own question got no answer', async () => {
    const { server, leave, back } = start();
    await count('p1', '8');
    await toReview();
    const end = slow(server.commit);
    await press('Save the count');
    await leave();
    await end('lost');
    server.sell('p1');
    const read = slow(server.get);
    const discard = slow(server.discard);
    await back();
    await review();
    await waitFor(() => expect(server.discard).toHaveBeenCalledTimes(1));
    await read('answer');
    await discard('lost');
    expect(screen.queryByRole('heading', { name: 'Review the difference' })).toBeNull();
    expect(screen.queryByTestId('count-phone-review')).toBeNull();
    expect(box('p1')?.value).toBe('');
    expect(server.stock.p1).toBe(7);
  });

  it('a number typed while it is asked about is the one reviewed and saved, and never the old one', async () => {
    const { server, leave, back } = start();
    await count('p1', '8');
    await toReview();
    const end = slow(server.commit, false);
    await press('Save the count');
    await leave();
    await end('lost');
    const discard = slow(server.discard);
    await back();
    await review();
    await waitFor(() => expect(server.discard).toHaveBeenCalledTimes(1));
    await count('p1', '6');
    await discard('answer');
    expect(screen.queryByRole('heading', { name: 'Review the difference' })).toBeNull();
    expect(box('p1')?.value).toBe('6');
    expect(said()).toContain('Your counts changed. Review them again.');
    await toReview();
    await press('Save the count');
    await screen.findByRole('heading', { name: 'Stock updated for 1 item' });
    expect(server.stock.p1).toBe(6);
  });

  it('that did not go in after all frees its numbers of the time they were first saved', async () => {
    const { server, leave, back } = start();
    await count('p1', '8');
    await toReview();
    const end = slow(server.commit, false);
    await press('Save the count');
    await leave();
    await end('lost');
    await back();
    const unknown = slow(server.discard, false);
    await review();
    await waitFor(() => expect(server.discard).toHaveBeenCalledTimes(1));
    await unknown('lost');
    await screen.findByTestId('count-phone-review');
    await press('Back to the count');
    await toReview();
    expect(server.takes.get('st-1')?.status).toBe('discarded');
    expect(screen.queryByTestId('count-phone-review')).toBeNull();
    await press('Save the count');
    await screen.findByRole('heading', { name: 'Stock updated for 1 item' });
    expect(server.stock.p1).toBe(8);
  });

  it('saved again from the same review answers as saved, and moves nothing', async () => {
    const { server } = start();
    await count('p1', '8');
    await toReview();
    const end = slow(server.commit);
    await press('Save the count');
    await end('lost');
    server.sell('p1');
    await press('Save the count');
    await screen.findByRole('heading', { name: 'Stock updated for 1 item' });
    expect(server.stock.p1).toBe(7);
    expect(kept()).toEqual({});
  });

  it('with no internet since: the same counts go with the time they were first saved, so the server never undoes a sale', async () => {
    const { server, phone, leave, back, items } = start();
    await count('p1', '8');
    await toReview();
    const end = slow(server.commit);
    await press('Save the count');
    await leave();
    await end('lost');
    const since = Date.now();
    await act(async () => { phone.connectivity.set(false); });
    await back();
    await count('p2', '3');
    await review();
    await screen.findByTestId('count-phone-review');
    await press('Save the count');
    await screen.findByTestId('kept-on-phone');
    const lines = items()[0]?.entry?.body.lines as Line[];
    expect(Date.parse(lines.find((l) => l.product_id === 'p1')?.since?.online_as_of ?? '')).toBeLessThanOrEqual(since);
    expect(lines.find((l) => l.product_id === 'p2')?.since).toBeUndefined();
    await expect(server.create(items()[0]?.entry?.body as never, 'k')).rejects.toMatchObject({ code: 'stock_changed_since_count' });
    expect(server.stock.p1).toBe(8);
  });
});

describe('a count reviewed and left', () => {
  it('leaves the sheet when it is saved with Finish it', async () => {
    const { server, leave, back } = start();
    await count('p1', '8');
    await toReview();
    await leave();
    await back();
    expect(box('p1')?.value).toBe('8');
    fireEvent.click(await screen.findByRole('button', { name: 'Finish it' }));
    await screen.findByRole('heading', { name: 'Review the difference' });
    await press('Save the count');
    await press('Start another count');
    expect(box('p1')?.value).toBe('');
    expect(server.stock.p1).toBe(8);
  });
});

describe('a count kept on the phone', () => {
  it('leaves the sheet the person came back to, with no internet', async () => {
    const { phone, leave, back, items } = start(owner, false);
    await count('p1', '8');
    await review();
    await screen.findByTestId('count-phone-review');
    const add = phone.store.addItem.bind(phone.store);
    let go: () => void = () => undefined;
    const gate = new Promise<void>((done) => { go = done; });
    vi.spyOn(phone.store, 'addItem').mockImplementation(async (item) => { await gate; return add(item); });
    await press('Save the count');
    await leave();
    await back();
    expect(box('p1')?.value).toBe('8');
    await act(async () => { go(); await new Promise((done) => setTimeout(done, 50)); });
    expect(items()).toHaveLength(1);
    await waitFor(() => expect(box('p1')?.value).toBe(''));
    expect(kept()).toEqual({});
    expect(said()).toMatch(/saved on this phone/i);
  });

  it('that the phone holds, in an app that was closed during the save, is not on the sheet again', async () => {
    const { phone, items } = start(owner, false);
    await count('p1', '8');
    const before = localStorage.getItem(countKey(window.location.host, branch, owner.user_id ?? ''));
    await review();
    await press('Save the count');
    await screen.findByTestId('kept-on-phone');
    const key = items()[0]?.key;
    cleanup();
    // As the phone stands when the app dies after the entry was written and before the sheet was: the counts are still there.
    localStorage.setItem(countKey(window.location.host, branch, owner.user_id ?? ''), before ?? '');
    const marks = JSON.stringify({ [key ?? '']: { at: JSON.parse(before ?? '{}').at, sent: true, phone: true } });
    localStorage.setItem(`${countKey(window.location.host, branch, owner.user_id ?? '')}.saves`, marks);
    const client = new QueryClient({ mutationCache: doneToasts(), defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><StaffContext.Provider value={{ me: owner, branch }}><OfflineProvider value={phone}><StocktakePage /></OfflineProvider></StaffContext.Provider></QueryClientProvider>);
    await waitFor(() => expect(box('p1')?.value).toBe(''));
    expect(items()).toHaveLength(1);
  });
});

describe('a count with the times it was counted in, saved online', () => {
  it('goes under one key however often Save is tapped, when the answer says nothing for certain', async () => {
    const { server, phone, leave, back } = start();
    await count('p1', '8');
    await act(async () => { phone.connectivity.set(false); });
    await review();
    await screen.findByTestId('count-phone-review');
    await act(async () => { phone.connectivity.set(true); });
    const end = slow(server.create);
    await press('Save the count');
    await waitFor(() => expect(server.create).toHaveBeenCalledTimes(1));
    await end(new RetailError('Bad gateway', 502));
    expect(server.stock.p1).toBe(8);
    server.sell('p1');
    await press('Save the count');
    await screen.findByRole('heading', { name: 'Stock updated for 1 item' });
    expect(server.stock.p1).toBe(7);
    await leave();
    await back();
    expect(box('p1')?.value).toBe('');
  });

  it('left and counted into another save, the server judges it from its own time, and the item is counted again', async () => {
    const { server, phone, leave, back } = start();
    await count('p1', '8');
    await act(async () => { phone.connectivity.set(false); });
    await review();
    await screen.findByTestId('count-phone-review');
    await act(async () => { phone.connectivity.set(true); });
    const end = slow(server.create);
    await press('Save the count');
    await waitFor(() => expect(server.create).toHaveBeenCalledTimes(1));
    await end(new RetailError('Bad gateway', 502));
    server.sell('p1');
    await leave();
    await back();
    expect(box('p1')?.value).toBe('8');
    await review();
    await screen.findByTestId('count-phone-review');
    await press('Save the count');
    await screen.findByTestId('count-recount');
    expect(box('p1')?.value).toBe('');
    expect(server.stock.p1).toBe(7);
  });
});

describe('a first save that a sale since cancels out', () => {
  it('is still seen: one more counted and one sold add up to nothing, and the same count never goes in again', async () => {
    const { server, phone, leave, back } = start();
    await count('p1', '11');
    await act(async () => { phone.connectivity.set(false); });
    await review();
    await screen.findByTestId('count-phone-review');
    await act(async () => { phone.connectivity.set(true); });
    const end = slow(server.create);
    await press('Save the count');
    await waitFor(() => expect(server.create).toHaveBeenCalledTimes(1));
    await end(new RetailError('Bad gateway', 502));
    server.sell('p1');
    expect(server.stock.p1).toBe(10);
    await leave();
    await back();
    await review();
    await screen.findByTestId('count-phone-review');
    await press('Save the count');
    await screen.findByTestId('count-recount');
    expect(box('p1')?.value).toBe('');
    expect(server.stock.p1).toBe(10);
  });
});

describe('a count sent to the owner', () => {
  it('leaves the sheet the person came back to, and is sent once', async () => {
    const { server, leave, back } = start(counter);
    await count('p1', '8');
    const end = slow(server.create);
    await review('Send to the owner');
    await waitFor(() => expect(server.create).toHaveBeenCalledTimes(1));
    await leave();
    await back();
    await end('answer');
    await waitFor(() => expect(box('p1')?.value).toBe(''));
    expect(keptOf(counter)).toEqual({});
    expect(said()).toMatch(/sent to the owner/i);
    expect(server.takes.size).toBe(1);
  });

  it('whose answer was lost waits on the phone under its key, so the owner never gets it twice', async () => {
    const { server, leave, back, items } = start(counter);
    await count('p1', '8');
    const end = slow(server.create);
    await review('Send to the owner');
    await waitFor(() => expect(server.create).toHaveBeenCalledTimes(1));
    await leave();
    await end('lost');
    await back();
    expect(box('p1')?.value).toBe('');
    expect(items()).toHaveLength(1);
    await server.create(items()[0]?.entry?.body as never, items()[0]?.key);
    expect(server.takes.size).toBe(1);
  });

  it('keeps a number typed again while it is on its way, on the page and on the phone', async () => {
    const { server, leave, back } = start(counter);
    await count('p1', '8');
    await count('p2', '3');
    const end = slow(server.create);
    await review('Send to the owner');
    await waitFor(() => expect(server.create).toHaveBeenCalledTimes(1));
    await count('p1', '6');
    await end('answer');
    expect(said()).toMatch(/sent to the owner/i);
    expect(keptOf(counter)).toEqual({ p1: '6' });
    await leave();
    await back();
    expect(box('p1')?.value).toBe('6');
    expect(box('p2')?.value).toBe('');
  });

  it('keeps a number typed again while it is on its way also when the old one is refused', async () => {
    const { server, leave, back } = start(counter);
    await count('p1', '8');
    const first = slow(server.create, false);
    await review('Send to the owner');
    await waitFor(() => expect(server.create).toHaveBeenCalledTimes(1));
    await first(new RetailError('Bad gateway', 502));
    server.sell('p1');
    await leave();
    await back();
    const second = slow(server.create);
    await review('Send to the owner');
    await waitFor(() => expect(server.create).toHaveBeenCalledTimes(2));
    await count('p1', '6');
    await second('answer');
    expect(box('p1')?.value).toBe('6');
    expect(keptOf(counter)).toEqual({ p1: '6' });
    // Issue #1874: the same send under its key, judged from when it was first sent, so the sale since is never counted back.
    expect(server.create.mock.calls[1]?.[1]).toBe(server.create.mock.calls[0]?.[1]);
    expect(server.takes.size).toBe(0);
  });

  // JUSTIFICATION-A3: three new tests of issue #1874, one for each point of the count sent to the owner.
  it('that the server kept and answered with an error that says nothing goes again under its key, so the owner gets it once (#1874)', async () => {
    const { server, items } = start(counter);
    await count('p1', '8');
    const first = slow(server.create);
    await review('Send to the owner');
    await waitFor(() => expect(server.create).toHaveBeenCalledTimes(1));
    await first(new RetailError('Bad gateway', 502));
    expect(box('p1')?.value).toBe('8');
    expect(items()).toHaveLength(0);
    await review('Send to the owner');
    await waitFor(() => expect(server.create).toHaveBeenCalledTimes(2));
    expect(server.create.mock.calls[1]?.[1]).toBe(server.create.mock.calls[0]?.[1]);
    await screen.findByRole('heading', { name: 'Sent to the owner' });
    expect(server.takes.size).toBe(1);
    // With the time it was first sent, which the key leaves out, so one that had not gone in is judged from then.
    expect(server.create.mock.calls[1]?.[0]).toMatchObject({ offline: { online_as_of: expect.any(String) } });
    expect(said()).toMatch(/sent to the owner/i);
  });

  it('never tells a phone that has been online to connect once, when its send had no time of the last contact (#1874)', async () => {
    localStorage.clear();
    const { server } = start(counter);
    await count('p1', '8');
    await count('p2', '3');
    const first = slow(server.create, false);
    await review('Send to the owner');
    await waitFor(() => expect(server.create).toHaveBeenCalledTimes(1));
    await first(new RetailError('Bad gateway', 502));
    await count('p1', '7');
    await review('Send to the owner');
    expect(await screen.findByText(NO_TIME)).toBeTruthy();
    expect(document.body.textContent).not.toContain('Connect once');
    expect(server.create).toHaveBeenCalledTimes(1);
  });

  it('by someone who may save it since the page opened shows the review, and moves no stock before it (#1874)', async () => {
    const { server } = start(counter, true, true);
    await count('p1', '8');
    await review('Send to the owner');
    await screen.findByRole('heading', { name: 'Review the difference' });
    expect(server.create.mock.calls[0]?.[0]).toMatchObject({ commit: false });
    expect(server.stock.p1).toBe(10);
    expect(said()).not.toMatch(/Stock updated|sent to the owner/i);
    await press('Save the count');
    await screen.findByRole('heading', { name: 'Stock updated for 1 item' });
    expect(server.stock.p1).toBe(8);
  });

  it('waits while a send that the app was closed in, or another tab, may still be on its way', async () => {
    const { phone, items } = start(counter, false);
    await count('p1', '8');
    const at = countKey(window.location.host, branch, counter.user_id ?? '');
    const before = localStorage.getItem(at) ?? '';
    await review('Send to the owner');
    await screen.findByTestId('kept-on-phone');
    const item = items()[0]!;
    cleanup();
    localStorage.setItem(at, before);
    localStorage.setItem(`${at}.saves`, JSON.stringify({ [item.id]: { at: JSON.parse(before).at, items: 1, sent: true, phone: true } }));
    await phone.store.putItem({ ...item, formUntil: Date.now() + 9_000 });
    await act(async () => { await phone.engine.load(); });
    const client = new QueryClient({ mutationCache: doneToasts(), defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><StaffContext.Provider value={{ me: counter, branch }}><OfflineProvider value={phone}><StocktakePage /></OfflineProvider></StaffContext.Provider></QueryClientProvider>);
    await waitFor(() => expect(box('p1')?.value).toBe('8'));
    await review('Send to the owner');
    await waitFor(() => expect(said()).toContain(SAVING));
    expect(items()).toHaveLength(1);
    await phone.store.putItem({ ...item, formUntil: undefined });
    await act(async () => { await phone.engine.load(); });
    await review('Send to the owner');
    await waitFor(() => expect(box('p1')?.value).toBe(''));
    expect(items()).toHaveLength(1);
  });
});
