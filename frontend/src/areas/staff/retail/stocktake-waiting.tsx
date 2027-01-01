import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import { RetailError, businessZone, retail, type StocktakeLine, type StocktakeSummary } from '../../../api/retail';
import { BusyButton } from '../../../app/ui/BusyButton';
import { Folded } from '../../../app/ui/Folded';
import { Segmented } from '../../../app/ui/Segmented';
import { WideTable } from '../../../app/ui/PhoneRows';
import { useStaff } from '../context';
import { whenSaved } from './count-save-state';
import { bigDrop, milliOf, showQty } from './maths';
import { COMMIT_COUNT, COUNT_STOCK, holdsAt } from './permissions';
import { useToast } from './toast';
import { Problem } from './ui';
import { useAddressRecord } from '../../../app/back';
import { ActionBar } from '../../../app/ui/ActionBar';
import { useWhileHere } from '../../../app/ui/still-here';

// Issue #1069, owner requirements of 12 Dec (ADR-158): anyone who may count but not commit at a branch saves the count as
// Waiting for the owner, and stock does not change. The owner (a holder of retail.stocktake.commit there) sees the counts
// waiting at every branch where they may approve, on My stock and on Count stock (review of #1071), opens one, answers each line that differs with Use the count or Keep the app number, then Approve
// updates stock for the lines taken. Send back returns it to the counter with a note to count again. The counter sees their
// own count waiting, or sent back with the note, at the top of Count stock.

/** The queries of the owner's waiting list (every branch) and of the counter's own counts, read again after each answer. */
export const waitingKey = ['retail', 'stocktakes', 'waiting'];
/** The most counts the waiting list returns (the server's limit), oldest first. */
export const WAITING_AT_MOST = 50;
export const ownKey = (branchId: string) => ['retail', 'stocktakes', 'mine', branchId];

/** "today at 14:05" or "on 29 Oct at 14:05", in the business's zone. */
export function countedWhen(at: string | undefined, zone: string, now: number = Date.now()): string {
  const t = Date.parse(at ?? '');
  if (Number.isNaN(t)) return '';
  const w = whenSaved(t, zone, now);
  // date-ok: whenSaved gives the day in words
  return w.day === 'today' ? `today at ${w.time}` : `on ${w.day} at ${w.time}`;
}

/**
 * "3 items, 2 differ from the app" for a row of the waiting list. A blind counter is never told how many differ (the server
 * leaves `differences` out, re-review of #1071), so their row says only "3 items".
 */
export function waitingWords(c: Pick<StocktakeSummary, 'lines' | 'differences'>): string {
  const n = c.lines ?? 0;
  const items = `${n} ${n === 1 ? 'item' : 'items'}`;
  if (c.differences == null) return items;
  const d = c.differences;
  if (d === 0) return `${items}, all match the app`;
  return `${items}, ${d} ${d === 1 ? 'differs' : 'differ'} from the app`;
}

/** The counter's own counts here: each one waiting for the owner, or sent back with the owner's note. */
export function OwnCounts({ branchId, folded = false }: { branchId: string; /** Those waiting are one row that opens, on a phone (issue #1407). */ folded?: boolean }) {
  const { me } = useStaff();
  // A holder of commit saves to stock, so only a counter whose counts wait has any to show.
  const waits = holdsAt(me, COUNT_STOCK, branchId) && !holdsAt(me, COMMIT_COUNT, branchId);
  const own = useQuery({ queryKey: ownKey(branchId), queryFn: () => retail.ownStocktakes(branchId), enabled: waits });
  const list = own.data ?? [];
  if (!waits || list.length === 0) return null;
  const card = (c: StocktakeSummary) => (c.status === 'sent_back' ? (
    <div key={c.id} className="alert alert-warning" data-testid={`own-count-${c.id}`}>
      <p><strong>The owner sent your count back.</strong></p>
      <p>{`Note: ${c.sent_back_note ?? ''}`}</p>
      <p>Count those items again and send the count.</p>
    </div>
  ) : (
    <div key={c.id} className="alert alert-info" data-testid={`own-count-${c.id}`}>
      <p><strong>Waiting for the owner</strong></p>
      <p>{`Your count ${countedWhen(c.created_at, businessZone())} (${waitingWords(c)}). Stock changes when the owner approves it.`}</p>
    </div>
  ));
  // One sent back asks for work, so it is never folded; one waiting asks for nothing.
  const waiting = list.filter((c) => c.status !== 'sent_back');
  return (
    <section className="stack" aria-label="Your counts" data-testid="own-counts">
      {folded ? (
        <>
          {list.filter((c) => c.status === 'sent_back').map(card)}
          {waiting.length > 0 && <Folded on label={`${waiting.length} ${waiting.length === 1 ? 'count' : 'counts'} waiting for the owner`}>{waiting.map(card)}</Folded>}
        </>
      ) : list.map(card)}
    </section>
  );
}

