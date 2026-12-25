import { BAR_WAIT } from './bar-wait';

// Two quick taps on the bar must never do two things (issue #1506, ADR-229 point 8). Every main button stands in one place, so the
// button of the next step (Disburse, Confirm deposit, Save the count) comes up right under the finger that opened it. A main button
// that has just taken the place of another therefore takes no press for BAR_WAIT, however it is pressed. A press counts from when it
// began, so an Enter key held down, or a finger that came down too early, does nothing either.
//
// What starts the wait: another button, other words, another address or type behind it, or the bar's `step`. What never does: the
// amount or a count on the button, busy, and not ready. A page opened from somewhere else than the bar has nothing to wait for. The
// button looks and reads the same through the wait: nothing flickers and a screen reader hears nothing.

interface Seen { key: string; path: string; freeAt: number }

const seen = new Map<HTMLElement, Seen>();
/** When and where the last bar went. */
let gone = { at: -Infinity, path: '' };
/** The last press on the page: in a bar, and where on the screen, when it was a finger or a mouse. */
let last: { inBar: boolean; x?: number; y?: number } = { inBar: false };
/** When the press that is on now began. */
let began: number | null = null;
let ending: ReturnType<typeof setTimeout> | undefined;

const ids = new WeakMap<Element, number>();
let nextId = 0;
function idOf(el: Element): number {
  const id = ids.get(el) ?? ++nextId;
  ids.set(el, id);
  return id;
}

const mainOf = (bar: HTMLElement): HTMLElement | null =>
  bar.querySelector<HTMLElement>('.rt-primary, .btn-primary, .btn-danger') ?? [...bar.querySelectorAll<HTMLElement>('button, a')].at(-1) ?? null;

/** What the main button is and does, without its amount and its counts ("Update 1 price", "Update 2 prices"). */
function keyOf(bar: HTMLElement): string {
  const main = mainOf(bar);
  if (!main) return '';
  let words = main.textContent ?? '';
  main.querySelectorAll('.action-amount').forEach((a) => { words = words.replace(a.textContent ?? '', ''); });
  words = words.replace(/\d[\d,.]*/g, '').replace(/s\b/g, '').replace(/[()\s]+/g, ' ').trim();
  return [idOf(main), words, main.getAttribute('type'), main.getAttribute('href'), bar.dataset.step].join('|');
}

/** The last press lies where the bar is now, so a second one would land on it. */
function under(bar: HTMLElement): boolean {
  const { x, y } = last;
  if (x === undefined || y === undefined) return false;
  const r = bar.getBoundingClientRect();
  return x >= r.left && x < r.right && y >= r.top && y < r.bottom;
}

function look(bar: HTMLElement, asks = false): Seen {
  const key = keyOf(bar);
  const path = window.location.pathname;
  const was = seen.get(bar);
  if (was?.key === key && was.path === path) return was;
  const now = performance.now();
  const samePage = was ? was.path === path : gone.path === path && now - gone.at < 100;
  const next = { key, path, freeAt: asks || samePage || last.inBar || under(bar) ? now + BAR_WAIT : was?.freeAt ?? -Infinity };
  seen.set(bar, next);
  return next;
}

/** Watches one bar from when it stands on the page; returns the end of it. `asks`: it answers a question, so it always starts with the wait. */
export function guardBar(bar: HTMLElement, asks = false): () => void {
  if (BAR_WAIT === 0) return () => undefined;
  look(bar, asks);
  const observer = new MutationObserver(() => look(bar));
  observer.observe(bar, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['href', 'type', 'class', 'data-step'] });
  return () => {
    observer.disconnect();
    gone = { at: performance.now(), path: seen.get(bar)?.path ?? '' };
    seen.delete(bar);
  };
}

/** A trusted event says when the finger moved, also when the page was too busy to hear of it at once. */
const timeOf = (e: Event) => (e.isTrusted ? e.timeStamp : performance.now());

function start(e: Event) {
  clearTimeout(ending);
  began = timeOf(e);
}
/** The click comes after the finger or the key is up. */
function end(ms: number) {
  clearTimeout(ending);
  ending = setTimeout(() => { began = null; }, ms);
}
const presses = (e: KeyboardEvent) => e.key === 'Enter' || e.key === ' ';

function click(e: MouseEvent) {
  const bar = e.target instanceof Element ? e.target.closest<HTMLElement>('.action-bar, [data-answers]') : null;
  const guarded = bar && seen.has(bar) ? look(bar) : null;
  if (guarded && (began ?? timeOf(e)) < guarded.freeAt) {
    e.preventDefault();
    e.stopPropagation();
    return;
  }
  // A key, a screen reader and Enter in a field press with no point on the screen.
  last = e.detail > 0 ? { inBar: bar !== null, x: e.clientX, y: e.clientY } : { inBar: bar !== null };
}

if (typeof document !== 'undefined' && BAR_WAIT > 0) {
  document.addEventListener('pointerdown', start, true);
  document.addEventListener('pointerup', () => end(500), true);
  document.addEventListener('pointercancel', () => end(0), true);
  document.addEventListener('keydown', (e) => { if (presses(e) && !e.repeat) start(e); }, true);
  document.addEventListener('keyup', (e) => { if (presses(e)) end(0); }, true);
  window.addEventListener('blur', () => end(0));
  document.addEventListener('click', click, true);
}
