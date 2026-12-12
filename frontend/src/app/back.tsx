import { useRouter, useRouterState } from '@tanstack/react-router';
import { useEffect, useId, useRef } from 'react';
import { icons } from '../components/icons';
import { useParentCrumb } from '../components/breadcrumbs';

// Back goes back one step at a time (issue #1075, ADR-159): the arrow at the top left of the staff header, the phone's own
// Back button and swipe-back all take the same one step, in the order the person opened screens and views. Every view a
// person can go back to is in the address (a drill-down level is the `drill` search parameter below, a record or a screen is
// its own path), so a reload lands on the same level and the arrow, the phone and the browser agree. With no earlier step in
// this session (a link opened fresh, the app just started) the arrow goes up instead: one drill-down level, then the
// screen's breadcrumb parent, and Home only when Home is the parent. An open sheet or dialog takes a history step of its own
// (useBackCloses), so Back closes it first and leaves the screen under it as it was.

/** The search parameter that holds a drill-down's open path (issue #1075): one entry per level, `[segment, label]`. */
export const DRILL_PARAM = 'drill';

/** Fired after the drill parameter changes in place, so every drill-down on the page reads the address again. */
export const DRILL_EVENT = 'bms:drill';

/** The All row's key inside the app (drill-ui.tsx ALL_KEY), and how it is written in the address. */
const ALL_IN_APP = '\u0000all';
const ALL_IN_URL = '*';

/** The open groups of a drill-down, a path from the root down: each key `${parent}/${level}:${key}`, in the order opened. */
export type DrillPath = ReadonlyMap<string, string>;

/** The path as the `drill` parameter's text; `[]` is the top, chosen by the person (a list that would otherwise open deep on
 * arrival, such as the cash book's newest-first start, stays at the top). Only the deepest path is written. */
export function drillToParam(open: DrillPath): string {
  const last = [...open.keys()].at(-1);
  if (last === undefined) return '[]';
  const parts = last.split('/').slice(1);
  return JSON.stringify(parts.map((part, i) => {
    const key = `/${parts.slice(0, i + 1).join('/')}`;
    return [part.endsWith(`:${ALL_IN_APP}`) ? `${part.slice(0, -ALL_IN_APP.length)}${ALL_IN_URL}` : part, open.get(key) ?? ''];
  }));
}

/** The path a `drill` parameter names; anything malformed (a cut or hand typed link) is the top, never thrown. */
export function drillFromParam(text: string | null | undefined): Map<string, string> {
  const open = new Map<string, string>();
  if (!text) return open;
  try {
    const once: unknown = JSON.parse(text);
    // The router writes a string that is itself JSON in quotes; either way round is the same path.
    const parsed: unknown = typeof once === 'string' ? JSON.parse(once) : once;
    if (!Array.isArray(parsed)) return open;
    let key = '';
    for (const entry of parsed) {
      if (!Array.isArray(entry) || typeof entry[0] !== 'string' || typeof entry[1] !== 'string' || !/^[^/:]+:[^/]+$/.test(entry[0])) return new Map();
      const part = entry[0].endsWith(`:${ALL_IN_URL}`) ? `${entry[0].slice(0, -ALL_IN_URL.length)}${ALL_IN_APP}` : entry[0];
      key = `${key}/${part}`;
      open.set(key, entry[1]);
    }
    return open;
  } catch {
    return new Map();
  }
}

/** True when the address names a drill-down place at all, the top (`[]`) included: only an address without one is a first
 * arrival that a remembered place or a list's own start may open deep. */
export const hasDrillParam = (): boolean => typeof window !== 'undefined' && new URLSearchParams(window.location.search).has(DRILL_PARAM);

/** The drill-down path in the address right now. */
export const currentDrill = (): Map<string, string> =>
  drillFromParam(typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get(DRILL_PARAM));

const randomKey = () => Math.random().toString(36).slice(2, 10);

/**
 * Writes a drill-down path into the address: `push` adds one history step (a level opened, a crumb tapped), otherwise the
 * current step is replaced. The router's own index travels with the step (`__TSR_index`), so it still knows how far back
 * this session goes; the router hears the change through its own patched history and draws the same screen again.
 */
export function writeDrill(open: DrillPath, push: boolean): void {
  const url = new URL(window.location.href);
  url.searchParams.set(DRILL_PARAM, drillToParam(open));
  const href = `${url.pathname}${url.search}${url.hash}`;
  const state = (window.history.state ?? {}) as Record<string, unknown>;
  // A level opened while an overlay's own step is current (a tour card left open) takes that step's place, and the overlay
  // closes (useBackCloses hears DRILL_EVENT), so no step that goes nowhere is left under the levels.
  if (push && typeof state.overlay === 'number' && state.overlay > 0) {
    const key = randomKey();
    window.history.replaceState({ key, __TSR_key: key, __TSR_index: state.__TSR_index }, '', href);
  } else if (push) {
    const key = randomKey();
    const index = typeof state.__TSR_index === 'number' ? state.__TSR_index + 1 : 1;
    window.history.pushState({ key, __TSR_key: key, __TSR_index: index }, '', href);
  } else {
    window.history.replaceState(state, '', href);
  }
  window.dispatchEvent(new Event(DRILL_EVENT));
}

