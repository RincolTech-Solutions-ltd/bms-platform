import { onlineManager } from '@tanstack/react-query';
import { Link, useRouter } from '@tanstack/react-router';
import { useState, useSyncExternalStore, type ReactNode } from 'react';
import { askConnection } from '../../offline/connectivity';
import { Reach, notTheInternet, useNotTheInternet } from '../../offline/not-the-internet';
import { BusyButton } from './BusyButton';
import { useOnScreen } from './edit-form';
import { Field } from './Field';
import { useWhileHere } from './still-here';

// The empty choice (issue #619, docs/ui-rules.md rule 25): a list a form needs is never a dead end. When a select or picker has
// no options it shows one plain line ("No units yet.") and one way to fill it: a form right there that adds one by its name and
// chooses it, or a button to the screen that adds one, which comes back here once it is added (`back`, read by useComeBack).
// Someone who may not add one is told who can ("Ask the owner to add a unit first."). Never only a "Choose a unit" with nothing
// under it. The field's label stays, so the form still names what is missing. design-guard.test.ts fails a select of options
// read at run time that has no empty handling. The look is .empty-choice in src/app/ui/kit.css.

/** What a field says when the list it needs could not be read. */
export const LOAD_FAILED = 'This list could not be loaded. Check the connection.';

/** What a field says while the list it needs is on its way (issue #1584): "Loading your units". Never an empty list to choose from. */
export const loadingWords = (things: string) => `Loading your ${things}`;

/** What a field says when its list was never read on this phone and there is no internet (issue #1584), or the app itself does not answer (issue #1760). */
export const noInternetWords = (things: string) => `${notTheInternet() ? 'BMS cannot be reached' : 'No internet'}, so your ${things} cannot be loaded yet. Nothing is deleted.`;

/** Whether reads can reach the server now, as React Query takes it (followConnectivity in offline/read-cache.ts). */
export function useNetworkUp(): boolean {
  // Drawn again when it is known which of the two words is right.
  useNotTheInternet();
  return useSyncExternalStore((notify) => onlineManager.subscribe(notify), () => onlineManager.isOnline(), () => true);
}

/** Try again on a list with no internet: the ping first, as with no internet a read only waits, and says nothing. */
function TryAgain({ refetch, ...props }: { id?: string; refetch?: () => unknown }) {
  const [asking, setAsking] = useState(false);
  const retry = () => {
    setAsking(true);
    void askConnection().then(() => { setAsking(false); void refetch?.(); });
  };
  return <BusyButton type="button" {...props} busy={asking} onClick={retry}>Try again</BusyButton>;
}

/** Why a list never read on this phone is not here: its read failed, there is no internet, or it is on its way (issue #1584). */
export const unreadWords = (things: string, online: boolean, failed: boolean) =>
  failed ? LOAD_FAILED : online ? loadingWords(things) : noInternetWords(things);

/**
 * Under a picker that offers only what was added on this phone, while the rest of its list was never read (issue #1584): the words,
 * with Try again unless the list is on its way, so a part of the list never looks like all of it.
 */
export function UnreadNote({ id, words, refetch }: { id: string; words: string; refetch?: () => unknown }) {
  return (
    <div className="empty-choice" data-testid={`${id}-unread`}>
      <p role="status"><Reach>{words}</Reach></p>
      {refetch && <TryAgain refetch={refetch} />}
    </div>
  );
}

/** True when a form shows the EmptyChoice for a list: it answered with none, or its read failed. Never while it loads. */
export const showsEmptyChoice = (load: { isError: boolean; data?: readonly unknown[] }, rows = load.data): boolean =>
  load.isError || (rows !== undefined && rows.length === 0);

// The name typed in an add sheet is kept for this tab (issue #1348), so a sign-in in the middle of it loses nothing: the
// form's own draft survives a sign-in, and the sheet opens again on its return with the name still typed. Kept under a key
// that names the person (the caller puts their user id in it), never in local storage. It is gone once the row is added or
// the sheet is closed in any way (Cancel, its X, Escape, the backdrop) or left while the session is alive (a route change),
// and it opens the sheet again only on the return from a real sign-in (review of #1350). The staff shell, which knows the
// session, says when those two hold (setKeptAddPolicy); with no policy set nothing is kept past the sheet.
const KEPT_NAME = 'bms.add-by-name:';

function tab(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
}

