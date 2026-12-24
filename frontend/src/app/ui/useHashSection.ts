import { useEffect, useRef } from 'react';

// A link to one section of a page that loads its content first (Set-up's #reports from the Reports page, issue #783; one
// approval rule, #575): the section exists only once the page has loaded, so the browser's own jump to the hash finds
// nothing on arrival. Once loaded, the page scrolls to the section and puts the cursor on it, so a keyboard or screen
// reader user lands where the link pointed too.

const CONTROL = 'input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), a[href]';

/** The id the address's hash names; a malformed escape (a cut or hand typed link) is taken as typed, never thrown. */
export function hashId(hash: string): string {
  const raw = hash.replace(/^#/, '');
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** How long a card above that loads by itself may still move the section, and what the person does that ends it at once. */
const HOLD_MS = 10_000;
const MOVES = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;

/**
 * Keeps the section where the page landed on it while the cards above it load and grow (issue #1412): not every browser does this
 * by itself (Safari has no scroll anchoring). It lets go as soon as the person touches, scrolls or types. A screen reader's
 * gesture or a tap on the phone's status bar may send none of those events, so it also lets go when the focus goes outside the
 * section and on any scroll that is not its own.
 */
export function holdPlace(section: HTMLElement): () => void {
  if (typeof ResizeObserver === 'undefined') return () => undefined;
  const top = () => section.getBoundingClientRect().top;
  let scrolled = window.scrollY;
  let place = top();
  const observer = new ResizeObserver(() => {
    section.scrollIntoView({ block: 'start' });
    scrolled = window.scrollY;
    place = top();
  });
  const onFocus = (e: FocusEvent) => {
    if (e.target instanceof Node && !section.contains(e.target)) stop();
  };
  const onScroll = () => {
    const y = window.scrollY;
    // Its own scroll, whose event comes a frame later; or a box inside the page that scrolled.
    if (Math.abs(y - scrolled) <= 1) return;
    // The browser's own doing: it kept the section in place (scroll anchoring), or the page got shorter than where it stood.
    const kept = Math.abs(top() - place) <= 1;
    const shortened = y < scrolled && y + window.innerHeight >= document.documentElement.scrollHeight - 1;
    if (kept || shortened) scrolled = y;
    else stop();
  };
  const stop = () => {
    clearTimeout(timer);
    observer.disconnect();
    for (const move of MOVES) window.removeEventListener(move, stop, true);
    window.removeEventListener('focusin', onFocus);
    window.removeEventListener('scroll', onScroll);
  };
  const timer = setTimeout(stop, HOLD_MS);
  observer.observe(document.body);
  for (const move of MOVES) window.addEventListener(move, stop, { capture: true, passive: true });
  window.addEventListener('focusin', onFocus);
  window.addEventListener('scroll', onScroll, { passive: true });
  return stop;
}

/**
 * Scrolls to the element named by the address's hash once `loaded` is true, and focuses it: its first control (`control`,
 * Set-up's switch) or the section itself (`section`, for a page where a field in focus would open a phone's keyboard over
 * the row). Once per hash; a section that renders later is found on a later render, and a new hash is followed.
 */
export function useHashSection(loaded: boolean, focus: 'control' | 'section' = 'control'): void {
  const done = useRef<string | null>(null);
  const release = useRef<() => void>(() => undefined);
  useEffect(() => () => release.current(), []);
  const land = () => {
    const id = hashId(window.location.hash);
    if (!loaded || !id || done.current === id) return;
    const section = document.getElementById(id);
    if (!section) return;
    done.current = id;
    section.scrollIntoView?.({ block: 'start' });
    release.current();
    release.current = holdPlace(section);
    const control = focus === 'section' ? null : section.matches(CONTROL) ? section : section.querySelector<HTMLElement>(CONTROL);
    if (control) control.focus({ preventScroll: true });
    else {
      // A section with no control of its own (a heading, a row) takes the focus itself.
      if (!section.hasAttribute('tabindex')) section.setAttribute('tabindex', '-1');
      section.focus({ preventScroll: true });
    }
  };
  // Each render: the section may render after `loaded`, behind a second read.
  useEffect(land);
  useEffect(() => {
    window.addEventListener('hashchange', land);
    window.addEventListener('popstate', land);
    return () => {
      window.removeEventListener('hashchange', land);
      window.removeEventListener('popstate', land);
    };
  });
}
