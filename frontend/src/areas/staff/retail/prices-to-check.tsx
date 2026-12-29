import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, createLazyRoute, useRouterState } from '@tanstack/react-router';
import { useState, type FormEvent } from 'react';
import { retail, type PriceToCheck } from '../../../api/retail';
import { clashOf } from '../../../api/retail-errors';
import { ActionBar } from '../../../app/ui/ActionBar';
import { BusyButton } from '../../../app/ui/BusyButton';
import { EmptyState } from '../../../app/ui/EmptyState';
import { Card, RowChevron } from '../../../app/ui/ListRow';
import { useStillHere } from '../../../app/ui/still-here';
import { SkeletonList } from '../../../components/states';
import { icons } from '../../../components/icons';
import { useStaff } from '../context';
import { newIdempotencyKey } from './idempotency';
import { PRICES_TO_CHECK, canUse } from './permissions';
import { failureTeller, notSavedWords } from './toast';
import { Gate, Money, Problem } from './ui';

// Prices to check (issue #1145, ADR-171, FR-RET-122). When stock comes in at a higher buying price, an item's selling price can
// fall below its cost or under the owner's minimum profit (issue #1064). Buy stock's done screen and the goods received page show
// one tinted note with how many items that delivery made too cheap and a Check prices button; this page lists them, each with a
// suggested price (the margin from before the rise kept, never below the minimum, rounded up to the shop's usual price ending),
// and Update prices sends each chosen one through the one audited price change, POST /retail/products/{id}/prices, as a price
// change on the item does. Nothing else writes a price here. The list is cost figures, so it needs retail.profit.read as well as
// retail.price.edit (ADR-171 decision 3); without both, no note and no page.

/** The reason each change is kept under in the item's price history (ADR-148: needed while the owner asks for reasons). */
export const CHANGE_REASON = 'Cost went up';

/** The one line of the note: how many items now sell too low. */
export function checkWords(count: number): string {
  return count === 1 ? '1 item now sells below its cost or minimum profit.' : `${count} items now sell below their cost or minimum profit.`;
}

/** The muted line of a row: why it is listed. The price now, the new one and the cost are figures of their own (issue #1409). */
export function rowWords(row: PriceToCheck): string {
  const sell = row.sell_minor ?? 0;
  const cost = row.cost_minor ?? 0;
  return sell === cost ? 'Sold at its cost' : sell < cost ? 'Sold below its cost' : 'Under the minimum profit';
}

/** The items to check; only those whose cost the purchase or goods receipt `deliveryId` raised, when given. */
export function usePricesToCheck(deliveryId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['retail', 'prices-to-check', deliveryId ?? null],
    queryFn: () => retail.pricesToCheck(deliveryId),
    enabled,
  });
}

/** The tinted note of a done screen: how many items this delivery made too cheap and one button to them; nothing otherwise. */
export function PricesToCheckNote({ deliveryId }: { deliveryId: string }) {
  const { me } = useStaff();
  const allowed = canUse(me, 'pricesToCheck');
  const rows = usePricesToCheck(deliveryId, allowed);
  const count = rows.data?.length ?? 0;
  if (!allowed || count === 0) return null;
  return <PriceCheckAlert count={count} deliveryId={deliveryId} />;
}

export function PriceCheckAlert({ count, deliveryId }: { count: number; deliveryId: string }) {
  return (
    <div role="note" className="alert alert-warning price-check-alert" data-tour="price-check-alert">
      <span className="price-check-icon">{icons.warning}</span>
      <p>{checkWords(count)}</p>
      <Link className="btn" to="/staff/retail/prices-to-check" search={{ delivery: deliveryId } as never}>
        Check prices
      </Link>
    </div>
  );
}

/** The words when some prices could not be changed because the item changed meanwhile: it is listed again, fresh. */
export function notChangedWords(names: string[]): string {
  const list = names.join(', ');
  return names.length === 1
    ? `The price of ${list} was not changed. It changed while you were looking, so check it again.`
    : `${names.length} prices were not changed: ${list}. They changed while you were looking, so check them again.`;
}

/** What one press of Update prices came to: how many were changed, which changed meanwhile, and any other refusal in its own words. */
export interface UpdateResult {
  done: number;
  changed: string[];
  refused: string[];
  /** Each price not changed, as it is said once the list has left the screen. */
  told: string[];
}

/** The red line under the list after a press: the items somebody changed meanwhile (`clashOf`); anything else says its own words. */
export function updateProblem({ changed, refused }: UpdateResult): string | null {
  const lines = [...(changed.length > 0 ? [notChangedWords(changed)] : []), ...refused];
  return lines.length > 0 ? lines.join(' ') : null;
}

/**
 * One price change per item, one after the other, each the item's own audited change under its version and with its own
 * Idempotency-Key for this press (ADR-152), so a press sent twice changes nothing twice. One that fails leaves the others done.
 */
