import { useRouter, useRouterState } from '@tanstack/react-router';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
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

/** The search parameters that hold a view on a screen that is open now (useAddressValue, useLiveSearch's `urlParam`), each
 * counted by the screens holding it: a write to the same screen's address through the router keeps them (screen-link.tsx
 * useAddress), so a filter or an opened sale never drops them. A parameter is held only while a screen that reads it is
 * mounted, so one registered by a screen visited earlier (`item` on All sales, `sale` on Controls) is not kept on another
 * screen and `go(path, {})` clears it (review of 3b52dde). The drill-down level is always kept. */
const viewHolders = new Map<string, number>();
export const viewParams = (): ReadonlySet<string> => new Set([DRILL_PARAM, ...viewHolders.keys()]);
const hold = (name: string) => viewHolders.set(name, (viewHolders.get(name) ?? 0) + 1);
const release = (name: string) => {
  const left = (viewHolders.get(name) ?? 0) - 1;
  if (left > 0) viewHolders.set(name, left);
  else viewHolders.delete(name);
};
/** Holds the search parameter `name` (none when undefined) as a view of the screen while the calling component is mounted.
 * A layout effect, so it is held before any effect of the same screen writes its address. */
export function useViewParam(name: string | undefined): void {
  useLayoutEffect(() => {
    if (name === undefined) return;
    hold(name);
    return () => release(name);
  }, [name]);
}

/** A search parameter's text; one the router wrote as a quoted JSON string ("10") reads as the string itself. */
export function readParam(name: string): string | null {
  if (typeof window === 'undefined') return null;
  const raw = new URLSearchParams(window.location.search).get(name);
  if (raw !== null && raw.length > 1 && raw.startsWith('"') && raw.endsWith('"')) {
    try {
      const value: unknown = JSON.parse(raw);
      if (typeof value === 'string') return value;
    } catch {
      // Not JSON: the text as it is.
    }
  }
  return raw;
}

/**
 * Writes view parameters into the address (null removes one): `push` adds one history step, otherwise the current step is
 * replaced. The router's own index travels with the step (`__TSR_index`), so it still knows how far back this session goes;
 * the router hears the change through its own patched history. `tag` marks the pushed step (a record opened here).
 */
export function writeParams(changes: Record<string, string | null>, push: boolean, tag: Record<string, unknown> = {}): void {
  const params = new URLSearchParams(window.location.search);
  for (const [name, value] of Object.entries(changes)) {
    if (value === null) params.delete(name);
    else params.set(name, value);
  }
  const search = params.toString();
  const href = `${window.location.pathname}${search ? `?${search}` : ''}${window.location.hash}`;
  const state = (window.history.state ?? {}) as Record<string, unknown>;
  // A view opened while an overlay's own step is current (a tour card left open) takes that step's place, and the overlay
  // closes (useBackCloses hears DRILL_EVENT), so no step that goes nowhere is left under it.
  if (push && typeof state.overlay === 'number' && state.overlay > 0) {
    // The overlay's step kept the index of the step under it, but sits one place further on, so the view that takes its place
    // is one on from that index (review of 3b52dde).
    const key = randomKey();
    const index = typeof state.__TSR_index === 'number' ? state.__TSR_index + 1 : 1;
    window.history.replaceState({ key, __TSR_key: key, __TSR_index: index, ...tag }, '', href);
    // What was written under the overlay is still owed to the step under it, however many Backs away it is now.
    if (underOverlay?.step !== undefined && underOverlay.step === stepKey(state)) owed.set(underOverlay.step, { path: underOverlay.path, changes: underOverlay.changes });
    underOverlay = null;
  } else if (push) {
    const key = randomKey();
    const index = typeof state.__TSR_index === 'number' ? state.__TSR_index + 1 : 1;
    window.history.pushState({ key, __TSR_key: key, __TSR_index: index, ...tag }, '', href);
    // A new step of its own: the step under an overlay is no longer where Back lands next (review of #1162).
    underOverlay = null;
  } else {
    window.history.replaceState(state, '', href);
    const depth = typeof state.overlay === 'number' ? state.overlay : 0;
    if (depth > 0) {
      const step = stepKey(state);
      const same = underOverlay?.depth === depth && underOverlay.path === window.location.pathname && underOverlay.step === step;
      underOverlay = { depth, path: window.location.pathname, step, changes: { ...(same ? underOverlay?.changes : {}), ...changes } };
    }
  }
  window.dispatchEvent(new Event(DRILL_EVENT));
}