/**
 * The owner's list of counts waiting at every branch where they may approve, each row naming its branch (review of #1071);
 * Open shows one to approve or send back. On My stock and on Count stock alike.
 */
export function WaitingCounts({ folded = false }: { /** One row that opens, on a phone's My stock (issue #1395). */ folded?: boolean } = {}) {
  const { me } = useStaff();
  const may = holdsAt(me, COMMIT_COUNT, null);
  const waiting = useQuery({ queryKey: waitingKey, queryFn: () => retail.waitingStocktakes(), enabled: may });
  // Issue #1075 (review of b292d9a): the count opened is in the address, a history step.
  const [open, setOpen, closeReview] = useAddressRecord('review');
  const { show, toast } = useToast();
  // Issue #1568: the answer to one count never closes another one opened since, nor takes the person off the page they went to.
  const openNow = useRef(open);
  openNow.current = open;
  const whileHere = useWhileHere();
  const answered = (words?: string) => {
    whileHere(() => { if (openNow.current === open) closeReview(); });
    if (words) show(words, 'success');
  };
  if (!may) return null;
  const list = waiting.data ?? [];
  const title = `Counts waiting for you (${list.length})`;
  return (
    <>
      {open !== null ? (
        <WaitingReview key={open} id={open} onDone={answered} />
      ) : list.length > 0 && (
        <section className="stack" aria-label="Counts waiting for you" data-testid="waiting-counts">
          {!folded && <h2>{title}</h2>}
          <Folded on={folded} label={title}>
            {list.map((c) => (
              <div key={c.id} className="rt-card line-card" data-testid={`waiting-${c.id}`}>
                <p><strong>{c.counted_by_name ?? 'A colleague'}</strong>{` counted ${countedWhen(c.created_at, businessZone())}`}</p>
                <p className="hint">{`${c.branch_name ?? 'A branch'}. ${waitingWords(c)}`}</p>
                <button type="button" onClick={() => setOpen(c.id ?? '')} aria-label={`Open the count by ${c.counted_by_name ?? 'a colleague'}`}>Open</button>
              </div>
            ))}
            {list.length >= WAITING_AT_MOST && <p className="hint" data-testid="waiting-more">{`These are the oldest ${WAITING_AT_MOST}. More are waiting: approve or send back some to see the rest.`}</p>}
          </Folded>
        </section>
      )}
      <Problem error={waiting.error} />
      {toast}
    </>
  );
}

/** The two answers to a line that differs, as the owner sees them (issue #1069). */
const LINE_CHOICES = [{ value: 'use', label: 'Use the count' }, { value: 'keep', label: 'Keep the app number' }] as const;
type Choice = (typeof LINE_CHOICES)[number]['value'];

/**
 * Review of #1071: what Approve does to an item's stock, said as the difference it applies, never as a final number, since
 * sales and deliveries since the count stay in the stock: "Takes away 2 from today's stock" or "Adds 3 to today's stock".
 */
export function appliedWords(l: Pick<StocktakeLine, 'variance_qty'>): string {
  const v = milliOf(l.variance_qty ?? '0');
  if (v === 0) return "Today's stock does not change.";
  const n = showQty((l.variance_qty ?? '0').replace('-', ''));
  return v > 0 ? `Adds ${n} to today's stock.` : `Takes away ${n} from today's stock.`;
}

