import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useRef, useState, type MutableRefObject, type ReactNode } from 'react';
import { showWhen } from '../api/business-day';
import { api, problemOf } from '../api/client';
import { BusyButton } from '../app/ui/BusyButton';
import { useBackCloses } from '../app/back';
import { money } from '../areas/staff/retail/ui';
import { EntryState, KEY_REUSED_CODE, LATE_WORDS, MAY_BE_RECORDED_WORDS, NO_CUSTOMER_WORDS, SEND_AGAIN_WORDS, SETTLED_WORDS, entryStateWords, makerName, mayBeRecorded } from './entry-state';
import { useFinishFix } from './finish-fix';
import { GAVE_UP_CODE, attentionShort, attentionWords, beingChanged, discarded, heldWords, needsSomebody, sentEntries, waiting, waitingWords, waitsOnWords, type OutboxItem } from './outbox';
import { Reach } from './not-the-internet';
import { useOffline, useOnline, useOutbox } from './offline-context';
import { SALE_CREATE, SALE_VOID } from '../areas/staff/retail/permissions';
import { useOptionalStaff } from '../areas/staff/context';
import { Amounts } from '../components/Amounts';
import { icons } from '../components/icons';

// The status in the staff bar (issue #458, ADR-067 decision 10): a dot, green online, grey offline, amber while sending,
// with the state in words (Online, Offline, Syncing) and "3 waiting to sync" beside it ("3 waiting" on a narrow screen). Below
// 430px it is the dot and the number alone ("3"), so the branch name keeps its room (issue #605); its name keeps the words. Since
// issue #526 it is drawn only while offline, sending, or with sales waiting or failed; online with nothing waiting shows nothing. Tapping it opens a sheet of the queued and failed sales with Sync now and, for a
// manager (retail.offline.resolve), the sales other people's phones could not record. Nothing is drawn for a person who
// does not sell. While an entry failed, or is being changed by its maker (issue #1741), the button and the sheet say that first (issue #1762): the warning icon in place of the dot, how many
// need attention in place of how many wait, and the same words as the sheet's heading; online or offline is said in words below it.

export type DotState = 'online' | 'offline' | 'syncing';

export function dotState(online: boolean, syncing: boolean): DotState {
  if (!online) return 'offline';
  return syncing ? 'syncing' : 'online';
}

const DOT_WORDS: Record<DotState, string> = { online: 'Online', offline: 'Offline', syncing: 'Syncing' };

const SIGN_IN = 'Sign in again';

/**
 * The accessible name of the button: "Offline, 3 waiting to sync", or first of all "1 needs attention" or "Sign in again". It begins with the words
 * that are seen on it (WCAG 2.5.3, issue #1766). `count` has the failed ones in it.
 */
export function statusWords(state: DotState, count: number, failed: number, signIn = false, gone = 0): string {
  return [attentionShort(failed) || (signIn && SIGN_IN), DOT_WORDS[state], waitingWords(count - failed), gone > 0 && `${gone} discarded`].filter(Boolean).join(', ');
}

/** The heading of the sheet: how the entries of this phone stand. For a manager, who sees other phones' sales below it, it names this phone. */
export function sheetTitle(count: number, failed: number, signIn = false, manager = false): string {
  if (failed > 0) return attentionWords(failed);
  if (signIn) return SIGN_IN;
  return count === 0 ? (manager ? 'Nothing is waiting on this phone' : 'Nothing is waiting to sync') : count === 1 ? '1 entry is waiting to sync' : `${count} entries are waiting to sync`;
}

/** Under it, whether the phone is online, and what waits beside the failed ones. */
export function lineWords(state: DotState, count: number, failed: number, signIn = false): string {
  const more = failed > 0 ? count - failed : 0;
  const line = state === 'syncing' ? 'Online, sending now.' : `${DOT_WORDS[state]}.`;
  if (signIn && failed === 0) return `${line} ${sheetTitle(count, 0)}.`;
  return more === 0 ? line : `${line} ${more} more ${more === 1 ? 'is' : 'are'} waiting to sync.`;
}

function openSheet(d: HTMLDialogElement | null) {
  if (!d) return;
  if (typeof d.showModal === 'function') d.showModal();
  else d.setAttribute('open', '');
}

