import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { retail } from '../../../api/retail';
import { type MinimumSuggestion, type MinimumSuggestions, type QuietItem, type QuietItems, sellingStockApi } from '../../../api/selling-stock';
import { parseLevel, showLevel, stockMinimumApi } from '../../../api/stock-minimum';
import { BusyButton } from '../../../app/ui/BusyButton';
import { showDate } from '../../../app/ui/DateField';
import { EmptyState, SkeletonList } from '../../../components/states';
import { useStaff } from '../context';
import { holds } from './permissions';
import { ItemPageLink, Problem } from './ui';

// Issue #1289 (ADR-203): the low stock badge counts only items that sold at the shop within the selling window. These are the
// two lists that go with it on My stock. Not selling lately: the quiet items, with their stock, to hide until they sell again
// or to retire (switch off). Suggested minimums: about a week of sales for each selling item, at least 1, to accept all at once,
// one at a time, or edit; a level the owner typed is never suggested over.

const quietKey = (branchId: string) => ['retail', 'not-selling', branchId];
const suggestionsKey = (branchId: string) => ['retail', 'minimum-suggestions', branchId];

/** "3", "2.5 kg": a quantity with its unit, without trailing zeros. */
function qtyWords(qty: string | undefined, unit: string | undefined): string {
  const n = showLevel(qty ?? '0') || '0';
  return unit ? `${n} ${unit}` : n;
}

/** The last day an item sold, in words, or that it never sold here. */
function lastSoldWords(day: string | undefined): string {
  return day ? `Last sold ${showDate(day)}` : 'Never sold here';
}

