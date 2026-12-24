import { hasUnsavedWork, onUnsavedWorkChange } from './unsaved-work';

// Work on the page that no form told about (issue #1519, ADR-088 decision 7). Most money forms register what they hold
// (unsaved-work.ts), but many smaller ones keep it in memory only, and one that is new may forget to. So the page itself remembers
// what the person typed, chose or attached, and until it is saved or left the app never loads again by itself: it only shows its
// notice, and Update now stays the person's own choice.
//
// Counted: words, numbers and files, wherever they are given; a choice, a date or a tick only for a form, in it or in a sheet opened
// from it. Never: a search, and the filters, days and grouping of a list or report, which only change what is shown.
// Left: the moment the address changes, or the field is gone from the page. Saved: a save that went through takes away what is empty
// again, as a form is after it, so a half filled form beside it keeps its hold; and a registered form that has nothing unsaved any
// more answers for its page.

const edited = new Set<Element>();
/** What was last pressed on the page itself, so a sheet's choices are known to be for the form it was opened from. */
let pressed: Element | null = null;

const SEARCH = '[type="search"], [role="searchbox"], [role="combobox"]';
/** The parts of a page, or a sheet, that change only what is shown: a new one belongs here, or carries role="search". */
export const FILTERS = '[role="search"], .lh-sheet, .lh-chip-row, .rt-filters, .rt-groupby, .period-picker, .iv-filters, .ll-filters';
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

/** A save of the person's went through. */
export function pageSaved(): void {
  for (const el of edited) if (!el.isConnected || empty(el)) edited.delete(el);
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
    edited.clear();
    pressed = null;
  });
}

/** Starts to watch the page; returns the end of it. */
export function watchPageWork(): () => void {
  const typed = (event: Event) => {
    const el = event.target;
    if (!(el instanceof Element) || view(el)) return;
    const held = el.matches(PICKED) ? chosenFor(el) : el;
    if (held) edited.add(held);
  };
  const chosen = (event: Event) => {
    if (!(event.target instanceof Element)) return;
    const el = event.target.closest(CHOICE);
    const held = el && !view(el) ? chosenFor(el) : null;
    if (held) edited.add(held);
    if (!event.target.closest(DIALOG)) pressed = event.target;
  };
  let held = hasUnsavedWork();
  const stop = onUnsavedWorkChange(() => {
    const now = hasUnsavedWork();
    if (held && !now) edited.clear();
    held = now;
  });
  document.addEventListener('input', typed, true);
  document.addEventListener('change', typed, true);
  document.addEventListener('click', chosen, true);
  return () => {
    stop();
    edited.clear();
    pressed = null;
    document.removeEventListener('input', typed, true);
    document.removeEventListener('change', typed, true);
    document.removeEventListener('click', chosen, true);
  };
}
