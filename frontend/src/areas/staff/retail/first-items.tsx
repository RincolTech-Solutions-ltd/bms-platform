import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useState } from 'react';
import { type AdminBranch, BranchesError, branches } from '../../../api/branches';
import type { Me } from '../../../api/client';
import { retail } from '../../../api/retail';
import { BusyButton } from '../../../app/ui/BusyButton';
import { Field, FieldsNeededNote, focusFirstMissing } from '../../../app/ui/Field';
import { Card } from '../../../app/ui/ListRow';
import { KIND_FLAGS } from '../branches/state';
import { useStaff } from '../context';
import { canUse, holds, showRetail } from './permissions';
import { ScreenLink } from './screen-link';

// The first step of a new shop (issue #615, and the first day of #1153). A new business opened Sell, searched, found nothing and
// had to ask on WhatsApp how to add items; a trial owner later said she could not start without training. So while the business
// has no item at all, Retail, Home and Sell show one card with one action: Add your first item (Quick add, issue #632). Adding many
// at once is the one plain link beside it. Once there is an item and no sale yet, Retail and Home show Record your first sale. Anyone
// who cannot add items is told to ask the owner. The read is one page of the catalogue, every item switched on or off, under the
// catalogue's own cache key, so adding an item anywhere moves the card on. ADR-180: nothing optional (the set-up checklist, the
// welcome tour) comes before the first sale. Slice 3 (ADR-182): a business made with only its head office first names its shop,
// so the owner's first goods go into a shop and not into Head Office; on a plan with room for one branch, Head Office becomes it.

export const NO_ITEMS_YET = 'Add the things you sell, with their prices. Then you can sell them.';
export const ASK_OWNER_ITEMS = 'Ask the owner to add the items first.';
export const FIRST_ITEM = 'Add your first item';
export const FIRST_SALE = 'Record your first sale';
export const FIRST_SALE_TEXT = 'Your items are in. Sell one and it shows in your figures.';
export const SHOP_FIRST = 'What is your shop called?';
export const SHOP_FIRST_TEXT = 'Your items and sales go in your shop.';
export const ADD_SHOP = 'Add my shop';

/** The step a new shop is on: naming its shop, its first item, its first sale, or none (done, or not a shop this person runs). */
export type FirstStep = 'shop' | 'item' | 'sale' | null;

/** The name activation gives the head office (`ApplicationService.activate`). */
export const HEAD_OFFICE_NAME = 'Head Office';

const isActivationName = (name: string | undefined) => (name ?? '').trim().toLowerCase() === HEAD_OFFICE_NAME.toLowerCase();

/**
 * True for the owner of a business as activation makes it (issue #1153 slice 3, ADR-182): its only open branch is its head office,
 * still called Head Office. A business with any other branch (a shop or a store), or whose head office was renamed into its shop
 * (as Add my shop does on a plan with room for one branch), never asks; nor does anyone but the owner.
 */
export function asksForShop(me: Me): boolean {
  const list = me.branches ?? [];
  return (
    me.is_owner === true &&
    holds(me, 'core.branches.manage') &&
    list.length > 0 &&
    list.every((b) => b.is_head_office === true && isActivationName(b.name))
  );
}

/** Kept once this person has seen a sale on this device, so the check is never asked again (per business host, per person). */
const soldKey = (userId: string | undefined) => (userId ? `bms.firstSale.${userId}` : null);

function soldBefore(userId: string | undefined): boolean {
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
  const step: FirstStep = noItems ? (me !== undefined && asksForShop(me) ? 'shop' : 'item') : asksSale && sales.data === false ? 'sale' : null;
  // Waiting for the network (offline, the read paused) is no answer to wait for either.
  const pending = (reads && items.isPending && items.fetchStatus === 'fetching') || (asksSale && sales.isPending && sales.fetchStatus === 'fetching');
  return { step, pending };
}

/** True only once the catalogue has answered with no item at all; false while it loads, fails or holds one. */
export function useNoItemsYet(): boolean {
  const { me } = useStaff();
  const { step } = useFirstStep(me);
  return step === 'shop' || step === 'item';
}

