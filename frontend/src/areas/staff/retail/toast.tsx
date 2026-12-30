import { MutationCache, useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { icons } from '../../../components/icons';
import { announceToSheet } from '../../../app/ui/announce';
import { BusyButton, onePress } from '../../../app/ui/BusyButton';
import { APP_UPDATING, APP_UPDATING_CHECK, APP_UPDATING_MAYBE_SAVED } from '../../../api/retail-errors';
import { keyMayBeRecorded, refusedStatus } from '../../../api/sent-keys';
import { onPersonLeft } from '../../../auth/session';
import { isKept, keptWords } from '../../../offline/entries';
import { isStale } from '../../../app/ui/edit-form';

// A toast (the .toast class of app/ui/feedback.css, docs/ui-rules.md rule 15): a dark neutral pill at the bottom with a leading
// icon for its kind, raised on top of the on-screen success message and gone after four seconds: six from 29 Oct 2026 for slow
// readers, back to about four on 3 Nov 2026 because the shop owner asks for that in issue #824. A screen calls `useToast()`,
// renders `toast` once and calls `show(message, 'success')` when a write succeeds, `show(message, 'error')` when it fails and
// `show(message, 'info')` for anything else (a refusal, or a change that waits for approval). The tone has no default, so a
// refusal can never draw the green check by omission (#508, docs/ui-rules.md rule 16).

export const TOAST_MS = 4000;

export type ToastTone = 'success' | 'error' | 'info';

export type ShowToast = (message: string, tone: ToastTone) => void;

/**
 * The screen's own toast, for a part inside the screen that writes on its own (the category picker's Add, #578), so a screen
 * shows one toast and never two stacked. The screen wraps that part in a provider with its `show`.
 */
export const ScreenToast = createContext<ShowToast | null>(null);

const TONE_ICON = { success: icons.check, error: icons.error, info: icons.info } as const;

/**
 * The toast itself. It is announced politely (an error assertively) unless `silent`, for a screen whose on-screen message
 * already says the same to assistive technology. Each names its aria-live, so a sheet open over the page (Radix hides the rest of
 * the page then, but never a live region) still lets it be heard.
 */
/** The one action a toast may carry (rule 15), such as Undo (#682). */
export type ToastAction = { label: string; run: () => void; busy?: boolean };

/** Whether two boxes on the screen share any part; an empty box (not laid out) shares none. */
export function boxesMeet(a: DOMRect, b: DOMRect): boolean {
  return a.width > 0 && a.height > 0 && b.width > 0 && b.height > 0 && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

/** The text box, select or other field that holds the focus, or null when the focus is on a button, a link or nothing. */
function focusedField(): HTMLElement | null {
  const el = document.activeElement;
  return el instanceof HTMLElement && el.matches('input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]), textarea, select, [contenteditable="true"], [role=combobox]:not(button), [role=textbox]') ? el : null;
}

/** A box grown by `by` on every side: the toast's rise-in starts 8px lower, so its place is measured with that much to spare. */
function grown(r: DOMRect, by: number): DOMRect {
  return { top: r.top - by, bottom: r.bottom + by, left: r.left, right: r.right, width: r.width, height: r.height + 2 * by, x: r.x, y: r.y - by, toJSON: () => ({}) } as DOMRect;
}

// Server rendering has no layout: there the check is an ordinary effect, so React does not warn.
const useLayout = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/**
 * Issue #1203: a toast never sits over the field the person is typing in, such as "Added Baby bodysuit. Type how many." over that
 * very Counted box, or over a box just above a phone's keyboard. Where the toast at the bottom would cover the focused field, it
 * moves to the top of the screen for that field, unless the top would cover it too (a tall text area), where it stays at the
 * bottom. When the focus leaves for something that is not a field, it stays where it is (#1502). The bottom place is measured once, before any move, so it never flips back and forth; it is measured again when the
 * visible screen changes size (a phone's keyboard opening). Checked when the toast shows, a frame later (the focus often lands on
 * the new line after the toast is raised), on every focus change, on any scroll (inner scrolling boxes too) while it shows.
 */
function useClearOfField(pill: RefObject<HTMLElement>): boolean {
  const [top, setTop] = useState(false);
  const bottom = useRef<DOMRect | null>(null);
  // The top place as drawn, measured the first time the toast stands there (it includes a notch's safe area).
  const topPlace = useRef<DOMRect | null>(null);
  useLayout(() => {
    const check = () => {
      const el = pill.current;
      if (!el) return;
      if (bottom.current === null && !el.classList.contains('toast-top')) bottom.current = grown(el.getBoundingClientRect(), 8);
      if (topPlace.current === null && el.classList.contains('toast-top')) topPlace.current = grown(el.getBoundingClientRect(), 8);
      const field = focusedField();
      const below = bottom.current;
      if (below === null) return setTop(false);
      // No field now, often because a button is being pressed: moving would drop the toast onto that button before the finger lifts.
      if (field === null) return;
      const box = field.getBoundingClientRect();
      // The top place: as high as the bottom one, from the top of the screen (24px and the safe area), with the same spare.
      const above = topPlace.current ?? grown({ top: 24, bottom: 24 + below.height - 16, left: below.left, right: below.right, width: below.width, height: below.height - 16, x: below.x, y: 24, toJSON: () => ({}) } as DOMRect, 8);
      setTop(boxesMeet(below, box) && !boxesMeet(above, box));
    };
    const resized = () => {
      if (pill.current && !pill.current.classList.contains('toast-top')) bottom.current = null;
      check();
    };
    check();
    const frame = requestAnimationFrame(check);
    document.addEventListener('focusin', check);
    document.addEventListener('scroll', check, { capture: true, passive: true });
    window.addEventListener('resize', resized);
    window.visualViewport?.addEventListener('resize', resized);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('focusin', check);
      document.removeEventListener('scroll', check, { capture: true });
      window.removeEventListener('resize', resized);
      window.visualViewport?.removeEventListener('resize', resized);
    };
  }, [pill]);
  return top;
}

/**
 * A message up to this many letters keeps its button beside it: at normal text size it is narrower than the 176 px that `.toast-acts` keeps for the
 * words. With large text it can be wider, and then wraps beside the button.
 */
const SHORT_MESSAGE = 20;

export function Toast({ message, tone, silent = false, action, more }: { message: string; tone: ToastTone; silent?: boolean; action?: ToastAction; /** Muted words after the message, such as how many more there are. */ more?: string }) {
  const announce = silent ? { 'aria-hidden': true } : tone === 'error' ? { role: 'alert', 'aria-live': 'assertive' as const } : { role: 'status', 'aria-live': 'polite' as const };
  const pill = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!silent) announceToSheet(message, pill.current, tone === 'error');
  }, [message, silent, tone]);
  const top = useClearOfField(pill);
  return (
    <p ref={pill} {...announce} className={`toast toast-${tone}${top ? ' toast-top' : ''}${action && message.length > SHORT_MESSAGE ? ' toast-acts' : ''}`}>
      <span className="toast-icon">{TONE_ICON[tone]}</span>
      <span className="toast-words">{message}</span>
      {more && <span className="toast-more">{more}</span>}
      {action && (
        // Undo writes, so it is a BusyButton (design system rule 6): busy, and said Working, while its request runs.
        <BusyButton type="button" className="toast-action" busy={action.busy ?? false} onKeyDown={onePress} onClick={action.run}>
          {action.label}
        </BusyButton>
      )}
    </p>
  );
}

