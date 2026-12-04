import { useMemo } from 'react';
import { useIsPhone } from '../../components/side-menu';
import { filterItems } from './itemFilter';
import { ItemCombobox } from './ItemCombobox';
import { useLiveSearch } from './useLiveSearch';

// A short list of names to choose one from (an expense category, its items, a savings reason), picked the way an item is
// (issue #1007): type the first letters and the matching names show, then pick one. It is the one ItemCombobox (issue #534,
// #996) given a list held on the screen, so it has the same full screen on a phone, keys, announcements and Back gesture.

export interface Choice {
  id: string;
  name: string;
}

export function ChoicePicker({ id, label, choices, value, onChange, prompt, noun, disabled = false, disabledText }: {
  id: string;
  label: string;
  choices: readonly Choice[];
  /** The id of the choice made, or ''. */
  value: string;
  onChange: (id: string) => void;
  /** What the button says before a choice is made ("Choose a category"). */
  prompt: string;
  /** The matches, as the status line names them: { one: 'category', many: 'categories' }. */
  noun: { one: string; many: string };
  disabled?: boolean;
  /** What the box says while it is off ("Choose a category first"). */
  disabledText?: string;
}) {
  const phone = useIsPhone();
  const search = useLiveSearch();
  // A to Z, capitals and accents ignored, and the whole list on open: on a phone as the full screen list, on a wider screen as the
  // box's list when it is opened (the matches of what is typed otherwise). Typing keeps filterItems' own order: names that start with the first typed word, then the rest, each A to Z.
  const sorted = useMemo(() => [...choices].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })), [choices]);
  const results = useMemo(() => filterItems(sorted, phone ? search.text : search.term, (c) => [c.name]), [sorted, phone, search.text, search.term]);
  const chosen = choices.find((c) => c.id === value);
  if (disabled) {
    return (
      <div className="sb cb">
        <label htmlFor={`${id}-off`}>{label}</label>
        <input id={`${id}-off`} disabled placeholder={disabledText ?? prompt} />
      </div>
    );
  }
  return (
    <>
      <ItemCombobox
        id={id}
        label={label}
        search={search}
        results={results}
        local={phone}
        listOnOpen
        fullScreen
        noun={noun}
        openText={chosen?.name ?? prompt}
        chosen={chosen !== undefined}
        hint={`Tap to see every ${noun.one}, or type the first letters`}
        emptyText={() => `No ${noun.one} matches "${search.text.trim()}".`}
        optionKey={(c) => c.id}
        renderOption={(c) => <span className="cb-text"><strong>{c.name}</strong></span>}
        onPick={(c) => onChange(c.id)}
      />
      {!phone && chosen && <p className="hint" data-testid={`${id}-chosen`}>Chosen: <strong>{chosen.name}</strong></p>}
    </>
  );
}