function closeSheet(d: HTMLDialogElement | null) {
  if (!d) return;
  if (typeof d.close === 'function') d.close();
  else d.removeAttribute('open');
}

const METHOD_WORDS: Record<string, string> = { cash: 'Cash', mobile_money: 'Mobile money', bank: 'Bank', credit: 'Credit' };

const OPEN_WAITING = 'bms:open-waiting';

/** Opens the list of what waits on this phone from a page that counts it (Close the day, issue #1511): the bar's own sheet. */
export const openWaiting = (): void => void window.dispatchEvent(new Event(OPEN_WAITING));

/**
 * `quiet` (the one-row bar of a phone's list, issue #1395): nothing while all is well, for a manager too, whose way to the sheet is
 * then `opener`, a row of the account menu.
 */
export function SyncStatus({ quiet = false, opener }: { quiet?: boolean; opener?: MutableRefObject<(() => void) | null> } = {}) {
  const offline = useOffline();
  const online = useOnline();
  const outbox = useOutbox();
  useFinishFix();
  const sheet = useRef<HTMLDialogElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  // Open or not, for the phone's Back (issue #1075): the sheet closes first. Its own Escape closes it too (the close event).
  const [shown, setShown] = useState(false);
  /** What Check again read; said until it is tapped again, or the sheet opens again. */
  const [checked, setChecked] = useState<string | null>(null);
  const show = () => {
    openSheet(sheet.current);
    // The browser gives the focus to the first button, far down the list with large text, and scrolls there: the heading is read first.
    sheet.current?.querySelector<HTMLElement>('#sync-title')?.focus();
    setShown(true);
    setChecked(null);
    // Another tab may have changed the outbox since this one read it (issue #1766). A run reads it itself.
    if (!outbox.syncing) void offline?.engine.load().catch(() => undefined);
  };
  const hide = () => {
    closeSheet(sheet.current);
    setShown(false);
  };
  const closed = () => {
    setShown(false);
    // The browser gives the focus back to the button. When what it stood for was settled in the sheet it is gone, and the page has the focus.
    // Whatever else has the focus keeps it, as the account button does when its menu opened the sheet.
    const has = document.activeElement;
    if (button.current || (has && has !== document.body && !sheet.current?.contains(has))) return;
    const page = document.querySelector('main');
    page?.setAttribute('tabindex', '-1');
    page?.focus({ preventScroll: true });
  };
  useBackCloses(shown, hide);
  useEffect(() => {
    if (!opener) return;
    opener.current = show;
    return () => { opener.current = null; };
  });
  useEffect(() => {
    window.addEventListener(OPEN_WAITING, show);
    return () => window.removeEventListener(OPEN_WAITING, show);
  });
  if (!offline) return null;
  const list = waiting(outbox.items, outbox.formHeld);
  // Of the list, as is the count: one that a form of this tab still holds is in neither (issue #1766).
  const failed = list.filter(needsSomebody).length;
  const gone = discarded(outbox.items).length;
  const signIn = outbox.needsSignIn;
  const state = dotState(online, outbox.syncing);
  const words = statusWords(state, list.length, failed, signIn, gone);
  // Online with nothing waiting draws no dot for a seller (issue #526): the bar stays quiet until the dot has news. A manager
  // (retail.offline.resolve) always has it, since its sheet is where other phones' refused sales and the clashes are settled.
  // The sheet stays mounted, so one open while the last sale is sent stays open and says nothing is waiting.
  const news = (offline.manager && !quiet) || signIn || state !== 'online' || list.length > 0 || gone > 0;
  return (
    <div className="sync-status">
      {news && (
        <button ref={button} type="button" className="btn-ghost btn-sm sync-button" aria-haspopup="dialog" aria-label={words} title={words} data-tour="sync-status" onClick={show}>
          {failed > 0 || signIn ? (
            <>
              <span className="sync-attention" data-testid="sync-dot" data-state="attention" aria-hidden="true">{icons.error}</span>
              <span className="sync-count sync-attention" aria-hidden="true">
                <span className="sync-word">{attentionShort(failed) || SIGN_IN}</span>
                {(failed > 0 || list.length > 0) && <span className="sync-number">{failed || list.length}</span>}
              </span>
            </>
          ) : (
            <>
              {/* Nothing waits and a manager discarded something: a mark of its own, since a narrow bar has only the mark and the number (issue #1770).
                  Offline, the banner under the bar says so, and the offline dot keeps its place (issue #1877). */}
              {list.length === 0 && gone > 0 && state === 'online'
                ? <span className="sync-gone" data-testid="sync-dot" data-state="discarded" aria-hidden="true">{icons.discarded}</span>
                : <span className={`sync-dot sync-dot-${state}`} data-testid="sync-dot" data-state={state} aria-hidden="true" />}
              {/* The state in words beside the dot, so it never rests on colour alone (WCAG 1.4.1); the button's name says it all. */}
              <span className="sync-word" data-testid="sync-word" aria-hidden="true">
                {DOT_WORDS[state]}
              </span>
              {list.length > 0 && (
                <span className="sync-count" aria-hidden="true">
                  <span className="sync-long">{waitingWords(list.length)}</span>
                  <span className="sync-short">{list.length} waiting</span>
                  <span className="sync-number">{list.length}</span>
                </span>
              )}
              {list.length === 0 && gone > 0 && (
                <span className="sync-count" aria-hidden="true">
                  <span className="sync-word">{gone} discarded</span>
                  <span className="sync-number">{gone}</span>
                </span>
              )}
            </>
          )}
        </button>
      )}
      <dialog ref={sheet} className="sheet sync-sheet" aria-labelledby="sync-title" onClose={closed}>
        <SyncSheet open={shown} online={online} onClose={hide} checked={checked} setChecked={setChecked} />
      </dialog>
    </div>
  );
}

