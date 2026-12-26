import { useEffect, useRef, useState, type ReactNode } from 'react';
import { DataPicker } from './DataPicker';
import { EmptyChoice, loadingWords, noInternetWords, useNetworkUp, forgetAddName, keptAddNameToReopen, keptAddPolicy } from './EmptyChoice';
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

/** A record just added, as the picker shows it. */
export interface Picked {
  value: string;
  label: string;
}

/**
 * The add sheet of a picker. `form` draws the fields of the new record; it calls `done` with the record once it is saved (the
 * sheet closes and `onAdded` chooses it) or `cancel`. Render `sheet` next to the picker and call `open` from its add option.
 */
export function useAddInPlace({ thing, form, onAdded, keep }: {
  thing: string;
  /** The key the sheet's AddByName keeps its name under: a name kept there opens the sheet again (issue #1348). */
  keep?: string;
  form: (done: (row: Picked) => void, cancel: () => void) => ReactNode;
  onAdded: (row: Picked) => void;
}): { open: () => void; sheet: ReactNode } {
  // Opened again by a kept name only on the return from a sign-in (issue #1348, review of #1350).
  const [open, setOpen] = useState(() => keptAddNameToReopen(keep) !== null);
  const done = (row: Picked) => {
    setOpen(false);
    onAdded(row);
  };
  // Every way of closing the sheet forgets the kept name: Cancel, its X, Escape and the backdrop.
  const close = () => {
    forgetAddName(keep);
    setOpen(false);
  };
  // Left while the session is alive (a route change): forgotten too. Left because the session ended: kept for the sign-in.
  useEffect(() => () => {
    if (!keptAddPolicy().keepOnLeave()) forgetAddName(keep);
  }, [keep]);
  // Keyed, so a picker that draws its field another way once its list arrives (an empty list, then a list) keeps the sheet and
  // what is typed in it, wherever it stands among the picker's parts.
  const sheet = (
    <Sheet key="add-in-place" open={open} onClose={close} title={`Add a ${thing}`}>
      {open && form(done, close)}
    </Sheet>
  );
  return { open: () => setOpen(true), sheet };
}

/**
 * A select of records ending with "+ Add a <thing>" for whoever may add one. With no records it is the kit's EmptyChoice: "No
 * suppliers yet." and only "+ Add a supplier", or who to ask ("Ask the owner to add a supplier first."). A record added here is
 * named at once, before the screen's own list has read it again.
 */
export function PickerWithAdd({ id, label, thing, things = `${thing}s`, options, value, onChange, placeholder, canAdd, form, keep, required = false, error = null, showError = false, hint, tip, addText, disabled = false, addOnlyWhenEmpty = false, loading = false, load, empty, ask }: {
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
  form: (done: (row: Picked) => void, cancel: () => void) => ReactNode;
  /** Keeps the add sheet's typed name for this tab under this key (issue #1348); see useAddInPlace. */
  keep?: string;
  required?: boolean;
  error?: string | null;
  showError?: boolean;
  hint?: ReactNode;
  /** The choice is fixed (an order already sent): no change and no add. */
  disabled?: boolean;
  /** With no records, the select offers only "+ Add a <thing>" rather than the EmptyChoice line (an optional choice). */
  addOnlyWhenEmpty?: boolean;
  /** The list is not known yet: the field says so and offers nothing, not even the add (issue #1584), never "No suppliers yet." */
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
  const add = useAddInPlace({ thing, form, keep, onAdded: (row) => { setKept(row); onChange(row.value); } });
  const known = kept && !options.some((o) => o.value === kept.value) ? [...options, kept] : options;
  // A read that failed says so only while there is no list: one the phone already holds stays in use (issue #1584).
  const failed = load?.isError === true && (loading || known.length === 0);
  // Not known yet: only what is chosen already, or why nothing can be chosen. The same select, so the focus stays when the list comes.
  const waiting = loading && !failed;
  const chosen = known.find((o) => o.value === value)?.label;
  const list = waiting ? [] : known;
  const online = useNetworkUp();
  const waitingWords = online ? loadingWords(things) : noInternetWords(things);
  if (waiting && !online && chosen === undefined) {
    return <><EmptyChoice id={id} label={label} required={required} load={load} text={empty} noInternet={waitingWords} />{add.sheet}</>;
  }
  // An optional choice whose list may well be empty (the customer of an order) keeps its select with only the add option.
  if (failed || (list.length === 0 && !waiting && !(addOnlyWhenEmpty && canAdd))) {
    const addFirst = canAdd ? { label: addChoice(thing), onClick: add.open } : null;
    return <><EmptyChoice id={id} label={label} required={required} load={failed ? load : undefined} text={empty} ask={ask} add={addFirst} />{add.sheet}</>;
  }
  return (
    <>
      <Field
        id={id}
        label={label}
        required={required}
        error={error}
        showError={showError}
        hint={waiting && chosen !== undefined ? waitingWords : hint}
        tip={tip}
        control={(props) => (
          // empty: drawn only while the list has records; on its way it says so, and with none, the EmptyChoice above stands in.
          <select
            {...props}
            value={value}
            disabled={disabled}
            aria-busy={waiting && online ? true : undefined}
            onKeyDown={(e) => { arrowing.current = /^(Arrow|Page|Home$|End$)/.test(e.key); }}
            onKeyUp={() => { arrowing.current = false; }}
            onChange={(e) => {
              if (e.target.value !== ADD_CHOICE) onChange(e.target.value);
              else if (!arrowing.current) add.open();
            }}
          >
            {waiting ? <option value={value}>{chosen ?? waitingWords}</option> : <option value="">{placeholder}</option>}
            {list.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            {!waiting && canAdd && !disabled && <option value={ADD_CHOICE}>{addText ?? addChoice(thing)}</option>}
          </select>
        )}
      />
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
  form: (done: (row: Picked) => void, cancel: () => void) => ReactNode;
  /** Keeps the add sheet's typed name for this tab under this key (issue #1348); see useAddInPlace. */
  keep?: string;
  error?: string | null;
  /** The list is not known yet: the field says so (issue #1584), never the empty line. */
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
  const add = useAddInPlace({ thing, form, keep, onAdded: (row) => { setKept(row); onChange(row.value); } });
  const online = useNetworkUp();
  const chosen = all.find((o) => o.value === value);
  const failed = load.isError && (loading || all.length === 0);
  if (loading && !failed && !online && !chosen) {
    return <><EmptyChoice id={id} label={label} required load={load} text={empty} noInternet={noInternetWords(things)} />{add.sheet}</>;
  }
  if (failed || (all.length === 0 && !loading)) {
    return (
      <>
        <EmptyChoice id={id} label={label} required load={load} text={empty} ask={ask} add={canAdd ? { label: addChoice(thing), onClick: add.open } : null} />
        {add.sheet}
      </>
    );
  }
  return (
    <>
      <DataPicker id={id} label={label} noun={{ one: thing, many: things }} options={!loading ? all : chosen ? [chosen] : undefined} value={value}
        // While the list is not known the one chosen stays named, and there is nothing else to open (issue #1584).
        disabled={loading && chosen !== undefined} hint={!loading || !chosen ? undefined : online ? loadingWords(things) : noInternetWords(things)}
        onChange={onChange} placeholder={loading ? loadingWords(things) : placeholder} required error={error ?? undefined} missing={missing}
        add={canAdd ? { label: addChoice(thing), onAdd: add.open } : undefined} />
      {add.sheet}
    </>
  );
}
