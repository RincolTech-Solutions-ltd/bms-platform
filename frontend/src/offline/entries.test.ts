// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { lastOnline, rememberOnline } from './connectivity';
import { ENTRY_PATHS, UNDATED_KINDS, isKept, lostBody, offlineBody, offlineEntry, sentWords } from './entries';
import { entryStateWords, serverHasWords } from './entry-state';
import { GAVE_UP_CODE, MAX_SERVER_TRIES, RECORD_KINDS, classifyEntry, failedCount, provisionalNumber, sentEntries, waiting, waitingWords, type EntryKind, type OutboxItem } from './outbox';
import { memoryStore } from './store';
import { SyncEngine, type Answer } from './sync-engine';
import { statusWords } from './sync-status';

// Entries kept on the phone with sales in one outbox (issue #812, ADR-067 decision 13): sent in the order they were made,
// one at a time, each under its own key; a refused entry keeps the server's words, does not hold up the rest and is never
// reported to a manager; an entry that waits for approval counts as sent; the waiting count covers sales and entries.
// Fabricated ids and amounts.

const SCOPE = 'test.example|u1';
const AT = Date.parse('2026-11-03T08:00:00Z');

function entry(kind: 'expense' | 'transfer' | 'banking', key: string, minutes: number): OutboxItem {
  return offlineEntry({
    kind, key, scope: SCOPE, branchId: 'b1', branchName: 'Test Branch A', body: { branch_id: 'b1', business_date: '2026-11-03', amount_minor: 1000 },
    amountMinor: 1000, now: new Date(AT + minutes * 60_000),
  });
}

function sale(id: string, minutes: number): OutboxItem {
  return {
    id, scope: SCOPE, key: `key-${id}`, request: { payment_method: 'cash', lines: [], client_sale_id: id, recorded_offline: true },
    occurredAt: new Date(AT + minutes * 60_000).toISOString(), branchId: 'b1', branchName: 'Test Branch A', method: 'cash', totalMinor: 1000,
    lines: [], provisionalNo: provisionalNumber(id), state: 'queued', attempts: 0, nextAttemptAt: 0,
  };
}

function setup(answer: (item: OutboxItem) => Answer) {
  const sent: string[] = [];
  const report = vi.fn(async (i: OutboxItem) => ({ id: `f-${i.id}`, client_sale_id: i.id, status: 'open' as const }));
  const engine = new SyncEngine({
    store: memoryStore(), scope: SCOPE, refreshSession: async () => false, decisions: async () => [], report,
    now: () => AT + 3_600_000, later: () => () => {},
    send: async (i) => {
      sent.push(i.key);
      return answer(i);
    },
  });
  return { engine, sent, report };
}

