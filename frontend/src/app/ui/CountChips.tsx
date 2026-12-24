import * as ToggleGroup from '@radix-ui/react-toggle-group';

// One choice among the parts of a list, each with how many it holds (issue #1502): All 20, Cash 13, Credit 2. It is a Radix
// ToggleGroup of one choice, as Segmented is: one Tab stop, the arrow keys moving between the chips. The row scrolls sideways on a
// narrow phone. Filters that go on and off together are ListChips (ListHeader.tsx). The look is .count-chip in src/app/ui/daily.css.

export interface CountChip<T extends string> {
  value: T;
  label: string;
  count?: number;
}

export function CountChips<T extends string>({ label, chips, value, onChange, tour }: {
  /** Names the group for a screen reader ("How it was paid"). */
  label: string;
  chips: readonly CountChip<T>[];
  value: T;
  onChange: (value: T) => void;
  tour?: string;
}) {
  return (
    <ToggleGroup.Root type="single" className="count-chips" aria-label={label} data-tour={tour} loop value={`o:${value}`} onValueChange={(next) => next && onChange(next.slice(2) as T)}>
      {chips.map((c) => (
        <ToggleGroup.Item key={c.value} type="button" className="count-chip" value={`o:${c.value}`}>
          {c.label}
          {c.count !== undefined && <> <span className="num">{c.count}</span></>}
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  );
}
