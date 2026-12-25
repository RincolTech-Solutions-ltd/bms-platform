import { useNavigate, useRouterState } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import type { Me } from '../../api/client';
import { endMainEntry, mainEntryPending } from '../../auth/session';
import { showRetail } from './retail/permissions';

// One address per shop (issue #969, ADR-132, as amended by ADR-233). The business's main address opens Home (/staff), or Retail
// (/staff/retail) for a person who chose that in the menu on this device. A link that names a page always opens it: only the main
// address, the end of a sign-in and the installed app's start follow this rule, never a /staff/... link. The two starts keep the names
// they were stored under, `office` for Home and `phone` for Retail, so a choice made before stays.

export type Layout = 'phone' | 'office';

/** The page each start opens. */
export const LAYOUT_HOME: Record<Layout, '/staff/retail' | '/staff'> = { phone: '/staff/retail', office: '/staff' };

/** The device's own choice of layout, from the menu's switch link, kept per person: `bms.layout.<user id>`. */
export const LAYOUT_KEY = 'bms.layout';

// No person, no key: a choice is never kept under a key every person on the device would share.
const keyOf = (userId: string | undefined): string | null => (userId ? `${LAYOUT_KEY}.${userId}` : null);

/** The installed app's start (the manifest's start_url): the main address inside the app's scope. */
export const APP_START = 'start=main';

/**
 * Where the main address opens (issue #1511, ADR-233): on Home, for everyone and on every screen, since Home is today's work. Only the
 * person's own choice on this device (Start on Retail in the menu) opens Retail, and only where there is a shop.
 */
export function chooseLayout(me: Me, saved: Layout | null): Layout {
  return saved && showRetail(me) ? saved : 'office';
}

/**
 * The choice this person made on this device, or null when none is kept or storage is blocked. Kept per person, so an owner who
 * chooses to start on Retail on a shared shop laptop does not move the sellers who sign in on it.
 */
export function savedLayout(userId: string | undefined): Layout | null {
  const key = keyOf(userId);
  if (!key) return null;
  try {
    const value = window.localStorage.getItem(key);
    return value === 'phone' || value === 'office' ? value : null;
  } catch {
    return null;
  }
}

/** Keeps the device's choice; with storage blocked the switch still opens the layout, only for this visit. */
export function saveLayout(userId: string | undefined, layout: Layout): void {
  const key = keyOf(userId);
  if (!key) return;
  try {
    window.localStorage.setItem(key, layout);
  } catch {
    // Blocked storage: nothing kept, the rule decides next time.
  }
}

/** The layout the main address opens for this person on this device now. */
export function currentLayout(me: Me): Layout {
  return chooseLayout(me, savedLayout(me.user_id));
}

/**
 * True when this load is the installed app's start, which is the main address inside the app: `/staff?start=main`, the manifest's
 * start_url since ADR-132, or bare `/staff` as the first page of an app running on its own (display mode standalone), which is how
 * an app installed before ADR-132 starts, since iOS and Chrome keep the start_url of the day it was installed.
 */
export function startedFromApp(): boolean {
  if (typeof window === 'undefined') return false;
  const { pathname, search } = window.location;
  if (pathname !== '/staff' && pathname !== '/staff/') return false;
  if (search.slice(1).split('&').includes(APP_START)) return true;
  const standalone = !!window.matchMedia && window.matchMedia('(display-mode: standalone)').matches;
  return standalone && search === '' && window.history.length <= 1;
}

export interface MainEntry {
  /** True until the layout is open: the shell draws its loader rather than a page it is about to leave. */
  opening: boolean;
  /**
   * True while the page on screen is the one the main address just opened, so the shell may treat it as home. Any later page,
   * even a menu tap back to the same start, is a link again.
   */
  routed: boolean;
}

/**
 * For the staff shell: while the area was opened by the main address, opens the person's layout as soon as `me` is known.
 * Otherwise nothing moves: a /staff/... link opens the layout it names. Leaving the shell, or a profile that cannot load
 * (`failed`), ends the main entry, so a later link in the same page load is never routed by the rule.
 */
export function useMainEntry(me: Me | undefined, failed = false): MainEntry {
  const navigate = useNavigate();
  const [opening, setOpening] = useState(() => mainEntryPending() || startedFromApp());
  const [routed, setRouted] = useState(false);
  const location = useRouterState({ select: (state) => state.location });
  // The location the main address opened; a new location (a new key, also for the same path) ends `routed`.
  const [openedKey, setOpenedKey] = useState<string | null>(null);
  useEffect(() => endMainEntry, []);
  useEffect(() => {
    if (!routed) return;
    const key = location.state.__TSR_key ?? location.state.key ?? location.href;
    if (openedKey === null) setOpenedKey(key);
    else if (key !== openedKey) setRouted(false);
  }, [routed, openedKey, location]);
  useEffect(() => {
    if (opening && failed) {
      endMainEntry();
      setOpening(false);
    }
  }, [opening, failed]);
  useEffect(() => {
    if (!opening || !me) return;
    let live = true;
    void navigate({ to: LAYOUT_HOME[currentLayout(me)], replace: true }).then(() => {
      endMainEntry();
      if (!live) return;
      setRouted(true);
      setOpening(false);
    });
    return () => {
      live = false;
    };
  }, [opening, me, navigate]);
  return { opening, routed };
}