export function NotSellingList({ branchId }: { branchId: string }) {
  const { me } = useStaff();
  const queryClient = useQueryClient();
  const key = quietKey(branchId);
  const list = useQuery({ queryKey: key, queryFn: () => sellingStockApi.quiet(branchId) });
  const [asking, setAsking] = useState<string | null>(null);
  const drop = (productId: string | undefined) =>
    queryClient.setQueryData<QuietItems>(key, (d) => d && { ...d, items: (d.items ?? []).filter((i) => i.product_id !== productId) });
  const hide = useMutation({
    mutationFn: (item: QuietItem) => sellingStockApi.hide(branchId, item.product_id ?? ''),
    onSuccess: (_done, item) => drop(item.product_id),
    meta: { success: (_done: unknown, item: QuietItem) => `Hidden "${item.description ?? ''}" until it sells again` },
  });
  const retire = useMutation({
    mutationFn: (item: QuietItem) => retail.updateProduct(item.product_id ?? '', item.product_version ?? 1, { active: false }),
    onSuccess: (_done, item) => {
      setAsking(null);
      drop(item.product_id);
      void queryClient.invalidateQueries({ queryKey: ['retail', 'stock'] });
    },
    meta: { success: (_done: unknown, item: QuietItem) => `Retired "${item.description ?? ''}". Show inactive items brings it back.` },
  });
  if (list.isPending) return <SkeletonList label="Loading items not selling" />;
  if (!list.data) return <Problem error={list.error} />;
  const data = list.data;
  const items = data.items ?? [];
  const canRetire = holds(me, 'retail.catalogue.manage');
  return (
    <section className="stack" data-testid="not-selling" aria-labelledby="not-selling-title">
      <h2 id="not-selling-title">Not selling lately</h2>
      <p className="hint">No sale here in the last {data.window_days} days. These never count as low stock.</p>
      <Problem error={hide.error ?? retire.error} />
      {items.length === 0 ? (
        <EmptyState title="Everything here sold lately." />
      ) : (
        <ul className="stock-cards">
          {items.map((i) => (
            <li key={i.product_id} className="rt-card stock-card">
              <strong>{i.description}</strong>
              {i.category && <span className="hint">{i.category}</span>}
              <p className="stock-card-qty">In stock: <span className="num">{qtyWords(i.qty, i.unit)}</span></p>
              <p className="hint">{lastSoldWords(i.last_sold_on)}</p>
              <ItemPageLink productId={i.product_id} name={i.description} />
              {asking === i.product_id ? (
                <div className="stack">
                  <p className="alert alert-warning">
                    <strong>Retire {i.description}?</strong> It is hidden from lists and pickers. Its sales and stock history keep it, and Show inactive items brings it back.
                  </p>
                  <p className="cluster">
                    <BusyButton busy={retire.isPending} type="button" className="btn-danger btn-sm" onClick={() => retire.mutate(i)}>Yes, retire it</BusyButton>
                    <button type="button" /* busy-exempt: keep waits for the retire */ className="btn-ghost btn-sm" disabled={retire.isPending} onClick={() => setAsking(null)}>Keep it</button>
                  </p>
                </div>
              ) : (
                (data.can_hide || canRetire) && (
                  <p className="cluster">
                    {data.can_hide && (
                      <BusyButton busy={hide.isPending && hide.variables?.product_id === i.product_id} type="button" className="btn-sm" aria-label={`Hide ${i.description ?? ''}`} disabled={hide.isPending} onClick={() => hide.mutate(i)}>
                        Hide
                      </BusyButton>
                    )}
                    {canRetire && (
                      <button type="button" /* busy-exempt: asks first, the retire is the confirm's */ className="btn-ghost btn-sm" aria-label={`Retire ${i.description ?? ''}`} onClick={() => setAsking(i.product_id ?? null)}>
                        Retire
                      </button>
                    )}
                  </p>
                )
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The words of a batch accepted: how many were saved, and how many were left as the owner set them. */
export function acceptedWords(saved: number, skipped: number): string {
  const set = `${saved} ${saved === 1 ? 'minimum' : 'minimums'} set`;
  return skipped > 0 ? `${set}, ${skipped} left as you set ${skipped === 1 ? 'it' : 'them'}` : set;
}

export function SuggestedMinimums({ branchId }: { branchId: string }) {
  const queryClient = useQueryClient();
  const key = suggestionsKey(branchId);
  const list = useQuery({ queryKey: key, queryFn: () => sellingStockApi.suggestions(branchId) });
  const [editing, setEditing] = useState<Record<string, string>>({});
  const settled = (ids: (string | undefined)[]) => {
    queryClient.setQueryData<MinimumSuggestions>(key, (d) => d && { ...d, items: (d.items ?? []).filter((s) => !ids.includes(s.product_id)) });
    // The low count reads the minimums: Home, the badge and the stock lists ask again.
    void queryClient.invalidateQueries({ queryKey: ['retail', 'stock'] });
    void queryClient.invalidateQueries({ queryKey: ['retail', 'reports'] });
  };
  const accept = useMutation({
    mutationFn: (rows: MinimumSuggestion[]) =>
      sellingStockApi.accept(branchId, rows.map((s) => ({ product_id: s.product_id ?? '', min_qty: s.suggested_min_qty ?? '1' }))),
    onSuccess: (_done, rows) => settled(rows.map((s) => s.product_id)),
    meta: { success: (done: { saved?: number; skipped?: number }) => acceptedWords(done?.saved ?? 0, done?.skipped ?? 0) },
  });
  // Edit saves the owner's own number through the item's level, so it is his and no suggestion replaces it.
  const own = useMutation({
    mutationFn: ({ row, qty }: { row: MinimumSuggestion; qty: string }) => stockMinimumApi.setBranch(row.product_id ?? '', branchId, qty),
    onSuccess: (_done, { row }) => {
      setEditing(({ [row.product_id ?? '']: _gone, ...rest }) => rest);
      settled([row.product_id]);
    },
    meta: { success: (_done: unknown, { qty }: { qty: string }) => `Minimum set to ${showLevel(qty)}` },
  });
  if (list.isPending) return <SkeletonList label="Loading suggested minimums" />;
  if (!list.data) return <Problem error={list.error} />;
  const data = list.data;
  const items = data.items ?? [];
  return (
    <section className="stack" data-testid="suggested-minimums" aria-labelledby="suggested-minimums-title">
      <h2 id="suggested-minimums-title">Suggested minimums</h2>
      <p className="hint">About a week of what each item sold here in the last {data.window_days} days. Minimums you typed yourself are left alone.</p>
      <Problem error={accept.error ?? own.error} />
      {items.length === 0 ? (
        <EmptyState title="No new suggestions." />
      ) : (
        <>
          {data.can_set && (
            <p>
              <BusyButton busy={accept.isPending && (accept.variables?.length ?? 0) > 1} type="button" disabled={accept.isPending} onClick={() => accept.mutate(items)}>
                Accept all {items.length}
              </BusyButton>
            </p>
          )}
          <ul className="stock-cards">
            {items.map((s) => {
              const id = s.product_id ?? '';
              const typed = editing[id];
              const parsed = typed === undefined ? null : parseLevel(typed);
              return (
                <li key={id} className="rt-card stock-card">
                  <strong>{s.description}</strong>
                  <p className="hint">Sold <span className="num">{qtyWords(s.sold_qty, s.unit)}</span>, now {s.current_min_qty ? <>warns below <span className="num">{showLevel(s.current_min_qty)}</span></> : 'on the business level'}</p>
                  <p className="stock-card-qty">Suggested: <span className="num">{qtyWords(s.suggested_min_qty, s.unit)}</span></p>
                  {data.can_set && typed === undefined && (
                    <p className="cluster">
                      <BusyButton busy={accept.isPending && accept.variables?.length === 1 && accept.variables[0]?.product_id === id} type="button" className="btn-sm" aria-label={`Accept ${showLevel(s.suggested_min_qty)} for ${s.description ?? ''}`} disabled={accept.isPending} onClick={() => accept.mutate([s])}>
                        Accept
                      </BusyButton>
                      <button type="button" /* busy-exempt: opens the field, Save is the write */ className="btn-ghost btn-sm" aria-label={`Edit the minimum of ${s.description ?? ''}`} onClick={() => setEditing({ ...editing, [id]: showLevel(s.suggested_min_qty) })}>
                        Edit
                      </button>
                    </p>
                  )}
                  {data.can_set && typed !== undefined && (
                    <div className="cluster">
                      <label htmlFor={`sug-${id}`}>Minimum{s.unit ? ` ${s.unit}` : ''}</label>
                      <input id={`sug-${id}`} inputMode="decimal" value={typed} autoComplete="off" aria-invalid={typed.trim() !== '' && parsed === null} onChange={(e) => setEditing({ ...editing, [id]: e.target.value })} />
                      <BusyButton busy={own.isPending} type="button" className="btn-sm" disabled={own.isPending || parsed === null} onClick={() => parsed && own.mutate({ row: s, qty: parsed })}>
                        Save
                      </BusyButton>
                      <button type="button" /* busy-exempt: closes the field */ className="btn-ghost btn-sm" disabled={own.isPending} onClick={() => setEditing(({ [id]: _gone, ...rest }) => rest)}>
                        Cancel
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}
