import { useQuery } from '@tanstack/react-query';
import type { Me } from '../../api/client';
import { NewBadge } from '../../app/ui/NewBadge';
import { icons } from '../../components/icons';
import type { MenuGroup, MenuLink, MenuSection } from '../../components/side-menu';
import { agencyLink } from './agency/state';
import { useOptionalStaff } from './context';
import { YOUR_DATA } from './export-notice';
import { homeParts, homeSummaryQuery } from './home-cards';
import { canConfigureAdvisor, showInsights } from './insights/permissions';
import { canConfigureRetailAdvisor } from './retail/advisor-card';
import { showInvestments } from './lending/investment-state';
import { showCollateral, showMembers } from './lending/member-permissions';
import { mayApply, showLending } from './lending/permissions';
import { showSavings } from './lending/savings-permissions';
import { showReceivePayments, showReconciliation, showUnallocated } from './payments/state';
import { holdsReports, showReports } from './reports/permissions';
import { CATALOGUE_LINKS, PRICES_AND_PACKS, SCREENS, canUse, mayAddPacks, showRetail, type RetailScreen } from './retail/permissions';
import { showSms } from './sms/state';
import { showUsers } from './users/state';

// The staff menu's groups and items (issue #564, owner decisions D38 and D44, ADR-086), apart from the layout in route.tsx so a
// test reads them without loading the staff area (issue #483). One list, grouped the way a shop owner thinks: Home and How do I? (Ask BMS), then Today,
// Stock, Money, Wholesale (when a wholesale tool is on), Lending (when the business has it) and Business, each item filtered by
// the same permission rules as before. The sidebar from 720px and the phone drawer both draw it; Notifications and Help and
// feedback are in the menu's footer.

/**
 * The modules of a business with both, Shop and Lending (issue #471). The menu and the More page no longer head them (issues #564, #1412);
 * the Home cards still do, and a link names its module with `section`.
 */
export const STAFF_SECTIONS: MenuSection[] = [
  { id: 'shop', label: 'Shop', icon: icons.shop },
  { id: 'lending', label: 'Lending', icon: icons.lending },
];

/** The figures some rows carry at their right: the open orders and the items low on stock in the branch in use. */
export interface MenuCounts {
  orders?: number;
  low?: number;
}

/** A retail row: the first of `screens` the session may use, under that page's one name (issue #1412); none when it may use none of them. */
function shopRow(me: Me, icon: keyof typeof icons, screens: RetailScreen[], extra: Partial<MenuLink> = {}): MenuLink | false {
  const screen = showRetail(me) && screens.find((s) => canUse(me, s));
  const page = [...SCREENS, ...CATALOGUE_LINKS].find((s) => s.screen === screen);
  return !!page && { to: page.path, label: page.label, icon: icons[icon], section: 'shop', ...extra };
}

/** The one name of the help page, on every way to it (issue #1412). */
export const HELP_NAME = 'How do I...?';

/** The id of the help page's New badge (issue #603): shown until this person opens /staff/help once on this device. */
export const HELP_FEATURE = 'ask-bms';

/**
 * The help page's entry, just after Home (issue #603), under the page's one name whether Ask BMS is on or not (issue #1412), never
 * Help, which names the tours sheet of the top menu and the menu's foot (WCAG 3.2.4). Every person may open it; the page lists only
 * the articles their permissions allow.
 */
export function helpLink(ask: boolean): MenuLink {
  return { to: '/staff/help', label: HELP_NAME, ...(ask ? { hint: 'Ask BMS a question, or find an answer' } : {}), icon: icons.ask, badge: <NewBadge feature={HELP_FEATURE} /> };
}

const count = (n: number | undefined, words = '') => (n && n > 0 ? `${n > 99 ? '99+' : n}${words}` : undefined);

/**
 * The menu's groups for the session, in order; a group the session has nothing in is left out by the menu. `sells` is useSells
 * (false while every branch the session may sell at is a store), `counts` the figures of useMenuCounts and `ask` useAskEnabled.
 */