describe('an entry kept on the phone', () => {
  it('goes without its dates, with when it was made and the server time last seen', () => {
    const body = offlineBody({ branch_id: 'b1', business_date: '2026-11-01', transfer_date: '2026-11-01', occurred_on: '2026-11-01', amount_minor: 5 }, '2026-11-03T08:00:00.000Z', '2026-11-03T07:00:00.000Z');
    expect(body).toEqual({ branch_id: 'b1', amount_minor: 5, offline: { occurred_at: '2026-11-03T08:00:00.000Z', online_as_of: '2026-11-03T07:00:00.000Z', rules: 2 } });
    const item = entry('expense', 'k1', 0);
    expect(item.id).toBe('k1');
    expect(item.entry?.path).toBe(ENTRY_PATHS.expense);
    expect(item.entry?.words).toBe('Expense');
    expect(isKept({ kept: item })).toBe(true);
    expect(isKept({ id: 'x' })).toBe(false);
  });

  it('keeps the earlier day chosen on an expense or savings (issue #1041), and on any other form with its reason (issue #1864)', () => {
    const chosen = { branch_id: 'b1', business_date: '2026-11-30', amount_minor: 5 };
    const at = '2026-12-06T17:45:00.000Z';
    for (const kind of ['expense', 'savings'] as const) {
      expect(offlineBody(chosen, at, undefined, kind)).toEqual({ ...chosen, offline: { occurred_at: at, rules: 2 } });
      // The owner's typed reason goes with the day, so the server judges it as it was chosen online (ADR-120).
      expect(offlineBody({ ...chosen, date_reason: 'Receipt found late' }, at, undefined, kind).date_reason).toBe('Receipt found late');
      const item = offlineEntry({ kind, key: `k-${kind}`, scope: SCOPE, branchId: 'b1', branchName: 'Test Branch A', body: chosen, now: new Date(AT) });
      expect(item.entry?.body.business_date).toBe('2026-11-30');
    }
    for (const kind of ['banking', 'withdrawal'] as const) {
      expect(offlineBody(chosen, at, undefined, kind).business_date).toBeUndefined();
      expect(offlineBody({ ...chosen, date_reason: ' ' }, at, undefined, kind).business_date).toBeUndefined();
      expect(offlineBody({ ...chosen, date_reason: 'Slip found late' }, at, undefined, kind)).toEqual({ ...chosen, date_reason: 'Slip found late', offline: { occurred_at: at, rules: 2 } });
    }
    expect(offlineBody({ transfer_date: '2026-11-30', date_reason: 'Slip found late' }, at, undefined, 'transfer')).toMatchObject({ transfer_date: '2026-11-30', date_reason: 'Slip found late' });
    // No day chosen (today): nothing to keep, and the server dates the entry by the phone.
    expect(offlineBody({ branch_id: 'b1', amount_minor: 5 }, at, undefined, 'expense').business_date).toBeUndefined();
  });

  it('sends a lost online request again with when it was made, always (third review of #839)', () => {
    expect(lostBody({ amount_minor: 5 }, '2026-11-03T20:58:00.000Z', '2026-11-03T20:57:00.000Z')).toEqual({
      amount_minor: 5,
      offline: { occurred_at: '2026-11-03T20:58:00.000Z', online_as_of: '2026-11-03T20:57:00.000Z', rules: 2 },
    });
    // The owner's chosen earlier day (ADR-120) stays in the body; the server keeps it over the block.
    const owners = { amount_minor: 5, business_date: '2026-11-01', date_reason: 'Entered late' };
    expect(lostBody(owners, '2026-11-03T20:58:00.000Z')).toEqual({ ...owners, offline: { occurred_at: '2026-11-03T20:58:00.000Z', rules: 2 } });
    const lost = offlineEntry({ kind: 'expense', key: 'k-lost', scope: SCOPE, branchId: 'b1', branchName: 'Test Branch A', body: { amount_minor: 5 }, now: new Date(AT), lost: true });
    expect((lost.entry?.body.offline as { occurred_at: string }).occurred_at).toBe(lost.occurredAt);
  });

  it('is sent with the sales in the order everything was made, one key each, once', async () => {
    const { engine, sent } = setup((i) => ({ status: 201, body: { id: `rec-${i.key}`, sale_no: 'RS-1' } }));
    await engine.queue(entry('transfer', 'k-move', 3));
    await engine.queue(sale('s1', 2));
    await engine.queue(entry('expense', 'k-exp', 1));
    expect(waiting(engine.snapshot().items)).toHaveLength(3);
    expect(waitingWords(waiting(engine.snapshot().items).length)).toBe('3 waiting to sync');
    await engine.sync();
    await engine.sync();
    expect(sent).toEqual(['k-exp', 'key-s1', 'k-move']);
    expect(waiting(engine.snapshot().items)).toHaveLength(0);
    expect(sentEntries(engine.snapshot().items).map((i) => i.recorded?.id)).toEqual(['rec-k-move', 'rec-k-exp']);
  });

  it('keeps a refusal with the server words, never reports it to a manager, and sends the rest', async () => {
    const { engine, sent, report } = setup((i) =>
      i.key === 'k-bad'
        ? { status: 422, body: { code: 'validation_failed', detail: 'Check the amount.' } }
        : { status: 201, body: { id: `rec-${i.key}` } });
    await engine.queue(entry('expense', 'k-bad', 1));
    await engine.queue(entry('banking', 'k-good', 2));
    await engine.sync();
    expect(sent).toEqual(['k-bad', 'k-good']);
    const [bad, good] = engine.snapshot().items;
    expect(bad?.state).toBe('failed');
    expect(bad?.error?.message).toBe('Check the amount.');
    expect(good?.state).toBe('sent');
    expect(report).not.toHaveBeenCalled();
    // The count is what still waits: the refused one, with its own word.
    expect(statusWords('online', waiting(engine.snapshot().items).length, failedCount(engine.snapshot().items))).toBe('1 needs attention, Online');
    // Its maker discards it: gone from the phone, nothing more sent.
    expect((await engine.takeBack('k-bad', 'fixed'))?.key).toBe('k-bad');
    expect(waiting(engine.snapshot().items)).toHaveLength(0);
    expect(await engine.takeBack('k-good', 'fixed')).toBeUndefined();
  });

  it('says what became of an entry the server had already, when it is sent again late (#1740)', () => {
    const since = (body: object, kind?: Parameters<typeof classifyEntry>[2]) => {
      const out = classifyEntry(201, { id: 'r1', ...body }, kind);
      return out.kind === 'sent' ? out.recorded?.since : out.kind;
    };
    expect(since({ voided: true }, 'expense')).toBe('voided');
    expect(since({ status: 'voided' }, 'purchase')).toBe('voided');
    expect(since({ status: 'cancelled' }, 'transfer')).toBe('cancelled');
    expect(since({ undone: true }, 'usage')).toBe('undone');
    expect(since({ status: 'reversed' }, 'account-payment')).toBe('reversed');
    // The reversal of a payment did what it was made for; a record that stands says nothing.
    expect(since({ status: 'reversed' }, 'payment-reversal')).toBeUndefined();
    expect(since({ voided: false, status: 'posted' }, 'purchase')).toBeUndefined();
    expect(classifyEntry(202, { approval_id: 'a1', status: 'rejected' }, 'expense')).toEqual({ kind: 'sent', recorded: { id: 'a1', waiting: false, since: 'not approved' } });
    const sent = (s: 'voided' | 'not approved'): OutboxItem => ({ ...entry('expense', 'k-late', 1), state: 'sent', recorded: { id: 'r1', waiting: false, since: s } });
    expect(entryStateWords(sent('voided'))).toBe('Sent. It was recorded before and has been voided since.');
    expect(entryStateWords(sent('not approved'))).toBe('Sent. It was not approved, so it is not recorded.');
    expect(sentWords(sent('voided'))).toContain('has been voided since');
  });

  it("shows the server's amount and day of an entry when they are not the phone's (#1740)", () => {
    const sent = (kind: Parameters<typeof classifyEntry>[2], body: object): OutboxItem => {
      const out = classifyEntry(201, { id: 'r1', ...body }, kind);
      return { ...entry('expense', 'k-late', 1), totalMinor: 1000, state: 'sent', recorded: out.kind === 'sent' ? out.recorded : undefined };
    };
    expect(serverHasWords(sent('expense', { amount_minor: 1000, business_date: '2026-11-03' }))).toBe('');
    expect(serverHasWords(sent('expense', { amount_minor: 2500, business_date: '2026-11-03' }))).toMatch(/^ The server has it as UGX\s2,500\.$/);
    expect(serverHasWords(sent('expense', { amount_minor: 1000, business_date: '2026-10-26' }))).toMatch(/^ The server has it on .*26 Oct.*\.$/);
    expect(serverHasWords(sent('purchase', { total_minor: 2500, purchased_on: '2026-10-26' }))).toMatch(/as UGX\s2,500 on .*26 Oct/);
    expect(serverHasWords(sent('sale-payment', { payment: { id: 'p1', amount_minor: 2500, paid_on: '2026-11-03' } }))).toMatch(/2,500/);
    // An earlier day chosen in the form is the day of the entry, whenever it was made: nothing to say when the server has it on that day.
    const chosen = (kind: Parameters<typeof classifyEntry>[2], field: string, day: string, serverDay: string) => {
      const item = sent(kind, { amount_minor: 1000, [field]: serverDay });
      return serverHasWords({ ...item, entry: { ...item.entry!, body: { [field]: day } } });
    };
    for (const [kind, field] of [['expense', 'business_date'], ['transfer', 'transfer_date'], ['sale-payment', 'paid_on'], ['purchase', 'purchased_on']] as const) {
      expect(chosen(kind, field, '2026-10-26', '2026-10-26'), kind).toBe('');
      expect(chosen(kind, field, '2026-10-26', '2026-11-03'), kind).toMatch(/^ The server has it on .*3 Nov.*\.$/);
    }
    // The reversal's answer is the payment it reversed.
    expect(serverHasWords(sent('payment-reversal', { status: 'reversed', amount_minor: 2500, paid_on: '2026-10-26' }))).toBe('');
  });

  it('counts an answer that waits for an administrator as sent, as online (ADR-091)', async () => {
    expect(classifyEntry(202, { approval_id: 'a1', amount_minor: 1000 })).toEqual({ kind: 'sent', recorded: { id: 'a1', waiting: true } });
    const { engine } = setup(() => ({ status: 202, body: { approval_id: 'a1' } }));
    await engine.queue(entry('expense', 'k-big', 1));
    await engine.sync();
    const [item] = engine.snapshot().items;
    expect(item?.recorded).toEqual({ id: 'a1', waiting: true });
    expect(item && sentWords(item)).toBe('Expense sent. It waits for an administrator to approve it.');
  });

  it('sends the later of the last answered ping and the catalogue time as online_as_of, for sellers and others (review of #839)', () => {
    localStorage.clear();
    expect(lastOnline()).toBeUndefined();
    rememberOnline('Tue, 03 Nov 2026 09:00:00 GMT');
    expect(lastOnline()).toBe('2026-11-03T09:00:00.000Z');
    expect(lastOnline('2026-11-03T08:00:00.000Z')).toBe('2026-11-03T09:00:00.000Z');
    expect(lastOnline('2026-11-03T10:00:00.000Z')).toBe('2026-11-03T10:00:00.000Z');
    rememberOnline('not a date');
    expect(lastOnline()).toBe('2026-11-03T09:00:00.000Z');
  });

  it('refuses a clash (409) instead of trying it again, and tries a key still in progress again', () => {
    expect(classifyEntry(409, { code: 'suggestion_changed', detail: 'The day changed. Look again.' })).toEqual({ kind: 'refused', code: 'suggestion_changed', message: 'The day changed. Look again.' });
    expect(classifyEntry(409, { code: 'idempotency_in_progress' }).kind).toBe('retry');
    // Issue #1710: other work held what it needed and nothing was saved. No clash with the entry itself, so it goes again.
    for (const code of ['transaction_conflict', 'lock_timeout']) expect(classifyEntry(409, { code, detail: 'Send the same request again.' })).toMatchObject({ kind: 'retry', answered: true, message: expect.stringMatching(/busy/) });
    expect(classifyEntry(503, {}).kind).toBe('retry');
  });

  // JUSTIFICATION-A3: a new test the fifth review of #839 asks for (gave-up reached through real retries), not a mechanism.
  it('gives up on an entry the server keeps answering without taking it, never reports it, and Send again keeps its key', async () => {
    let now = AT;
    let busy = true;
    const sent: string[] = [];
    const report = vi.fn();
    const engine = new SyncEngine({
      store: memoryStore(), scope: SCOPE, refreshSession: async () => false, decisions: async () => [], report,
      now: () => now, later: () => () => {},
      send: async (i) => {
        sent.push(i.key);
        return busy ? { status: 503, body: { detail: 'Busy.' } } : { status: 201, body: { id: 'rec-1' } };
      },
    });
    await engine.queue(entry('expense', 'k-busy', 0));
    for (let n = 0; n < MAX_SERVER_TRIES; n++) {
      await engine.syncNow();
      now += 3_600_000;
    }
    const [item] = engine.snapshot().items;
    expect(item).toMatchObject({ state: 'failed', error: { code: GAVE_UP_CODE } });
    expect(sent).toEqual(Array(MAX_SERVER_TRIES).fill('k-busy'));
    expect(report).not.toHaveBeenCalled();
    busy = false;
    await engine.sendAgain('k-busy');
    expect(sent.at(-1)).toBe('k-busy');
    expect(engine.snapshot().items[0]?.state).toBe('sent');
  });
});

