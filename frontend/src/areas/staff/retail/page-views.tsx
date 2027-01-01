import { useRouter } from '@tanstack/react-router';
import { PickMenu } from '../../../app/ui/PickMenu';
import { useStaff } from '../context';
import { canUse, type RetailScreen } from './permissions';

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
