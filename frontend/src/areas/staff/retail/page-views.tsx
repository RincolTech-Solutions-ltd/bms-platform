import { useRouter } from '@tanstack/react-router';
import { ListRow, RowList } from '../../../app/ui/ListRow';
import { PickMenu } from '../../../app/ui/PickMenu';
import { useStaff } from '../context';
import { ALL_CUSTOMERS, canUse, type RetailScreen } from './permissions';

// JUSTIFICATION-A3: issue #1889 needs one control shared by two pages (what the stock is worth, who owes) that no existing file
// holds; it is the smallest shape that keeps each view's own screen, rights and address.
//
// One page, its views chosen in ONE control in the title row (issue #1889). Each view is the page that answered the question one way
// before, drawn as it was, at its own address under the page's, so Back, a shared link, the offline copy and the shop picker keep
// working per view. A person who may use only one view sees no control. VIEWS_OF in permissions.ts says which screens make a page.

export interface PageView {
  value: string;
  label: string;
  hint: string;
  /** The screen whose rights open this view. */
  screen: RetailScreen;
  /** The view's address. */
  href: string;
}

export const WORTH_VIEWS: readonly PageView[] = [
  { value: 'shop', label: 'By shop or kind', hint: 'Each shop, then its kinds of items, with the profit made', screen: 'evaluation', href: '/staff/retail/evaluation' },
  { value: 'item', label: 'By item', hint: 'Every item at buying price and at selling price', screen: 'valuation', href: '/staff/retail/evaluation/items' },
];

/** Customers who owe: By customer and By sale are the two ways Credit sales listed (`show`), By how late was Credit control. */
export const OWE_VIEWS: readonly PageView[] = [
  { value: 'customer', label: 'By customer', hint: 'Who owes, how much and how late, the latest first', screen: 'creditSales', href: '/staff/retail/credit-sales?show=buyers' },
  { value: 'sale', label: 'By sale', hint: 'Each sale on credit: still owing, overdue or paid', screen: 'creditSales', href: '/staff/retail/credit-sales?show=owing' },
  { value: 'late', label: 'By how late', hint: 'What is owed by weeks late, and the payments received', screen: 'creditControl', href: '/staff/retail/credit-sales/late' },
];

// JUSTIFICATION-A3: issue #1889 keeps three pages whole beside the views of who owes; these rows are the one way to them from the page.
/** A page kept whole beside a view (STEP_OF in permissions.ts): its own address, rights and name. */
export interface PageStep { screen: RetailScreen; href: string; label: string; hint: string }

/** Under By customer: the customers' own list, and their accounts with limits and terms. */
export const CUSTOMER_STEPS: readonly PageStep[] = [
  { screen: 'buyers', href: '/staff/retail/catalogue/buyers', label: ALL_CUSTOMERS, hint: 'Add a customer, change a phone or a price list' },
  { screen: 'customerAccounts', href: '/staff/retail/accounts', label: 'Customer accounts', hint: 'Credit limits and terms, also of customers who owe nothing' },
];

/** Under By how late: every customer by how late, to search and to export. */
export const LATE_STEPS: readonly PageStep[] = [
  { screen: 'customerAgeing', href: '/staff/retail/customer-ageing', label: 'Customer ageing', hint: 'Every customer who owes by how late, to search and export' },
];

/** The steps the person may open, one row each; nothing when none. */
export function StepRows({ steps }: { steps: readonly PageStep[] }) {
  const { me } = useStaff();
  const router = useRouter({ warn: false });
  const shown = steps.filter((s) => canUse(me, s.screen));
  if (shown.length === 0) return null;
  return <RowList label="More on who owes">{shown.map((s) => <ListRow key={s.href} title={s.label} meta={s.hint} onClick={() => void router?.navigate({ href: s.href })} />)}</RowList>;
}

/** The views of a page the person may use, in order. */
export function viewsFor(me: Parameters<typeof canUse>[0], views: readonly PageView[]): PageView[] {
  return views.filter((v) => canUse(me, v.screen));
}

/**
 * The control of the views, for a page's title row. `onPick` answers true when the page changes the view itself (two views at one
 * address); otherwise the view's address opens.
 */
export function ViewPick({ views, now, onPick }: { views: readonly PageView[]; now: string; onPick?: (value: string) => boolean }) {
  const { me } = useStaff();
  const router = useRouter({ warn: false });
  const usable = viewsFor(me, views);
  if (usable.length < 2) return null;
  const pick = (value: string) => {
    if (value === now || onPick?.(value)) return;
    const view = usable.find((v) => v.value === value);
    if (view) void router?.navigate({ href: view.href });
  };
  return <PickMenu title="View" tour="page-views" picks={usable} value={now} onPick={pick} />;
}