/** "2 sales from another person are waiting on this phone", or an empty string. */
export function othersWords(count: number): string {
  if (count === 0) return '';
  return count === 1 ? '1 sale from another person is waiting on this phone.' : `${count} sales from another person are waiting on this phone.`;
}

/** On a shared phone: what other people left queued here, sent when they sign in on it again (ADR-067 decision 9). */
export function OthersWaitingNote() {
  const offline = useOffline();
  const count = offline?.othersWaiting ?? 0;
  if (count === 0) return null;
  return (
    <p role="status" className="alert alert-warning" data-testid="others-waiting">
      {othersWords(count)} They are sent when that person signs in here again. Managers can see them meanwhile.
    </p>
  );
}

/**
 * The rows of the open sheet in the order in which they stood when it was opened, new ones last: one that is sent, or that fails, while the person looks
 * stays where it is, so no button moves under a finger (review of #1806). What is sent moves to its own list when the sheet is opened again.
 */
function useSteadyRows(open: boolean, items: readonly OutboxItem[], waits: readonly OutboxItem[]): OutboxItem[] {
  const order = useRef<string[]>([]);
  // What needs somebody stands first, then what goes by itself, each oldest first.
  const first = [...waits].sort((a, b) => Number(needsSomebody(b)) - Number(needsSomebody(a)));
  if (!open) order.current = [];
  else order.current = [...order.current, ...first.map((i) => i.id).filter((id) => !order.current.includes(id))];
  if (!open) return first;
  return order.current.map((id) => items.find((i) => i.id === id)).filter((i): i is OutboxItem => i !== undefined && (i.state === 'sent' || waits.includes(i)));
}

/** A row that keeps its height when its buttons go because it is being sent, so the rows under it stay where they are. */
function Row({ failed, children }: { failed: boolean; children: ReactNode }) {
  const row = useRef<HTMLLIElement>(null);
  const height = useRef(0);
  useLayoutEffect(() => {
    const el = row.current;
    if (!el) return;
    const live = el.querySelector('button') !== null;
    if (live) {
      el.style.minHeight = '';
      height.current = el.offsetHeight;
    } else el.style.minHeight = height.current > 0 ? `${height.current}px` : '';
  });
  return <li ref={row} className={failed ? 'sync-row sync-row-failed' : 'sync-row'}>{children}</li>;
}

