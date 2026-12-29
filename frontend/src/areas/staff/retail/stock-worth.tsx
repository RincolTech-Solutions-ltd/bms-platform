import { useLayoutEffect } from 'react';
import type { StockSummaryGroup } from '../../../api/retail';
import { WORDS } from '../../../app/glossary';
import { icons } from '../../../components/icons';
import { money } from './ui';

// Stock by category or by shop on a phone, one line a row: the name and how many items, then what was paid and what it sells for, with
// UGX said once in the headings. The total is the first row. The name gives way to the amounts, which are never cut.

/**
 * The width of each amount column, wide enough for the longest amount in it; none when the server sent no amount. `sells` is false
 * when what the stock sells for was not sent, so what was paid stands alone (ADR-247).
 */
export interface WorthHeads { columns: string; sells: boolean }

const amountOf = (minor: number | undefined) => money(minor ?? 0).split(' ')[1] ?? '';

/** Ten digits or more take the next size down, so the name keeps its room on a phone 360 wide. */
const long = (amount: string) => amount.replace(/\D/g, '').length > 9;

/** The width of an amount in rem, a digit and a comma each a little over their real width in Open Sans. */
const wide = (amount: string) => {
  const digits = amount.replace(/\D/g, '').length;
  return (digits * 0.578 + (amount.length - digits) * 0.28 + 0.06) * (long(amount) ? 0.875 : 1);
};

const columnFor = (amounts: string[]) => `${Math.max(4.75, ...amounts.map(wide)).toFixed(2)}rem`;

export function WorthHeadings({ columns, sells }: WorthHeads) {
  return (
    <div className="ps-headings sw-headings" style={{ gridTemplateColumns: `minmax(0, 1fr) ${columns}` }} aria-hidden="true">
      <span className="ps-first">Worth, UGX</span>
      <span>{WORDS.youPaid}</span>
      {sells && <span>{WORDS.sellsFor}</span>}
    </div>
  );
}

function WorthRow({ name, group, warnings, columns, sells, total = false, onOpen }: { name: string; group: StockSummaryGroup; warnings: string[]; columns: string; sells: boolean; total?: boolean; onOpen: () => void }) {
  const figure = (word: string, minor: number | undefined) => <span className="ps-figure"><span className="ps-figure-name">{word}, UGX </span><span className={long(amountOf(minor)) ? 'sw-amount sw-long' : 'sw-amount'}>{amountOf(minor)} </span></span>;
  return (
    <li className={total ? 'sw-total' : undefined}>
      <button type="button" className="ps-line sw-line sw-row" onClick={onOpen}>
        <span className="sw-name">
          <span className="sw-words">{name} </span>
          {/* The sign before the count: where the line is short the count gives way, never the sign or the name. */}
          {!total && warnings.length > 0 && <span className="sw-flag"><span aria-hidden="true">{icons.warning}</span><span className="visually-hidden">{warnings.join('. ')}. </span></span>}
          {!total && group.items_count !== undefined && <span className="ps-note"><span className="num">{group.items_count.toLocaleString('en')}</span><span className="visually-hidden"> {group.items_count === 1 ? 'item' : 'items'}. </span></span>}
        </span>
        {columns !== '' && (
          <span className="ps-figures" style={{ gridTemplateColumns: columns }}>
            {figure(WORDS.youPaid, group.cost_minor)}
            {sells && figure(WORDS.sellsFor, group.value_minor)}
          </span>
        )}
      </button>
    </li>
  );
}

export function WorthLines({ label, groups, total, nameOf, warningsOf, missing, onAll, onOpen, onHeads }: {
  label: string;
  groups: StockSummaryGroup[];
  total?: StockSummaryGroup;
  nameOf: (group: StockSummaryGroup) => string;
  warningsOf: (group: StockSummaryGroup) => string[];
  /** What the totals leave out, in words. */
  missing: string | null;
  onAll?: (name: string) => void;
  onOpen: (group: StockSummaryGroup) => void;
  onHeads: (heads: WorthHeads | null) => void;
}) {
  const all = total ? [total, ...groups] : groups;
  const sent = all.some((g) => g.cost_minor !== undefined || g.value_minor !== undefined);
  const sells = all.some((g) => g.value_minor !== undefined);
  const columns = sent ? [columnFor(all.map((g) => amountOf(g.cost_minor))), ...(sells ? [columnFor(all.map((g) => amountOf(g.value_minor)))] : [])].join(' ') : '';
  useLayoutEffect(() => {
    onHeads(columns === '' ? null : { columns, sells });
    return () => onHeads(null);
  }, [onHeads, columns, sells]);
  const everything = total?.items_count === undefined ? 'All items' : `All ${total.items_count.toLocaleString('en')} ${total.items_count === 1 ? 'item' : 'items'}`;
  // A row has room for a sign only; the words for all of them stand once, under the rows.
  const sum = (of: 'negative_count' | 'no_buying_price_count' | 'no_selling_price_count') => groups.reduce((n, g) => n + (g[of] ?? 0), 0);
  const whole = total ?? { negative_count: sum('negative_count'), no_buying_price_count: sum('no_buying_price_count'), no_selling_price_count: sum('no_selling_price_count') };
  const said = [...warningsOf(whole), ...(missing ? [missing.replace(/\.$/, '')] : [])];
  return (
    <>
      <ul className="ps-list sw-list" aria-label={label}>
        {/* A copy saved on the phone before the server sent a total has no figure for it. */}
        {onAll && <WorthRow total name={everything} group={total ?? {}} warnings={[]} columns={total ? columns : ''} sells={sells} onOpen={() => onAll(everything)} />}
        {groups.map((g) => <WorthRow key={g.key} name={nameOf(g)} group={g} warnings={warningsOf(g)} columns={columns} sells={sells} onOpen={() => onOpen(g)} />)}
      </ul>
      {said.length > 0 && <p className="hint sw-said">{said.join('. ')}.</p>}
    </>
  );
}
