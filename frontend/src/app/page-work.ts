import type { MutationCache } from '@tanstack/react-query';
import { formOf, onUnsavedWorkChange, setInHand, workOf } from './unsaved-work';

// Work on the page that no form told about (issue #1519, ADR-088 decision 7). Most money forms register what they hold
// (unsaved-work.ts), but many smaller ones keep it in memory only, and one that is new may forget to. So the page itself remembers
// what the person typed, chose or attached, and until it is saved or left the app never loads again by itself: it only shows its
// notice, and Update now stays the person's own choice.
//
// Counted: words, numbers and files, wherever they are given; a choice, a date or a tick only for a form, in it or in a sheet opened
// from it. Never: a search, and the filters, days and grouping of a list or report, which only change what is shown.
// Left: the moment the address changes, or the field is gone from the page. Saved: a save that went through takes away what is empty
// again, as a form is after it, so a half filled form beside it keeps its hold; and a registered form that has nothing unsaved any
// more lets go of its own fields, and of nobody else's (issue #1651). Each field holds the page for itself, so the page is free only
// when the last one is let go.

const edited = new Set<Element>();
/** What was last pressed on the page itself, so a sheet's choices are known to be for the form it was opened from. */
let pressed: Element | null = null;
/** The form last sent, or whose button was last pressed, on the page or in a sheet: the one a save that goes through was sent from. */
let sentFrom: Element | null = null;
/** The field in the person's hand, and the one let go in that same moment: the browser may still send a last event for it. */
let hand: Element | null = null;
let letGo: Element | null = null;

/** Only while the event runs: what a form changes later, by an answer of the server, belongs to no field. */
function take(el: Element | null): void {
  if (hand !== el) letGo = null;
  hand = el;
  setInHand(el);
  if (el) setTimeout(drop);
}
function drop(): void {
  hand = letGo = null;
  setInHand(null);
}

function forget(): void {
  edited.clear();
  pressed = sentFrom = null;
  drop();
}

const SEARCH = '[type="search"], [role="searchbox"], [role="combobox"]';
/** The parts of a page, or a sheet, that change only what is shown: a new one belongs here, or carries role="search". */
export const FILTERS = '[role="search"], .lh-sheet, .lh-chip-row, .rt-filters, .rt-groupby, .rh-days, .iv-filters, .ll-filters';
const CHOICE = '[role="option"], [role="radio"], [role="checkbox"], [role="switch"], [aria-pressed]';
const PICKED = 'select, input:is([type="checkbox"], [type="radio"], [type="date"], [type="time"], [type="month"], [type="week"], [type="datetime-local"])';
const DIALOG = '[role="dialog"], [role="alertdialog"], dialog';

const view = (el: Element): boolean => el.matches(SEARCH) || el.closest(FILTERS) !== null;

/** What a choice changes: itself in a form, or the button of the form that opened its sheet. Null when it is only another view. */
function chosenFor(el: Element): Element | null {
  if (el.closest('form')) return el;
  return el.closest(DIALOG) && pressed?.closest('form') && !view(pressed) ? pressed : null;
}

function empty(el: Element): boolean {
  if (el instanceof HTMLInputElement) return el.type === 'checkbox' || el.type === 'radio' ? !el.checked : el.value === '';
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return el.value === '';
  if (el.matches(CHOICE)) return !['aria-checked', 'aria-pressed', 'aria-selected'].some((a) => el.getAttribute(a) === 'true');
  // The button of a sheet says nothing of what was chosen in it: a save answers for it.
  return el.matches('button') || (el.textContent ?? '').trim() === '';
}

/** Something typed, chosen or attached on this page is neither saved nor left. */
export function pageHasWork(): boolean {
  for (const el of edited) if (!el.isConnected) edited.delete(el);
  return edited.size > 0;
}

/** The form each save was sent from, noted as it is sent: before its answer the person may press something else (issue #1675). */
const sentBy = new WeakMap<object, Element | null>();

/** A save is on its way. Told again for the same save, it keeps the form it was sent from. */
export function pageSending(save: object): void {
  if (!sentBy.has(save)) sentBy.set(save, sentFrom);
}

/** A save of the person's went through. One sent from a form says nothing of the fields of another form, also when it is gone by now. */
export function pageSaved(save?: object): void {
  const from = save && sentBy.has(save) ? sentBy.get(save) : sentFrom;
  for (const el of edited) {
    const form = formOf(el);
    if (!el.isConnected || (empty(el) && !(from && form && form !== from))) edited.delete(el);
  }
}

/** Hears of every save of the app, as it is sent and as it goes through; returns the end of it. */
export function followSaves(saves: MutationCache): () => void {
  return saves.subscribe((event) => {
    if (event.type !== 'updated') return;
    if (event.action.type === 'pending') pageSending(event.mutation);
    if (event.action.type === 'success') pageSaved(event.mutation);
  });
}

interface History {
  location: { pathname: string };
  subscribe: (listener: () => void) => () => void;
}

/** Ends the hold the moment another address opens, so coming back to the same page later starts with none; returns the end of it. */
export function followPages(history: History): () => void {
  let page = history.location.pathname;
  return history.subscribe(() => {
    if (history.location.pathname === page) return;
    page = history.location.pathname;
    forget();
  });
}

/** Starts to watch the page; returns the end of it. */
export function watchPageWork(): () => void {
  const typed = (event: Event) => {
    const el = event.target;
    if (!(el instanceof Element) || view(el)) return;
    const held = el.matches(PICKED) ? chosenFor(el) : el;
    take(held);
    if (held && held !== letGo) edited.add(held);
  };
  const chosen = (event: Event) => {
    if (!(event.target instanceof Element)) return;
    const el = event.target.closest(CHOICE);
    const held = el && !view(el) ? chosenFor(el) : null;
    // A tick is counted by the change that follows its click, but the form hears of it with the click.
    take(held ?? (event.target.matches(PICKED) && !view(event.target) ? chosenFor(event.target) : null));
    if (held) edited.add(held);
    if (!event.target.closest(DIALOG)) pressed = event.target;
    const button = event.target.closest('button, input[type="submit"]');
    if (button) sentFrom = formOf(button);
  };
  // Enter in a field sends a form with no button pressed, also a form with no submit button. A search only changes the view.
  const sent = (event: Event) => {
    if (event.target instanceof Element && !view(event.target)) sentFrom = formOf(event.target);
  };
  const stop = onUnsavedWorkChange((ended) => {
    if (ended === null) return;
    for (const el of edited) if (workOf(el) === ended) edited.delete(el);
    if (hand && workOf(hand) === ended) letGo = hand;
  });
  document.addEventListener('input', typed, true);
  document.addEventListener('change', typed, true);
  document.addEventListener('click', chosen, true);
  document.addEventListener('submit', sent, true);
  return () => {
    stop();
    forget();
    document.removeEventListener('input', typed, true);
    document.removeEventListener('change', typed, true);
    document.removeEventListener('click', chosen, true);
    document.removeEventListener('submit', sent, true);
  };
}
