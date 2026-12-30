import { useEffect, useRef, useState, type ReactNode } from 'react';
import { DataPicker } from './DataPicker';
import { EmptyChoice, UnreadNote, unreadWords, useNetworkUp, forgetAddName, keptAddNameToReopen, keptAddPolicy } from './EmptyChoice';
import { useOnScreen } from './edit-form';
import { Field } from './Field';
import { Sheet } from './Sheet';

// Add it in place (issue #688): every picker that chooses a record (a category, a unit, a supplier, a customer) ends its list
// with "+ Add a <thing>". It opens a small sheet over the form with only the fields that record needs; on save the new record
// is chosen and the person is back on the same form with everything they typed still there, and on cancel nothing is lost.
// Nothing navigates away: the form stays mounted under the sheet. The screen decides who may add (the permission of the full
// add screen) and the option is hidden from anyone else. `useAddInPlace` is the sheet alone, for a picker that draws its own
// list (the category picker's search); `PickerWithAdd` is a select with it; `DataPickerWithAdd` is the shared DataPicker with it
// (issue #1095, ADR-138), for a required record field converted under issue #1008. design-guard.test.ts fails a record picker built
// without one of them, unless it is listed as exempt with a reason.

/** The value of the last option of a select: never a record's id. */
export const ADD_CHOICE = '+add';

/** What the add option says: "+ Add a group". */
export const addChoice = (thing: string) => `+ Add a ${thing}`;

/**
 * What became of a record just added. `chosen`: its sheet was open. Its answer came after that sheet was closed: `listed`, and the form
 * keeps what it has; `already`, that very record was chosen meanwhile; `gone`, the form is not there any more.
 */
export type Outcome = 'chosen' | 'listed' | 'already' | 'gone';

/** What became of a record whose answer came late, by what the form has chosen then. */
export function useLateOutcome(value: string): (id: string | undefined) => Outcome {
  const onScreen = useOnScreen();
  const now = useRef(value);
  now.current = value;
  return (id) => (now.current !== '' && now.current === id ? 'already' : onScreen() ? 'listed' : 'gone');
}

export const nowIn = (name: string | undefined, things: string) => `${name ?? ''} is now in your ${things}`;
export const nowOnPhone = (name: string | undefined) => `${name ?? ''} is saved on this phone`;

/** The words for a late record, or null when there is nothing to say: `what` is what became of it, such as {@link nowIn}. */
export const lateWords = (is: Outcome, what: string): string | null => (is === 'listed' ? `${what}, but not chosen here.` : is === 'gone' ? `${what}.` : null);

/** A record just added, as the picker shows it. */
export interface Picked {
  value: string;
  label: string;
}

/**
 * The add sheet of a picker. `form` draws the fields of the new record; it calls `done` with the record once it is saved (the
 * sheet closes and `onAdded` chooses it) or `cancel`. Render `sheet` next to the picker and call `open` from its add option.
 * An answer chooses only while the sheet that sent it is open: `done` after that changes nothing, also when the sheet was
 * opened again since, and answers what became of the record, so the form can say it (issue #1771).
 */
export function useAddInPlace({ thing, value, form, onAdded, keep, onClosed }: {
  thing: string;
  /** What the form has chosen now. */
  value: string;
  /** The key the sheet's AddByName keeps its name under: a name kept there opens the sheet again (issue #1348). */
  keep?: string;
  form: (done: (row: Picked) => Outcome, cancel: () => void) => ReactNode;
  onAdded: (row: Picked) => void;
  /** The person closed the sheet or added the record; not told when the picker itself goes (issue #1746). */
  onClosed?: () => void;
}): { open: () => void; sheet: ReactNode } {
  // Opened again by a kept name only on the return from a sign-in (issue #1348, review of #1350).
  // Each opening of the sheet has its own number, 0 while it is closed; `now` is the one an answer finds when it comes.
  const [opening, setOpening] = useState(() => (keptAddNameToReopen(keep) !== null ? 1 : 0));
  const now = useRef(opening);
  const last = useRef(opening);
  const show = (next: number) => {
    now.current = next;
    setOpening(next);
  };
  const late = useLateOutcome(value);
  const done = (row: Picked): Outcome => {
    if (opening === 0 || now.current !== opening) return late(row.value);
    show(0);
    onClosed?.();
    onAdded(row);
    return 'chosen';
  };
  // Every way of closing the sheet forgets the kept name: Cancel, its X, Escape and the backdrop.
  const close = () => {
    forgetAddName(keep);
    show(0);
    onClosed?.();
  };
  useEffect(() => {
    now.current = opening;
    return () => { now.current = 0; };
  }, [opening]);
  // Left while the session is alive (a route change): forgotten too. Left because the session ended: kept for the sign-in.
  useEffect(() => () => {
    if (!keptAddPolicy().keepOnLeave()) forgetAddName(keep);
  }, [keep]);
  // Keyed, so a picker that draws its field another way once its list arrives (an empty list, then a list) keeps the sheet and
  // what is typed in it, wherever it stands among the picker's parts.
  const sheet = (
    <Sheet key="add-in-place" open={opening !== 0} onClose={close} title={`Add a ${thing}`}>
      {opening !== 0 && form(done, close)}
    </Sheet>
  );
  return { open: () => show(last.current += 1), sheet };
}

