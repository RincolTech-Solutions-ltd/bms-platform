import { useRouterState } from '@tanstack/react-router';
import type { MutableRefObject, ReactNode } from 'react';
import type { Me } from '../../api/client';
import { RefreshButton } from '../../app/refresh-button';
import { icons } from '../../components/icons';
import { useIsPhone } from '../../components/side-menu';
import { useOffline } from '../../offline/offline-context';
import { BackArrow } from '../../app/back';
import { FeatureSearch } from './feature-search';
import { HelpItems } from './help/how-do-i';
import { LAYOUT_HOME, currentLayout } from './layout-choice';
import { staffTabs } from './tabs';
import { mustSetUp } from './two-step/state';

// The one-row top bar of a phone (issue #1395, ADR-216): the menu, the shop and the account, so the page starts high. It began with
// the lists and every staff page has it since issue #1412; a laptop keeps the bar of issues #526 and #1075. What that
// bar holds for every page (Refresh, Find a screen and the ways to help) is the first part of the account menu on a phone.

/** True on a phone, where every staff page has the one-row top bar; never while two-step set-up blocks the page. */
export function useListBar(me: Me): boolean {
  return useIsPhone() && !mustSetUp(me);
}

/**
 * Back on the one-row bar, where a link opened the list for one item, and on a list that is no tab of this person's (Investments
 * for most lenders, Loans in a business with a shop too): the list is then a stop on the way. Anywhere else on it the phone's own Back and swipe-back take the same one step (ADR-159).
 */
export function ListBack({ me }: { me: Me }) {
  const item = useRouterState({ select: (state) => (state.location.search as { item?: unknown }).item });
  const pathname = useRouterState({ select: (state) => state.location.pathname.replace(/\/+$/, '') });
  // A list that is not one of this person's tabs was opened from another page, so it has the way back every other page has.
  const tab = staffTabs(me, { sells: false }).some((t) => t.to === pathname);
  return item === undefined && tab ? null : <BackArrow home={LAYOUT_HOME[currentLayout(me)]} />;
}

/** The first part of the account menu on a phone. `openSync` opens the sheet of the sync sign, which shows only with news. */
export function PageMenu({ me, openSync }: { me: Me; openSync: MutableRefObject<(() => void) | null> }): ReactNode {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const offline = useOffline();
  return (
    <>
      <RefreshButton />
      <FeatureSearch me={me} place="menu" />
      <HelpItems pathname={pathname} me={me} />
      {offline?.manager && (
        <button type="button" className="btn-ghost top-menu-item" aria-haspopup="dialog" onClick={() => openSync.current?.()}>
          {icons.phone}
          Sales waiting on phones
        </button>
      )}
    </>
  );
}
