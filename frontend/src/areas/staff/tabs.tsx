import { useQuery } from '@tanstack/react-query';
import { Link, useRouterState } from '@tanstack/react-router';
import { type ReactNode, type Ref, useEffect, useMemo, useRef, useState } from 'react';
import type { Me } from '../../api/client';
import { NewDot, useIsNew } from '../../app/ui/NewBadge';
import { icons } from '../../components/icons';
import { useIsPhone } from '../../components/side-menu';
import { useOptionalStaff } from './context';
import { homeParts, homeSummaryQuery } from './home-cards';
import { lenderOnly, lenderTabs, type LenderTabId } from './lender';
import { HELP_FEATURE, staffAreas } from './menu';
import { agencyLink } from './agency/state';
import { showReceivePayments } from './payments/state';
import { pathIn, withHomes } from './page-home';
import { useSells } from './retail/nav';
import { INSIDE_A_PAGE, MONEY_SCREENS, SCREENS, canUse, screensFor, showRetail, type RetailScreen } from './retail/permissions';

// The bottom tabs on a phone (issue #539, decisions D29 and D31; the Retail tab replaces Buy, issue #1026): the five daily jobs,
// Sell, My stock, Retail, Money and More, each an icon above its label. Below 720px they replace the side menu's drawer; from
// 720px the sidebar stays and there are no tabs. A tab whose module or capability is off, or whose pages the session may not use,
// is not drawn; a business that only lends has tabs of its own (issue #1404); More is always there and lists the staff areas the session may open (menu.tsx). The bar is fixed to the bottom,
// takes the iPhone's home indicator inset, and sets the class has-tab-bar and its measured height on the root while it shows, so
// a sticky action bar (the sale's total, a save bar) sits on top of it and never under it (navigation.css). While the soft
// keyboard is up the bar steps aside.

export type TabId = 'sell' | 'stock' | 'retail' | 'money' | 'more' | LenderTabId;

export interface Tab {
  id: TabId;
  to: string;
  label: string;
  icon: ReactNode;
  /** The pages on which this tab is the current one, each with the pages under it. */
  paths: string[];
  /** Pages on which this tab is the current one alone, not the pages under them (Home, and the Loans list over every lending page). */
  at?: string[];
  /** The tour anchors this tab answers for on a phone (data-tour-also): the menu's own, and the rows Retail leaves to this tab (issue #1412). */
  also?: string;
  /** The router's own active match must stay exact (as MenuItemLink does for Home): `to` is a parent of other pages. */
  exact?: boolean;
}

const pathOf = (screen: RetailScreen) => SCREENS.find((s) => s.screen === screen)?.path ?? '';

export interface MoneyLink {
  to: string;
  label: string;
  hint: string;
}

/**
 * The money pages the session may use, in the order the Money page lists them, each under its one name (issue #1412). Empty means no
 * Money tab. The savings of members are a lending page, so their home is Lending.
 */
export function moneyLinks(me: Me, agencyOn = false): MoneyLink[] {
  const retail = showRetail(me) ? SCREENS.filter((s) => MONEY_SCREENS.includes(s.screen) && !INSIDE_A_PAGE.has(s.screen) && canUse(me, s.screen)) : [];
  const links: MoneyLink[] = retail
    .sort((a, b) => MONEY_SCREENS.indexOf(a.screen) - MONEY_SCREENS.indexOf(b.screen))
    .map((s) => ({ to: s.path, label: s.label, hint: s.hint }));
  if (showReceivePayments(me)) links.push({ to: '/staff/payments', label: 'Receive payments', hint: 'Mobile money and card payments into the business' });
  const agency = agencyLink(me, agencyOn);
  if (agency) links.push(agency);
  return links;
}

// Issue #1276 (ADR-200, FR-UXN-18): the four cash book entries a shop makes every evening, one tap from the Money tab as they
// were on the old bottom bar. Each opens its own entry page (issue #1142) and is offered only to whoever may record it there.
// JUSTIFICATION-A3: the issue's four buttons are data beside moneyLinks, filtered by the same canUse; no new mechanism.
const MONEY_SHORTCUTS: { screen: RetailScreen; to: string; label: string; hint: string; icon: ReactNode }[] = [
  { screen: 'recordBanking', to: '/staff/retail/banking/new', label: 'Add banking', hint: 'Cash taken to the bank', icon: icons.banking },
  { screen: 'recordSavings', to: '/staff/retail/savings/new', label: 'Add savings', hint: "Set today's money aside", icon: icons.savings },
  { screen: 'recordExpense', to: '/staff/retail/expenses/new', label: 'Add expense', hint: 'Money spent', icon: icons.expenses },
  { screen: 'recordAdvance', to: '/staff/retail/advances/new', label: 'New advance', hint: 'Money paid out to repay later', icon: icons.advances },
];