/**
 * A step replaced while an overlay's own step was current (review of #1162: a new Group by order chosen in its sheet resets
 * the drill-down in place): only the overlay's step took the change, so the screen's step under it still names the old path,
 * and Done or Back, which take the overlay's step off, would open that old path again. The change is kept here and written
 * into the step under the overlay as soon as the history lands there (the popstate listener below). `step` is that step's own
 * key, which the overlay's step copies (pushOverlayStep): the change is written only into that very step, never into another
 * step of the same screen that Back reaches later (a sheet closed by a navigation, with no popstate of its own).
 */
let underOverlay: { depth: number; path: string; step: string | undefined; changes: Record<string, string | null> } | null = null;

/**
 * The changes owed to a step whose overlay's place a view took (issue #1507): All sales wrote its levels while the tour's card was
 * open, a shop was tapped there, and the Back to that step found the address without them and showed the days instead. By the key
 * of the step, so each is written into that very step when the history lands on it, once.
 */
const owed = new Map<string, { path: string; changes: Record<string, string | null> }>();

/** The router's key of a history step: an overlay's step carries the key of the step it opened over. */
export const stepKey = (state: unknown): string | undefined => {
  const s = state as { __TSR_key?: unknown; key?: unknown } | null;
  const key = s?.__TSR_key ?? s?.key;
  return typeof key === 'string' ? key : undefined;
};

/** Writes a drill-down path into the address: `push` adds one history step (a level opened, a crumb tapped), marked with the path it was opened from. */
export function writeDrill(open: DrillPath, push: boolean): void {
  writeParams({ [DRILL_PARAM]: drillToParam(open) }, push, { drillUnder: drillToParam(currentDrill()) });
}

/** The path the current step's level was opened from, when that is a level above it (issue #1814). */
export function drillUnder(): Map<string, string> | undefined {
  const text = (window.history.state as { drillUnder?: unknown } | null)?.drillUnder;
  if (typeof text !== 'string' || !hasEarlierStep()) return undefined;
  const [under, now] = [drillFromParam(text), currentDrill()];
  return under.size < now.size && [...under.keys()].every((k) => now.has(k)) ? under : undefined;
}

/**
 * A view kept in the address instead of in the screen (issue #1075 review): a tab, a filter that changes what a list shows or
 * the Cash and Profit switch. `push` (the default) makes each change a history step, so Back undoes it and a reload keeps it;
 * typed text passes `push: false`, so Back never undoes letters one by one. `fallback` is the value on arrival with no
 * parameter (what the sale page kept, say); `empty` (by default the same) is what a missing or cleared parameter means after
 * that, so a filter set back to nothing stays nothing and never jumps back to what was kept (review of 01ace95).
 */
