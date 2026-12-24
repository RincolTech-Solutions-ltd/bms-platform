import { useRouterState } from '@tanstack/react-router';
import type { MutableRefObject, ReactNode } from 'react';
import type { Me } from '../../api/client';
import { RefreshButton } from '../../app/refresh-button';
import { StaffBreadcrumbs } from '../../components/breadcrumbs';
import { icons } from '../../components/icons';
import { useIsPhone } from '../../components/side-menu';
import { useOffline } from '../../offline/offline-context';
import { BackArrow, isHome } from '../../app/back';
import { ShopHere } from './branch-picker';
import { FeatureSearch } from './feature-search';
import { HelpItems, HowDoILink, ScreenAsk } from './help/how-do-i';
import { LAYOUT_HOME, currentLayout } from './layout-choice';
import { staffTabs } from './tabs';
import { mustSetUp } from './two-step/state';

// The one-row top bar of a phone's list (issue #1395, ADR-216): the menu, the shop and the account, so the list starts high. The
// screens listed here have it; every other screen keeps the bar of issues #526 and #1075. What the bar and the line under it held
// for every page (Refresh, Find a screen, How do I?, Ask) is the first part of the account menu there.

/** The reports whose figures come first, under ReportHead (issue #1410): the same one-row bar. */
const REPORT_SCREENS = new Set([
  '/staff/insights', '/staff/retail/stock-health', '/staff/retail/sales-analysis', '/staff/retail/margins', '/staff/retail/credit-control', '/staff/retail/controls',
  '/staff/retail/orders-report', '/staff/retail/sales', '/staff/retail/cash-summary', '/staff/retail/profit', '/staff/retail/evening-report',
]);

/** The lists drawn under ListHeader (app/ui/ListHeader.tsx). The others follow one by one, each with its own pull request. */
const LIST_SCREENS = new Set([
  '/staff/retail/stock', '/staff/retail/catalogue/products', '/staff/retail/catalogue/buyers', '/staff/retail/orders', '/staff/retail/supplier-payments',
  '/staff/retail/documents', '/staff/retail/quotations', '/staff/retail/purchase-orders', '/staff/retail/goods-received', '/staff/retail/supplier-bills',
  '/staff/lending', '/staff/lending/members', '/staff/lending/savings', '/staff/lending/investments', '/staff/lending/collateral',
]);

/** The pages of one loan and one member (issue #1432) and of one item (issue #1472): headed by the name, right under the same bar. */
const RECORD_SCREENS = /^\/staff\/(?:retail\/items\/[^/]+|lending\/(?:loans\/[^/]+(?:\/(?:edit|appraise|decide))?|members\/(?!new$)[^/]+))$/;

/** The entry forms whose first box comes first (issue #1407, ui-rules rule 62), under a one-row title. */
const FORM_SCREENS = new Set([
  '/staff/retail/restock', '/staff/retail/stocktake', '/staff/retail/sale', '/staff/retail/transfer', '/staff/retail/usage', '/staff/retail/quick-add',
  '/staff/retail/banking/new', '/staff/retail/savings/new', '/staff/retail/expenses/new', '/staff/retail/withdrawals/new',
  '/staff/retail/advances/new', '/staff/retail/advances/repay', '/staff/retail/supplier-payments/new', '/staff/retail/goods-received/new',
  '/staff/lending/applications/new', '/staff/lending/collateral/new', '/staff/lending/existing-loans',
]);
/** The help, and one answer of it (issue #1407): the answer starts under its small title. */
const HELP_SCREEN = /^\/staff\/help(?:\/[^/]+)?$/;
/** Take goods back is opened on a sale, so its address ends in that sale. */
const RETURN_SCREEN = /^\/staff\/retail\/returns\/new\/[^/]+$/;

/** Where a person starts: Home, and the shop's own start page. What needs them today comes right under the same bar. */
const START_SCREENS = new Set(['/staff', '/staff/retail']);

/** True on a phone, on a start page, a list, a report, a form or a record with the one-row top bar; never while two-step set-up blocks the page. */
export function useListBar(me: Me): boolean {
  const phone = useIsPhone();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const path = pathname.replace(/\/+$/, '');
  return phone && (LIST_SCREENS.has(path) || REPORT_SCREENS.has(path) || FORM_SCREENS.has(path) || START_SCREENS.has(path) || RECORD_SCREENS.test(path) || RETURN_SCREEN.test(path) || HELP_SCREEN.test(path)) && !mustSetUp(me);
}

/** True where a list's search follows the bar, with no room of its own between them; every other page stands clear of it. */
export const useListUnderBar = (): boolean => useRouterState({ select: (state) => LIST_SCREENS.has(state.location.pathname.replace(/\/+$/, '')) });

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

/** The first part of the account menu on such a list. `openSync` opens the sheet of the sync sign, which shows only with news. */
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

/**
 * What stands between the top bar and a page's own content: the breadcrumbs, How do I? and Ask, and the shop. A list with the
 * one-row bar has none of it: its bar is the shop picker and its account menu holds the help.
 */
export function PageTop({ me, branch, onChoose, guarded = false }: { me: Me; branch: string | null; onChoose: (selection: string) => void; guarded?: boolean }) {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const list = useListBar(me);
  if (list) return null;
  return (
    <>
      <div className="crumb-row">
        <StaffBreadcrumbs besideArrow={!isHome(pathname, LAYOUT_HOME[currentLayout(me)])} />
        {!mustSetUp(me) && <HowDoILink pathname={pathname} me={me} />}
        {!mustSetUp(me) && <ScreenAsk pathname={pathname} me={me} />}
      </div>
      {!mustSetUp(me) && !guarded && <ShopHere me={me} branch={branch} onChoose={onChoose} />}
    </>
  );
}