/** The Money page's big shortcut buttons the session may use, in their fixed order. Empty means the page shows none. */
export const moneyShortcuts = (me: Me) => (showRetail(me) ? MONEY_SHORTCUTS.filter((s) => canUse(me, s.screen)) : []);

const COLLATERAL = '/staff/lending/collateral';

/** What each of a lender's tabs opens and stands for; which ones there are is lenderTabs' word (lender.ts, issue #1404). */
const LENDER_TABS: Record<LenderTabId, Omit<Tab, 'id' | 'label'>> = {
  home: { to: '/staff', icon: icons.home, paths: [], at: ['/staff'], exact: true },
  loans: { to: '/staff/lending', icon: icons.lending, at: ['/staff/lending'], exact: true, also: 'nav-lending', paths: ['/staff/lending/loans', '/staff/lending/applications', '/staff/lending/requests', '/staff/lending/existing-loans'] },
  // Collateral is under Members, as in the menu, unless it has the fourth tab itself.
  members: { to: '/staff/lending/members', icon: icons.people, also: 'nav-members', paths: ['/staff/lending/members', COLLATERAL] },
  savings: { to: '/staff/lending/savings', icon: icons.savings, paths: ['/staff/lending/savings'] },
  investments: { to: '/staff/lending/investments', icon: icons.investments, paths: ['/staff/lending/investments'] },
  collateral: { to: COLLATERAL, icon: icons.lock, paths: [COLLATERAL] },
};

/** The tour anchor of a page's row on Retail. */
const rowAnchor = (screen: RetailScreen) => `retail-${screen}`;

/** The tabs the session gets, in their fixed order. `sells` is useSells: false while every branch it may sell at is a store. */
export function staffTabs(me: Me, { sells }: { sells: boolean }): Tab[] {
  const more: Tab = { id: 'more', to: '/staff/more', label: 'More', icon: icons.menu, paths: ['/staff/more'] };
  if (lenderOnly(me)) {
    const own = lenderTabs(me);
    const collateral = own.some((t) => t.id === 'collateral');
    return [...own.map((t) => ({ ...t, ...LENDER_TABS[t.id], ...(t.id === 'members' && collateral ? { paths: ['/staff/lending/members'] } : {}) })), more];
  }
  const money = moneyLinks(me);
  const shortcuts = moneyShortcuts(me);
  const tabs: (Tab | false)[] = [
    sells && { id: 'sell', to: pathOf('sale'), label: 'Sell', icon: icons.sale, also: rowAnchor('sale'), paths: [pathOf('sale')] },
    // Items and Categories are My stock's first two entries (issue #690), so the tab stays current on them.
    showRetail(me) && canUse(me, 'stock') && {
      id: 'stock',
      to: pathOf('stock'),
      label: 'My stock',
      icon: icons.stock,
      also: rowAnchor('stock'),
      paths: [pathOf('stock'), pathOf('pricesAndStock'), pathOf('stocktake'), '/staff/retail/catalogue/products', '/staff/retail/catalogue/categories'],
    },
    // Retail takes the place of Buy (issue #1026): it opens the Retail page, every shop screen the session may use in one
    // grouped list, Buy among them as the first row of Buying. Shown for anyone who may use a retail screen at all, a
    // seller with only Sell included: its one row then duplicates the Sell tab, which the issue accepts (every shop
    // screen in one place, even a shop of one screen).
    showRetail(me) && screensFor(me, { sells }).length > 0 && {
      id: 'retail',
      to: '/staff/retail',
      label: 'Retail',
      icon: icons.retail,
      paths: ['/staff/retail'],
      exact: true,
    },
    // A person who may only record an entry (a shortcut) and list none still gets the tab (review of #1278, FR-UXN-18).
    (money.length > 0 || shortcuts.length > 0) && {
      id: 'money',
      to: '/staff/money',
      label: 'Money',
      icon: icons.coins,
      also: MONEY_SCREENS.map(rowAnchor).join(' '),
      paths: ['/staff/money', ...money.map((m) => m.to), ...shortcuts.map((s) => s.to)],
    },
    more,
  ];
  return tabs.filter((t): t is Tab => t !== false);
}

