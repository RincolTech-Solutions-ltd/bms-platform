import { useMemo, type ReactNode } from 'react';
import { ItemCombobox } from './ItemCombobox';
import { filterItems } from './itemFilter';
import { useLiveSearch } from './useLiveSearch';

// The one picker for a list of data (issue #1008, ADR-138): a field that holds a value, drawn as the sale item search is. The
// button shows what is chosen; a tap opens the full screen list of every entry A to Z (name, case blind); typing filters it on
// the device, every key at once. On a laptop the same screen is a card in the middle of the page. The list is whole and local
// (`local` of ItemCombobox, ADR-136), so it is read by the screen once, not asked of the server for each key.
// A native select stays only for a short list the code fixes (a payment method, a status); design-guard.test.ts, rule 27.

/** One entry of the list: the value the screen keeps, the words shown, and a second line when the name alone is not enough. */
export interface Choice {
  value: string;
  label: string;
  hint?: string;
  /** Listed but not pickable (a sender name the platform withdrew): a tap on it changes nothing. */
  disabled?: boolean;
}

/** The value of the entry that stands for "nothing chosen" (the blank row). */
const BLANK = '';
/** The key of the add row, never a record's id. */
const ADD = '+add';
/** The key of the row that says the rest of the list is not here. */
const UNREAD = '+unread';

interface Row extends Choice {
  kind: 'blank' | 'choice' | 'add' | 'unread';
}

/** A to Z by name, case and accents blind, so "apple" and "Apple" sit together and a number sorts as a number. */
export const byName = (a: Choice, b: Choice) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base', numeric: true });

export interface DataPickerProps {
  id: string;
  label: string;
  /** Plain words for the list, for the status line and the empty list: { one: 'shop', many: 'shops' }. */
  noun: { one: string; many: string };
  /** The entries; undefined while the list is loading. */
  options: Choice[] | undefined;
  /** The chosen value, '' for none. */
  value: string;
  onChange: (value: string) => void;
  /** What the button says with nothing chosen. */
  placeholder?: string;
  /** The words of the blank row at the top of the list ("Every shop", "All products"); with none the list has no blank row. */
  blank?: string;
  required?: boolean;
  disabled?: boolean;
  /** Shown under the field in red, and the button is marked invalid. */
  error?: ReactNode;
  hint?: ReactNode;
  /** A list read when the picker opens (a screen with no copy of it): called each time the picker opens. */
  onOpen?: () => void;
  /** "+ Add a supplier": the last row of the list, for whoever may add one (useAddInPlace's `open`). */
  add?: { label: string; onAdd: () => void };
  /** The entries are only those added on this phone, the list itself never read (issue #1584): why, as a last row nobody can pick. */
  unread?: string;
  /** What the button says for a chosen value the loaded list does not hold ("Supplier no longer listed"); the value itself when left out. */
  missing?: string;
}

/** A value picker over a whole list. See the header of this file. */
export function DataPicker({ id, label, noun, options, value, onChange, placeholder = 'Choose', blank, required = false, disabled = false, error, hint, onOpen, add, unread, missing }: DataPickerProps) {
  const search = useLiveSearch({ minLength: 1 });
  const rows = useMemo<Row[] | undefined>(() => (options ? [...options].sort(byName).map((o) => ({ ...o, kind: 'choice' as const })) : undefined), [options]);
  const typed = search.text.trim() !== '';
  const results = useMemo<Row[] | undefined>(() => {
    if (!rows) return undefined;
    // The hint is a description, not a code (issue #1544): it goes after an empty code, so its words are found by their start.
    const found = filterItems(rows, search.text, (r) => [r.label, '', r.hint ?? '']);
    return [
      ...(blank !== undefined && !typed ? [{ value: BLANK, label: blank, kind: 'blank' as const }] : []),
      ...found,
      ...(unread !== undefined ? [{ value: UNREAD, label: unread, kind: 'unread' as const, disabled: true }] : []),
      ...(add ? [{ value: ADD, label: add.label, kind: 'add' as const }] : []),
    ];
  }, [rows, search.text, typed, blank, add, unread]);
  const chosen = options?.find((o) => o.value === value);
  // A value the list does not hold (a role no longer offered) is shown as it is, or in the screen's own words (`missing`, issue
  // #1095), never as nothing chosen.
  const shown = chosen?.label ?? (value === BLANK ? (blank !== undefined ? blank : undefined) : options ? (missing ?? value) : undefined);
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  const described = [error ? errorId : null, hint ? hintId : null].filter(Boolean).join(' ') || undefined;
  return (
    <div className={error ? 'field field-bad' : 'field'}>
      <ItemCombobox<Row>
        id={id}
        label={label}
        search={search}
        local
        modal
        fullScreen
        noun={noun}
        results={results}
        openText={shown ?? placeholder}
        chosen={shown !== undefined}
        required={required}
        disabled={disabled}
        invalid={Boolean(error)}
        describedBy={described}
        hint={`Type to find a ${noun.one}`}
        emptyText={(term) => (rows && rows.length === 0 ? `No ${noun.many} yet.` : `No ${noun.one} matches "${term}".`)}
        onOpen={onOpen}
        optionKey={(r) => `${r.kind}:${r.value}`}
        renderOption={(r) => (
          <span className={r.kind === 'add' ? 'cb-text cb-add' : 'cb-text'}>
            <strong>{r.label}</strong>
            {r.hint && <span className="cb-meta">{r.hint}</span>}
          </span>
        )}
        optionDisabled={(r) => r.disabled === true}
        onPick={(r) => {
          if (r.kind === 'add') add?.onAdd();
          else onChange(r.value);
        }}
      />
      {hint && <span className="field-hint" id={hintId}>{hint}</span>}
      {error && <span className="field-error" id={errorId} role="alert">{error}</span>}
    </div>
  );
}
