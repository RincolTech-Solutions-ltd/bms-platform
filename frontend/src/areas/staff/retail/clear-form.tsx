import { useState } from 'react';
import { Answers } from '../../../app/ui/ActionBar';
import { showDate } from '../../../app/ui/PeriodPicker';
import { ListRow } from '../../../app/ui/ListRow';
import { SENT_EARLIER, SENT_EARLIER_WORDS, sentTooLongAgo } from '../../../api/sent-keys';
import { EntryState, entryStateWords } from '../../../offline/entry-state';
import { mayForget } from '../../../offline/keep-entry';
import { useOutbox } from '../../../offline/offline-context';
import type { OutboxItem } from '../../../offline/outbox';

/**
 * What the outbox holds under a form's key (issue #1734): it is sent from there however old it is, so the form asks nobody to check it or to enter it
 * again, and says how it stands in the outbox's own words. Not while the form itself waits for its answer.
 */
export function useHeldInOutbox(key: string): OutboxItem | undefined {
  const { items, formHeld } = useOutbox();
  return items.find((i) => i.id === key && i.state !== 'discarded' && !formHeld?.includes(i.id));
}

/** What a money form says while what was sent may be recorded (issue #1571), and the way to a new entry, which asks first as Sell does. */
export function MaybeSaved({ onClear, sentKey, error, row = false, className, reused = false, note, children = 'Start again' }: {
  onClear: () => void;
  /** The key it went out under: too old to be sent again, it is only to be checked (issue #1734). */
  sentKey: string;
  /** What the form shows of the last try, so nothing is said twice. */
  error?: unknown;
  row?: boolean;
  className?: string;
  /** The server said the first entry under the key was saved and this one was not: the form's error says it, so here only the way on. */
  reused?: boolean;
  /** One more thing to know before it is sent again. */
  note?: string;
  children?: string;
}) {
  const [asking, setAsking] = useState(false);
  const held = useHeldInOutbox(sentKey);
  const start = (onClick: () => void) => (row
    ? <ListRow title={children} tone="danger" chevron={false} onClick={onClick} />
    : <button type="button" className={className} onClick={onClick}>{children}</button>);
  if (held) {
    return (
      <div className="stack" data-testid="maybe-saved">
        <div role="status">{held.entry ? <EntryState item={held} /> : <p className="muted">{entryStateWords(held)}</p>}</div>
        {start(onClear)}
      </div>
    );
  }
  const old = sentTooLongAgo(sentKey);
  const said = reused || (old && (error as { code?: string } | null | undefined)?.code === SENT_EARLIER);
  return (
    <div className="stack" data-testid="maybe-saved">
      {!said && <p className="hint" role="status">{old ? SENT_EARLIER_WORDS : <>This may already be saved. Send it again to check: it is never saved twice.{note && ` ${note}`}</>}</p>}
      {asking ? (
        <div role="alert" className="alert alert-warning" data-testid="confirm-clear">
          <p>{reused ? 'The first one is saved. If you enter the same one again, it is recorded twice. Clear this and start a new one?' : 'Look first whether it was saved. If it was, and you enter it again, it is recorded twice. Clear it and start a new one?'}</p>
          <Answers>
            <button type="button" className="btn-danger" onClick={() => { setAsking(false); onClear(); }}>Clear it</button>
            <button type="button" onClick={() => setAsking(false)}>Keep it</button>
          </Answers>
        </div>
      ) : start(() => setAsking(true))}
    </div>
  );
}

const wasReused = (error: unknown): boolean => (error as { code?: string } | null)?.code === 'idempotency_key_reused';

/**
 * The day an unsure entry of an earlier day (`day`, as the form holds it) is recorded on, should the first try not have been saved. The server
 * dates one with no day in it itself, and one sent from the phone (`offline`) also when its day has no reason (OfflineEntry.unlessChosen).
 * With no internet the form does not show the day, so there an earlier one is said too.
 */
export function dayNote(body: object, day: string, today: string, offline: boolean, field = 'business_date'): string | undefined {
  if (day >= today) return undefined;
  const { [field]: chosen, date_reason: why } = body as Record<string, string | undefined>;
  if (!chosen || (offline && !why?.trim())) return 'If it was not saved before, it is recorded for today.';
  return offline ? `It is for ${showDate(chosen)}.` : undefined;
}

/**
 * For a money form with no Clear of its own (issue #1576): nothing while nothing is unsure; else that this may already be saved, and the way
 * to a new entry. Without it a second, genuine entry of the same amount goes under the old key, is answered with the first one and is lost.
 * A key the server says was used for another entry saves nothing more, so then the way to a new entry is there too.
 */
export function UnsureEntry({ save, formKey, onClear, note, children = 'Start again' }: { save: { isPending: boolean; error: unknown }; formKey: string; onClear: () => void; note?: string; children?: string }) {
  if (!wasReused(save.error) && mayForget(save.error, formKey)) return null;
  return <ClearForm className="btn-ghost" save={save} formKey={formKey} onClear={onClear} note={note}>{children}</ClearForm>;
}

/**
 * The button that empties a money form and starts a new entry. While what was sent may be recorded it asks first (issue #1571): the same
 * entry typed again would be a new one, and recorded twice. Sending the form again asks the server under the same key.
 */
export function ClearForm({ save, formKey, onClear, row = false, className, note, children = 'Clear this form' }: {
  save: { isPending: boolean; error: unknown };
  /** The form's Idempotency-Key. */
  formKey: string;
  onClear: () => void;
  /** Drawn as one of the rows of the form (issue #1502). */
  row?: boolean;
  className?: string;
  note?: string;
  children?: string;
}) {
  if (save.isPending) return null;
  // The first entry is there, so the same one typed again would be recorded twice: it asks here too.
  const reused = wasReused(save.error);
  if (reused || !mayForget(save.error, formKey)) return <MaybeSaved row={row} className={className} sentKey={formKey} error={save.error} onClear={onClear} reused={reused} note={note}>{children}</MaybeSaved>;
  if (row) return <ListRow title={children} tone="danger" chevron={false} onClick={onClear} />;
  return <button type="button" className={className} onClick={onClear}>{children}</button>;
}