/**
 * The shop's name and where it is, with one action, Add my shop (ADR-182). With room on the plan it adds the branch as a Shop (sells
 * and keeps stock, ADR-048) through the branches page's own call, then, when the head office still keeps goods, switches that off
 * through the same call as the branches page (ADR-041); the server refuses it while anything is held there, which leaves Head Office
 * as it was and never stops the shop. When the plan has no room for another branch (the server's `plan_limit_reached`, the common
 * case on a one-branch plan), the head office itself becomes the shop: renamed, its place set when given, and kept stocking and
 * selling. `onAdded` gets the shop's branch once it is made.
 */
function ShopFirstCard({ me, onAdded }: { me: Me; onAdded: (branchId: string) => void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [location, setLocation] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const nameProblem = name.trim() === '' ? 'Type the name of your shop.' : isActivationName(name) ? 'Give your shop its own name.' : null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setSent(true);
    if (nameProblem) {
      focusFirstMissing(e.currentTarget as HTMLFormElement);
      return;
    }
    if (busy) return;
    // toast-exempt: said elsewhere: the branch switch says "You are now in <shop>" and the card moves on to the first item
    setBusy(true);
    setRefusal(null);
    const office = (me.branches ?? []).find((b) => b.is_head_office);
    // The version is the server's, so the head office is read again rather than taken from the profile.
    const freshOffice = async () => (office ? (await branches.list()).find((b) => b.id === office.id) : undefined);
    try {
      let shop: AdminBranch;
      try {
        shop = await branches.create({ name: name.trim(), location: location.trim() || undefined, ...KIND_FLAGS.shop });
        if (office && office.stocks_goods !== false && office.sells_goods !== false) {
          try {
            const fresh = await freshOffice();
            if (fresh && fresh.stocks_goods !== false) await branches.setStocking(fresh, false);
          } catch {
            // Head Office keeps goods as before (something is held there, or no answer): the shop is made all the same.
          }
        }
      } catch (err) {
        // No room on the plan for a second branch: the head office becomes the shop, and keeps stocking and selling.
        if (!(err instanceof BranchesError && err.code === 'plan_limit_reached')) throw err;
        const fresh = await freshOffice();
        if (!fresh) throw err;
        shop = await branches.update(fresh, { name: name.trim(), ...(location.trim() ? { location: location.trim() } : {}), ...KIND_FLAGS.shop });
      }
      // Pickers, defaults and stock lists follow the branch list, as on the branches page.
      await queryClient.invalidateQueries({ queryKey: ['me'] });
      void queryClient.invalidateQueries({ queryKey: ['staff-branches'] });
      void queryClient.invalidateQueries({ queryKey: ['setup-branches'] });
      void queryClient.invalidateQueries({ queryKey: ['retail', 'stocked-branches'] });
      if (shop.id) onAdded(shop.id);
    } catch (err) {
      setRefusal(err instanceof Error ? err.message : 'Could not add the shop.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title={SHOP_FIRST}>
      <form className="stack" aria-label={SHOP_FIRST} data-testid="shop-first" noValidate onSubmit={(e) => void submit(e)}>
        <p>{SHOP_FIRST_TEXT}</p>
        <FieldsNeededNote />
        <Field label="Name" required value={name} maxLength={200} autoComplete="off" error={nameProblem} showError={sent} onChange={(e) => setName(e.target.value)} />
        <Field label="Where is it?" hint="A street, a market or a town. You can leave it empty." value={location} maxLength={200} onChange={(e) => setLocation(e.target.value)} />
        {refusal && <p role="alert" className="alert alert-danger">{refusal}</p>}
        <BusyButton type="submit" className="rt-primary" busy={busy}>
          {ADD_SHOP}
        </BusyButton>
      </form>
    </Card>
  );
}

/**
 * The card of the shop's first step. `sale` also shows Record your first sale once there is an item (Retail and Home); Sell leaves
 * it out, since the person is already on the sale.
 */
export function FirstItemsCard({ sale = false }: { sale?: boolean }) {
  const { me, chooseBranch } = useStaff();
  const { step } = useFirstStep(me);
  // The shop just added becomes the branch in use once the profile lists it, so the branch is never chosen before it is known.
  const [made, setMade] = useState<string | null>(null);
  const listed = made !== null && (me.branches ?? []).some((b) => b.id === made);
  useEffect(() => {
    if (!made || !listed) return;
    setMade(null);
    chooseBranch?.(made);
  }, [made, listed, chooseBranch]);
  if (step === 'shop') return <ShopFirstCard me={me} onAdded={setMade} />;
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
