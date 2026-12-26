import { useState } from 'react';
import { Answers } from '../../../app/ui/ActionBar';
import { ListRow } from '../../../app/ui/ListRow';
import { mayForget } from '../../../offline/keep-entry';

/** What a money form says while what was sent may be recorded (issue #1571), and the way to a new entry, which asks first as Sell does. */
export function MaybeSaved({ onClear, row = false, className, children = 'Start again' }: { onClear: () => void; row?: boolean; className?: string; children?: string }) {
  const [asking, setAsking] = useState(false);
  return (
    <div className="stack" data-testid="maybe-saved">
      <p className="hint" role="status">This may already be saved. Send it again to check: it is never saved twice.</p>
      {asking ? (
        <div role="alert" className="alert alert-warning" data-testid="confirm-clear">
          <p>Look first whether it was saved. If it was, and you enter it again, it is recorded twice. Clear it and start a new one?</p>
          <Answers>
            <button type="button" className="btn-danger" onClick={() => { setAsking(false); onClear(); }}>Clear it</button>
            <button type="button" onClick={() => setAsking(false)}>Keep it</button>
          </Answers>
        </div>
      ) : row ? (
        <ListRow title={children} tone="danger" chevron={false} onClick={() => setAsking(true)} />
      ) : (
        <button type="button" className={className} onClick={() => setAsking(true)}>{children}</button>
      )}
    </div>
  );
}

/**
 * For a money form with no Clear of its own (issue #1576): nothing while nothing is unsure; else that this may already be saved, and the way
 * to a new entry. Without it a second, genuine entry of the same amount goes under the old key, is answered with the first one and is lost.
 * A key the server says was used for another entry saves nothing more, so then the way to a new entry is there too, and need not ask.
 */
export function UnsureEntry({ save, formKey, onClear, children = 'Start again' }: { save: { isPending: boolean; error: unknown }; formKey: string; onClear: () => void; children?: string }) {
  const reused = (save.error as { code?: string } | null)?.code === 'idempotency_key_reused';
  if (!reused && mayForget(save.error, formKey)) return null;
  return <ClearForm className="btn-ghost" save={save} formKey={formKey} onClear={onClear}>{children}</ClearForm>;
}

/**
 * The button that empties a money form and starts a new entry. While what was sent may be recorded it asks first (issue #1571): the same
 * entry typed again would be a new one, and recorded twice. Sending the form again asks the server under the same key.
 */
export function ClearForm({ save, formKey, onClear, row = false, className, children = 'Clear this form' }: {
  save: { isPending: boolean; error: unknown };
  /** The form's Idempotency-Key. */
  formKey: string;
  onClear: () => void;
  /** Drawn as one of the rows of the form (issue #1502). */
  row?: boolean;
  className?: string;
  children?: string;
}) {
  if (save.isPending) return null;
  if (!mayForget(save.error, formKey)) return <MaybeSaved row={row} className={className} onClear={onClear}>{children}</MaybeSaved>;
  if (row) return <ListRow title={children} tone="danger" chevron={false} onClick={onClear} />;
  return <button type="button" className={className} onClick={onClear}>{children}</button>;
}