/**
 * The tab current on `pathname`, if any: Home and the pages only More lists have none. The longest matching path wins, so
 * the Retail tab's broad '/staff/retail' never steals a page Sell, My stock or Money names more specifically. A page lights the tab of
 * the page it belongs to (page-home.ts, issue #1505): the expenses report the same Money as Expenses.
 */
export function currentTab(tabs: Tab[], pathname: string): TabId | undefined {
  const here = pathname.replace(/(.)\/+$/, '$1');
  const homes = withHomes(here);
  const exact = tabs.find((t) => homes.some((p) => t.at?.includes(p)));
  if (exact) return exact.id;
  let best: { id: TabId; path: string } | undefined;
  for (const t of tabs) {
    for (const p of t.paths) {
      if (homes.some((h) => pathIn(h, p)) && (!best || p.length > best.path.length)) best = { id: t.id, path: p };
    }
  }
  return best?.id;
}

// The fields that bring up the keyboard. A select is left out: its picker is not the keyboard, and focus stays on it after a choice.
// contenteditable is editable as "", "true" and "plaintext-only", so only "false" is left out (#544).
const TEXT_ENTRY = ['', 'text', 'search', 'tel', 'number', 'email', 'password', 'url'].map((t) => (t ? `input[type=${t}]` : 'input:not([type])')).concat('textarea', '[contenteditable]:not([contenteditable="false"])').join(', ');
const typingIn = (el: EventTarget | null) => el instanceof Element && el.matches(TEXT_ENTRY);

// How far the visual viewport must shrink under the layout one before it counts as the soft keyboard, not a browser bar.
const KEYBOARD_PX = 150;

/**
 * True while the phone's soft keyboard is up: a text field has focus and the visual viewport has shrunk by a keyboard's height. A
 * field that only has focus (a page that focuses its search or Scan box, a barcode scanner or a Bluetooth keyboard typing into it)
 * leaves the tabs where they are. A browser without visualViewport never hides them.
 */
function useSoftKeyboard(): boolean {
  const [up, setUp] = useState(false);
  useEffect(() => {
    const view = window.visualViewport;
    if (!view) return;
    let frame = 0;
    // Read after the event, when the focus has moved and the viewport has its new size.
    const check = () => {
      window.cancelAnimationFrame(frame);
      // Height times scale: a pinch zoom shrinks the visual viewport in CSS pixels but not on the screen, and is no keyboard.
      frame = window.requestAnimationFrame(() => setUp(typingIn(document.activeElement) && window.innerHeight - view.height * (view.scale ?? 1) > KEYBOARD_PX));
    };
    check();
    view.addEventListener('resize', check);
    document.addEventListener('focusin', check);
    document.addEventListener('focusout', check);
    return () => {
      window.cancelAnimationFrame(frame);
      view.removeEventListener('resize', check);
      document.removeEventListener('focusin', check);
      document.removeEventListener('focusout', check);
    };
  }, []);
  return up;
}

/**
 * How many items are low on stock in the branch chosen: the Home summary's own read (homeSummaryQuery: one key, gate and freshness), so the two share one request,
 * held fresh for a minute so moving between pages does not ask the heavy summary again.
 */
function useLowStock(me: Me): number {
  const branch = useOptionalStaff()?.branch ?? null;
  const parts = homeParts(me, branch);
  // Home's own options, so the badge asks only when Home would, and only when it shows a count.
  const options = homeSummaryQuery(parts, branch);
  // A minute between reads for the badge only, so moving between pages does not re-read the summary (#539).
  const home = useQuery({ ...options, enabled: options.enabled && parts.lowStock, staleTime: 60_000 });
  return parts.lowStock ? (home.data?.low_stock ?? 0) : 0;
}

/**
 * The tab bar itself, on any screen size (the tour test draws it beside the sidebar). Each tab is a link with aria-current on the
 * current one; My stock carries a badge with the count of items low on stock, read out with its label. The More tab also answers
 * for the tour's menu anchors (data-tour-also), since on a phone the links they name live under More.
 */