function SyncSheet({ open, online, onClose, checked, setChecked }: { open: boolean; online: boolean; onClose: () => void; checked: string | null; setChecked: (words: string | null) => void }) {
  const offline = useOffline();
  const outbox = useOutbox();
  const staff = useOptionalStaff();
  const list = waiting(outbox.items, outbox.formHeld);
  const rows = useSteadyRows(open, outbox.items, list);
  const failed = list.filter(needsSomebody).length;
  const state = dotState(online, outbox.syncing);
  // Sync now sends no failed entry. What managers decided about a failed sale is read by a run alone, so with nothing else to send the button asks
  // for that; about an entry no manager decides.
  const nothingToSend = list.length === failed;
  const check = nothingToSend && list.some((i) => !i.entry && i.state === 'failed');
  const gone = discarded(outbox.items);
  const sent = sentEntries(outbox.items).filter((i) => !rows.includes(i));
  const mayChangeSales = [SALE_CREATE, SALE_VOID].every((p) => (staff?.me.permissions ?? []).includes(p));
  if (!offline) return null;
  const checkAgain = async () => {
    setChecked(null);
    const read = await offline.engine.checkDecisions().catch(() => undefined);
    // What was decided shows in the list itself.
    if (read !== 'decided') setChecked(read === 'open' ? 'No manager has decided yet.' : 'This could not be checked. Try again.');
  };
  return (
    <div className="stack">
      <div>
        <h2 id="sync-title" className="sync-title" tabIndex={-1}>
          {(failed > 0 || outbox.needsSignIn) && <span className="sync-attention" aria-hidden="true">{icons.error}</span>}
          {sheetTitle(list.length, failed, outbox.needsSignIn, offline.manager)}
        </h2>
        <p className="sync-line">
          {/* Never a green one while the sign-in has expired: nothing is sent then. */}
          {!(outbox.needsSignIn && online) && <span className={`sync-dot sync-dot-${state}`} aria-hidden="true" />}
          {lineWords(state, list.length, failed, outbox.needsSignIn)}
        </p>
      </div>
      {offline.othersWaiting > 0 && <p className="muted">{othersWords(offline.othersWaiting)}</p>}
      {outbox.needsSignIn && (
        <p role="alert" className="alert alert-warning">
          Your sign-in has expired. Sign in again to send the waiting sales.
        </p>
      )}
      {outbox.notSent && !rows.some((i) => i.id === outbox.notSentId) && <p role="status">{outbox.notSent === 'late' ? LATE_WORDS : SETTLED_WORDS[outbox.notSent]}</p>}
      {rows.length > 0 && (
        <ul className="sync-list" aria-label="Waiting to sync">
          {rows.map((item) => (
            <SyncRow key={item.id} item={item} onAgain={() => void offline.engine.sendAgain(item.id)} onFixed={onClose} />
          ))}
        </ul>
      )}
      {gone.length > 0 && (
        <ul className="sync-list" aria-label="Discarded by a manager">
          {gone.map((item) => (
            <li key={item.id} className="sync-row sync-row-failed">
              <div>
                <strong>{item.provisionalNo}</strong> {showWhen(item.occurredAt)}, {item.branchName}, {METHOD_WORDS[item.method ?? ''] ?? item.method} <Amounts>{money(item.totalMinor)}</Amounts>
              </div>
              <p className="sync-reason">Discarded by a manager. It is not recorded and is not sent again.</p>
            </li>
          ))}
        </ul>
      )}
      {sent.length > 0 && (
        <ul className="sync-list" aria-label="Sent in the last day">
          {sent.map((item) => (
            <SyncRow key={item.id} item={item} onAgain={() => undefined} onFixed={onClose} />
          ))}
        </ul>
      )}
      <p className="muted">
        {online
          ? 'Sales and other entries of this phone are sent one at a time, oldest first.'
          : <Reach>Sales and other entries are kept on this phone and sent when it is back online.</Reach>}{' '}
        An entry that was not sent yet can be fixed or discarded here. {mayChangeSales ? 'A sale cannot: change it in Sales once it is sent.' : 'A sale cannot: once it is sent, ask a manager to change it.'}
      </p>
      {check && !outbox.syncing && !outbox.needsSignIn && checked && <p role="status">{checked}</p>}
      <div className="form-actions">
        <button type="button" className={check ? undefined : 'btn-primary'} disabled={!online || outbox.syncing || (nothingToSend && !check)} onClick={() => void (check ? checkAgain() : offline.engine.syncNow())}>
          {outbox.syncing ? 'Syncing' : check ? 'Check again' : 'Sync now'}
        </button>
        <button type="button" className="btn-ghost" onClick={onClose}>
          Close
        </button>
      </div>
      {online && <ManagerQueue />}
    </div>
  );
}