// Issue #680: one toast at a time on the whole page. Each mounted toast registers how to hide it, and a toast that shows hides
// every other, so "You are now in <shop>." from the layout replaces a screen's toast, and a screen's next toast replaces it.
const mounted = new Set<() => void>();

export function useToast(ms: number = TOAST_MS, silent = false): { show: (message: string, tone: ToastTone, action?: ToastAction) => void; toast: ReactNode } {
  // `error` is the error a later info was said after, so a second info replaces the first instead of piling up.
  const [shown, setShown] = useState<{ message: string; tone: ToastTone; error?: string; action?: ToastAction } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clear = () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  };
  const hide = useCallback(() => {
    clear();
    setShown(null);
  }, []);
  useEffect(() => {
    mounted.add(hide);
    return () => {
      mounted.delete(hide);
      clear();
    };
  }, [hide]);
  const show = useCallback(
    (message: string, tone: ToastTone, action?: ToastAction) => {
      for (const other of mounted) if (other !== hide) other();
      clear();
      // An info never hides an error still showing (review of #616: a photo not saved after a count not saved): it is said after
      // the error, in the error's toast, so the one toast a screen shows keeps what went wrong.
      setShown((was) => {
        if (was?.tone !== 'error' || tone !== 'info') return { message, tone, action };
        const error = was.error ?? was.message;
        return { message: `${error} ${message}`, tone: 'error', error };
      });
      // A toast with an action stays a little longer, so there is time to reach it, and stays up while its action works.
      if (!action?.busy) timer.current = setTimeout(() => setShown(null), action ? ms * 2 : ms);
    },
    [ms, hide],
  );
  return { show, toast: shown ? <Toast message={shown.message} tone={shown.tone} silent={silent} action={shown.action} /> : null };
}