export function useAddressValue<T>(name: string, fallback: T, encode: (value: T) => string | null, decode: (raw: string) => T | undefined, push = true, fresh = false, empty: T = fallback) {
  useViewParam(name);
  const emptyNow = useRef(empty);
  emptyNow.current = empty;
  const codec = useRef({ encode, decode });
  codec.current = { encode, decode };
  // Whether this view has been in the address on this mount (read from it, or written to it): only then does a missing
  // parameter mean `empty`. Before that it means the arrival's own value still stands, so another view's write (the
  // drill-down seeding its levels) never wipes a filter the sale page kept (review of 01ace95).
  const seen = useRef(false);
  const read = (): T | undefined => {
    const raw = readParam(name);
    const value = raw === null ? undefined : codec.current.decode(raw);
    if (raw !== null) seen.current = true;
    return value;
  };
  // `fresh`: this mount starts from `fallback` whatever the address still says (the sale page's stale handback, issue #933).
  const [value, setValue] = useState<T>(() => (fresh ? fallback : (read() ?? fallback)));
  const latest = useRef(value);
  latest.current = value;
  useEffect(() => {
    // A value the arrival brought with no parameter (what the sale page kept) is written into the step it opened on, so Back
    // to that step finds it there, never the empty value.
    if (!fresh && readParam(name) === null) {
      const kept = codec.current.encode(latest.current);
      if (kept !== null && kept !== codec.current.encode(emptyNow.current)) {
        seen.current = true;
        writeParams({ [name]: kept }, false);
      }
    }
    const again = () => {
      const found = read();
      const next = found !== undefined ? found : seen.current ? emptyNow.current : latest.current;
      if (codec.current.encode(next) !== codec.current.encode(latest.current)) setValue(next);
    };
    window.addEventListener('popstate', again);
    window.addEventListener(DRILL_EVENT, again);
    return () => {
      window.removeEventListener('popstate', again);
      window.removeEventListener(DRILL_EVENT, again);
    };
    // Once per mount: the address is read again on every step after that.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name]);
  const set = (next: T, options: { push?: boolean; tag?: Record<string, unknown> } = {}) => {
    if (codec.current.encode(next) === codec.current.encode(latest.current)) return;
    latest.current = next;
    seen.current = true;
    setValue(next);
    writeParams({ [name]: codec.current.encode(next) }, options.push ?? push, options.tag);
  };
  return [value, set] as const;
}

const asText = (value: string) => value;

/** A text view in the address (a tab, a period, a way of paying): `useState<string>` kept where Back and a reload find it. */
export function useAddressText<T extends string>(name: string, fallback: T, valid: (raw: string) => boolean = () => true, push = true, fresh = false, empty: T = fallback) {
  return useAddressValue<T>(name, fallback, asText, (raw) => (valid(raw) ? (raw as T) : undefined), push, fresh, empty);
}

/**
 * Something opened in place over a list (issue #1075 review): a record, a table of rows behind a figure. It is in the address,
 * opening it one history step. Closing it goes back that step when it was opened here, so the history holds no step that goes
 * nowhere; opened by a link or a reload, closing it replaces the step with the list instead.
 */
export function useAddressOpen<T>(name: string, encode: (value: T) => string, decode: (raw: string) => T | undefined) {
  const [value, set] = useAddressValue<T | null>(name, null, (v) => (v === null ? null : encode(v)), (raw) => (raw === '' ? undefined : decode(raw)));
  // `push: false` opens it in place of the current step (a handoff from another screen, `?price=`), so Back leaves the screen.
  const open = (next: T, options: { push?: boolean } = {}) => set(next, options.push === false ? { push: false } : { push: true, tag: { openedHere: name } });
  const close = () => {
    const state = window.history.state as { openedHere?: unknown } | null;
    if (state?.openedHere === name && readParam(name) !== null) window.history.back();
    else set(null, { push: false });
  };
  return [value, open, close] as const;
}

/** A record opened in place by its id (useAddressOpen). */
export function useAddressRecord(name: string) {
  return useAddressOpen<string>(name, asText, asText);
}

/** Something opened in place that is more than an id (useAddressOpen), kept as JSON. */
export function useAddressJson<T>(name: string, valid: (value: unknown) => value is T) {
  return useAddressOpen<T>(name, (v) => JSON.stringify(v), (raw) => {
    try {
      const value: unknown = JSON.parse(raw);
      return valid(value) ? value : undefined;
    } catch {
      return undefined;
    }
  });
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
let ownBacksExpireAt = 0;
if (typeof window !== 'undefined') {
  window.addEventListener('popstate', () => {
    ownBack = ownBacks > 0;
    if (ownBack) ownBacks--;
    // Registered first, so the step under a closed overlay holds the change before any list reads the address.
    // A step outside the overlay's lineage (another key or another screen) drops the kept change unwritten (review of #1162).
    const kept = underOverlay;
    if (kept && (kept.step !== stepKey(window.history.state) || kept.path !== window.location.pathname)) underOverlay = null;
    else if (kept && overlayDepth() < kept.depth) {
      underOverlay = null;
      writeParams(kept.changes, false);
    }
    const at = stepKey(window.history.state);
    const due = at === undefined ? undefined : owed.get(at);
    if (at !== undefined && due && overlayDepth() === 0) {
      owed.delete(at);
      if (due.path === window.location.pathname) writeParams(due.changes, false);
    }
  });
}


/**
 * Takes an overlay's own history step off again, counted so its popstate is not read as the person's Back. Decided a moment
 * later, once the router has written any step the same press asked for (a sheet's button or a menu link that opens another
 * screen): only while the overlay's own step is still the current one, so a navigation is never undone by it.
 */
export function takeOwnStepOff(stillOurs: () => boolean): void {
  window.setTimeout(() => {
    if (stillOurs()) ownHistoryBack();
  }, 0);
}

/**
 * `history.back()` of our own, counted so its popstate is not read as the person's Back. `expireMs`: how long its popstate
 * may take before the count is dropped, longer for one a navigation waits on (issue #1079).
 */
function ownHistoryBack(expireMs = 250): void {
  ownBacks++;
  // A step that never reports (the browser dropped it) must not make the next real Back look like ours. One timer for every
  // count, kept to the latest deadline asked for, so a short one never cuts a longer wait short (review of 18b8eea).
  const at = performance.now() + expireMs;
  if (at > ownBacksExpireAt) {
    ownBacksExpireAt = at;
    clearTimeout(ownBacksExpire);
    ownBacksExpire = setTimeout(() => {
      ownBacks = 0;
      ownBacksExpireAt = 0;
    }, expireMs);
  }
  window.history.back();
}

/** How often leaveOverlayStep looks whether the overlay's step is gone, and how long it waits at most (issue #1079). */
export const LEAVE_POLL_MS = 100;
export const LEAVE_GIVE_UP_MS = 3000;

/**
 * Runs `then` (a navigation an open overlay asks for, the tour moving to its next screen) once the overlay's own step is off
 * the history, so the new screen is pushed where the overlay's step was and never on top of it (review of 3b52dde): a Back on
 * the new screen then never lands on a step that only reopens the old one. With no overlay step current, `then` runs at once.
 */
export function leaveOverlayStep(then: () => void): void {
  if (overlayDepth() === 0) {
    then();
    return;
  }
  const from = overlayDepth();
  let done = false;
  let waited = 0;
  let fallback: ReturnType<typeof setTimeout> | undefined;
  const go = (popped?: Event) => {
    if (done) return;
    done = true;
    window.removeEventListener('popstate', go);
    clearTimeout(fallback);
    // Seen gone with no popstate (another step replaced the overlay's): ours never comes, so it no longer counts, and the
    // person's next Back is read as theirs (review of 18b8eea).
    if (popped === undefined && overlayDepth() < from && ownBacks > 0) ownBacks--;
    then();
  };
  // Issue #1079: no fixed timeout, which a slow phone's late popstate could beat and then undo the navigation. Until the
  // popstate comes, the step is looked at again: the navigation runs once the overlay's step is no longer current (a
  // popstate the browser never sends), and only after LEAVE_GIVE_UP_MS does it run with the step still there, so it never
  // waits for ever (review of 01ace95).
  const look = () => {
    if (overlayDepth() < from || waited >= LEAVE_GIVE_UP_MS) return go(undefined);
    waited += LEAVE_POLL_MS;
    fallback = setTimeout(look, LEAVE_POLL_MS);
  };
  fallback = setTimeout(look, LEAVE_POLL_MS);
  window.addEventListener('popstate', go);
  // Counted for as long as it is waited on, so a late popstate is not read as the person's Back by another overlay.
  ownHistoryBack(LEAVE_GIVE_UP_MS + LEAVE_POLL_MS);
}

/** How many overlays the history step now current holds open (0 on a screen's own step). */
const overlayDepth = (): number => {
  const depth = (window.history.state as { overlay?: unknown } | null)?.overlay;
  return typeof depth === 'number' ? depth : 0;
};

/** True while an overlay's own history step is the current one: a sheet, dialog or drawer is open over the screen. */
export const overlayOpen = (): boolean => overlayDepth() > 0;

/**
 * The mark of an overlay that has just closed and whose step is not off yet. One sheet that gives way to the next (the days'
 * choices and their two dates, issue #1507) hands its step over: pushed on top of it, the next one's would leave a step under it
 * that goes nowhere, and Back would have to be pressed twice.
 */
let leaving: string | null = null;

/**
 * Pushes an overlay's own history step, one deeper than the step it opens over, tagged with `tag` (the router's index and key
 * are kept, so it reads as the same place). Returns the overlay's depth: a Back that lands below it closes it, so one Back
 * closes only the overlay on top when two are stacked (a picker over a sheet), never both (review of b292d9a).
 */
export function pushOverlayStep(tag: Record<string, unknown>): number {
  const state = window.history.state as { backCloses?: string } | null;
  if (leaving !== null && state?.backCloses === leaving) {
    leaving = null;
    window.history.replaceState({ ...state, ...tag }, '');
    return overlayDepth();
  }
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
export function useBackCloses(open: boolean, onClose: () => void, place?: string): void {
  const id = useId();
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return;
    // Its own mark for each step it pushes: the step of a screen it moved off is taken off once that screen's is gone, and the
    // step it has just pushed on the next screen is never taken for it (review of 3b52dde).
    const mark = `${id}:${randomKey()}`;
    const depth = pushOverlayStep({ backCloses: mark });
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
      leaving = mark;
      takeOwnStepOff(() => {
        if (leaving === mark) leaving = null;
        return (window.history.state as { backCloses?: string } | null)?.backCloses === mark;
      });
    };
    // `place` (the tour's screen): a new screen the overlay moved to gets the overlay's step again, on top of that screen.
  }, [open, id, place]);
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