function SyncRow({ item, onAgain, onFixed }: { item: OutboxItem; onAgain: () => void; /** Its form opens: the sheet over it goes. */ onFixed: () => void }) {
  const offline = useOffline();
  const outbox = useOutbox();
  const failed = item.state === 'failed';
  // Issue #1055: a sale that uses a new item added on the phone goes after it, and says so.
  const waits = item.state === 'queued' ? waitsOnWords(item, outbox.items) : '';
  const late = outbox.notSent && outbox.notSentId === item.id && <p role="status">{outbox.notSent === 'late' ? LATE_WORDS : SETTLED_WORDS[outbox.notSent]}</p>;
  if (item.entry) {
    return (
      <Row failed={failed && !beingChanged(item)}>
        <div>
          <strong>{item.entry.words}</strong> {showWhen(item.occurredAt)}, {item.branchName}<Amounts>{item.totalMinor > 0 ? `, ${money(item.totalMinor)}` : ''}</Amounts>
        </div>
        <EntryState item={item} onFixed={onFixed} />
        {late}
      </Row>
    );
  }
  return (
    <Row failed={failed}>
      <div>
        <strong>{item.provisionalNo}</strong> {showWhen(item.occurredAt)}, {item.branchName}, {METHOD_WORDS[item.method ?? ''] ?? item.method} <Amounts>{money(item.totalMinor)}</Amounts>
      </div>
      {failed ? (
        <>
          <p className="sync-reason">{entryStateWords(item)}</p>
          {mayBeRecorded(item) && <p className="muted">{item.error?.message}</p>}
          {item.decision === 'retry' ? <p className="muted">A manager asked for it to be sent again.</p> : !mayBeRecorded(item) && <p className="muted">A manager can discard it.</p>}
          {/* A key that was already used is only refused again (issue #1576). */}
          {item.error?.code !== KEY_REUSED_CODE && (
            <button type="button" className="btn-sm" onClick={onAgain}>
              Send again
            </button>
          )}
        </>
      ) : item.state === 'held' ? (
        // Kept as it is for the person who made it, never typed again (issue #852).
        <p className="muted">{heldWords(makerName(offline, item))}</p>
      ) : item.state === 'sent' ? (
        <p className="muted">{`Sent as receipt ${item.sale?.saleNo ?? ''}.${item.noCustomer ? ` ${NO_CUSTOMER_WORDS}` : ''}`}</p>
      ) : (
        <p className="muted">{waits || (item.state === 'sending' ? 'Sending' : item.attempts > 0 ? `Waiting to try again: ${item.error?.message ?? ''}` : 'Waiting its turn')}</p>
      )}
      {late}
    </Row>
  );
}

/**
 * Who decides a refused sale (ADR-067 decision 11 d): another person's is the caller's to decide; their own is another
 * manager's, except that an administrator may discard their own with a second reason (never ask for it again).
 */
export function ownSaleRule(madeBy: string | undefined, userId: string | undefined, admin: boolean): 'decide' | 'admin' | 'others' {
  if (!madeBy || madeBy !== userId) return 'decide';
  return admin ? 'admin' : 'others';
}

/** The discard can be sent: a reason of at least 5 characters, and for one's own sale a second, different one. */
export function discardReady(reason: string, selfReason: string | null): boolean {
  if (reason.trim().length < 5) return false;
  if (selfReason === null) return true;
  return selfReason.trim().length >= 5 && selfReason.trim().toLowerCase() !== reason.trim().toLowerCase();
}