export function staffMenu(me: Me, { sells, counts = {}, ask = false, agency = false }: { sells: boolean; counts?: MenuCounts; ask?: boolean; /** useAgencyOn: a bank or network is in use. */ agency?: boolean }): MenuGroup[] {
  const agencyRow = agencyLink(me, agency);
  const permissions = me.permissions ?? [];
  const retail = showRetail(me);
  // Reports is the shop's page of figures and every shop page; a lending business without the shop has its own Reports page, which
  // a business with both lists in its Lending group.
  // A report holder keeps the entry while report runs are switched off, marked Off, and the page says how to switch them on
  // (issue #764).
  const lendingReports = holdsReports(me);
  const reportsOff = showReports(me) ? undefined : 'Off';
  const groups: { id: string; label?: string; tour?: string; links: (MenuLink | false)[] }[] = [
    { id: 'home', links: [{ to: '/staff', label: 'Home', icon: icons.home, exact: true }, helpLink(ask)] },
    {
      id: 'today',
      label: 'Today',

      links: [
        sells && shopRow(me, 'sale', ['sale']),
        shopRow(me, 'orders', ['orders'], { count: count(counts.orders) }),
        permissions.includes('core.approvals.read') && { to: '/staff/approvals', label: 'Approvals', icon: icons.approve, tour: 'nav-approvals' },
        // Issue #1850: whoever sends something for approval and may not read the approvals finds their own requests here.
        !permissions.includes('core.approvals.read') && me.asks_approval === true && { to: '/staff/my-requests', label: 'My requests', icon: icons.inbox, hint: 'What you sent for approval' },
      ],
    },
    {
      id: 'stock',
      label: 'Stock',
      links: [
        shopRow(me, 'stock', ['stock'], { count: count(counts.low, ' low') }),
        shopRow(me, 'pricesAndStock', ['pricesAndStock']),
        shopRow(me, 'restock', ['restock']),
        shopRow(me, 'stocktake', ['stocktake']),
        shopRow(me, 'quickAdd', ['quickAdd']),
        shopRow(me, 'transfer', ['transfer']),
        shopRow(me, 'catalogue', ['catalogue']),
      ],
    },
    {
      id: 'money',
      label: 'Money',
      links: [
        shopRow(me, 'cashSummary', ['cashSummary', 'banking', 'withdrawals']),
        shopRow(me, 'expenses', ['expenses', 'expensesReport']),
        // Issue #1412: the people who owe and the sales made on credit are two pages, so they are two rows.
        shopRow(me, 'customerAccounts', ['buyers']),
        shopRow(me, 'creditSales', ['creditSales']),
        shopRow(me, 'supplierPayables', ['supplierPayables']),
        shopRow(me, 'savings', ['savings']),
        shopRow(me, 'advances', ['advances']),
        // Issue #1878 (ADR-257): agent banking and mobile money floats, in a business with lending, retail or both.
        agencyRow && { ...agencyRow, icon: icons.agency },
      ],
    },
    {
      // Issue #1080 (ADR-160): Price lists and the cartons and boxes of items together, each with one line that says what it is, so
      // an owner never takes them for two wholesale features. Cartons and boxes opens Items with the line that says how a pack is added.
      id: 'prices',
      label: PRICES_AND_PACKS.label,
      tour: 'nav-prices-packs',
      links: [
        shopRow(me, 'priceLists', ['priceLists', 'customerGroups'], canUse(me, 'priceLists') ? { hint: PRICES_AND_PACKS.priceLists.hint } : {}),
        mayAddPacks(me) && shopRow(me, 'units', ['products'], { label: PRICES_AND_PACKS.packs.label, hint: PRICES_AND_PACKS.packs.hint, search: PRICES_AND_PACKS.packs.search }),
      ],
    },
    {
      // The other wholesale tools (issue #424, ADR-092): shown while one of their switches is on, whatever kind of business was
      // chosen, since the menu reads the switches and never the kind (ADR-033). A business of shops only has none of them on.
      id: 'wholesale',
      label: 'Wholesale',
      tour: 'nav-wholesale',
      links: [
        shopRow(me, 'customerAccounts', ['customerAccounts', 'customerAgeing']),
        shopRow(me, 'quotations', ['quotations']),
        shopRow(me, 'documents', ['documents']),
        shopRow(me, 'purchaseOrders', ['purchaseOrders', 'goodsReceived', 'supplierBills']),
      ],
    },
    {
      id: 'lending',
      label: 'Lending',
      links: [
        showLending(me) && { to: '/staff/lending', label: 'Loans', icon: icons.calendar, exact: true, tour: 'nav-lending', section: 'lending' },
        mayApply(me) && { to: '/staff/lending/requests', label: 'Loan requests', icon: icons.inbox, hint: 'What customers asked for online', section: 'lending' },
        showMembers(me) && { to: '/staff/lending/members', label: 'Members', icon: icons.people, tour: 'nav-members', section: 'lending' },
        !showMembers(me) && showCollateral(me) && { to: '/staff/lending/collateral', label: 'Collateral', icon: icons.lock, section: 'lending' },
        showSavings(me) && { to: '/staff/lending/savings', label: 'Savings', icon: icons.coins, section: 'lending' },
        showInvestments(me) && { to: '/staff/lending/investments', label: 'Investments', icon: icons.investments, section: 'lending' },
        // Issue #1355 (ADR-175): the lender's statement check, under the API's own permission (lending.loans.read).
        showLending(me) && { to: '/staff/lending/momo', label: 'Check mobile money', icon: icons.mobileMoney, hint: 'Match the MoMo or Airtel statement to repayments and deposits', section: 'lending' },
        showInsights(me) && { to: '/staff/insights', label: 'Insights', icon: icons.insights, tour: 'nav-insights', section: 'lending' },
        retail && lendingReports && { to: '/staff/reports', label: 'Reports', icon: icons.documents, section: 'lending', count: reportsOff },
      ],
    },
    {
      id: 'business',
      label: 'Business',
      links: [
        // Issue #1026: the Retail page lists every shop screen, Reports among them, so the row that opens it is named Retail.
        retail
          ? { to: '/staff/retail', label: 'Retail', icon: icons.retail, exact: true, tour: 'nav-retail', section: 'shop' }
          : lendingReports && { to: '/staff/reports', label: 'Reports', icon: icons.reports, count: reportsOff },
        // The Controls page (issue #357, ADR-047, ADR-087): what deserves a second look, for holders of retail.controls.read.
        shopRow(me, 'controls', ['controls']),
        showUsers(me) && { to: '/staff/users', label: 'Staff', icon: icons.user, tour: 'nav-users' },
        showReceivePayments(me) && { to: '/staff/payments', label: 'Receive payments', icon: icons.receivePayments, exact: true },
        showUnallocated(me) && { to: '/staff/payments/unallocated', label: 'Unallocated payments', icon: icons.unallocatedPayments },
        showReconciliation(me) && { to: '/staff/payments/reconciliation', label: 'Payment reconciliation', icon: icons.paymentReconciliation },
        showSms(me) && { to: '/staff/sms', label: 'Text messages', icon: icons.phone },
        (canConfigureAdvisor(me) || canConfigureRetailAdvisor(me)) && { to: '/staff/assistant', label: 'AI assistant', icon: icons.assistant },
        permissions.includes('core.settings.manage') && { to: '/staff/setup', label: 'Business set-up', icon: icons.settings },
        // Issue #1241 (ADR-188): the full copy of the business, easy to find, for whoever may make it (the Owner is always an
        // administrator, who holds core.data_export.run); it opens the Your data section of Business set-up.
        permissions.includes('core.data_export.run') && {
          to: YOUR_DATA.to,
          hash: YOUR_DATA.hash,
          label: 'Download all my data',
          icon: icons.download,
          hint: 'Every table of the business in one Excel file',
          tour: 'nav-your-data',
        },
      ],
    },
  ];
  return groups.map((g) => {
    const links = g.links.filter((l): l is MenuLink => l !== false);
    // Today carries the shop's tour anchor only while it holds a shop row (Sell or Orders), which the selling tour's step names.
    const tour = g.id === 'today' && links.some((l) => l.section === 'shop') ? 'retail-nav' : g.tour;
    return { ...g, tour, links };
  });
}