// The second slice of issue #1055 (ADR-152, NFR-OFF-14): payments, a reversal, a price change, an advance and a repayment
// kept on the phone. Each goes to the route of its record under its own key; those with a day carry when they were made and
// keep the day chosen in the form; a price change and a reversal have no day and go as sent online, the price with the version
// it was made against.
describe('the entries of the second slice of issue #1055', () => {
  const made = (kind: 'sale-payment' | 'account-payment' | 'payment-reversal' | 'price' | 'advance' | 'repayment', path: string, body: Record<string, unknown>, headers?: Record<string, string>) =>
    offlineEntry({ kind, path, key: `k-${kind}`, scope: SCOPE, branchId: 'b1', branchName: 'Test Branch A', body, now: new Date(AT), ...(headers ? { headers } : {}) });

  it('dates a payment, an advance and a repayment by when they were made and keeps a chosen paid_on', () => {
    const pay = made('sale-payment', '/api/v1/retail/sales/s1/payments', { amount_minor: 1000, method: 'cash', paid_on: '2026-11-02' });
    expect(pay.entry?.path).toBe('/api/v1/retail/sales/s1/payments');
    expect(pay.entry?.body).toEqual({ amount_minor: 1000, method: 'cash', paid_on: '2026-11-02', offline: { occurred_at: new Date(AT).toISOString(), rules: 2 } });
    const advance = made('advance', ENTRY_PATHS.advance, { branch_id: 'b1', business_date: '2026-11-03', party_id: 'o1', principal_minor: 5000 });
    expect(advance.entry?.body.business_date).toBeUndefined();
    expect(advance.entry?.words).toBe('Advance');
    const repay = made('repayment', '/api/v1/retail/advances/a1/repayments', { amount_minor: 2000, method: 'cash' });
    expect((repay.entry?.body.offline as { occurred_at?: string }).occurred_at).toBe(new Date(AT).toISOString());
    expect(made('account-payment', '/api/v1/retail/customers/c1/payments', { amount_minor: 1 }).entry?.words).toBe('Payment');
  });

  it('sends a price change and a reversal as made online, the price with its If-Match', () => {
    const price = made('price', '/api/v1/retail/products/p1/prices', { sell_minor: 1800, reason: 'Test' }, { 'If-Match': '"4"' });
    expect(price.entry?.body).toEqual({ sell_minor: 1800, reason: 'Test' });
    expect(price.entry?.headers).toEqual({ 'If-Match': '"4"' });
    const reversal = made('payment-reversal', '/api/v1/retail/customers/c1/payments/r1/reverse', { reason: 'Test wrong buyer' });
    expect(reversal.entry?.body).toEqual({ reason: 'Test wrong buyer' });
    expect(reversal.entry?.words).toBe('Payment reversal');
  });

  it('reads a price change refused as stale in plain words, as a refusal its maker fixes', () => {
    const outcome = classifyEntry(409, { code: 'version_conflict', detail: 'The resource changed since it was read; the current version is 5.' }, 'price');
    expect(outcome).toMatchObject({ kind: 'refused', code: 'version_conflict' });
    expect(outcome.kind === 'refused' && outcome.message).toContain('Tap Fix');
    // Only a price change is told about a price (review of #1057): another kind keeps the server's own words.
    const other = classifyEntry(409, { code: 'version_conflict', detail: 'The resource changed since it was read.' }, 'advance');
    expect(other.kind === 'refused' && other.message).toBe('The resource changed since it was read.');
  });
});

