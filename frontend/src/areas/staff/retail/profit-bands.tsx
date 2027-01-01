import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { retail, type Category, type PriceList, type ProfitBands as Bands, type ProfitBandsUpdate } from '../../../api/retail';
import { SkeletonList } from '../../../components/states';
import { useStaff } from '../context';
import { PRICELIST_MANAGE, MINIMUM_PROFIT, PRICE_EDIT, PRICE_LISTS, capabilityOn, holds } from './permissions';
import { Problem, changeFailureText, money, reloadIfStale } from './ui';
import { BusyButton } from '../../../app/ui/BusyButton';
import { DataPicker } from '../../../app/ui/DataPicker';
import { Field, FieldsNeededNote } from '../../../app/ui/Field';
import { FoldedRow } from '../../../app/ui/FoldedRow';
import { Hint } from '../../../app/ui/Hint';
import { MoneyInput } from '../../../app/ui/MoneyInput';
import { GENERAL, type Row, type SetDraft, changed, problemsOf, rowsOf, setsOf, takenBy, toWords, updateOf } from './profit-bands-state';
import { Amounts } from '../../../components/Amounts';

// Minimum profit by cost band (issue #1022, ADR-020 decision 5 as amended, the owner's rule of 5 Dec 2026): a plain
// list of bands, each a cost a band starts from and the minimum profit it asks for, edited under retail.price.edit
// like any other price setting. Empty general bands mean today's rule (a sale only needs to clear the item's cost).
// Issue #1064: each band shows the cost it runs to (the next band's start less one, the last "and above"), and beside
// the general bands the owner keeps named sets (Cables, Wholesale), each attached to item categories and to price lists.
// A sale line uses its category's set, else the general bands. One priced from a price list uses that list's own set, and with none
// it is held to the price in the list, not to any band (issue #1787). One save, one version, one
// audit entry for the whole screen; the server checks the same rules. The one function every caller reads (the sale,
// the live check, the price list flag, the offline clash) is bms_retail_profit_floor.
// Issue #1787: the general bands and each set are one row that says what is set and opens in place, so the card is short on a phone.
// A row with something wrong in it stays open.