/**
 * The pages of the menu's footer. The menu draws Notifications; Help and feedback there is a button that opens the Help sheet, whose
 * Send feedback opens the Feedback page, so the More page lists Feedback itself and the More tab answers for its tour anchor.
 * What is new (issue #1623) is there too; a laptop has it behind its help button.
 */
export const FOOT_LINKS: MenuLink[] = [
  { to: '/staff/notifications', label: 'Notifications', icon: icons.bell, tour: 'nav-notifications' },
  { to: '/staff/feedback', label: 'Feedback', icon: icons.chat, tour: 'nav-feedback' },
  { to: '/staff/whats-new', label: 'What is new', icon: icons.news },
];

/**
 * Every page the menu opens, in menu order, then the footer's: the More page, the feature search and the tours read this flat
 * list, the shop and lending pages marked with their STAFF_SECTIONS id.
 */
export function staffAreas(me: Me, { sells, ask = false }: { sells: boolean; ask?: boolean }): MenuLink[] {
  return [...staffMenu(me, { sells, ask }).flatMap((g) => g.links), ...FOOT_LINKS];
}

/**
 * The open orders and the items low on stock, from the Home summary's own read (homeSummaryQuery: one key, gate and freshness),
 * so the menu, Home and the My stock tab share one request, held fresh for a minute between pages. Zero where the session may not
 * see a figure.
 */
export function useMenuCounts(me: Me): MenuCounts {
  const branch = useOptionalStaff()?.branch ?? null;
  const parts = homeParts(me, branch);
  const options = homeSummaryQuery(parts, branch);
  const home = useQuery({ ...options, enabled: options.enabled && (parts.lowStock || parts.orders), staleTime: 60_000 });
  return {
    orders: parts.orders ? (home.data?.open_orders ?? 0) : 0,
    low: parts.lowStock ? (home.data?.low_stock ?? 0) : 0,
  };
}

/** What the menu says under a name: Owner for the owner of the business, else the person's first role. */
export function roleOf(me: Me): string {
  return me.is_owner === true ? 'Owner' : (me.roles?.[0]?.role_name ?? '');
}