/** When a kept name opens its sheet again, and when it outlives its sheet leaving the screen. */
export interface KeptAddPolicy {
  /** True right after a sign-in brought the person back to the screen they were sent away from. */
  reopen: () => boolean;
  /** True when the sheet leaves the screen because the session ended (the person is on the way to sign in). */
  keepOnLeave: () => boolean;
}
let policy: KeptAddPolicy = { reopen: () => false, keepOnLeave: () => false };
export function setKeptAddPolicy(next: KeptAddPolicy): void {
  policy = next;
}
export function keptAddPolicy(): KeptAddPolicy {
  return policy;
}

/** The name kept under `keep` for this tab, or null. */
export function keptAddName(keep: string | undefined): string | null {
  if (!keep) return null;
  try {
    const name = tab()?.getItem(KEPT_NAME + keep) ?? null;
    return name && name.trim() !== '' ? name : null;
  } catch {
    return null;
  }
}

/** Forgets the name kept under `keep`. */
export function forgetAddName(keep: string | undefined): void {
  keepAddName(keep, null);
}

/**
 * Forgets every kept name in this tab, whoever it was kept for: a deliberate sign-out (review of #1350, issue #1344). The
 * sheet that leaves the screen then sees no session and would otherwise leave its name in the tab's storage.
 */
export function forgetEveryAddName(): void {
  try {
    const store = tab();
    if (!store) return;
    const kept: string[] = [];
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i);
      if (key?.startsWith(KEPT_NAME)) kept.push(key);
    }
    kept.forEach((key) => store.removeItem(key));
  } catch {
    // Blocked storage: nothing was kept.
  }
}

/** The kept name that opens its sheet again: only on the return from a sign-in; any other kept name is stale and forgotten. */
export function keptAddNameToReopen(keep: string | undefined): string | null {
  const name = keptAddName(keep);
  if (name === null) return null;
  if (policy.reopen()) return name;
  forgetAddName(keep);
  return null;
}

function keepAddName(keep: string | undefined, name: string | null): void {
  if (!keep) return;
  try {
    if (name === null || name.trim() === '') tab()?.removeItem(KEPT_NAME + keep);
    else tab()?.setItem(KEPT_NAME + keep, name);
  } catch {
    // Full or blocked storage: the sheet still works, it just does not survive a sign-in.
  }
}

/** Adds a row by its name, in place: `create` makes it, `onAdded` puts it in the screen's list and chooses it. */
export interface AddInline<T> {
  label: string;
  /** The label of the name field, such as "Name of the new unit". */
  name: string;
  /** The button that sends it, such as "Add unit". */
  send: string;
  create: (name: string) => Promise<T>;
  /** `open` is false when the person closed this form before the answer came: then the row is only listed, never chosen. */
  onAdded: (row: T, open: boolean) => void;
  maxLength?: number;
  /** Told at each key what is typed, for a screen that must not lose it when the network goes (issue #1746). */
  onTyped?: (name: string) => void;
}

export type ChoiceAdd<T> = AddInline<T> | { label: string; to: string } | { label: string; onClick: () => void };

const isInline = <T,>(add: ChoiceAdd<T>): add is AddInline<T> => 'create' in add;

/** The page to come back to, for a link to the screen that adds what is missing. */
function here(): string {
  return typeof window === 'undefined' ? '' : `${window.location.pathname}${window.location.search}`;
}

/**
 * Where a screen opened from an empty choice goes back to once it has added what was missing, or null when it was not opened
 * that way. Only a page of the app is followed, never another site, and only while the screen is still there (issue #1568).
 */
export function useComeBack(): (() => void) | null {
  const router = useRouter({ warn: false });
  const whileHere = useWhileHere();
  const back = typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('back');
  // A backslash is refused too: a browser reads /\\host as //host, another site.
  if (!back || !back.startsWith('/') || back.startsWith('//') || back.includes('\\')) return null;
  return () => whileHere(() => {
    if (router) void router.navigate({ href: back });
    else window.location.assign(back);
  });
}

/**
 * A short form that adds a row by its name. It sits inside other forms: its Enter adds, and goes no further. Without `title` it
 * draws no heading, as in the add sheet of a picker (PickerWithAdd), whose title says it.
 */