/** "2 fewer" or "+3 more" for a line's difference. */
export function differenceWords(l: Pick<StocktakeLine, 'variance_qty'>): string {
  const v = milliOf(l.variance_qty ?? '0');
  if (v === 0) return 'Matches';
  return v > 0 ? `${showQty(l.variance_qty ?? '0')} more` : `${showQty((l.variance_qty ?? '0').replace('-', ''))} fewer`;
}

/**
 * One waiting count: each line with the app's number, the count, the difference and who counted. A line that differs is
 * taken from the count unless Keep the app number is chosen; a big drop (more than half of what the app holds) starts with
 * no answer, so Approve waits until the owner chooses for it. Send back asks for a note first.
 */
export function WaitingReview({ id, onDone }: { id: string; onDone: (words?: string) => void }) {
  const queryClient = useQueryClient();
  const count = useQuery({ queryKey: ['retail', 'stocktakes', 'one', id], queryFn: () => retail.getStocktake(id) });
  const [answers, setAnswers] = useState<Record<string, Choice>>({});
  // Review of #1071: the lines the server refused because their stock moved, or they were counted again, since this count.
  // Each is set to Keep the app number, so Approve again saves the rest.
  const [moved, setMoved] = useState<ReadonlySet<string>>(new Set());
  const [noting, setNoting] = useState(false);
  const [note, setNote] = useState('');
  const hintId = useId();
  const noteId = useId();
  const lines = count.data?.lines ?? [];
  const differing = lines.filter((l) => milliOf(l.variance_qty ?? '0') !== 0);
  const answerOf = (l: StocktakeLine): Choice | null => answers[l.product_id ?? ''] ?? (bigDrop(l) ? null : 'use');
  const open = differing.filter((l) => answerOf(l) === null).length;
  const kept = differing.filter((l) => answerOf(l) === 'keep').map((l) => l.product_id ?? '');
  const taken = differing.filter((l) => answerOf(l) === 'use');
  const who = count.data?.counted_by_name ?? 'the counter';
  const done = () => {
    void queryClient.invalidateQueries({ queryKey: ['retail'] });
    void queryClient.invalidateQueries({ queryKey: waitingKey });
  };
  const approve = useMutation({
    // Every big drop taken from the count was chosen on purpose here, so it is sent as ticked (issue #636).
    meta: { what: `The approval of the count by ${who}` },
    mutationFn: () => retail.commitStocktake(id, taken.filter((l) => bigDrop(l)).map((l) => l.product_id ?? ''), kept),
    onError: (e) => {
      const ids = e instanceof RetailError && e.code === 'stock_moved_since_count' ? e.problem?.['product_ids'] : undefined;
      if (!Array.isArray(ids) || ids.length === 0) return;
      const named = ids.filter((x): x is string => typeof x === 'string');
      setMoved(new Set(named));
      setAnswers((a) => ({ ...a, ...Object.fromEntries(named.map((x) => [x, 'keep' as Choice])) }));
    },
    onSuccess: () => {
      done();
      onDone(taken.length === 0 ? `Count approved. Stock stays as the app had it.` : `Count approved. Stock updated for ${taken.length} ${taken.length === 1 ? 'item' : 'items'}.`);
    },
  });
  const sendBack = useMutation({
    meta: { what: `The return of the count by ${who}` },
    mutationFn: () => retail.sendBackStocktake(id, note.trim()),
    onSuccess: () => {
      done();
      onDone(`Count sent back to ${who}. Stock did not change.`);
    },
  });
  const busy = approve.isPending || sendBack.isPending;
  if (count.isPending) return <p className="hint">Opening the count.</p>;
  if (count.error) return <><Problem error={count.error} /><button type="button" onClick={() => onDone()}>Back to the list</button></>;
  if (count.data?.status !== 'waiting') {
    return (
      <div className="stack">
        <p>This count is no longer waiting for you. It was approved or sent back already.</p>
        <button type="button" onClick={() => { done(); onDone(); }}>Back to the list</button>
      </div>
    );
  }
  return (
    <section className="stack" aria-label="Count waiting for you" data-testid="waiting-review">
      <h2>Approve the count</h2>
      <p>{`Counted by ${who} ${countedWhen(count.data.created_at, businessZone())}. Stock changes only when you approve.`}</p>
      <WideTable label="Lines of the count" heads={['Item', 'Difference']} rows={lines.map((l) => ({
        key: l.product_id ?? '',
        title: l.description ?? l.code,
        note: `In the app ${showQty(l.expected_qty ?? '0')}, counted ${showQty(l.counted_qty ?? '0')}`,
        amount: differenceWords(l),
      }))}><table>
        <thead>
          <tr>
            <th>Item</th>
            <th className="num">In the app</th>
            <th className="num">Counted</th>
            <th className="num">Difference</th>
            <th>Counted by</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.product_id}>
              <td>{l.description ?? l.code}</td>
              <td className="num">{showQty(l.expected_qty ?? '0')}</td>
              <td className="num">{showQty(l.counted_qty ?? '0')}</td>
              <td className="num">{differenceWords(l)}</td>
              <td>{who}</td>
            </tr>
          ))}
        </tbody>
      </table></WideTable>
      {differing.length === 0 && <p>Every counted item matches the app.</p>}
      {differing.map((l) => {
        const answer = answerOf(l);
        return (
          <div key={l.product_id} className="rt-card line-card" data-testid={`waiting-line-${l.product_id}`}>
            <p><strong>{l.description ?? l.code}</strong>{`: ${differenceWords(l).toLowerCase()} than the app`}</p>
            {moved.has(l.product_id ?? '') && <p className="hint" data-testid={`waiting-moved-${l.product_id}`}>Stock of this item moved or was counted again since this count, so it keeps the app number. Count it again in a new count.</p>}
            {bigDrop(l) && !moved.has(l.product_id ?? '') && <p className="hint">This takes away more than half of what the app holds, so choose one.</p>}
            <Segmented label={`Your answer for ${l.description ?? 'this item'}`} options={LINE_CHOICES} value={answer}
              onChange={(v) => setAnswers((a) => ({ ...a, [l.product_id ?? '']: v }))} />
            {answer === 'keep' && <p className="hint">{"Today's stock does not change."}</p>}
            {answer === 'use' && <p className="hint">{appliedWords(l)}</p>}
          </div>
        );
      })}
      {open > 0 && <p className="hint" id={hintId}>{open === 1 ? 'Choose an answer for the line marked above.' : `Choose an answer for the ${open} lines marked above.`}</p>}
      {moved.size > 0 && approve.isError
        ? <p role="alert" className="alert alert-warning" data-testid="waiting-moved">{`${moved.size === 1 ? 'One item' : `${moved.size} items`} changed since this count, so ${moved.size === 1 ? 'it keeps' : 'they keep'} the app number. Check the lines marked, then approve again.`}</p>
        : <Problem error={approve.error ?? sendBack.error} />}
      {noting ? (
        <div className="stack" role="group" aria-label="Send the count back">
          <label htmlFor={noteId}>{`Note to ${who}: what to count again`}</label>
          <textarea id={noteId} rows={3} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
          <p className="cluster">
            <BusyButton type="button" busy={sendBack.isPending} notReady={note.trim() === ''} onClick={() => sendBack.mutate()}>Send back</BusyButton>
            {!busy && <button type="button" onClick={() => setNoting(false)}>Keep the count</button>}
          </p>
        </div>
      ) : (
        <>
          <p className="cluster">
            {!busy && <button type="button" onClick={() => setNoting(true)}>Send back</button>}
            {!busy && <button type="button" onClick={() => onDone()}>Back to the list</button>}
          </p>
          {/* A refusal changes answers under the same Approve, so it is read before it is pressed again. */}
          <ActionBar step={[...moved].join()}>
            <BusyButton type="button" className="rt-primary" busy={approve.isPending} notReady={open > 0} aria-describedby={open > 0 ? hintId : undefined}
              onClick={() => approve.mutate()}>Approve</BusyButton>
          </ActionBar>
        </>
      )}
    </section>
  );
}
