import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { retail, type ProfitBand, type ProfitBands as Bands } from '../../../api/retail';
import { SkeletonList } from '../../../components/states';
import { useStaff } from '../context';
import { PRICE_EDIT, holds } from './permissions';
import { Problem, changeFailureText } from './ui';
import { BusyButton } from '../../../app/ui/BusyButton';
import { FieldsNeededNote } from '../../../app/ui/Field';
import { Hint } from '../../../app/ui/Hint';
import { MoneyInput } from '../../../app/ui/MoneyInput';

// Minimum profit by cost band (issue #1022, ADR-020 decision 5 as amended, the owner's rule of 5 Dec 2026): a plain
// list of bands, each a cost a band starts from and the minimum profit it asks for, edited under retail.price.edit
// like any other price setting. Empty means today's rule (a sale only needs to clear the item's cost). The bands
// must start at 0 (no gap) and never share a starting cost (no overlap); the server checks the same rule and audits
// every change. The one function every caller reads (the sale, the live check, the price list flag) is
// bms_retail_profit_floor, read only here through the saved table.

interface Row { key: number; fromCostMinor: number | null; minProfitMinor: number | null }

const rowsOf = (bands: ProfitBand[]): Row[] =>
  bands.map((b, i) => ({ key: i, fromCostMinor: b.from_cost_minor, minProfitMinor: b.min_profit_minor }));

/** null: valid (or empty); otherwise what is wrong, in the server's own words. */
function problemWith(rows: Row[]): string | null {
  if (rows.length === 0) return null;
  const starts = new Set<number>();
  let fromZero = false;
  for (const r of rows) {
    if (r.fromCostMinor === null || r.minProfitMinor === null) return 'Fill in every band before saving.';
    if (starts.has(r.fromCostMinor)) return 'Two bands start at the same cost. Each band must start at its own cost.';
    starts.add(r.fromCostMinor);
    fromZero ||= r.fromCostMinor === 0;
  }
  if (!fromZero) return 'The bands must cover every cost from 0 upward. Add a band that starts at 0.';
  return null;
}

function changed(saved: Row[], draft: Row[]): boolean {
  if (saved.length !== draft.length) return true;
  return saved.some((r, i) => r.fromCostMinor !== draft[i]?.fromCostMinor || r.minProfitMinor !== draft[i]?.minProfitMinor);
}

export function ProfitBandsForm({ bands, busy, error, onSave }: {
  bands: Bands;
  busy?: boolean;
  error?: unknown;
  onSave: (bands: { from_cost_minor: number; min_profit_minor: number }[]) => void;
}) {
  const saved = rowsOf(bands.bands ?? []);
  const [draft, setDraft] = useState<Row[]>(saved);
  const [nextKey, setNextKey] = useState(saved.length);
  const problem = problemWith(draft);
  const dirty = changed(saved, draft);

  const setRow = (key: number, patch: Partial<Row>) => setDraft((rows) => rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const removeRow = (key: number) => setDraft((rows) => rows.filter((r) => r.key !== key));
  const addRow = () => {
    setDraft((rows) => [...rows, { key: nextKey, fromCostMinor: rows.length === 0 ? 0 : null, minProfitMinor: null }]);
    setNextKey((k) => k + 1);
  };

  return (
    <form
      className="stack"
      aria-label="Minimum profit bands"
      onSubmit={(e) => {
        e.preventDefault();
        if (!problem && dirty && !busy) {
          onSave(draft.map((r) => ({ from_cost_minor: r.fromCostMinor ?? 0, min_profit_minor: r.minProfitMinor ?? 0 })));
        }
      }}
    >
      <h2>Minimum profit by cost</h2>
      <Hint full>
        Set a minimum profit for each band of cost: a sale cannot go below the item&apos;s cost plus the minimum profit of its
        band. Leave this empty to keep the old rule, where a sale only needs to be above cost.
      </Hint>
      {draft.length === 0 && <p className="hint">Every sale only needs to clear the item&apos;s cost, since no bands are set.</p>}
      {draft.length > 0 && <FieldsNeededNote />}
      <ul className="stack" aria-label="Bands">
        {draft.map((r, i) => (
          <li key={r.key} className="rt-card cluster">
            <MoneyInput
              id={`band-from-${r.key}`}
              label={`Band ${i + 1}: cost from`}
              valueMinor={r.fromCostMinor}
              onChange={(v) => setRow(r.key, { fromCostMinor: v })}
              required
            />
            <MoneyInput
              id={`band-profit-${r.key}`}
              label={`Band ${i + 1}: minimum profit`}
              valueMinor={r.minProfitMinor}
              onChange={(v) => setRow(r.key, { minProfitMinor: v })}
              required
            />
            <button type="button" className="btn-ghost" onClick={() => removeRow(r.key)}>
              Remove band {i + 1}
            </button>
          </li>
        ))}
      </ul>
      <p className="cluster">
        <button type="button" className="btn-ghost" onClick={addRow}>
          Add a band
        </button>
      </p>
      {problem && (
        <p role="alert" className="rt-flag">
          {problem}
        </p>
      )}
      <Problem error={error} />
      <BusyButton type="submit" className="rt-primary" busy={busy === true} notReady={problem != null} disabled={!dirty}>
        Save profit bands
      </BusyButton>
    </form>
  );
}

export function ProfitBandsSettings() {
  const { me } = useStaff();
  const queryClient = useQueryClient();
  const on = holds(me, PRICE_EDIT);
  const read = useQuery({ queryKey: ['retail', 'profit-bands'], queryFn: () => retail.profitBands(), enabled: on });
  const save = useMutation({
    mutationFn: (bands: { from_cost_minor: number; min_profit_minor: number }[]) =>
      retail.changeProfitBands(read.data?.version ?? 0, { bands }),
    onSuccess: (next) => queryClient.setQueryData(['retail', 'profit-bands'], next),
    meta: { success: 'Minimum profit bands saved' },
  });
  if (!on) return null;
  return (
    <section className="rt-card" data-tour="profit-bands-settings">
      {read.isPending && <SkeletonList label="Loading minimum profit bands" />}
      <Problem error={read.error} />
      {read.data && (
        <ProfitBandsForm
          key={read.data.version}
          bands={read.data}
          busy={save.isPending}
          error={save.error && new Error(changeFailureText(save.error, queryClient))}
          onSave={(bands) => save.mutate(bands)}
        />
      )}
    </section>
  );
}