/**
 * A select of records ending with "+ Add a <thing>" for whoever may add one. With no records it is the kit's EmptyChoice: "No
 * suppliers yet." and only "+ Add a supplier", or who to ask ("Ask the owner to add a supplier first."). A record added here is
 * named at once, before the screen's own list has read it again.
 */
export function PickerWithAdd({ id, label, thing, things = `${thing}s`, options, value, onChange, placeholder, canAdd, form, keep, onClosed, required = false, error = null, showError = false, hint, tip, addText, disabled = false, addOnlyWhenEmpty = false, loading = false, load, empty, ask }: {
  id: string;
  label: ReactNode;
  /** A HelpTip after the label (issue #709). */
  tip?: ReactNode;
  /** The add option's words when the list is a standard one the person picks from (issue #709): "+ Add your own". */
  addText?: string;
  /** The record in a few plain words, such as "supplier": the option says "+ Add a supplier". */
  thing: string;
  /** Its plural, for the words while the list is on its way; `thing` with an s when left out. */
  things?: string;
  options: Picked[];
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  /** The permission of the full add screen; without it the add option is hidden. */
  canAdd: boolean;
  form: (done: (row: Picked) => Outcome, cancel: () => void) => ReactNode;
  /** Keeps the add sheet's typed name for this tab under this key (issue #1348); see useAddInPlace. */
  keep?: string;
  /** See useAddInPlace. */
  onClosed?: () => void;
  required?: boolean;
  error?: string | null;
  showError?: boolean;
  hint?: ReactNode;
  /** The choice is fixed (an order already sent): no change and no add. */
  disabled?: boolean;
  /** With no records, the select offers only "+ Add a <thing>" rather than the EmptyChoice line (an optional choice). */
  addOnlyWhenEmpty?: boolean;
  /**
   * The list was never read here (`data === undefined`, a failed read included): the field says so and offers only what was added on
   * this phone, with no add (issue #1584), never "No suppliers yet." Pass the read itself as `load`.
   */
  loading?: boolean;
  load?: { isError: boolean; refetch: () => unknown };
  /** What an empty list says, such as "No suppliers yet." */
  empty: string;
  /** Who to ask, for someone who may not add one. */
  ask?: string;
}) {
  const [kept, setKept] = useState<Picked | null>(null);
  // On a laptop an arrow key on a closed select changes its value at once: arrowing past the last record must not open the add
  // sheet by accident (review of #691). The add opens from a click, a tap, or Enter in the open list.
  const arrowing = useRef(false);
  const add = useAddInPlace({ thing, value, form, keep, onClosed, onAdded: (row) => { setKept(row); onChange(row.value); } });
  const list = kept && !options.some((o) => o.value === kept.value) ? [...options, kept] : options;
  // `loading` is "never read here", and only then does a failed read matter: a list the phone holds, an empty one too, stays in use
  // (issue #1584). Until it is read there is no add, and what was added on this phone is offered beside the words saying why.
  const online = useNetworkUp();
  const failed = loading && load?.isError === true;
  const words = unreadWords(things, online, failed);
  const coming = loading && online && !failed;
  const named = list.some((o) => o.value === value);
  if (loading && !coming && list.length === 0) {
    return <><EmptyChoice id={id} label={label} required={required} load={load} noInternet={failed ? undefined : words} text={empty} />{add.sheet}</>;
  }
  // An optional choice whose list may well be empty (the customer of an order) keeps its select with only the add option.
  if (list.length === 0 && !loading && !(addOnlyWhenEmpty && canAdd)) {
    const addFirst = canAdd ? { label: addChoice(thing), onClick: add.open } : null;
    return <><EmptyChoice id={id} label={label} required={required} text={empty} ask={ask} add={addFirst} />{add.sheet}</>;
  }
  return (
    <>
      <Field
        id={id}
        label={label}
        required={required}
        error={error}
        showError={showError}
        hint={hint}
        tip={tip}
        control={(props) => (
          // empty: drawn only while the list has records; on its way it says so, and with none, the EmptyChoice above stands in.
          <select
            {...props}
            value={value}
            disabled={disabled}
            aria-busy={coming || undefined}
            onKeyDown={(e) => { arrowing.current = /^(Arrow|Page|Home$|End$)/.test(e.key); }}
            onKeyUp={() => { arrowing.current = false; }}
            onChange={(e) => {
              if (e.target.value !== ADD_CHOICE) onChange(e.target.value);
              else if (!arrowing.current) add.open();
            }}
          >
            <option value={loading && !named ? value : ''}>{coming ? words : placeholder}</option>
            {list.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            {canAdd && !loading && !disabled && <option value={ADD_CHOICE}>{addText ?? addChoice(thing)}</option>}
          </select>
        )}
      />
      {loading && list.length > 0 && <UnreadNote id={id} words={words} refetch={coming ? undefined : load?.refetch} />}
      {add.sheet}
    </>
  );
}

/**
 * A required record field as the shared DataPicker (issue #1095, lifted from Buy stock's Supplier field of issue #1049): every
 * record A to Z on open, typing filters, none chosen until picked, and "+ Add a <thing>" last in the add sheet for whoever may
 * add one. A record added here is named at once, and stays listed until the screen's own list carries it. With no records, or a
 * list that could not be read, it is the kit's EmptyChoice. A chosen value the loaded list does not hold shows `missing`.
 */
export function DataPickerWithAdd({ id, label, thing, things, options, value, onChange, placeholder, canAdd, form, keep, error = null, loading = false, load, empty, ask, missing }: {
  id: string;
  label: string;
  /** The record in a few plain words, such as "supplier": the add row says "+ Add a supplier". */
  thing: string;
  /** Its plural, for the list's status line: "suppliers". */
  things: string;
  options: Picked[];
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  /** The permission of the full add screen; without it the add row is hidden. */
  canAdd: boolean;
  form: (done: (row: Picked) => Outcome, cancel: () => void) => ReactNode;
  /** Keeps the add sheet's typed name for this tab under this key (issue #1348); see useAddInPlace. */
  keep?: string;
  error?: string | null;
  /** The list was never read here (`data === undefined`, a failed read included), as in PickerWithAdd (issue #1584). */
  loading?: boolean;
  load: { isError: boolean; refetch: () => unknown };
  /** What an empty list says, such as "No suppliers yet." */
  empty: string;
  /** Who to ask, for someone who may not add one. */
  ask: string;
  /** What the field says for a chosen value the list does not hold, such as "Supplier no longer listed". */
  missing?: string;
}) {
  const [kept, setKept] = useState<Picked | null>(null);
  const all = kept && !options.some((o) => o.value === kept.value) ? [...options, kept] : options;
  const add = useAddInPlace({ thing, value, form, keep, onAdded: (row) => { setKept(row); onChange(row.value); } });
  // As PickerWithAdd: `loading` is "never read here" (issue #1584).
  const online = useNetworkUp();
  const failed = loading && load.isError;
  const words = unreadWords(things, online, failed);
  const coming = loading && online && !failed;
  if (all.length === 0 && !coming) {
    return (
      <>
        <EmptyChoice id={id} label={label} required load={failed ? load : { isError: false, refetch: load.refetch }} noInternet={loading && !failed ? words : undefined}
          text={empty} ask={ask} add={canAdd ? { label: addChoice(thing), onClick: add.open } : null} />
        {add.sheet}
      </>
    );
  }
  return (
    <>
      <DataPicker id={id} label={label} noun={{ one: thing, many: things }} options={loading && all.length === 0 ? undefined : all} value={value}
        onChange={onChange} placeholder={coming ? words : placeholder} required error={error ?? undefined} missing={loading ? words : missing}
        unread={loading ? words : undefined} add={canAdd && !loading ? { label: addChoice(thing), onAdd: add.open } : undefined} />
      {loading && all.length > 0 && <UnreadNote id={id} words={words} refetch={coming ? undefined : load.refetch} />}
      {add.sheet}
    </>
  );
}
