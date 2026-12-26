import { Amounts } from '../../components/Amounts';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';

// Every form that changes a saved record goes through this (issue #1436). The app reads records again by itself, as when the person comes
// back to it, so a form that compares its fields with the newest record, or saves over the newest version, puts back what was there
// when it opened and undoes a colleague's change without a word. Here a form remembers the record as it was when it opened (`from`):
// - what the person changed is told against `from`, and only that is sent, with the version of `from`;
// - a save refused as stale reads the newest record. When nothing this form shows has changed (a delivery moved the item's cost, a photo
//   was added), the same save goes once more over the newest version. Otherwise the form starts again from the newest record, says that
//   someone else changed it and what the person had put in, and nothing is saved until they say so.
// edit-form-guard.test.ts fails a form that saves over any other version.

/** A record as the server versions it. */
interface Versioned { version?: number }

/** True for a save refused because the record is no longer as it was when its form opened. */
export const isStale = (error: unknown): boolean => ['version_conflict', 'version_mismatch'].includes(String((error as { code?: unknown } | null)?.code));

/** The save was refused: the fields of this form were changed by someone else. `now` is the newest record, when it could be read. */
export class ChangedByOther<T> extends Error {
  readonly code = 'version_conflict';
  constructor(readonly now: T | undefined) {
    super('This was changed by someone else while the form was open. Nothing was saved.');
  }
}

/**
 * The record moved on, but not in what this form shows, and the request carried a code that works once: nothing was saved, nobody
 * changed what is on screen, and the person only has to give the next code. `now` is the record to save over then.
 */
export class NeedsNewCode<T> extends Error {
  readonly code = 'needs_new_code';
  constructor(readonly now: T) {
    super('Nothing is saved yet: that code can be used only once. Type the next code, then save again.');
  }
}

export interface SaveOver<T, R> {
  /** Sends the change over this version. */
  send: (version: number) => Promise<R>;
  /** The newest record. */
  read: () => Promise<T | undefined>;
  /** What this form shows of a record, to tell whether a change by someone else is in it. */
  fields: (record: T) => unknown;
  /**
   * True when the newest record already holds what this person put in: their own save went through and only its answer was lost, so it is
   * saved and nobody is blamed. The newest record then stands for the answer.
   */
  already?: (now: T) => boolean;
  /** False when the same request cannot be sent twice (it carries a one-time code): {@link NeedsNewCode} then. */
  again?: boolean;
}

/** Saves over `from`, and over the newest version only when nothing of `fields` differs there. `wanted` is false once the form closed. */
export async function saveOver<T extends Versioned, R>(from: T, { send, read, fields, already, again = true }: SaveOver<T, R>, wanted: () => boolean = () => true): Promise<R> {
  if (from.version === undefined) throw new Error('This has no version, so it cannot be changed safely. Reload the page and try again.');
  try {
    return await send(from.version);
  } catch (error) {
    if (!isStale(error)) throw error;
  }
  const now = await read().catch(() => undefined);
  if (now && already?.(now)) return now as unknown as R;
  const same = now?.version !== undefined && now.version !== from.version && JSON.stringify(fields(now)) === JSON.stringify(fields(from));
  if (!same) throw new ChangedByOther(now);
  if (!again) throw new NeedsNewCode(now);
  // Asked right before the second save: a form that was cancelled or left the screen meanwhile saves nothing more.
  if (!wanted()) throw new ChangedByOther(now);
  try {
    return await send(now.version as number);
  } catch (error) {
    if (!isStale(error)) throw error;
    throw new ChangedByOther(await read().catch(() => undefined));
  }
}

/** For a form that saves with {@link saveOver} itself: whether it is still on the screen, however it was left. */
export function useOnScreen(): () => boolean {
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => void (left.current = true);
  }, []);
  return useCallback(() => !left.current, []);
}

/** What a person typed that a refused save did not keep, whether the form shows the newest record now, and whether Save was tapped again. */
export interface Refused { yours: string; fresh: boolean; unchanged?: boolean }

interface Open<T> { from: T | null; refused: Refused | null; round: number }

/** The form's record: `first` for a form that is there only while it is open, or `open` and `close` for one that opens in its place. */
export function useEditForm<T extends Versioned>(first: T | null = null) {
  const [state, setState] = useState<Open<T>>({ from: first, refused: null, round: 0 });
  // Which opening of the form a save belongs to: an answer that comes after Cancel must not open the form again (review of #1424).
  const opening = useRef(0);
  // A form that left the screen is closed, whatever closed it: its own Cancel, the sheet's cross or Back (review of #1441).
  useEffect(() => () => void opening.current++, []);
  const open = useCallback((record: T) => {
    opening.current++;
    setState((s) => ({ from: record, refused: null, round: s.round + 1 }));
  }, []);
  const close = useCallback(() => {
    opening.current++;
    setState((s) => ({ from: null, refused: null, round: s.round }));
  }, []);
  /**
   * Saves what the person changed. `yours` says it in words, for a refusal. The error it throws is still the caller's to show, except a
   * stale one (`isStale`), which the notice says.
   */
  const save = async <R,>(over: SaveOver<T, R>, yours: string): Promise<R> => {
    if (!state.from) throw new Error('The form is closed.');
    const mine = opening.current;
    const wanted = () => opening.current === mine;
    try {
      return await saveOver(state.from, over, wanted);
    } catch (error) {
      if (error instanceof ChangedByOther && wanted()) {
        const now = error.now as T | undefined;
        setState((s) => ({ from: now ?? s.from, refused: { yours, fresh: now !== undefined }, round: now ? s.round + 1 : s.round }));
      }
      // The form stays as it is, over the newest record.
      if (error instanceof NeedsNewCode && wanted()) setState((s) => ({ ...s, from: error.now as T, refused: null }));
      throw error;
    }
  };
  /**
   * Save tapped with nothing changed. After a refusal the form stays and says that nothing was saved, since it could look saved
   * otherwise (review of #1424): true then. False when the form may simply close.
   */
  const nothingToSave = (): boolean => {
    if (!state.refused) return false;
    setState((s) => (s.refused ? { ...s, refused: { ...s.refused, unchanged: true } } : s));
    return true;
  };
  return { ...state, open, close, save, nothingToSave };
}

