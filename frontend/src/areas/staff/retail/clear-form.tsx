import { ListRow } from '../../../app/ui/ListRow';
import { mayForget } from '../../../offline/keep-entry';

/**
 * The button that empties a money form and starts a new entry. While what was sent may be recorded it is not offered (issue #1571): the
 * same entry typed again would be a new one, and recorded twice. Sending the form again asks the server under the same key.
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
  if (!mayForget(save.error, formKey)) return <p className="hint" role="status" data-testid="maybe-saved">This may already be saved. Send it again to check: it is never saved twice.</p>;
  if (row) return <ListRow title={children} tone="danger" chevron={false} onClick={onClear} />;
  return <button type="button" className={className} onClick={onClear}>{children}</button>;
}
