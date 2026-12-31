import { useEffect, useReducer, useState } from 'react';
import { MONEY_WAYS } from '../app/ui/HowPaid';
import { RETAIL_CURRENCY } from '../api/retail';
import { forgetKey, keyMayBeRecorded } from '../api/sent-keys';
import { sentFromDraft, tabWork } from '../app/tab-work';
import { whatItIs } from '../areas/staff/retail/entry-nouns';
import { DRAFT_GONE, draftInProgress, forgetDraft, loadDraft } from '../areas/staff/retail/idempotency';
import { Amounts } from '../components/Amounts';
import { formatMinor, parseMinor } from '../components/money';
import { emptyForm } from './being-changed';
import { NOT_CHANGED_WORDS } from './entry-state';
import { useOffline, useOutbox } from './offline-context';
import { beingChanged, refusedPayment, type OutboxItem } from './outbox';
import type { SyncSnapshot } from './sync-engine';

// Issue #1829: the form of a payment closes by itself when what it pays owes nothing more. A payment that was refused, that waits and is being changed, or that
// was only typed never goes with it without a word: this stands in the place of the form until the person discards it.

/** The outbox without anything that is being changed, in this tab or another: what is owed when none of it is sent. */
export const withoutChanged = (outbox: SyncSnapshot): SyncSnapshot =>
  outbox.items.some(beingChanged) ? { ...outbox, items: outbox.items.filter((i) => !beingChanged(i)) } : outbox;

const wayOf = (method: unknown): string => {
  const way = MONEY_WAYS.find((w) => w.value === method)?.label;
  return way ? ` (${way.toLowerCase()})` : '';
};

/** The refused payments of these forms, and those being changed. One that may be recorded is not here: it can only be sent again, from the list. */
export function useNotSaved(isOurs: (draftName: string, item: OutboxItem) => boolean): OutboxItem[] {
  return useOutbox().items.filter((i) => i.entry?.fix !== undefined && (refusedPayment(i) || beingChanged(i)) && isOurs(i.entry.fix.draftName, i));
}

/** For one that is being changed while its form could stand: the form is closed here, or in another tab. */
export const FORM_NOT_HERE = 'It is being changed, and its form is not open here. Tap Fix in the list of what waits to go on.';

/** `because`: why there is no form, a sentence. `typedIn`: the names of the forms that are gone, whose typed work is only in this tab. */
export function PaymentNotSaved({ items, typedIn = [], because }: { items: readonly OutboxItem[]; typedIn?: readonly string[]; because: string | ((item?: OutboxItem) => string) }) {
  const [, again] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    window.addEventListener(DRAFT_GONE, again);
    return () => window.removeEventListener(DRAFT_GONE, again);
  }, []);
  const why = (item?: OutboxItem) => (typeof because === 'function' ? because(item) : because);
  const ofItems = items.map((i) => i.entry?.fix?.draftName);
  return (
    <>
      {items.map((i) => <NotSavedItem key={i.id} item={i} because={why(i)} />)}
      {/* The form of an entry that is being changed holds that entry, which is said already. */}
      {typedIn.filter((name) => draftInProgress(name) && !(ofItems.includes(name) && items.some((i) => beingChanged(i) && i.entry?.fix?.draftName === name)))
        .map((name) => <TypedOnly key={name} name={name} because={why()} />)}
    </>
  );
}

function NotSavedItem({ item, because }: { item: OutboxItem; because: string }) {
  const offline = useOffline();
  const [failed, setFailed] = useState(false);
  const discard = async () => {
    setFailed(false);
    const back = await offline?.engine.takeBack(item.id, 'discarded').catch(() => null);
    if (back) emptyForm(back);
    if (back === null) setFailed(true);
  };
  return <Gone words={`${whatItIs(item)}${wayOf(item.entry?.body.method)} is not saved.`} because={because} failed={failed} onDiscard={() => void discard()} />;
}

function TypedOnly({ name, because }: { name: string; because: string }) {
  const { key, draft } = loadDraft<{ amount?: string; method?: string } | null>(tabWork, name, null);
  if (draft === null) return null;
  const minor = parseMinor(draft.amount ?? '', RETAIL_CURRENCY);
  const what = `payment${minor ? ` of ${formatMinor(minor, RETAIL_CURRENCY)}` : ''}${wayOf(draft.method)}`;
  // Its answer was lost, so it is one of the payments that are there, or it is not.
  const maybe = keyMayBeRecorded(key) || sentFromDraft(name).length > 0;
  const discard = () => {
    [key, ...sentFromDraft(name)].forEach(forgetKey);
    forgetDraft(name);
  };
  return (
    <Gone
      words={maybe ? `A ${what} was sent and may already be recorded. Check the payments before you enter it again.` : `The ${what} you typed is not saved.`}
      because={because} onDiscard={discard}
    />
  );
}

function Gone({ words, because, failed = false, onDiscard }: { words: string; because: string; failed?: boolean; onDiscard: () => void }) {
  const [asking, setAsking] = useState(false);
  return (
    <div className="alert alert-info stack entry-note" data-testid="payment-not-saved">
      <p role="status"><Amounts>{words}</Amounts> {because}</p>
      {failed && <p role="alert">{NOT_CHANGED_WORDS}</p>}
      {asking ? (
        <>
          <p>Discard this payment?</p>
          <div className="cluster">
            <button type="button" className="btn-danger btn-sm" onClick={onDiscard}>Discard it</button>
            <button type="button" className="btn-ghost btn-sm" onClick={() => setAsking(false)}>Keep it</button>
          </div>
        </>
      ) : <p className="cluster"><button type="button" className="btn-sm" onClick={() => setAsking(true)}>Discard</button></p>}
    </div>
  );
}