export type EditForm<T extends Versioned> = ReturnType<typeof useEditForm<T>>;

/**
 * Over a form whose save was refused: someone else changed the record, nothing was saved, and what the person had put in. `beside` for a page
 * whose Save is far from its fields: the notice stands above the bar and is brought into view. `leave` is the word on the button that leaves.
 */
export function ChangedMeanwhile({ name, refused, beside = false, leave = 'Cancel' }: { name: string; refused: Refused | null; beside?: boolean; leave?: string }) {
  if (!refused) return null;
  const words = (
    <>
      <p>{`Someone else changed ${name} while this form was open, so nothing was saved.`}</p>
      {refused.fresh
        ? <p><Amounts>{`The form now shows what they saved. You had chosen: ${refused.yours}. Put it in again if it is still right, then Save.`}</Amounts></p>
        : <p>What they saved could not be read. Check the internet, then tap Save again.</p>}
      {refused.unchanged && <p><strong>Nothing is saved yet.</strong> Put your change in again and Save, or tap {leave}.</p>}
    </>
  );
  return beside ? <BesideSave>{words}</BesideSave> : <div role="alert" className="alert alert-warning">{words}</div>;
}

/** The parts of `yours` that apply, in one line. */
export const inWords = (...parts: (string | false | null | undefined)[]): string => parts.filter(Boolean).join(', ');

/**
 * "Use their changes and keep mine", for a long form where starting again would cost the person their typing: a field only they changed
 * keeps their text, one they left alone takes the newest, so nothing of a colleague's is undone, and one both changed takes the newest
 * too and is named in `clashes`, to be said with `yours`. `value` is what a field means, so two ways to write one value are the same.
 */
export function keepMine<D extends object>(before: D, mine: D, now: D, value: (key: keyof D, draft: D) => unknown = (key, draft) => draft[key]): { draft: D; clashes: (keyof D)[] } {
  const same = (key: keyof D, a: D, b: D) => JSON.stringify(value(key, a)) === JSON.stringify(value(key, b));
  const draft = { ...now };
  const clashes: (keyof D)[] = [];
  for (const key of Object.keys(now) as (keyof D)[]) {
    if (same(key, mine, before) || same(key, mine, now)) continue;
    if (same(key, now, before)) draft[key] = mine[key];
    else clashes.push(key);
  }
  return { draft, clashes };
}

/** True when the newest record already holds everything this person changed: their own save went through and only its answer was lost. */
export function alreadyIn<D extends object>(before: D, mine: D, now: D, value: (key: keyof D, draft: D) => unknown): boolean {
  const same = (key: keyof D, b: D) => JSON.stringify(value(key, mine)) === JSON.stringify(value(key, b));
  return (Object.keys(now) as (keyof D)[]).every((key) => same(key, before) || same(key, now));
}

type Labels<D> = Partial<Record<keyof D, string>>;
/** The choices of the fields that are chosen from a list, whose stored code is never shown. */
type Choices<D> = Partial<Record<keyof D, readonly { value: string; label: string }[]>>;
/** A field's value as the form shows it; null for an empty one or a list. */
function shownValue<D extends object>(draft: D, key: keyof D, choices: Choices<D>): string | null {
  const value = draft[key];
  if (typeof value !== 'string') return null;
  return choices[key]?.find((c) => c.value === value)?.label ?? (value.trim() || null);
}

/** What a person had put in some fields, in words: `labels` names a field in the form's own words. */
export const clashWords = <D extends object>(mine: D, keys: (keyof D)[], labels: Labels<D>, choices: Choices<D> = {}): string =>
  inWords(...keys.map((key) => {
    const label = labels[key];
    if (!label) return false;
    const shown = shownValue(mine, key, choices);
    return shown !== null ? `${label} ${shown}` : typeof mine[key] === 'string' ? `no ${label}` : label;
  }));

/** What the other person had put in the fields both changed: "Teacher for work or business". */
export const theirWords = <D extends object>(theirs: D, clashes: (keyof D)[], labels: Labels<D>, choices: Choices<D> = {}): string =>
  inWords(...clashes.map((key) => labels[key] && `${shownValue(theirs, key, choices) ?? 'nothing'} for ${labels[key]}`));

/** A refused save, told right above the Save bar of a long form and brought into view with the focus, so Save never seems to do nothing. */
export function BesideSave({ id, children }: { id?: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.scrollIntoView?.({ block: 'center' });
    box.current?.focus({ preventScroll: true });
  }, []);
  return <div ref={box} id={id} role="alert" tabIndex={-1} className="alert alert-warning stack">{children}</div>;
}

/** After "Use their changes and keep mine" was tapped: what they had put in a field both changed, which Save would replace. */
export function TheirsReplaced({ theirs }: { theirs: string }) {
  if (theirs === '') return null;
  return <BesideSave><p><Amounts>{`They had put in ${theirs}. Yours is kept in the form, and Save puts it in place of theirs.`}</Amounts></p></BesideSave>;
}