// JUSTIFICATION-A3: #682 asks for one shared success toast for every write; nothing raises a toast from the query client yet.
/**
 * What a write says when it works (issue #682): most people read very little, so every save, sale, add, edit, delete, move,
 * purchase and payment answers with a short toast in plain words, such as 'Sale saved' or 'Payment recorded'. A mutation names
 * its words in `meta: { success }`, a sentence or a function of the result and what was sent (null says nothing, for an
 * outcome that is not a success); `doneToasts` raises them in the one `DoneToast` the app mounts beside the router. A write
 * that can be taken back names how in `meta.undo`, and the toast then carries Undo. A write that is not a mutation (a
 * hand-rolled try and catch) calls `sayDone(words)` when it works. A screen that already says it worked, in its own success
 * toast or a success note, keeps that and sets neither, so nothing is said twice. A success screen that replaces the form
 * still names its words, with `// success-screen: <what>` above the write (issue #824). `busy-guard.test.ts` fails a write
 * that says nothing, unless a `// toast-exempt: <kind>: <reason>` line sits above it, the kind one of saves nothing, waits
 * for approval, said elsewhere or success note.
 */
export type DoneWords = string | ((data: never, variables: never) => string | null);

/** How to take a write back: a function of the result and what was sent that returns the request that undoes it, or null. */
export type DoneUndo = (data: never, variables: never) => (() => Promise<unknown>) | null;

/**
 * What a write is about, naming its record, such as 'The payment to Test Supplier 01' (issue #1568): the subject of "was not saved", said in
 * the app's toast when the write fails after its form left the screen, since nothing there can show the error any more.
 */
export type WriteOf = string | ((variables: never) => string);

declare module '@tanstack/react-query' {
  interface Register {
    /**
     * `key`: the write's Idempotency-Key, so an answer that was lost before a refusal is not called a refusal. `doneCode`: the refusal that
     * says this very write went through already, so nothing failed. All are read once, as the write is sent.
     */
    mutationMeta: { success?: DoneWords; undo?: DoneUndo; what?: WriteOf; key?: WriteOf; doneCode?: string };
  }
}

type Done = { message: string; undo?: () => Promise<unknown>; tone: 'success' | 'info' };

const doneListeners = new Set<(done: Done) => void>();

/** Counts the people who left this phone: what one of them sent is never told to the next. */
let person = 0;

/**
 * The failures of writes whose form had left the screen (issue #1568). They are kept apart from the toasts: another notice never hides
 * one, and each stays until the person closes it, or leaves the phone.
 */
let late: readonly { id: number; message: string }[] = [];
let lateId = 0;
const lateListeners = new Set<() => void>();
function setLate(next: typeof late): void {
  late = next;
  lateListeners.forEach((hear) => hear());
}
const onLate = (hear: () => void) => {
  lateListeners.add(hear);
  return () => void lateListeners.delete(hear);
};
onPersonLeft(() => {
  person++;
  setLate([]);
});

/** Says in the app's DoneToast that a write worked, with Undo when `undo` is given. `info` has no green check, for one that chose nothing (issue #1756). After an answer, use {@link useSayDone}: it knows who sent it. */
export function sayDone(message: string, undo?: () => Promise<unknown>, tone: Done['tone'] = 'success'): void {
  doneListeners.forEach((hear) => hear({ message, undo, tone }));
}

/** `sayDone` for an answer still to come, taken as the request is sent: it says nothing once that person has left this phone. */
export function doneTeller(): typeof sayDone {
  const by = person;
  return (message, undo, tone) => {
    if (by === person) sayDone(message, undo, tone);
  };
}

/** `sayDone` for a form that saves by hand: it says nothing once the person who had the form open has left this phone. */
export function useSayDone(): typeof sayDone {
  // Taken as the form opens: a form still drawn while its person signs out is drawn again, but stays theirs.
  const [say] = useState(doneTeller);
  return say;
}

/** For an answer that came after its add sheet was closed (issue #1771): the screen's own toast, or the app's where the screen gives none; null says nothing. */
export function useSayLate(): (message: string | null) => void {
  const screen = useContext(ScreenToast);
  const app = useSayDone();
  return (message) => {
    if (message === null) return;
    if (screen) screen(message, 'info');
    else app(message, undefined, 'info');
  };
}

