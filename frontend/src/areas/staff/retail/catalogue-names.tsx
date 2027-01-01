import { useState } from 'react';
import { BusyButton } from '../../../app/ui/BusyButton';
import { RetailError, type SimilarProduct } from '../../../api/retail';
import { ReasonField, reasonToSend, useChangeReasons } from './change-reasons';

// An item's name is kept once per unit (issue #352). Three things can happen on the Items form: the server refuses a name that
// exists (422 duplicate_product_name), an administrator may add it anyway (with a reason where the business asks for reasons, ADR-148), and a name that is only close to another
// is a warning the person decides on. The texts are the owner's: "This product already exists: <name> (code). Open it?".

/** The minimum length of the reason for adding a duplicate anyway, as the server's. */
export const MIN_DUPLICATE_REASON = 5;

/** The existing item a refusal names, or null when the error is something else. */
export interface ExistingItem { id: string; code: string; name: string; mayAddAnyway: boolean }

export function existingOf(error: unknown): ExistingItem | null {
  if (!(error instanceof RetailError) || error.code !== 'duplicate_product_name') return null;
  const p = error.problem ?? {};
  return { id: String(p['existing_id'] ?? ''), code: String(p['existing_code'] ?? ''), name: String(p['existing_name'] ?? ''), mayAddAnyway: p['may_add_anyway'] === true };
}

/** The sentence the owner asked for. */
export function existsText(item: { name: string; code: string }): string {
  return `This product already exists: ${item.name} (${item.code}).`;
}

/**
 * What stands for the administrator's tap that a second item of one name is meant, when no words were typed (issue #1865): the server's own
 * fixed words, `ChangeReasons.Fixed.SAME_NAME`, which it takes as a reason only while the business asks for none.
 */
export const SAME_NAME = 'Same name, different item';

/** What to send as the reason of an anyway-add, or null while reasons are asked for and it is too short. */
export function duplicateReasonOf(asked: boolean, text: string): string | null {
  const reason = reasonToSend(asked, text, MIN_DUPLICATE_REASON);
  return reason === '' ? SAME_NAME : reason;
}

/** The name already exists in this unit: open the item, change the name, or (an administrator) add it anyway: in one tap with a note if they like, or with a reason where those are asked for. */
export function ExistsPanel({ item, canAddAnyway, busy, openLabel = 'Open it', onOpen, onAddAnyway, onChangeName }: {
  item: ExistingItem;
  /** The words of the button that takes the existing item; Buy stock and Count stock put it on the line instead (issue #505). */
  openLabel?: string;
  canAddAnyway: boolean;
  busy?: boolean;
  onOpen: (id: string) => void;
  onAddAnyway: (reason: string) => void;
  onChangeName: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState('');
  const asked = useChangeReasons();
  const ready = duplicateReasonOf(asked, reason);
  const add = <BusyButton busy={busy ?? false} type="button" className={asked ? undefined : 'btn-sm'} disabled={ready === null} onClick={() => ready && onAddAnyway(ready)}>Add anyway</BusyButton>;
  return (
    <section className="alert alert-warning" role="alert" aria-label="This product already exists" data-testid="name-exists">
      <p><strong>{existsText(item)}</strong> {openLabel}?</p>
      <p className="cluster">
        <button type="button" className="rt-primary" onClick={() => onOpen(item.id)}>{openLabel}</button>
        <button type="button" className="btn-ghost" onClick={onChangeName}>Change the name</button>
        {canAddAnyway && !asked && add}
        {canAddAnyway && asked && !asking && <button type="button" className="btn-sm" onClick={() => setAsking(true)}>Add anyway</button>}
      </p>
      {canAddAnyway && !asked && <ReasonField id="duplicate-reason" label="Why is this a different item?" value={reason} onChange={setReason} asked={false} />}
      {canAddAnyway && asked && asking && (
        <div className="stack">
          <label htmlFor="duplicate-reason">Why is this a different item? (at least {MIN_DUPLICATE_REASON} characters)</label>
          <input id="duplicate-reason" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} autoComplete="off" />
          <p className="hint">The reason is kept with the item.</p>
          {add}
        </div>
      )}
    </section>
  );
}

/** What a close item looks like in the warning: the same name in another unit, or a few letters apart. */
export function closeText(s: SimilarProduct): string {
  const kept = `${s.description} (${s.code}), per ${s.unit}`;
  return s.distance === 0 ? `${kept}: the same name in another unit.` : `${kept}${s.active === false ? ', switched off' : ''}.`;
}

/** Items whose name is close to the one typed: check it is not the same item twice, then save or change the name. */
export function SimilarPanel({ items, busy, openLabel = 'Open', onOpen, onSaveAnyway, onChangeName }: {
  items: SimilarProduct[];
  openLabel?: string;
  busy?: boolean;
  onOpen: (id: string) => void;
  onSaveAnyway: () => void;
  onChangeName: () => void;
}) {
  return (
    <section className="alert alert-warning" role="note" aria-label="Similar items" data-testid="name-similar">
      <p><strong>{items.length === 1 ? 'An item with a similar name exists.' : 'Items with similar names exist.'}</strong> Check you are not adding the same item twice.</p>
      <ul style={{ listStyle: 'none', padding: 0 }}>
        {items.map((s) => (
          <li key={s.id} className="rt-row">
            <span>{closeText(s)}</span>
            <button type="button" className="btn-sm" onClick={() => onOpen(s.id ?? '')} aria-label={`${openLabel} ${s.description}`}>{openLabel}</button>
          </li>
        ))}
      </ul>
      <p className="cluster">
        <BusyButton busy={busy ?? false} type="button" className="rt-primary" onClick={onSaveAnyway}>This is a different item, save it</BusyButton>
        <button type="button" className="btn-ghost" onClick={onChangeName}>Change the name</button>
      </p>
    </section>
  );
}
