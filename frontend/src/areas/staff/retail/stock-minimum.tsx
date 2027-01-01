import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { type StockMinimum, type StockMinimumBranch, parseLevel, showLevel, stockMinimumApi } from '../../../api/stock-minimum';
import { retail, type CapabilitiesRead, type CapabilityChange } from '../../../api/retail';
import { useStaff } from '../context';
import { canUse, holds } from './permissions';
import { Problem, changeFailureText, reloadIfStale } from './ui';
import { Loading } from '../../../components/states';
import { BusyButton } from '../../../app/ui/BusyButton';
import { HelpTip } from '../../../app/ui/HelpTip';

// "Warn me when stock is below" on an item's page (issue #412, ADR-057). One level for every shop and store, and a different one for a
// chosen shop or store. With no level an item is still watched by the pace it sells at (lead days of cover), so nothing goes silent;
// the low-stock notification and the Stock health page use both rules, whichever trips first. Each size or colour of an item is its
// own product and has its own level. Not a nested form: the item form around it saves separately.

/** The toast of a level saved or taken off (issue #682): the level when one is set. */
export function levelWords(_next: unknown, qty: string | null): string {
  return qty === null ? 'Level removed' : `Level set to ${showLevel(qty)}`;
}

export function StockMinimumEditor({ productId, item = 'the item', unit }: { productId: string; /** The item's name, for a save that fails after this has gone. */ item?: string; unit?: string }) {
  const queryClient = useQueryClient();
  const key = ['retail', 'stock-minimum', productId];
  const level = useQuery({ queryKey: key, queryFn: () => stockMinimumApi.get(productId) });
  const [every, setEvery] = useState<string | null>(null);
  const done = (next: StockMinimum) => {
    queryClient.setQueryData(key, next);
  };
  const saveEvery = useMutation({
    mutationFn: (qty: string | null) => stockMinimumApi.setEveryBranch(productId, qty),
    onSuccess: (next) => {
      setEvery(null);
      done(next);
    },
    meta: { success: levelWords, what: `The minimum of ${item}` },
  });
  if (level.isPending) return <Loading />;
  if (!level.data) return <Problem error={level.error} />;
  const data = level.data;
  const typed = every ?? showLevel(data.min_qty);
  const parsed = parseLevel(typed);
  const per = unit ? ` ${unit}` : '';
  return (
    <fieldset className="stack" data-tour="stock-minimum" aria-labelledby={`min-legend-${productId}`}>
      <legend><span id={`min-legend-${productId}`}>Warn me when stock is below</span> <HelpTip tip="lowStockLevel" /></legend>
      <p className="hint">
        You are told when this item falls below the level at a shop or store. Without a level, you are still told when it would run out within{' '}
        {data.lead_days ?? 14} days at the pace it sells.
      </p>
      {data.can_set_every_branch ? (
        <div className="cluster">
          <label htmlFor={`min-every-${productId}`}>Every shop and store{per}</label>
          <input
            id={`min-every-${productId}`}
            inputMode="decimal"
            value={typed}
            onChange={(e) => setEvery(e.target.value)}
            aria-invalid={typed.trim() !== '' && parsed === null}
            autoComplete="off"
          />
          <BusyButton type="button" className="btn-sm" busy={saveEvery.isPending && saveEvery.variables !== null} disabled={saveEvery.isPending || parsed === null || parsed === showLevel(data.min_qty)} onClick={() => saveEvery.mutate(parsed)}>
            Save
          </BusyButton>
          {data.min_qty && (
            <BusyButton type="button" className="btn-ghost btn-sm" busy={saveEvery.isPending && saveEvery.variables === null} disabled={saveEvery.isPending} onClick={() => saveEvery.mutate(null)}>
              Remove
            </BusyButton>
          )}
        </div>
      ) : (
        <p>Every shop and store: {data.min_qty ? `${showLevel(data.min_qty)}${per}` : 'no level set'}.</p>
      )}
      <Problem error={saveEvery.error} />
      {(data.branches ?? []).length > 0 && (
        <ul className="stack" style={{ listStyle: 'none', padding: 0 }}>
          {(data.branches ?? []).map((b) => (
            <BranchLevel item={item} key={b.branch_id} productId={productId} branch={b} per={per} onSaved={done} />
          ))}
        </ul>
      )}
    </fieldset>
  );
}

// JUSTIFICATION-A3: issue #1866 asks for the business number on My stock; no existing component changes it outside Retail settings.
/** A whole number typed from 0 to `max`, or null. Digits only (review of #1128): Number() would also take "1e3" or "0x10". */
export const wholeUpTo = (typed: string, max: number): number | null => (/^[0-9]+$/.test(typed.trim()) && Number(typed.trim()) <= max ? Number(typed.trim()) : null);

/**
 * Issue #1866: one change of the retail settings. The changes of one phone run one after the other (the mutation scope), each
 * against the settings version the one before left, so saving two numbers in a row never meets its own conflict.
 */
export function useCapabilityChange({ onSaved, success }: { onSaved?: () => void; success?: string } = {}) {
  const queryClient = useQueryClient();
  // toast-exempt: said elsewhere: meta.success, or the Settings screen's toast through onSaved
  return useMutation({
    meta: { what: 'The change to the settings', ...(success ? { success } : {}) },
    scope: { id: 'retail-capabilities' },
    mutationFn: (body: CapabilityChange) => retail.changeCapabilities(body, queryClient.getQueryData<CapabilitiesRead>(['retail', 'capabilities'])?.version ?? 0),
    onSuccess: (next) => {
      queryClient.setQueryData(['retail', 'capabilities'], next);
      // My stock, Home, the dashboard and the item search all count low stock by it.
      void queryClient.invalidateQueries({ queryKey: ['retail'] });
      onSaved?.();
    },
    onError: (error) => reloadIfStale(error, queryClient),
  });
}