/** The server's own refusal: nothing was saved. Anything else (no answer, a 5xx, the app updating, a key still being worked on) may have been. */
function refused(error: unknown): boolean {
  const { status, code } = (error ?? {}) as { status?: unknown; code?: unknown };
  if (code === 'needs_new_code') return true;
  if (error instanceof Error && [APP_UPDATING, APP_UPDATING_MAYBE_SAVED, APP_UPDATING_CHECK].includes(error.message)) return false;
  return typeof status === 'number' && refusedStatus(status, typeof code === 'string' ? code : undefined);
}

/**
 * "The payment to Test Supplier 01 was not saved." and why, or, when the answer was lost, that it is not known. A refusal speaks for its own
 * request alone: with an earlier one under the same `key` still unanswered, the write may be there.
 */
export function notSavedWords(what: string, error: unknown, key?: string): string {
  if ((key !== undefined && keyMayBeRecorded(key)) || (!isStale(error) && !refused(error))) return `${what} may not be saved: the answer was lost. Check before you save it again.`;
  if (isStale(error)) return `${what} was not saved. Someone else changed it at the same time.`;
  return `${what} was not saved. ${error instanceof Error ? error.message : ''}`.trim();
}

/**
 * For a write that is not a mutation (a hand-rolled try and catch), called as it is sent: the answer says in the app's own notice that it
 * failed. The form calls it only once the person has left it (`useStillHere`); before that it shows the error itself.
 */
export function failureTeller(): (message: string) => void {
  const sentBy = person;
  return (message) => {
    if (sentBy === person) setLate([...late.filter((l) => l.message !== message), { id: ++lateId, message }]);
  };
}

/**
 * The query client's mutation cache: a mutation that succeeds says its `meta.success` in the app's DoneToast. The words are
 * built inside a try, because this runs inside the mutation: a throw here would turn a write the server took into an error.
 * One that fails when no form shows it any more, or while the person is on the way to another page (`leaving`), says its `meta.what` in a
 * notice that stays (issue #1568); with its form on the screen, the form says it. The words are taken as the write is sent: the form it came
 * from may be filled in for something else by the time the answer is here.
 */
export function doneToasts(onError?: (error: unknown) => void, leaving: () => boolean = () => false): MutationCache {
  // How many forms on the screen show each write, and what to say to the person who sent it.
  const shownBy = new WeakMap<object, number>();
  const sent = new WeakMap<object, { by: number; what?: string; key?: string; tell: (message: string) => void }>();
  const wordsOf = (words: WriteOf | undefined, variables: unknown): string | undefined => {
    try {
      return typeof words === 'function' ? (words as (v: unknown) => string)(variables) : words;
    } catch {
      return undefined; // Its words could not be built; the write goes all the same.
    }
  };
  const cache = new MutationCache({
    onError: (error, _variables, _context, mutation) => {
      try {
        onError?.(error);
      } catch {
        // Only a follow-up of a refusal already shown; never a second error.
      }
      const { what, key, tell } = sent.get(mutation) ?? {};
      if (what === undefined || ((shownBy.get(mutation) ?? 0) > 0 && !leaving())) return;
      const { doneCode } = mutation.meta ?? {};
      if (doneCode !== undefined && (error as { code?: unknown } | null)?.code === doneCode) return;
      tell?.(notSavedWords(what, error, key));
    },
    onSuccess: (data, variables, _context, mutation) => {
      if ((sent.get(mutation)?.by ?? person) !== person) return;
      const { success, undo } = mutation.meta ?? {};
      // Issue #812: an entry kept on the phone says so, never the words of one the server took.
      if (isKept(data)) {
        sayDone(keptWords(data.kept));
        return;
      }
      try {
        const message = typeof success === 'function' ? (success as (d: unknown, v: unknown) => string | null)(data, variables) : success;
        const back = undo ? (undo as (d: unknown, v: unknown) => (() => Promise<unknown>) | null)(data, variables) : null;
        if (message) sayDone(message, back ?? undefined);
      } catch {
        // The write worked; only its words could not be built, so nothing is said.
      }
    },
  });
  cache.subscribe((event) => {
    if (event.type === 'updated' && event.action.type === 'pending') {
      const { meta, state } = event.mutation;
      sent.set(event.mutation, { by: person, what: wordsOf(meta?.what, state.variables), key: wordsOf(meta?.key, state.variables), tell: failureTeller() });
    } else if (event.type === 'observerAdded') shownBy.set(event.mutation, (shownBy.get(event.mutation) ?? 0) + 1);
    else if (event.type === 'observerRemoved') shownBy.set(event.mutation, (shownBy.get(event.mutation) ?? 0) - 1);
  });
  return cache;
}

