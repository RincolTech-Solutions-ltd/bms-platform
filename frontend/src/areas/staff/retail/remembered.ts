import { useState } from 'react';
import { businessToday } from '../../../api/retail';
import { useAddressValue } from '../../../app/back';
import { reportChoices } from '../../../app/ui/ReportHead';
import { useStaff } from '../context';
import { chainUser } from './sales-chain-state';

// What a person usually looks at in a report (issue #1410), kept on this phone for that person: the choice of days by its name, so
// Last 7 days follows today, and each other choice. Days picked by hand are for now only and are not kept.
// The name is the one the person tapped, never worked out from the days: This month taken on the 1st is one day long, as Today is.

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

/**
 * Issue #1614 (ADR-228 amendment): whether a dated report with levels opens on them. A view the person chose (`<name>.by`, Day by day or
 * the levels) stands; otherwise a person who saved their own order of levels opens on it, as the owner asked in #1019, #1060 and #1139.
 */
export function opensOnLevels(user: string, name: string, ownOrder: boolean): boolean {
  const chosen = readKept(user, `${name}.by`);
  return chosen === 'levels' || (chosen !== 'days' && ownOrder);
}

/** Issue #1614: the levels open because of the person's own order and no choice of view, so on every day, never on a few. */
export const opensWide = (user: string, name: string, ownOrder: boolean) => readKept(user, `${name}.by`) === null && ownOrder;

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
  /** The choice in force, none for days picked by hand. */
  name: string | undefined;
  /** `push: false`: part of a step already taken (another view), never one of its own. */
  set: (range: { from: string; to: string }, name?: string, options?: { push?: boolean }) => void;
}

/**
 * The days of a report, `usual` (the name of a choice) until this person takes others. A choice named is worked out from today.
 * `visit` (issue #1861): a report the business opens by its levels neither reads nor keeps a choice on the phone.
 */
export function useReportDays(name: string, usual: string, wide = false, visit = false): ReportDays {
  const user = chainUser(useStaff().me);
  const choices = reportChoices(businessToday());
  const named = (label: string | null) => choices.find((c) => c.label === label);
  // Issue #1614: `wide` opens on every day, up to today, as the levels of a person's own order do.
  const [chosen, setChosen] = useState<{ label: string } | { from: string; to: string }>(() => (wide ? { from: '', to: businessToday() } : { label: named(visit ? null : readKept(user, `${name}.days`))?.label ?? usual }));
  const range = 'label' in chosen ? named(chosen.label) : chosen;
  return {
    from: range?.from ?? '',
    to: range?.to ?? '',
    name: 'label' in chosen ? chosen.label : undefined,
    set: (next, taken) => {
      const label = named(taken ?? null)?.label;
      setChosen(label ? { label } : { from: next.from, to: next.to });
      if (label && !visit) keep(user, `${name}.days`, label === usual ? null : label);
    },
  };
}

/** The first day may be empty: every day up to the last one. */
const DAYS = /^(\d{4}-\d{2}-\d{2})?~(\d{4}-\d{2}-\d{2})$/;
/** Every day, up to whatever day it is: no first and no last day, as All sales keeps it. */
const EVERY = { from: '', to: '' };

/**
 * As {@link useReportDays}, with days picked by hand kept in the address (issue #1509): a list whose rows open a page of their own finds
 * the same days on Back. `visit`: a named choice is in the address too, since nothing else keeps it (issue #1861). `bare` (issue #1868): an
 * address that names no days is every day, as the steps open, whatever days were taken in another step of this visit.
 */
export function useAddressReportDays(name: string, usual: string, wide = false, visit = false, bare = false): ReportDays {
  const kept = useReportDays(name, usual, wide, visit);
  const [picked, setPicked] = useAddressValue<{ from: string; to: string } | null>('days', null, (d) => d && `${d.from}~${d.to}`, (raw) => {
    if (raw === '~') return EVERY;
    const [, from = '', to] = DAYS.exec(raw) ?? [];
    // A typed address may name no real day, or the days the wrong way round: the usual days then.
    return to && from <= to && (from === '' || !Number.isNaN(Date.parse(from))) && !Number.isNaN(Date.parse(to)) ? { from, to } : undefined;
  });
  // Issue #1868: in a visit every choice is in the address, so a step that names none (Back to where the page opened) has the days it
  // opened on, never the last ones chosen in another step.
  const [arrival] = useState(() => ({ from: kept.from, to: kept.to, name: kept.name }));
  const none = bare ? { from: '', to: businessToday(), name: undefined } : visit ? arrival : kept;
  return {
    ...(picked ? { from: picked.from, to: picked.to || businessToday() } : none),
    name: !picked ? none.name : visit && picked.from === kept.from && picked.to === kept.to ? kept.name : undefined,
    set: (next, taken, options) => {
      const named = reportChoices(businessToday()).some((c) => c.label === taken);
      if (named) kept.set(next, taken);
      setPicked(named && !visit ? null : next.from === '' && next.to === businessToday() ? EVERY : { from: next.from, to: next.to }, options);
    },
  };
}