export function TabBar({ me, away = false, barRef }: { me: Me; away?: boolean; barRef?: Ref<HTMLElement> }) {
  const sells = useSells(me);
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const low = useLowStock(me);
  const tabs = staffTabs(me, { sells });
  const current = currentTab(tabs, pathname);
  // The help page's New dot sits on More, which lists it (issue #603), and More says New in its name.
  const fresh = useIsNew(HELP_FEATURE);
  const underMore = useMemo(() => staffAreas(me, { sells }).flatMap((l) => (l.tour ? [l.tour] : [])), [me, sells]);
  const answered = tabs.flatMap((t) => (t.also ? [t.also] : []));
  return (
    <nav ref={barRef} className="tab-bar" aria-label="Main" data-tour="tab-bar" data-tour-also="retail-nav" hidden={away}>
      <ul>
        {tabs.map((t) => {
          const badge = t.id === 'stock' && low > 0 ? low : 0;
          return (
            <li key={t.id}>
              <Link
                to={t.to as never}
                // Retail's `to` is a parent of every retail page (issue #1026): without this, the router's own default,
                // non-exact active match would mark it current everywhere, same as MenuItemLink guards Home with it.
                activeOptions={t.exact ? { exact: true } : undefined}
                className="tab"
                aria-current={t.id === current ? 'page' : undefined}
                data-tour={`tab-${t.id}`}
                data-tour-also={t.id === 'more' ? ['nav-areas', ...underMore.filter((a) => !answered.includes(a))].join(' ') : t.also}
              >
                <span className="tab-icon">
                  {t.icon}
                  {badge > 0 && (
                    <span className="tab-badge" aria-hidden="true">
                      {badge > 99 ? '99+' : badge}
                    </span>
                  )}
                  {t.id === 'more' && <NewDot feature={HELP_FEATURE} />}
                </span>
                <span className="tab-label">{t.label}</span>
                {t.id === 'more' && fresh && <span className="visually-hidden">, New</span>}
                {badge > 0 && <span className="visually-hidden">, {badge} {badge === 1 ? 'item' : 'items'} low on stock</span>}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/**
 * The tabs on a phone only. While the soft keyboard is up they stay mounted but hidden, so the badge's read is not asked again on
 * every focus. On a phone the root carries has-tab-bar and --tab-bar is their measured height (safe-area inset and edge included,
 * at any font size), as the sale bar measures --bottom-bar; the CSS value is only the first paint's. While the keyboard has them
 * aside the root also carries tab-bar-aside: the body keeps its padding, so the page does not get shorter under a field while the
 * keyboard opens, and only the sticky bars drop to the bottom (--tab-bar-offset, navigation.css; #544).
 */
export function StaffTabBar({ me }: { me: Me }) {
  const phone = useIsPhone();
  const keyboard = useSoftKeyboard();
  const bar = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = bar.current;
    if (!phone || !el) return;
    const root = document.documentElement;
    root.classList.add('has-tab-bar');
    // A hidden bar measures 0: the height it had when it last showed is kept.
    const measure = () => {
      const height = Math.ceil(el.getBoundingClientRect().height);
      if (height > 0) root.style.setProperty('--tab-bar', `${height}px`);
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(el);
    return () => {
      observer?.disconnect();
      root.classList.remove('has-tab-bar');
      root.style.removeProperty('--tab-bar');
    };
  }, [phone]);
  useEffect(() => {
    if (!phone || !keyboard) return;
    const root = document.documentElement;
    root.classList.add('tab-bar-aside');
    return () => root.classList.remove('tab-bar-aside');
  }, [phone, keyboard]);
  return phone ? <TabBar me={me} away={keyboard} barRef={bar} /> : null;
}

/**
 * One home for each page on a phone (issue #1412): the addresses the other tabs open or list, which Retail and More leave to them.
 * Sell, My stock and the money pages are not on Retail, and none of the shop's pages is on More. A laptop has no tabs, so nothing is
 * left out there; the menu still lists everything on both.
 */
export function useElsewhere(me: Me): { onTabs: ReadonlySet<string>; shopOnTabs: boolean } {
  const phone = useIsPhone();
  const sells = useSells(me);
  return useMemo(() => {
    const ids = phone && !lenderOnly(me) ? staffTabs(me, { sells }).map((t) => t.id) : [];
    const money = ids.includes('money') ? moneyLinks(me).map((l) => l.to) : [];
    const daily = (['sale', 'stock'] as const).filter((s) => ids.includes(s === 'sale' ? 'sell' : 'stock')).map(pathOf);
    return { onTabs: new Set([...daily, ...money]), shopOnTabs: ids.includes('retail') };
  }, [phone, me, sells]);
}
