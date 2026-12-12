import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { businessZone, retail, type StocktakeLine, type StocktakeSummary } from '../../../api/retail';
import { BusyButton } from '../../../app/ui/BusyButton';
import { Segmented } from '../../../app/ui/Segmented';
import { useStaff } from '../context';
import { whenSaved } from './count-save-state';
import { bigDrop, milliOf, showQty } from './maths';
import { COMMIT_COUNT, COUNT_STOCK, holdsAt } from './permissions';
import { useToast } from './toast';
import { Problem } from './ui';

// Issue #1069, owner requirements of 12 Dec (ADR-158): anyone who may count but not commit at a branch saves the count as
// Waiting for the owner, and stock does not change. The owner (a holder of retail.stocktake.commit there) sees the counts
// waiting on Count stock, opens one, answers each line that differs with Use the count or Keep the app number, then Approve
// updates stock for the lines taken. Send back returns it to the counter with a note to count again. The counter sees their
// own count waiting, or sent back with the note, at the top of Count stock.

/** The queries of the owner's waiting list and of the counter's own counts, read again after each answer. */
export const waitingKey = (branchId: string) => ['retail', 'stocktakes', 'waiting', branchId];
export const ownKey = (branchId: string) => ['retail', 'stocktakes', 'mine', branchId];

/** "today at 14:05" or "on 29 Oct at 14:05", in the business's zone. */
export function countedWhen(at: string | undefined, zone: string, now: number = Date.now()): string {
  const t = Date.parse(at ?? '');
  if (Number.isNaN(t)) return '';
  const w = whenSaved(t, zone, now);
  return w.day === 'today' ? `today at ${w.time}` : `on ${w.day} at ${w.time}`;
}

/** "3 items, 2 differ from the app" for a row of the waiting list. */
export function waitingWords(c: Pick<StocktakeSummary, 'lines' | 'differences'>): string {
  const n = c.lines ?? 0;
  const d = c.differences ?? 0;
  const items = `${n} ${n === 1 ? 'item' : 'items'}`;
  if (d === 0) return `${items}, all match the app`;
  return `${items}, ${d} ${d === 1 ? 'differs' : 'differ'} from the app`;
}

/** The counter's own counts here: each one waiting for the owner, or sent back with the owner's note. */
export function OwnCounts({ branchId }: { branchId: string }) {
  const { me } = useStaff();
  // A holder of commit saves to stock, so only a counter whose counts wait has any to show.
  const waits = holdsAt(me, COUNT_STOCK, branchId) && !holdsAt(me, COMMIT_COUNT, branchId);
  const own = useQuery({ queryKey: ownKey(branchId), queryFn: () => retail.ownStocktakes(branchId), enabled: waits });
  if (!waits || (own.data ?? []).length === 0) return null;
  return (
    <section className="stack" aria-label="Your counts" data-testid="own-counts">
      {(own.data ?? []).map((c) => (c.status === 'sent_back' ? (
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
      )))}
    </section>
  );
}

/** The owner's list of counts waiting at this branch; Open shows one to approve or send back. */
export function WaitingCounts({ branchId }: { branchId: string }) {
  const { me } = useStaff();
  const may = holdsAt(me, COMMIT_COUNT, branchId);
  const waiting = useQuery({ queryKey: waitingKey(branchId), queryFn: () => retail.waitingStocktakes(branchId), enabled: may });
  const [open, setOpen] = useState<string | null>(null);
  const { show, toast } = useToast();
  if (!may) return null;
  const list = waiting.data ?? [];
  return (
    <>
      {open !== null ? (
        <WaitingReview id={open} branchId={branchId} onDone={(words) => { setOpen(null); if (words) show(words, 'success'); }} />
      ) : list.length > 0 && (
        <section className="stack" aria-label="Counts waiting for you" data-testid="waiting-counts">
          <h2>{`Counts waiting for you (${list.length})`}</h2>
          {list.map((c) => (
            <div key={c.id} className="rt-card line-card" data-testid={`waiting-${c.id}`}>
              <p><strong>{c.counted_by_name ?? 'A colleague'}</strong>{` counted ${countedWhen(c.created_at, businessZone())}`}</p>
              <p className="hint">{waitingWords(c)}</p>
              <button type="button" onClick={() => setOpen(c.id ?? '')} aria-label={`Open the count by ${c.counted_by_name ?? 'a colleague'}`}>Open</button>
            </div>
          ))}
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
export function WaitingReview({ id, branchId, onDone }: { id: string; branchId: string; onDone: (words?: string) => void }) {
  const queryClient = useQueryClient();
  const count = useQuery({ queryKey: ['retail', 'stocktakes', 'one', id], queryFn: () => retail.getStocktake(id) });
  const [answers, setAnswers] = useState<Record<string, Choice>>({});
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
    void queryClient.invalidateQueries({ queryKey: waitingKey(branchId) });
  };
  const approve = useMutation({
    // Every big drop taken from the count was chosen on purpose here, so it is sent as ticked (issue #636).
    mutationFn: () => retail.commitStocktake(id, taken.filter((l) => bigDrop(l)).map((l) => l.product_id ?? ''), kept),
    onSuccess: () => {
      done();
      onDone(taken.length === 0 ? `Count approved. Stock stays as the app had it.` : `Count approved. Stock updated for ${taken.length} ${taken.length === 1 ? 'item' : 'items'}.`);
    },
  });
  const sendBack = useMutation({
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
      <div className="table-wrap" tabIndex={0}><table>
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
      </table></div>
      {differing.length === 0 && <p>Every counted item matches the app.</p>}
      {differing.map((l) => {
        const answer = answerOf(l);
        return (
          <div key={l.product_id} className="rt-card line-card" data-testid={`waiting-line-${l.product_id}`}>
            <p><strong>{l.description ?? l.code}</strong>{`: ${differenceWords(l).toLowerCase()} than the app`}</p>
            {bigDrop(l) && <p className="hint">This takes away more than half of what the app holds, so choose one.</p>}
            <Segmented label={`Your answer for ${l.description ?? 'this item'}`} options={LINE_CHOICES} value={answer}
              onChange={(v) => setAnswers((a) => ({ ...a, [l.product_id ?? '']: v }))} />
            {answer === 'keep' && <p className="hint">{`Stock stays at ${showQty(l.expected_qty ?? '0')}.`}</p>}
            {answer === 'use' && <p className="hint">{`Stock becomes ${showQty(l.counted_qty ?? '0')}.`}</p>}
          </div>
        );
      })}
      {open > 0 && <p className="hint" id={hintId}>{open === 1 ? 'Choose an answer for the line marked above.' : `Choose an answer for the ${open} lines marked above.`}</p>}
      <Problem error={approve.error ?? sendBack.error} />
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
        <p className="cluster">
          <BusyButton type="button" className="rt-primary" busy={approve.isPending} notReady={open > 0} aria-describedby={open > 0 ? hintId : undefined}
            onClick={() => approve.mutate()}>Approve</BusyButton>
          {!busy && <button type="button" onClick={() => setNoting(true)}>Send back</button>}
          {!busy && <button type="button" onClick={() => onDone()}>Back to the list</button>}
        </p>
      )}
    </section>
  );
}