describe('an entry sent again after more than 7 days is recorded once (issue #1740, ADR-249)', () => {
  const root = join(process.cwd(), '..');
  const adr = readFileSync(join(root, 'docs/adr/ADR-249-an-entry-of-the-phone-is-recorded-once-however-late-it-is-sent-again.md'), 'utf8');
  const serverTest = readFileSync(join(root, 'backend/src/test/java/com/rincoltech/bms/retail/RetailEntrySentAgainLateIT.java'), 'utf8');
  const rows = [...adr.matchAll(/^ *\| `([a-z-]+)` \| (`\/api[^|]*) \| (yes|no) \|(.*)\|$/gm)].map(([, kind = '', routes = '', kept, why = '']) => ({
    kind, routes: [...routes.matchAll(/`([^`]+)`/g)].map(([, route = '']) => route), kept: kept === 'yes', why: why.trim(),
  }));

  it('says for every kind the phone keeps how the server knows it again', () => {
    // A new kind without a row in the table of ADR-249 stops here: choose whether its route calls Idempotency.onceForGood.
    expect(rows.map((r) => r.kind).sort()).toEqual(['sale', ...Object.keys(ENTRY_PATHS)].sort());
    for (const r of rows.filter((x) => x.kind !== 'sale')) {
      const usual = ENTRY_PATHS[r.kind as EntryKind].replace(/\?.*/, '');
      expect(r.routes.length > 0 && r.routes.every((route) => route.startsWith(usual)), r.kind).toBe(true);
    }
  });

  it('rests on a temporary id only for a record that moves no money and no stock, as Quick add does', () => {
    for (const r of rows.filter((x) => !x.kept)) {
      expect(r.why, r.kind).not.toBe('');
      if (r.kind === 'sale') continue;
      expect(RECORD_KINDS, r.kind).toContain(r.kind);
      expect(UNDATED_KINDS, r.kind).toContain(r.kind);
    }
  });

  it('sends every one of them again to the real server after its key is gone', () => {
    for (const r of rows) {
      for (const route of r.routes) {
        // "/sales/{id}/payments" is written there as "/sales/" + id + "/payments".
        for (const part of route.replace('/api/v1/retail', '').split('{id}')) expect(serverTest, `${r.kind}: ${route}`).toContain(part);
      }
    }
  });
});