/** True when this session has a step of the app's own to go back to (the router numbers its steps from 0 on a fresh open). */
export function hasEarlierStep(): boolean {
  const index = (window.history.state as { __TSR_index?: unknown } | null)?.__TSR_index;
  return typeof index === 'number' && index > 0;
}

/**
 * One step back: the previous step of this session when there is one; otherwise one drill-down level up in place; otherwise
 * `toParent` (the screen's breadcrumb parent). The header arrow and a drill-down's own Back both come here, so they agree.
 */
export function stepBack(toParent?: () => void): void {
  if (hasEarlierStep()) {
    window.history.back();
    return;
  }
  const open = currentDrill();
  if (open.size > 0) {
    const keys = [...open.keys()];
    open.delete(keys[keys.length - 1] ?? '');
    writeDrill(open, false);
    return;
  }
  toParent?.();
}

/** `history.back()` calls of our own whose popstate has not arrived yet, so a real Back press is never confused with them.
 * One count for every overlay (a sheet, the item picker's full height screen): one closing itself just before another opens
 * must not have its late popstate close the new one. The listener below is registered first, so it runs before any overlay's. */
let ownBacks = 0;
let ownBack = false;
let ownBacksExpire: ReturnType<typeof setTimeout> | undefined;
if (typeof window !== 'undefined') {
  window.addEventListener('popstate', () => {
    ownBack = ownBacks > 0;
    if (ownBack) ownBacks--;
  });
}


/**
 * Takes an overlay's own history step off again, counted so its popstate is not read as the person's Back. Decided a moment
 * later, once the router has written any step the same press asked for (a sheet's button or a menu link that opens another
 * screen): only while the overlay's own step is still the current one, so a navigation is never undone by it.
 */
export function takeOwnStepOff(stillOurs: () => boolean): void {
  window.setTimeout(() => {
    if (!stillOurs()) return;
    ownBacks++;
    // A step that never reports (the browser dropped it) must not make the next real Back look like ours.
    clearTimeout(ownBacksExpire);
    ownBacksExpire = setTimeout(() => { ownBacks = 0; }, 250);
    window.history.back();
  }, 0);
}

/** How many overlays the history step now current holds open (0 on a screen's own step). */
const overlayDepth = (): number => {
  const depth = (window.history.state as { overlay?: unknown } | null)?.overlay;
  return typeof depth === 'number' ? depth : 0;
};

/**
 * Pushes an overlay's own history step, one deeper than the step it opens over, tagged with `tag` (the router's index and key
 * are kept, so it reads as the same place). Returns the overlay's depth: a Back that lands below it closes it, so one Back
 * closes only the overlay on top when two are stacked (a picker over a sheet), never both (review of b292d9a).
 */
export function pushOverlayStep(tag: Record<string, unknown>): number {
  const depth = overlayDepth() + 1;
  window.history.pushState({ ...((window.history.state ?? {}) as Record<string, unknown>), ...tag, overlay: depth }, '');
  return depth;
}

/** True when the popstate being handled took the history below an overlay at `depth`, and it was the person's Back. */
export const backClosesAt = (depth: number): boolean => !ownBack && overlayDepth() < depth;

/**
 * A sheet, dialog or drawer that is open takes one history step of its own (issue #1075): the phone's Back, swipe-back and the
 * header arrow close it first, and the screen under it stays where it was. Closed any other way (its close button, Escape, a
 * choice), the step is taken off again so the history never holds a step that goes nowhere.
 */
export function useBackCloses(open: boolean, onClose: () => void): void {
  const id = useId();
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return;
    const depth = pushOverlayStep({ backCloses: id });
    const onPop = () => {
      if (backClosesAt(depth)) close.current();
    };
    // A drill-down step that took this overlay's place (writeDrill) closes it too.
    const onDrill = () => {
      if (overlayDepth() < depth) close.current();
    };
    window.addEventListener('popstate', onPop);
    window.addEventListener(DRILL_EVENT, onDrill);
    return () => {
      window.removeEventListener('popstate', onPop);
      window.removeEventListener(DRILL_EVENT, onDrill);
      takeOwnStepOff(() => (window.history.state as { backCloses?: string } | null)?.backCloses === id);
    };
  }, [open, id]);
}

/** Home, where there is no arrow: the person's own layout's Home (ADR-132), `/staff` in the office layout and `/staff/retail`
 * in the phone layout. The other layout's home is an ordinary screen with an arrow. Staff screens only: the member portal and
 * the platform console have no arrow (ADR-159). */
export const isHome = (pathname: string, home: string): boolean => (pathname.replace(/\/+$/, '') || '/') === home;

/**
 * The back arrow at the top left of the staff header (issue #1075): a 48px target, the arrow icon with "Back" for a screen
 * reader, on every screen but Home. No new colour: the header's own ghost button. `home` is the person's layout's Home, also
 * where the arrow goes when a screen has no breadcrumb parent.
 */
export function BackArrow({ home }: { home: string }) {
  const router = useRouter();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const parent = useParentCrumb();
  if (isHome(pathname, home)) return null;
  const toParent = () => {
    if (parent?.onSelect) parent.onSelect();
    else void router.navigate({ to: (parent?.to ?? home) as never, replace: true });
  };
  return (
    <button type="button" className="btn-ghost btn-sm back-arrow" data-testid="back-arrow" onClick={() => stepBack(toParent)}>
      <span className="back-arrow-icon" aria-hidden="true">{icons.back}</span>
      <span className="visually-hidden">Back</span>
    </button>
  );
}
