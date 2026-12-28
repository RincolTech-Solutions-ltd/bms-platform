import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import type { Me } from '../../../api/client';
import { retail } from '../../../api/retail';
import { Card } from '../../../app/ui/ListRow';
import { useStaff } from '../context';
import { canUse, holds, showRetail } from './permissions';
import { ScreenLink } from './screen-link';
import { isActivationName } from './shop-names';

// The first step of a new shop (issue #615, and the first day of #1153). A new business opened Sell, searched, found nothing and
// had to ask on WhatsApp how to add items; a trial owner later said she could not start without training. So while the business
// has no item at all, Retail, Home and Sell show one card with one action: Add your first item (Quick add, issue #632). Adding many
// at once is the one plain link beside it. Once there is an item and no sale yet, Retail and Home show Record your first sale. Anyone
// who cannot add items is told to ask the owner. The read is one page of the catalogue, every item switched on or off, under the
// catalogue's own cache key, so adding an item anywhere moves the card on. ADR-180: nothing optional (the set-up checklist, the
// welcome tour) comes before the first sale. Slice 3 (ADR-182): a business as activation makes it must name its shop(s) before
// anything else on its retail pages; the staff shell shows the step in place of the page (`NameYourShop`, retail/name-your-shop.tsx).

export const NO_ITEMS_YET = 'Add the things you sell, with their prices. Then you can sell them.';
export const ASK_OWNER_ITEMS = 'Ask the owner to add the items first.';
export const FIRST_ITEM = 'Add your first item';
export const FIRST_SALE = 'Record your first sale';
export const FIRST_SALE_TEXT = 'Your items are in. Sell one and it shows in your figures.';

/**
 * The step a new shop is on: naming its shop(s) (`shop` for someone who may manage branches, `shop-ask` for anyone else), its first
 * item, its first sale, or none (done, or not a shop this person runs).
 */
export type FirstStep = 'shop' | 'shop-ask' | 'item' | 'sale' | null;

/**
 * True for a business as activation makes it (issue #1153 slice 3, ADR-182): its only open branch is its head office, still called
 * Head Office. A business with any other branch (a shop or a store), or whose head office was renamed into its shop (as the step
 * does on a plan with room for one branch, or by hand), is past it. Read from the person's own profile.
 */
export function onlyUnnamedHeadOffice(me: Me): boolean {
  const list = me.branches ?? [];
  return list.length > 0 && list.every((b) => b.is_head_office === true && isActivationName(b.name));
}

/**
 * True for a business whose work is the shop: the retail module on and no lending (review of #1191). A lending business, or one with
 * both, is never held by the step, whatever its branches and catalogue: such businesses run with one branch called Head Office and
 * no item. An older profile that does not list the modules is not held either.
 */
export const retailBusiness = (me: Me): boolean => (me.modules ?? []).includes('retail') && !(me.modules ?? []).includes('lending');

/** True for someone who names the shops: whoever may manage branches (the owner holds it). */
export const namesShops = (me: Me): boolean => holds(me, 'core.branches.manage');

/** Kept once this person has seen a sale on this device, so the check is never asked again (per business host, per person). */
const soldKey = (userId: string | undefined) => (userId ? `bms.firstSale.${userId}` : null);