const CATALOGUE = 'retail.catalogue.manage';
const items = (n: number) => (n === 1 ? 'the 1 item' : `the ${n} items`);

/**
 * Issue #1866: the business's low stock number where the low items are shown, My stock's Low stock, for whoever may change the
 * settings: "Low at 10 or fewer" and Change, then the number and Done. An item with its own level keeps it; only when some have one,
 * a catalogue manager of every shop is offered the number for all of them too (the server takes their own levels off, ADR-165).
 */
export function LowStockLine() {
  const { me } = useStaff();
  const may = canUse(me, 'settings');
  const read = useQuery({ queryKey: ['retail', 'capabilities'], queryFn: () => retail.capabilities(), enabled: may });
  const [typed, setTyped] = useState<string | null>(null);
  const [forAll, setForAll] = useState(false);
  // toast-exempt: said elsewhere: the hook's meta.success says Low stock number saved in the app's toast
  const save = useCapabilityChange({ success: 'Low stock number saved', onSaved: () => { setTyped(null); setForAll(false); } });
  if (!may || !read.data) return null;
  const level = read.data.capabilities.low_stock_level ?? 10;
  const own = read.data.capabilities.low_stock_own_levels ?? 0;
  const everywhere = holds(me, CATALOGUE) && (!me.permission_scopes || me.permission_scopes[CATALOGUE]?.all_branches === true);
  if (typed === null) {
    return (
      <p className="cluster" data-testid="low-at">
        <span>{level === 0 ? 'Low when none are left' : `Low at ${level} or fewer`}</span>
        <button type="button" className="btn-sm btn-ghost" onClick={() => setTyped(String(level))}>Change</button>
      </p>
    );
  }
  const value = wholeUpTo(typed, 100_000);
  const done = () => {
    if (value === null) return;
    if (value === level && !forAll) setTyped(null);
    else save.mutate({ low_stock_level: value, ...(forAll ? { low_stock_level_for_all: true } : {}) });
  };
  return (
    <form className="stack low-at" data-testid="low-at" onSubmit={(e) => { e.preventDefault(); done(); }}>
      <p className="cluster">
        <label htmlFor="low-at-number">Low at</label>
        <input
          id="low-at-number" className="low-at-number" inputMode="numeric" pattern="[0-9]*" enterKeyHint="done" autoComplete="off" autoFocus value={typed}
          onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') setTyped(null); }} aria-invalid={value === null}
        />
        <span>or fewer</span>
        <BusyButton type="submit" className="btn-sm" busy={save.isPending} disabled={value === null}>Done</BusyButton>
      </p>
      {value === null && <p className="field-error" role="alert">Use a whole number from 0 to 100000.</p>}
      {(me.branches?.length ?? 0) > 1 && <p className="hint">It counts in every shop.</p>}
      {own > 0 && (everywhere
        ? <label><input type="checkbox" checked={forAll} onChange={(e) => setForAll(e.target.checked)} /> Also for {items(own)} with their own level</label>
        : <p className="hint">{own === 1 ? 'The 1 item with its own level keeps it.' : `The ${own} items with their own level keep it.`}</p>)}
      <Problem error={save.error && new Error(changeFailureText(save.error))} />
    </form>
  );
}

function BranchLevel({ productId, item, branch, per, onSaved }: { productId: string; item: string; branch: StockMinimumBranch; per: string; onSaved: (next: StockMinimum) => void }) {
  const [typed, setTyped] = useState<string | null>(null);
  const shown = typed ?? showLevel(branch.min_qty);
  const parsed = parseLevel(shown);
  const name = `${branch.branch_name ?? ''}${branch.store ? ' (store)' : ''}`;
  const save = useMutation({
    mutationFn: (qty: string | null) => stockMinimumApi.setBranch(productId, branch.branch_id ?? '', qty),
    onSuccess: (next) => {
      setTyped(null);
      onSaved(next);
    },
    meta: { success: levelWords, what: `The minimum of ${item} at ${name}` },
  });
  const applies = branch.applies_qty ? `warns below ${showLevel(branch.applies_qty)}${per}` : 'no level, watched by its pace';
  return (
    <li className="rt-card">
      <p>
        <strong>{name}</strong>: {applies}
        {!branch.min_qty && branch.applies_qty ? ' (the level for every branch)' : ''}.
      </p>
      {branch.can_set && (
        <div className="cluster">
          <label htmlFor={`min-${branch.branch_id}`}>Its own level{per}</label>
          <input
            id={`min-${branch.branch_id}`}
            inputMode="decimal"
            value={shown}
            onChange={(e) => setTyped(e.target.value)}
            aria-invalid={shown.trim() !== '' && parsed === null}
            autoComplete="off"
          />
          <BusyButton type="button" className="btn-sm" busy={save.isPending && save.variables !== null} disabled={save.isPending || parsed === null || parsed === showLevel(branch.min_qty)} onClick={() => save.mutate(parsed)}>
            Save
          </BusyButton>
          {branch.min_qty && (
            <BusyButton type="button" className="btn-ghost btn-sm" busy={save.isPending && save.variables === null} disabled={save.isPending} onClick={() => save.mutate(null)}>
              Use the level for every branch
            </BusyButton>

          )}
        </div>
      )}
      <Problem error={save.error} />
    </li>
  );
}
