import { useState } from 'react';
import { businessToday } from '../../../api/retail';
import { reportChoices } from '../../../app/ui/ReportHead';
import { useStaff } from '../context';
import { chainUser } from './sales-chain-state';

// What a person usually looks at in a report (issue #1410), kept on this phone for that person: the choice of days by its name, so
// Last 7 days follows today, and each other choice. Days picked by hand are for now only and are not kept.

const keyOf = (user: string, name: string) => `bms.report1410.${name}.${user}`;

export function readKept(user: string, name: string): string | null {
  try {
    return localStorage.getItem(keyOf(user, name));
  } catch {
    return null;
  }
}

/** Null forgets it. */
export function keep(user: string, name: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(keyOf(user, name));
    else localStorage.setItem(keyOf(user, name), value);
  } catch {
    // Private windows may refuse storage: the report opens on its usual choice.
  }
}

/** One choice of a report, `usual` until this person takes another of `options`. */
export function useRemembered<T extends string | number>(name: string, usual: T, options: readonly { value: T }[]): [T, (value: T) => void] {
  const user = chainUser(useStaff().me);
  const [value, setValue] = useState<T>(() => options.find((o) => String(o.value) === readKept(user, name))?.value ?? usual);
  return [value, (next) => {
    setValue(next);
    keep(user, name, next === usual ? null : String(next));
  }];
}

export interface ReportDays {
  from: string;
  to: string;
  set: (range: { from: string; to: string }) => void;
}

/** The days of a report, `usual` (the name of a choice) until this person takes others. A choice named is worked out from today. */
export function useReportDays(name: string, usual: string): ReportDays {
  const user = chainUser(useStaff().me);
  const choices = reportChoices(businessToday());
  const named = (label: string | null) => choices.find((c) => c.label === label);
  const [chosen, setChosen] = useState<{ label: string } | { from: string; to: string }>(() => ({ label: named(readKept(user, `${name}.days`))?.label ?? usual }));
  const range = 'label' in chosen ? named(chosen.label) : chosen;
  return {
    from: range?.from ?? '',
    to: range?.to ?? '',
    set: (next) => {
      const same = (c: { from: string; to: string } | undefined) => c?.from === next.from && c.to === next.to;
      // The usual days first: on a Monday This week is one day long, as Today is.
      const label = same(named(usual)) ? usual : choices.find(same)?.label;
      setChosen(label ? { label } : { from: next.from, to: next.to });
      if (label) keep(user, `${name}.days`, label === usual ? null : label);
    },
  };
}
