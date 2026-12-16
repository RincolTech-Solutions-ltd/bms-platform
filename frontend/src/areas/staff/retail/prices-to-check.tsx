import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, createLazyRoute, useRouterState } from '@tanstack/react-router';
import { useState, type FormEvent } from 'react';
import { retail, type PriceToCheck } from '../../../api/retail';
import { ActionBar } from '../../../app/ui/ActionBar';
import { BusyButton } from '../../../app/ui/BusyButton';
import { EmptyState } from '../../../app/ui/EmptyState';
import { Hint } from '../../../app/ui/Hint';
import { Card, RowChevron } from '../../../app/ui/ListRow';
import { SkeletonList } from '../../../components/states';
import { icons } from '../../../components/icons';
import { useStaff } from '../context';
import { PRICES_TO_CHECK, PRICE_EDIT, canUse, holds } from './permissions';
import { Gate, Money, Problem, money, useProfitAccess } from './ui';

// Prices to check (issue #1145, ADR-171, FR-RET-122). When stock comes in at a higher buying price, an item's selling price can
// fall below its cost or under the owner's minimum profit (issue #1064). Buy stock's done screen shows one tinted note with the
// count and a Check prices button; this page lists the items, each with a suggested price (the old margin kept, never below the
// minimum, rounded up to the shop's usual price ending), and Update prices sends each chosen one through the one audited price
// change, POST /retail/products/{id}/prices, as a price change on the item does. Nothing else writes a price here.

/** The most items one ask names; more and the whole list is read and kept to these items here. */
export const MAX_ASK = 100;

/** The reason each change is kept under in the item's price history (ADR-148: needed while the owner asks for reasons). */
export const CHANGE_REASON = 'Cost went up';

/** The one line of the note: how many items now sell too low. */
export function checkWords(count: number): string {
  return count === 1 ? '1 item now sells below its cost or minimum profit.' : `${count} items now sell below their cost or minimum profit.`;
}

/** The muted line of a row: the price now and why it is listed, and the cost for whoever may see it. */
export function rowWords(row: PriceToCheck, showCost: boolean): string {
  const why = row.reason === 'below_cost' ? 'below its cost' : 'under the minimum profit';
  const cost = showCost && row.cost_minor !== undefined ? ` Cost ${money(row.cost_minor)}.` : '';
  return `Now ${money(row.sell_minor ?? 0)}, ${why}.${cost}`;
}

/** The items to check, only `productIds` when there are any (the items of one delivery). */
export function usePricesToCheck(productIds: string[], enabled: boolean) {
  const ids = [...new Set(productIds)].sort();
  return useQuery({
    queryKey: ['retail', 'prices-to-check', ids],
    queryFn: async () => {
      if (ids.length <= MAX_ASK) return retail.pricesToCheck(ids);
      const wanted = new Set(ids);
      return (await retail.pricesToCheck()).filter((r) => wanted.has(r.product_id ?? ''));
    },
    enabled,
  });
}

/** The tinted note of a done screen: the count and one button to the list, for whoever may change prices; nothing otherwise. */
export function PricesToCheckNote({ productIds }: { productIds: string[] }) {
  const { me } = useStaff();
  const allowed = holds(me, PRICE_EDIT);
  const rows = usePricesToCheck(productIds, allowed && productIds.length > 0);
  const count = rows.data?.length ?? 0;
  if (!allowed || count === 0) return null;
  return <PriceCheckAlert count={count} productIds={productIds} />;
}

export function PriceCheckAlert({ count, productIds }: { count: number; productIds: string[] }) {
  return (
    <div role="note" className="alert alert-warning price-check-alert" data-tour="price-check-alert">
      <span className="price-check-icon">{icons.warning}</span>
      <p>{checkWords(count)}</p>
      <Link className="btn" to="/staff/retail/prices-to-check" search={{ items: productIds.join(',') } as never}>
        Check prices
      </Link>
    </div>
  );
}

/** The words when some prices could not be changed: the item changed meanwhile, so it is listed again with a fresh suggestion. */
export function notChangedWords(names: string[]): string {
  const list = names.join(', ');
  return names.length === 1
    ? `The price of ${list} was not changed. It changed while you were looking, so check it again.`
    : `${names.length} prices were not changed: ${list}. They changed while you were looking, so check them again.`;
}

/** The list with a tick on each row and one Update button; nothing is fetched here. */
export function PricesToCheckList({ rows, showCost, busy, problem, onUpdate }: {
  rows: PriceToCheck[];
  showCost: boolean;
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
                  <span className="list-row-meta">{rowWords(r, showCost)}</span>
                </span>{' '}
                <span className="list-row-amount">
                  <span className="visually-hidden">New price </span>
                  <Money minor={r.suggested_sell_minor ?? 0} />
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      </Card>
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
  const showCost = useProfitAccess();
  const { items } = useRouterState({ select: (state) => state.location.search }) as { items?: string };
  const ids = (items ?? '').split(',').filter((x) => x !== '');
  const rows = usePricesToCheck(ids, canUse(me, 'pricesToCheck'));
  const queryClient = useQueryClient();
  const [problem, setProblem] = useState<string | null>(null);
  const update = useMutation({
    // One price change per item, one after the other, each the item's own audited change under its version; one that fails (the
    // item changed meanwhile) leaves the others done.
    mutationFn: async (chosen: PriceToCheck[]) => {
      const failed: string[] = [];
      let done = 0;
      for (const r of chosen) {
        try {
          await retail.editPrices(r.product_id ?? '', r.version ?? 1, { sell_minor: r.suggested_sell_minor, reason: CHANGE_REASON });
          done += 1;
        } catch {
          failed.push(r.description ?? r.code ?? 'an item');
        }
      }
      return { done, failed };
    },
    onSuccess: ({ failed }) => {
      setProblem(failed.length > 0 ? notChangedWords(failed) : null);
      void queryClient.invalidateQueries({ queryKey: ['retail'] });
    },
    meta: { success: ({ done }: { done: number }) => (done === 0 ? null : done === 1 ? '1 price updated' : `${done} prices updated`) },
  });
  const list = rows.data ?? [];
  return (
    <Gate screen="pricesToCheck" title={PRICES_TO_CHECK}>
      <Hint tour="prices-check-intro" full>
        Items that now sell below their cost or the minimum profit. The new price on the right keeps the profit you made before the
        cost went up.
      </Hint>
      {ids.length > 0 && (
        <Link className="link-row" to="/staff/retail/prices-to-check">
          These are the items you just bought. Show every item to check<RowChevron />
        </Link>
      )}
      {rows.isPending && <SkeletonList label="Loading the prices to check" />}
      <Problem error={rows.error} />
      {rows.data && list.length === 0 && (
        <>
          {problem && <Problem error={new Error(problem)} />}
          <EmptyState text={ids.length > 0 ? 'The prices of these items cover their cost and minimum profit.' : 'No prices to check. Every item sells above its cost and minimum profit.'} />
        </>
      )}
      {list.length > 0 && (
        <PricesToCheckList
          key={list.map((r) => `${r.product_id}:${r.version}`).join(',')}
          rows={list}
          showCost={showCost}
          busy={update.isPending}
          problem={problem}
          onUpdate={(chosen) => update.mutate(chosen)}
        />
      )}
    </Gate>
  );
}

export const Route = createLazyRoute('/staff/retail/prices-to-check')({ component: PricesToCheckPage });