function BandRows({ rows, prefix, idPrefix, onChange }: {
  rows: Row[];
  /** The words before each label: "Band" for the general bands, "Cables band" for a set. */
  prefix: string;
  idPrefix: string;
  onChange: (rows: Row[]) => void;
}) {
  const setRow = (key: number, patch: Partial<Row>) => onChange(rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  return (
    <ul className="stack" aria-label={`${prefix}s`}>
      {rows.map((r, i) => {
        const to = toWords(rows, r.key, money);
        return (
          <li key={r.key} className="rt-card cluster">
            <MoneyInput
              id={`${idPrefix}-from-${r.key}`}
              label={`${prefix} ${i + 1}: cost from`}
              valueMinor={r.fromCostMinor}
              onChange={(v) => setRow(r.key, { fromCostMinor: v })}
              required
            />
            <div className="field">
              <span className="field-label" id={`${idPrefix}-to-${r.key}`}>{`${prefix} ${i + 1}: cost to`}</span>
              <output aria-labelledby={`${idPrefix}-to-${r.key}`} className="rt-band-to" data-testid={`${idPrefix}-to-${i}`}><Amounts>{to}</Amounts></output>
            </div>
            <MoneyInput
              id={`${idPrefix}-profit-${r.key}`}
              label={`${prefix} ${i + 1}: minimum profit`}
              valueMinor={r.minProfitMinor}
              onChange={(v) => setRow(r.key, { minProfitMinor: v })}
              required
            />
            <button type="button" className="btn-ghost" onClick={() => onChange(rows.filter((x) => x.key !== r.key))}>
              Remove {prefix.toLowerCase()} {i + 1}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** The categories or the price lists a set is attached to: one row each with Remove, and a picker to add one more. */
function Attached({ id, label, noun, options, chosen, takenName, onChange }: {
  id: string;
  label: string;
  noun: { one: string; many: string };
  options: { value: string; label: string }[] | undefined;
  chosen: string[];
  /** The other set an option is already in, if any: picking it there moves it here. */
  takenName: (value: string) => string | undefined;
  onChange: (next: string[]) => void;
}) {
  const nameOf = (v: string) => options?.find((o) => o.value === v)?.label ?? v;
  const free = options?.filter((o) => !chosen.includes(o.value)).map((o) => {
    const other = takenName(o.value);
    return other ? { ...o, hint: `Now in ${other}` } : o;
  });
  return (
    <div className="stack">
      {chosen.length > 0 && (
        <ul className="stack" aria-label={label}>
          {chosen.map((v) => (
            <li key={v} className="cluster">
              <span>{nameOf(v)}</span>
              <button type="button" className="btn-ghost" onClick={() => onChange(chosen.filter((x) => x !== v))}>
                Remove {nameOf(v)}
              </button>
            </li>
          ))}
        </ul>
      )}
      {options && options.length === 0 ? (
        <p className="hint" data-testid={`${id}-empty`}>No {noun.many} yet.</p>
      ) : (
        <DataPicker
          id={id}
          label={`Add a ${noun.one}`}
          noun={noun}
          options={free}
          value=""
          placeholder={`Choose a ${noun.one}`}
          onChange={(v) => v && onChange([...chosen, v])}
        />
      )}
    </div>
  );
}

/** What a folded row says of its bands: the one amount there is, or how many. */
function bandsWords(rows: Row[]): string {
  const [only] = rows;
  if (!only) return 'None';
  return rows.length > 1 ? `${rows.length} bands` : only.minProfitMinor === null ? '1 band' : only.minProfitMinor === 0 ? 'No minimum' : money(only.minProfitMinor);
}

export function ProfitBandsForm({ bands, categories, priceLists, busy, error, onSave }: {
  bands: Bands;
  /** Every category, to attach a set to; undefined while loading. */
  categories?: Category[];
  /** Every price list, or null when price lists are off or the session may not read them. */
  priceLists?: PriceList[] | null;
  busy?: boolean;
  error?: unknown;
  onSave: (update: ProfitBandsUpdate) => void;
}) {
  const savedRows = rowsOf(bands.bands ?? []);
  const [general, setGeneral] = useState<Row[]>(savedRows);
  const [sets, setSets] = useState<SetDraft[]>(() => setsOf(bands.sets, 1000));
  const [nextKey, setNextKey] = useState(10_000);
  const problems = problemsOf(general, sets);
  const problem = problems.values().next().value ?? null;
  const dirty = changed(bands, general, sets);
  const take = () => {
    setNextKey((k) => k + 1);
    return nextKey;
  };
  const addRow = (rows: Row[]): Row[] => [...rows, { key: take(), fromCostMinor: rows.length === 0 ? 0 : null, minProfitMinor: null }];
  const setSet = (key: number, patch: Partial<SetDraft>) => setSets((all) => all.map((s) => (s.key === key ? { ...s, ...patch } : s)));
  // One set per category and per price list: adding one here takes it out of the set it was in.
  const attach = (key: number, kind: 'categoryIds' | 'priceListIds', next: string[]) =>
    setSets((all) => all.map((s) => (s.key === key ? { ...s, [kind]: next } : { ...s, [kind]: s[kind].filter((v) => !next.includes(v)) })));
  const categoryOptions = categories?.filter((c) => c.active !== false || sets.some((s) => s.categoryIds.includes(c.id ?? '')))
    .map((c) => ({ value: c.id ?? '', label: c.name ?? '' }));
  const listOptions = priceLists?.map((l) => ({ value: l.id ?? '', label: l.name ?? '' }));
  const setLabel = (s: SetDraft, i: number) => s.name.trim() || `Set ${i + 1}`;

  const usedBy = (s: SetDraft): string => {
    const names = [...s.categoryIds.map((c) => categoryOptions?.find((o) => o.value === c)?.label), ...s.priceListIds.map((l) => listOptions?.find((o) => o.value === l)?.label)].filter(Boolean);
    return names.length > 0 ? `For ${names.join(', ')}` : 'Not used yet';
  };

  return (
    <form
      className="stack"
      aria-label="Minimum profit bands"
      onSubmit={(e) => {
        e.preventDefault();
        if (!problem && dirty && !busy) onSave(updateOf(general, sets));
      }}
    >
      <h2>{MINIMUM_PROFIT.label}</h2>
      <Hint full>
        Set a minimum profit for each band of cost: a sale cannot go below the item&apos;s cost plus the minimum profit of its
        band. Leave the general bands empty to keep the old rule, where a sale only needs to be above cost.
      </Hint>
      {priceLists !== null && (
        <p className="hint">These do not apply to wholesale and other price lists without a set of their own.</p>
      )}
      {(general.length > 0 || sets.length > 0) && <FieldsNeededNote />}
      <ul className="row-list fold-rows" aria-label="Bands">
        <FoldedRow label={GENERAL} value={bandsWords(general)} forced={problems.has(GENERAL)} testId="bands-general">
          <p className="hint">Used for every item unless its category has its own set.</p>
          {general.length === 0 && <p className="hint">Every sale only needs to clear the item&apos;s cost, since no bands are set.</p>}
          <BandRows rows={general} prefix="Band" idPrefix="band" onChange={setGeneral} />
          <p className="cluster">
            <button type="button" className="btn-ghost" onClick={() => setGeneral(addRow(general))}>
              Add a band
            </button>
          </p>
        </FoldedRow>

        {sets.map((s, i) => {
          const name = setLabel(s, i);
          return (
            <FoldedRow key={s.key} label={name} value={bandsWords(s.rows)} meta={usedBy(s)} forced={problems.has(s.key)} testId={`bands-${s.key}`}>
              <Field id={`set-name-${s.key}`} label="Set name" required value={s.name} maxLength={60} onChange={(e) => setSet(s.key, { name: e.target.value })} />
              <BandRows rows={s.rows} prefix={`${name} band`} idPrefix={`set-${s.key}`} onChange={(rows) => setSet(s.key, { rows })} />
              <p className="cluster">
                <button type="button" className="btn-ghost" onClick={() => setSet(s.key, { rows: addRow(s.rows) })}>
                  Add a band to {name}
                </button>
              </p>
              <h3>Categories that use {name}</h3>
              <Attached
                id={`set-categories-${s.key}`}
                label={`Categories that use ${name}`}
                noun={{ one: 'category', many: 'categories' }}
                options={categoryOptions}
                chosen={s.categoryIds}
                takenName={(v) => { const t = takenBy(sets, 'categoryIds', v, s.key); return t ? setLabel(t, sets.indexOf(t)) : undefined; }}
                onChange={(next) => attach(s.key, 'categoryIds', next)}
              />
              {priceLists !== null && (
                <>
                  <h3>Price lists that use {name}</h3>
                  <Hint>An item priced from one of these lists uses this set, whatever its category.</Hint>
                  <Attached
                    id={`set-lists-${s.key}`}
                    label={`Price lists that use ${name}`}
                    noun={{ one: 'price list', many: 'price lists' }}
                    options={listOptions}
                    chosen={s.priceListIds}
                    takenName={(v) => { const t = takenBy(sets, 'priceListIds', v, s.key); return t ? setLabel(t, sets.indexOf(t)) : undefined; }}
                    onChange={(next) => attach(s.key, 'priceListIds', next)}
                  />
                </>
              )}
              <p className="cluster">
                <button type="button" className="btn-ghost" onClick={() => setSets((all) => all.filter((x) => x.key !== s.key))}>
                  Remove the {name} set
                </button>
              </p>
            </FoldedRow>
          );
        })}
      </ul>
      <p className="cluster">
        <button
          type="button"
          className="btn-ghost"
          onClick={() => {
            setSets((all) => [...all, { key: nextKey, name: '', rows: [{ key: nextKey + 1, fromCostMinor: 0, minProfitMinor: null }], categoryIds: [], priceListIds: [] }]);
            setNextKey((k) => k + 2);
          }}
        >
          Add a set
        </button>
      </p>
      {problem && (
        <p role="alert" className="rt-flag">
          {problem}
        </p>
      )}
      <Problem error={error} />
      <p className="cluster">
        <BusyButton type="submit" className="rt-primary" busy={busy === true} notReady={problem != null} disabled={!dirty}>
          Save profit bands
        </BusyButton>
        {dirty && <button type="button" /* busy-exempt: waits for the save */ className="btn-ghost" disabled={busy} onClick={() => { setGeneral(savedRows); setSets(setsOf(bands.sets, 1000)); }}>Undo</button>}
      </p>
    </form>
  );
}

export function ProfitBandsSettings() {
  const { me } = useStaff();
  const queryClient = useQueryClient();
  const on = holds(me, PRICE_EDIT);
  const listsOn = on && capabilityOn(me, 'retail', PRICE_LISTS) && holds(me, PRICELIST_MANAGE);
  const read = useQuery({ queryKey: ['retail', 'profit-bands'], queryFn: () => retail.profitBands(), enabled: on });
  const categories = useQuery({ queryKey: ['retail', 'categories'], queryFn: () => retail.listCategories(), enabled: on });
  const lists = useQuery({ queryKey: ['retail', 'price-lists'], queryFn: () => retail.listPriceLists(), enabled: listsOn });
  const save = useMutation({
    mutationFn: (update: ProfitBandsUpdate) => retail.changeProfitBands(read.data?.version ?? 0, update),
    onSuccess: (next) => queryClient.setQueryData(['retail', 'profit-bands'], next),
    onError: (error) => reloadIfStale(error, queryClient),
    meta: { success: 'Minimum profit bands saved', what: 'The change to the minimum profit bands' },
  });
  if (!on) return null;
  return (
    <section id={MINIMUM_PROFIT.hash} className="rt-card" data-tour="profit-bands-settings">
      {read.isPending && <SkeletonList label="Loading minimum profit bands" />}
      <Problem error={read.error} />
      {read.data && (
        <ProfitBandsForm
          key={read.data.version}
          bands={read.data}
          categories={categories.data}
          priceLists={listsOn ? lists.data : null}
          busy={save.isPending}
          error={save.error && new Error(changeFailureText(save.error))}
          onSave={(update) => save.mutate(update)}
        />
      )}
    </section>
  );
}