export function AddByName<T>({ id, title, add, onCancel, keep }: {
  id: string;
  title?: string;
  add: AddInline<T>;
  onCancel: () => void;
  /** Keeps the typed name for this tab under this key, which names the person (issue #1348). */
  keep?: string;
}) {
  const [name, setNameNow] = useState(() => keptAddName(keep) ?? '');
  const setName = (value: string) => {
    setNameNow(value);
    keepAddName(keep, value);
    add.onTyped?.(value);
  };
  const [showErrors, setShowErrors] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const trimmed = name.trim();
  const onScreen = useOnScreen();
  const submit = async () => {
    if (trimmed === '') {
      setShowErrors(true);
      document.getElementById(`${id}-name`)?.focus();
      return;
    }
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const row = await add.create(trimmed);
      // Closed since, the name kept under `keep` may already be of the sheet opened again. The one that was sent is made, so it goes:
      // after a sign-in it would open the sheet for a record that is there already.
      if (onScreen() || keptAddName(keep) === name) keepAddName(keep, null);
      add.onAdded(row, onScreen());
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      role="group"
      {...(title === undefined ? { 'aria-label': add.label } : { 'aria-labelledby': `${id}-title` })}
      className="cp-add"
      onKeyDown={(e) => {
        if (e.key !== 'Enter' || (e.target as HTMLElement).tagName === 'BUTTON') return;
        e.preventDefault();
        e.stopPropagation();
        void submit();
      }}
    >
      {title !== undefined && <h3 id={`${id}-title`}>{title}</h3>}
      <Field
        id={`${id}-name`}
        label={add.name}
        required
        error={trimmed === '' ? 'Type the name.' : null}
        showError={showErrors}
        value={name}
        maxLength={add.maxLength ?? 100}
        autoComplete="off"
        autoFocus
        onChange={(e) => setName(e.target.value)}
      />
      {error ? <p role="alert" className="alert alert-danger">{error instanceof Error ? error.message : 'Something went wrong.'}</p> : null}
      <p className="cluster">
        <BusyButton busy={busy} type="button" className="rt-primary" onClick={() => void submit()}>{add.send}</BusyButton>
        <button type="button" className="btn-ghost" onClick={() => { keepAddName(keep, null); onCancel(); }}>Cancel</button>
      </p>
    </div>
  );
}

/**
 * What a form shows in place of a select whose list is empty: the field's label, `text` ("No units yet."), and `add` when the
 * session may add one, or else `ask` ("Ask the owner to add a unit first."). A `required` field's action is what Save takes the
 * person to (focusFirstMissing reads `data-needed`).
 */
export function EmptyChoice<T>({ id, label, text, ask, add, required = false, load, noInternet }: {
  id: string;
  label?: ReactNode;
  /**
   * The read of the list. When it failed, the list is not known to be empty: the field says it could not be loaded and offers
   * Try again, never "No units yet." and a way to add one that may already exist (review of #619).
   */
  load?: { isError: boolean; refetch: () => unknown };
  /** The list was never read here and there is no internet (issue #1584): these words with Try again, whatever `load` says. */
  noInternet?: string;
  text: string;
  /** Who to ask, for a session that may not add one; left out where everyone may add one. */
  ask?: string;
  add?: ChoiceAdd<T> | null;
  required?: boolean;
}) {
  const [adding, setAdding] = useState(false);
  const needed = required ? { 'data-needed': '' } : {};
  if (add && isInline(add) && adding) {
    return <AddByName id={id} title={add.label} add={{ ...add, onAdded: (row, open) => { if (open) setAdding(false); add.onAdded(row, open); } }} onCancel={() => setAdding(false)} />;
  }
  return (
    <div className="field empty-choice" data-empty-choice="" data-testid={`${id}-empty`} {...(label !== undefined ? { role: 'group', 'aria-labelledby': `${id}-label` } : {})}>
      {label !== undefined && (
        <span className="field-label" id={`${id}-label`}>
          {label}
          {required && <span className="field-star" aria-hidden="true"> *</span>}
        </span>
      )}
      {noInternet !== undefined ? (
        <>
          <p role="status"><Reach>{noInternet}</Reach></p>
          <TryAgain id={id} {...needed} refetch={load?.refetch} />
        </>
      ) : load?.isError ? (
        <>
          <p role="alert">{LOAD_FAILED}</p>
          <button type="button" id={id} {...needed} onClick={() => void load.refetch()}>Try again</button>
        </>
      ) : add ? (
        <>
          <p>{text}</p>
          {isInline(add) ? (
            <button type="button" id={id} {...needed} onClick={() => setAdding(true)}>{add.label}</button>
          ) : 'to' in add ? (
            <Link id={id} className="btn" {...needed} to={add.to as never} search={{ back: here() } as never}>{add.label}</Link>
          ) : (
            <button type="button" id={id} {...needed} onClick={add.onClick}>{add.label}</button>
          )}
        </>
      ) : (
        <p id={id} tabIndex={-1} {...needed}>{ask ? `${text} ${ask}` : text}</p>
      )}
    </div>
  );
}
