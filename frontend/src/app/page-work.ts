import { hasUnsavedWork, onUnsavedWorkChange } from './unsaved-work';

// Work on the page that no form told about (issue #1519, ADR-088 decision 7). Most money forms register what they hold
// (unsaved-work.ts), but many smaller ones keep it in memory only, and one that is new may forget to. So the page itself remembers
// what the person typed, chose or attached, and until it is saved or the page is left the app never loads again by itself: it only
// shows its notice, and Update now stays the person's own choice. Searching is no work.
//
// Left: another address. Saved: a save that went through takes away what is gone from the page or empty again, as a form is after it,
// so a half filled form beside it keeps its hold; and a registered form that has nothing unsaved any more answers for its page.

const edited = new Set<Element>();
let page = '';

const here = () => location.pathname;
const SEARCH = '[type="search"], [role="searchbox"], [role="combobox"], [role="search"] *';
const CHOICE = '[role="option"], [role="radio"], [role="checkbox"], [role="switch"], [aria-pressed]';

function note(el: Element): void {
  if (page !== here()) edited.clear();
  page = here();
  edited.add(el);
}

/** A choice made with a button is work only where there is a form: a tab or the days of a report is only another view. */
const inForm = (el: Element): boolean => el.closest('form') !== null || document.querySelector('main form, [role="dialog"] form') !== null;

function empty(el: Element): boolean {
  if (el instanceof HTMLInputElement) return el.type === 'checkbox' || el.type === 'radio' ? !el.checked : el.value === '';
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return el.value === '';
  if (el.matches(CHOICE)) return !['aria-checked', 'aria-pressed', 'aria-selected'].some((a) => el.getAttribute(a) === 'true');
  return (el.textContent ?? '').trim() === '';
}

/** Something typed, chosen or attached on this page is neither saved nor left. */
export function pageHasWork(): boolean {
  if (page !== here()) edited.clear();
  return edited.size > 0;
}

/** A save of the person's went through. */
export function pageSaved(): void {
  for (const el of edited) if (!el.isConnected || empty(el)) edited.delete(el);
}

/** Starts to watch the page; returns the end of it. */
export function watchPageWork(): () => void {
  const typed = (event: Event) => {
    const el = event.target;
    if (el instanceof Element && !el.matches(SEARCH)) note(el);
  };
  const chosen = (event: Event) => {
    const el = event.target instanceof Element ? event.target.closest(CHOICE) : null;
    if (el && inForm(el)) note(el);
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
    document.removeEventListener('input', typed, true);
    document.removeEventListener('change', typed, true);
    document.removeEventListener('click', chosen, true);
  };
}