export async function updatePrices(chosen: PriceToCheck[]): Promise<UpdateResult> {
  const result: UpdateResult = { done: 0, changed: [], refused: [], told: [] };
  for (const r of chosen) {
    const name = r.description ?? r.code ?? 'an item';
    const key = newIdempotencyKey();
    try {
      await retail.editPrices(r.product_id ?? '', r.version ?? 1, { sell_minor: r.suggested_sell_minor, reason: CHANGE_REASON }, key);
      result.done += 1;
    } catch (e) {
      result.told.push(notSavedWords(`The new price of ${name}`, e, key));
      if (clashOf(e) === 'changed') result.changed.push(name);
      else result.refused.push(`${name}: ${e instanceof Error ? e.message : 'the price was not changed.'}`);
    }
  }
  return result;
}

/** The list with a tick on each row and one Update button; nothing is fetched here. */
export function PricesToCheckList({ rows, busy, problem, onUpdate }: {
  rows: PriceToCheck[];
  busy: boolean;
  problem?: string | null;
  onUpdate: (chosen: PriceToCheck[]) => void;
}) {
  const [left, setLeft] = useState<Set<string>>(() => new Set());
  const [none, setNone] = useState(false);
  const chosen = rows.filter((r) => !left.has(r.product_id ?? ''));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (chosen.length === 0) {
      setNone(true);
      return;
    }
    setNone(false);
    onUpdate(chosen);
  };
  const toggle = (id: string, on: boolean) =>
    setLeft((was) => {
      const next = new Set(was);
      if (on) next.delete(id);
      else next.add(id);
      return next;
    });
  return (
    <form aria-label={PRICES_TO_CHECK} onSubmit={submit} noValidate>
      <Card>
      <ul className="row-list price-check-list" aria-label="Items and their new prices" data-tour="prices-check-list">
        {rows.map((r) => {
          const id = r.product_id ?? '';
          return (
            <li key={id}>
              <label className="list-row price-check-row">
                <input type="checkbox" checked={!left.has(id)} onChange={(e) => toggle(id, e.target.checked)} />
                <span className="list-row-text">
                  <span className="list-row-title">{r.description}</span>{' '}
                  <span className="list-row-meta">{rowWords(r)}</span>
                </span>{' '}
                <span className="price-check-figures">
                  <span><span className="price-check-label">Now</span>{' '}<Money minor={r.sell_minor ?? 0} /></span>{' '}
                  <span><span className="price-check-label">New price</span>{' '}<strong><Money minor={r.suggested_sell_minor ?? 0} /></strong></span>{' '}
                  <span><span className="price-check-label">Buying price</span>{' '}<Money minor={r.cost_minor ?? 0} /></span>
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      </Card>
      <p className="muted">Each item&apos;s own price is checked. Pack prices are not checked yet.</p>
      {none && <p role="alert" className="alert alert-danger">Tick at least one item to change its price.</p>}
      <Problem error={problem ? new Error(problem) : null} />
      <ActionBar>
        <BusyButton busy={busy} type="submit" className="rt-primary" data-tour="prices-check-update">
          {chosen.length === 1 ? 'Update 1 price' : `Update ${chosen.length} prices`}
        </BusyButton>
      </ActionBar>
    </form>
  );
}

export function PricesToCheckPage() {
  const { me } = useStaff();
  const { delivery } = useRouterState({ select: (state) => state.location.search }) as { delivery?: string };
  const deliveryId = delivery && delivery !== '' ? delivery : undefined;
  const rows = usePricesToCheck(deliveryId, canUse(me, 'pricesToCheck'));
  const queryClient = useQueryClient();
  const [problem, setProblem] = useState<string | null>(null);
  const stillHere = useStillHere();
  // key-exempt: each price goes under a key of its own, and updatePrices asks for that key when it is refused
  const update = useMutation({
    mutationFn: updatePrices,
    onMutate: failureTeller,
    onSuccess: (result, _chosen, tell) => {
      if (!stillHere()) result.told.forEach(tell);
      setProblem(updateProblem(result));
      void queryClient.invalidateQueries({ queryKey: ['retail'] });
    },
    meta: { success: ({ done }: UpdateResult) => (done === 0 ? null : done === 1 ? '1 price updated' : `${done} prices updated`), what: 'The change to the prices' },
  });
  const list = rows.data ?? [];
  // ADR-169: the list alone; the way to every item to check is a link row under it.
  const everyItem = deliveryId && (
    <Link className="link-row" to="/staff/retail/prices-to-check">
      Show every item to check<RowChevron />
    </Link>
  );
  return (
    <Gate screen="pricesToCheck" title={PRICES_TO_CHECK}>
      {rows.isPending && <SkeletonList label="Loading the prices to check" />}
      <Problem error={rows.error} />
      {rows.data && list.length === 0 && (
        <>
          {problem && <Problem error={new Error(problem)} />}
          <EmptyState text={deliveryId ? 'The prices of these items cover their cost and minimum profit.' : 'No prices to check. Every item sells above its cost and minimum profit.'} />
        </>
      )}
      {list.length > 0 && (
        <PricesToCheckList
          key={list.map((r) => `${r.product_id}:${r.version}`).join(',')}
          rows={list}
          busy={update.isPending}
          problem={problem}
          onUpdate={(chosen) => update.mutate(chosen)}
        />
      )}
      {everyItem}
    </Gate>
  );
}

export const Route = createLazyRoute('/staff/retail/prices-to-check')({ component: PricesToCheckPage });