export function soldBefore(userId: string | undefined): boolean {
  const key = soldKey(userId);
  if (!key) return false;
  try {
    return window.localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

function rememberSold(userId: string | undefined): void {
  const key = soldKey(userId);
  if (!key) return;
  try {
    window.localStorage.setItem(key, '1');
  } catch {
    // Blocked storage: the check is asked again next time, nothing else.
  }
}

/**
 * The first step of `me`'s shop, and whether it is still being read. Takes `me` rather than the staff context, so the staff shell
 * can ask it before it provides the context (it holds the set-up checklist and the welcome tour while a step is open, ADR-180).
 * A read that fails is no step: the shop is never held back by an answer it did not get.
 */
export function useFirstStep(me: Me | undefined): { step: FirstStep; pending: boolean } {
  const reads = me !== undefined && showRetail(me) && holds(me, 'retail.stock.read');
  const items = useQuery({
    queryKey: ['retail', 'catalogue', 'first-items'],
    queryFn: ({ signal }) => retail.listCatalogue({ signal }),
    enabled: reads,
    staleTime: 60_000,
  });
  const noItems = items.data !== undefined && (items.data.items ?? []).length === 0;
  const hasItems = items.data !== undefined && !noItems;
  const known = soldBefore(me?.user_id);
  // Only someone who may record a sale and read the sales is shown the first sale step; the read is one page of completed sales.
  const asksSale = reads && hasItems && !known && me !== undefined && canUse(me, 'sale') && holds(me, 'retail.sale.read');
  const sales = useQuery({
    queryKey: ['retail', 'sales', 'first-sale'],
    queryFn: async ({ signal }) => ((await retail.listSales({ status: 'completed', signal })).items ?? []).length > 0,
    enabled: asksSale,
    staleTime: 60_000,
  });
  useEffect(() => {
    if (sales.data === true) rememberSold(me?.user_id);
  }, [sales.data, me?.user_id]);
  // A business with no item has no sale either: a sale needs an item, and items are switched off, never deleted.
  const shopStep: FirstStep = me !== undefined && retailBusiness(me) && onlyUnnamedHeadOffice(me) ? (namesShops(me) ? 'shop' : 'shop-ask') : null;
  const step: FirstStep = noItems ? (shopStep ?? 'item') : asksSale && sales.data === false ? 'sale' : null;
  // Waiting for the network (offline, the read paused) is no answer to wait for either.
  const pending = (reads && items.isPending && items.fetchStatus === 'fetching') || (asksSale && sales.isPending && sales.fetchStatus === 'fetching');
  return { step, pending };
}

/** True only once the catalogue has answered with no item at all; false while it loads, fails or holds one. */
export function useNoItemsYet(): boolean {
  const { me } = useStaff();
  const { step } = useFirstStep(me);
  return step === 'shop' || step === 'shop-ask' || step === 'item';
}

/**
 * The card of the shop's first step. `sale` also shows Record your first sale once there is an item (Retail and Home); Sell leaves
 * it out, since the person is already on the sale.
 */
export function FirstItemsCard({ sale = false }: { sale?: boolean }) {
  const { me } = useStaff();
  const { step } = useFirstStep(me);
  // Naming the shop is the staff shell's guard (NameYourShop), drawn in place of the page; no card here.
  if (step === 'sale' && sale) {
    return (
      <Card title={FIRST_SALE}>
        <div className="stack" data-testid="first-sale">
          <p>{FIRST_SALE_TEXT}</p>
          <ScreenLink screen="sale" to="/staff/retail/sale" action>Record a sale</ScreenLink>
        </div>
      </Card>
    );
  }
  if (step !== 'item') return null;
  // Adding needs Quick add, the Items screen or the import, not only the catalogue permission: a manager who can open none is told
  // to ask, never left with the card's words and no action (review of #616). The first that may open is the one primary action.
  const manages = holds(me, 'retail.catalogue.manage');
  const first = !manages ? null : canUse(me, 'quickAdd') ? 'quickAdd' : canUse(me, 'products') ? 'products' : canUse(me, 'importer') ? 'importer' : null;
  return (
    <Card title={FIRST_ITEM}>
      <p data-testid="first-items-text">{NO_ITEMS_YET}</p>
      {first ? (
        <div className="stack" data-testid="first-items-actions">
          {first === 'quickAdd' && <ScreenLink screen="quickAdd" to="/staff/retail/quick-add" action>{FIRST_ITEM}</ScreenLink>}
          {first === 'products' && <ScreenLink screen="products" to="/staff/retail/catalogue/products" action>{FIRST_ITEM}</ScreenLink>}
          {/* Issue #870: a whole shop's list, typed or pasted; a plain row, never a second primary. */}
          {first === 'importer' ? (
            <ScreenLink screen="importer" to="/staff/retail/catalogue/import" action>Add many at once</ScreenLink>
          ) : (
            <ScreenLink screen="importer" to="/staff/retail/catalogue/import">Add many at once</ScreenLink>
          )}
        </div>
      ) : (
        <p className="hint" data-testid="first-items-ask">{ASK_OWNER_ITEMS}</p>
      )}
    </Card>
  );
}