/** For a manager: the sales other phones could not record, to send again or discard (audited), and the open clashes. */
function ManagerQueue() {
  const offline = useOffline();
  const queryClient = useQueryClient();
  const holds = offline?.manager === true;
  const failures = useQuery({
    queryKey: ['retail', 'offline-failures'],
    queryFn: async () => {
      const { data, error, response } = await api.GET('/api/v1/retail/offline-failures', { params: { query: {} } });
      if (response.status === 403) return null;
      if (error || !data) throw new Error(problemOf(error).detail ?? 'Could not load the refused sales');
      return data.items ?? [];
    },
    enabled: holds,
    retry: false,
  });
  const clashes = useQuery({
    queryKey: ['retail', 'sale-clashes'],
    queryFn: async () => {
      const { data, error, response } = await api.GET('/api/v1/retail/sale-clashes', { params: { query: {} } });
      if (response.status === 403) return null;
      if (error || !data) throw new Error(problemOf(error).detail ?? 'Could not load the clashes');
      return data.items ?? [];
    },
    enabled: holds,
    retry: false,
  });
  const onPhones = useQuery({
    queryKey: ['retail', 'offline-waiting'],
    queryFn: async () => {
      const { data, error, response } = await api.GET('/api/v1/retail/offline-waiting', { params: { query: {} } });
      if (response.status === 403) return null;
      if (error || !data) throw new Error(problemOf(error).detail ?? 'Could not load the sales waiting on phones');
      return data.items ?? [];
    },
    enabled: holds,
    retry: false,
  });
  const [discarding, setDiscarding] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [selfReason, setSelfReason] = useState('');
  const [note, setNote] = useState<Record<string, string>>({});
  const decide = useMutation({
    mutationFn: async ({ id, action, own }: { id: string; action: 'retry' | 'discard'; own?: boolean }) => {
      const path = action === 'retry' ? '/api/v1/retail/offline-failures/{failure_id}/retry' : '/api/v1/retail/offline-failures/{failure_id}/discard';
      const body = action === 'discard' ? { reason: reason.trim(), ...(own ? { self_discard_reason: selfReason.trim() } : {}) } : undefined;
      const { error } = await api.POST(path, { params: { path: { failure_id: id } }, body } as never);
      if (error) throw new Error(problemOf(error).detail ?? 'Could not save the decision');
    },
    onSuccess: () => {
      setDiscarding(null);
      setReason('');
      setSelfReason('');
      void queryClient.invalidateQueries({ queryKey: ['retail', 'offline-failures'] });
    },
    meta: {
      // Every row of this list is a sale another phone could not record (the offline failures route holds only sales).
      success: (_: unknown, sent: { id: string; action: 'retry' | 'discard' }) => {
        const f = (failures.data ?? []).find((r) => r.id === sent?.id);
        const sale = f?.total_minor !== undefined ? `Sale of ${money(f.total_minor)}${f.made_by_name ? ` by ${f.made_by_name}` : ''}` : 'Sale';
        return `${sale} ${sent?.action === 'retry' ? 'sent again' : 'discarded, never recorded'}`;
      },
    },
  });
  const resolve = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await api.POST('/api/v1/retail/sale-clashes/{clash_id}/resolve', { params: { path: { clash_id: id } }, body: { note: (note[id] ?? '').trim() } });
      if (error) throw new Error(problemOf(error).detail ?? 'Could not resolve the clash');
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['retail', 'sale-clashes'] }),
    meta: { success: 'Sale clash resolved' },
  });
  const rows = failures.data ?? [];
  const open = clashes.data ?? [];
  const parked = onPhones.data ?? [];
  if (!holds || (rows.length === 0 && open.length === 0 && parked.length === 0)) return null;
  return (
    <section aria-labelledby="sync-manager-title" className="stack">
      <h3 id="sync-manager-title">For a manager</h3>
      {rows.length > 0 && (
        <ul className="sync-list" aria-label="Sales other phones could not record">
          {rows.map((f) => {
            const who = ownSaleRule(f.made_by, offline?.userId, offline?.admin === true);
            return (
            <li key={f.id} className="sync-row sync-row-failed">
              <div>
                {f.made_by_name ?? 'A seller'}, {f.occurred_at ? showWhen(f.occurred_at) : ''}, {METHOD_WORDS[f.payment_method ?? ''] ?? f.payment_method} <Amounts>{money(f.total_minor ?? 0)}</Amounts>
              </div>
              {f.code === GAVE_UP_CODE ? <><p className="sync-reason">{who === 'decide' && f.status !== 'retry' ? SEND_AGAIN_WORDS : MAY_BE_RECORDED_WORDS}</p><p className="muted">{f.message}</p></> : <p className="sync-reason">Not recorded: {f.message}</p>}
              {who === 'others' ? (
                <p className="muted">Your own sale: another manager decides it. You can send it again from your phone.</p>
              ) : f.status === 'retry' && who === 'decide' ? (
                <p className="muted">Waiting for the seller's phone to send it again.</p>
              ) : discarding === f.id ? (
                <div className="stack">
                  <label htmlFor={`discard-${f.id}`}>Why discard this sale? (at least 5 characters)</label>
                  <input id={`discard-${f.id}`} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
                  {who === 'admin' && (
                    <>
                      <label htmlFor={`self-discard-${f.id}`}>This is your own sale. Give a second reason, in other words (at least 5 characters)</label>
                      <input id={`self-discard-${f.id}`} value={selfReason} maxLength={300} onChange={(e) => setSelfReason(e.target.value)} />
                    </>
                  )}
                  <p className="muted">The sale is never recorded. Your name and the reason are kept.</p>
                  {decide.error && <p role="alert">{decide.error.message}</p>}
                  <div className="cluster">
                    <BusyButton type="button" className="btn-danger btn-sm" busy={decide.isPending && decide.variables?.id === f.id} disabled={!discardReady(reason, who === 'admin' ? selfReason : null)} onClick={() => decide.mutate({ id: f.id ?? '', action: 'discard', own: who === 'admin' })}>
                      Discard for good
                    </BusyButton>
                    <button type="button" className="btn-ghost btn-sm" onClick={() => setDiscarding(null)}>
                      Keep it
                    </button>
                  </div>
                </div>
              ) : (
                <div className="cluster">
                  {who === 'decide' ? (
                    <BusyButton type="button" className="btn-sm" busy={decide.isPending && decide.variables?.id === f.id} onClick={() => decide.mutate({ id: f.id ?? '', action: 'retry' })}>
                      Send it again
                    </BusyButton>
                  ) : (
                    <p className="muted">Your own sale: you can send it again from your phone, or discard it as an administrator.</p>
                  )}
                  <button type="button" className="btn-ghost btn-sm" onClick={() => setDiscarding(f.id ?? null)}>
                    Discard
                  </button>
                </div>
              )}
            </li>
            );
          })}
        </ul>
      )}
      {parked.length > 0 && (
        <ul className="sync-list" aria-label="Waiting on a phone">
          {parked.map((w) => (
            <li key={w.client_sale_id} className="sync-row">
              <div>
                {w.made_by_name ?? 'A seller'}, {w.occurred_at ? showWhen(w.occurred_at) : ''}, <Amounts>{money(w.total_minor ?? 0)}</Amounts>
              </div>
              <p className="muted">
                Waiting on a phone{w.reported_by_name ? ` (seen on ${w.reported_by_name}'s sign-in)` : ''}: sent when {w.made_by_name ?? 'the seller'} signs in on it again.
              </p>
            </li>
          ))}
        </ul>
      )}
      {open.length > 0 && (
        <ul className="sync-list" aria-label="Clashes of offline sales">
          {open.map((c) => (
            <li key={c.id} className="sync-row">
              <div>
                <strong>{c.sale_no}</strong> {c.words}
              </div>
              <label htmlFor={`clash-${c.id}`}>What did you do about it?</label>
              <input id={`clash-${c.id}`} value={note[c.id ?? ''] ?? ''} maxLength={300} onChange={(e) => setNote((n) => ({ ...n, [c.id ?? '']: e.target.value }))} />
              <BusyButton type="button" className="btn-sm" busy={resolve.isPending && resolve.variables === c.id} disabled={(note[c.id ?? ''] ?? '').trim().length < 5} onClick={() => resolve.mutate(c.id ?? '')}>
                Mark resolved
              </BusyButton>
            </li>
          ))}
        </ul>
      )}
      {(decide.error || resolve.error) && <p role="alert" className="alert alert-danger">{(decide.error ?? resolve.error)?.message}</p>}
    </section>
  );
}