/** Where the toast goes: into an open modal dialog (else it sits under its backdrop), else the layout beside the side menu. */
function toastHome(): Element {
  try {
    const modal = document.querySelector('dialog:modal');
    if (modal) return modal;
  } catch {
    // A browser without :modal has no top layer to sit under.
  }
  return document.querySelector('.nav-layout') ?? document.body;
}

/**
 * The app's one toast for the writes that name their words in `meta.success` or call `sayDone`, and above the page the
 * writes that failed after their form left the screen: each stays until it is closed, whatever else is said meanwhile, the newest shown with how many more there are.
 */
export function DoneToast() {
  const client = useQueryClient();
  const { show, toast } = useToast();
  const failed = useSyncExternalStore(onLate, () => late);
  // One at a time, the newest first: several would cover the form on a phone with the keyboard open. Close shows the one before it.
  const newest = failed.at(-1);
  const shows = toast !== null || newest !== undefined;
  useEffect(() => {
    const hear = ({ message, undo, tone }: Done) => {
      let pressed = false;
      const run = () => {
        if (pressed || !undo) return;
        pressed = true;
        show(message, 'success', { label: 'Undo', run, busy: true });
        // Inside a promise, so an Undo that throws at once still ends on its error words, never stuck on Working.
        new Promise((resolve) => resolve(undo()))
          .then(
            () => show(`Undone: ${message}`, 'success'),
            () => show('Could not undo. Try again from the screen.', 'error'),
          )
          .finally(() => void client.invalidateQueries());
      };
      show(message, tone, undo ? { label: 'Undo', run } : undefined);
    };
    doneListeners.add(hear);
    return () => {
      doneListeners.delete(hear);
    };
  }, [show, client]);
  // The home is found again after every change to the page while the toast shows: a sheet that closes on save does so in the
  // same render that raises the toast, and would take the toast away with it (review of #685).
  const [home, setHome] = useState<Element>(() => toastHome());
  useEffect(() => {
    if (!shows) return;
    const look = () => setHome((was) => (toastHome() === was ? was : toastHome()));
    look();
    const watch = new MutationObserver(look);
    watch.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['open'] });
    return () => watch.disconnect();
  }, [shows]);
  if (!shows) return null;
  return createPortal(
    <>
      {toast}
      {newest && (
        <div className="toast-late">
          <Toast key={newest.id} message={newest.message} tone="error" more={failed.length > 1 ? `${failed.length - 1} more` : undefined} action={{ label: 'Close', run: () => setLate(late.filter((l) => l.id !== newest.id)) }} />
        </div>
      )}
    </>,
    home.isConnected ? home : toastHome(),
  );
}

/** What the toast says when an item goes on a form's lines (issue #498): the quantity it now has, or that one is still to type. */
export function addedMessage(name: string | undefined, qty?: string): string {
  const what = name || 'the item';
  return qty && qty.trim() !== '' ? `Added ${what}, now ${qty.trim()}` : `Added ${what}. Type how many.`;
}

/**
 * Every add on Buy stock, Move stock and Count stock says so, as the sale does (issue #498): the toast above, raised for a
 * pick from the search and for a scan alike, and the line added or topped up flashes once (`.line-added` of
 * app/ui/feedback.css, still under reduced motion). `flashOf(key)` is rendered inside the line's card; `n` changes on every
 * add, so a second scan of the same item flashes again, and the flash unmounts when it has run.
 */
export function useItemAdded(): {
  added: (key: string, name: string | undefined, qty?: string) => void;
  already: (message: string) => void;
  flashOf: (key: string) => ReactNode;
  /** The same toast, for anything else the screen says (ScreenToast). */
  show: ShowToast;
  toast: ReactNode;
} {
  const { show, toast } = useToast(2500);
  const [flash, setFlash] = useState<{ key: string; n: number } | null>(null);
  const added = useCallback(
    (key: string, name: string | undefined, qty?: string) => {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') navigator.vibrate(10);
      setFlash((f) => ({ key, n: (f?.n ?? 0) + 1 }));
      show(addedMessage(name, qty), 'success');
    },
    [show],
  );
  const already = useCallback((message: string) => show(message, 'info'), [show]);
  const flashOf = (key: string) => (flash?.key === key ? <span key={flash.n} className="line-added" aria-hidden="true" data-testid="line-added" onAnimationEnd={() => setFlash(null)} /> : null);
  return { added, already, flashOf, show, toast };
}
