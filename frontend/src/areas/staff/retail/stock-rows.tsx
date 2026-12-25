import { useQuery } from '@tanstack/react-query';
import { memo, useId, useMemo, type ReactNode } from 'react';
import { retail, type StockLevel } from '../../../api/retail';
import { RowChevron } from '../../../app/ui/ListRow';
import { icons } from '../../../components/icons';
import { inPacks, type PriceLine } from './item-lines';
import { milliOf, showQty } from './maths';
import { allBranchesKey } from './stock-elsewhere';
import { money } from './ui';
import { qtyWords, unitWord } from './units-state';

// An item as one row (issue #1512, ADR-235): its name, one grey line with its prices, how many there are at the right and, only when
// it is low or finished, a word in colour under that. My stock draws it on a phone; the word is also on My stock's table and on Items.
//
// Which items are low or finished is the server's to say (ADR-077, ADR-203): the two lists it answers for `stock_level`, the same the
// chips show. The app never works out a level itself, so a row, a chip and its count always agree.

/** The items the server calls low and out, by id; each absent until its list is here. */
export interface Levels { low?: ReadonlySet<string>; out?: ReadonlySet<string> }

interface Where { /** One shop, or null for every shop. */ branchId: string | null; includeInactive: boolean; includeClosed: boolean }

function useLevel(level: StockLevel, { branchId, includeInactive, includeClosed }: Where, enabled: boolean) {
  const read = useQuery({
    // The keys of My stock's own lists, so what is kept on the phone for one serves the other.
    queryKey: branchId === null
      ? allBranchesKey({ query: '', categoryId: '', negativeOnly: false, level, includeClosed, includeInactive })
      : ['retail', 'stock', branchId, '', '', false, level, includeInactive],
    queryFn: async ({ signal }): Promise<unknown> => (branchId === null
      ? retail.listStockAllBranches({ query: '', categoryId: '', negativeOnly: false, level, includeClosed, includeInactive, signal })
      : retail.listStock({ branchId, query: '', categoryId: '', negativeOnly: false, level, includeInactive, signal })),
    enabled,
  });
  const data = read.data as { product_id?: string }[] | { items: { product_id?: string }[] } | undefined;
  const ids = useMemo(() => data && new Set((Array.isArray(data) ? data : data.items).map((r) => r.product_id ?? '')), [data]);
  return { read, ids };
}

/** The items low and out at a shop, or over every shop, whatever is searched: the list on screen is then narrowed by them on the phone. */
export function useStockLevels(where: Where, enabled: boolean) {
  const low = useLevel('low', where, enabled);
  const out = useLevel('out', where, enabled);
  const levels = useMemo<Levels>(() => ({ low: low.ids, out: out.ids }), [low.ids, out.ids]);
  return { levels, reads: { low: low.read, out: out.read } };
}

/** What to say of an item's stock in a word or two; `tone` is set only where the person must act. */
export interface StockWord { words: string; tone?: 'warning' | 'danger' }

export function stockWord({ id, qty, shops }: Pick<PriceLine, 'id' | 'qty' | 'shops'>, { low, out }: Levels): StockWord | null {
  if (milliOf(qty) < 0) return { words: 'Below zero', tone: 'danger' };
  // 4 in one shop and 4 below zero in another add up to 0, and there are 4 on a shelf.
  if (shops?.some((s) => milliOf(s.qty) < 0)) return { words: 'Below zero in a shop', tone: 'danger' };
  if (out?.has(id)) return { words: 'Out of stock', tone: 'danger' };
  if (low?.has(id)) return { words: shops && shops.length > 1 ? 'Low in a shop' : 'Low', tone: 'warning' };
  if (milliOf(qty) !== 0) return null;
  // An item no shop ever had is not finished (ADR-077). Until the server's list is here a 0 is said plainly, with no colour.
  return { words: out ? 'None yet' : 'Out of stock' };
}

/** The word under a quantity: a tint and words when it is low or finished, else plain grey. */
export function StockTag({ word }: { word: StockWord | null }) {
  if (!word) return null;
  return <span className={word.tone ? `badge badge-${word.tone}` : 'list-row-tag'}>{word.words}</span>;
}

const isPiece = (unit: string | undefined) => !unit?.trim() || unitWord(unit).toLowerCase() === 'piece';

/** How many: "270 metres", and for pieces the number alone, with the word for a screen reader. */
export function RowQty({ qty, unit }: { qty: string; unit?: string }) {
  if (isPiece(unit)) {
    const number = showQty(qty);
    return <>{number}<span className="visually-hidden">{qtyWords(qty, unit).slice(number.length)}</span></>;
  }
  return <>{qtyWords(qty, unit)}</>;
}

/** An amount in a row of prices. Every one is in the shop's currency, which a screen reader hears. */
function Bare({ minor }: { minor: number }) {
  const [code, amount] = money(minor).split(' ');
  return <span className="amount num"><span className="visually-hidden">{code} </span>{amount}</span>;
}

/** "Buy 2,000, sell 3,000 a metre": the prices the server sent, one that nobody has set said in words. */
export function RowPrices({ cost, sell, unit }: { cost?: number; sell?: number; unit?: string }) {
  if (cost === undefined && sell === undefined) return null;
  const each = isPiece(unit) ? '' : ` ${/^[aeiou]/i.test(unitWord(unit)) ? 'an' : 'a'} ${unitWord(unit).toLowerCase()}`;
  const buy = cost === undefined ? null : cost > 0 ? <>Buy <Bare minor={cost} /></> : <>No buying price yet</>;
  const price = sell === undefined ? null : sell > 0 ? <>{buy ? 'sell' : 'Sell'} <Bare minor={sell} /></> : <>{buy ? 'no' : 'No'} selling price yet</>;
  return <>{buy}{buy && price && ', '}{price}{(cost || sell) ? each : ''}</>;
}

/** Said in words, in the colour of the text: it is not about how many there are. */
const belowCost = ({ cost, sell }: PriceLine) => cost !== undefined && sell !== undefined && sell > 0 && sell < cost;

export interface StockRowsProps {
  lines: PriceLine[];
  levels: Levels;
  open: ReadonlySet<string>;
  onToggle: (id: string) => void;
  /** What a row opens in place: Change first, then the rest of the item. */
  detail: (line: PriceLine) => ReactNode;
}

export const StockRows = memo(function StockRows({ lines, levels, open, onToggle, detail }: StockRowsProps) {
  const base = useId();
  return (
    <ul className="ps-list stock-rows" aria-label="Items">
      {lines.map((l) => {
        const id = `${base}-${l.id}`;
        const shown = open.has(l.id);
        const packs = inPacks(l);
        const priced = l.cost !== undefined || l.sell !== undefined;
        return (
          <li key={l.id}>
            <button type="button" className="ps-line stock-row" aria-expanded={shown} aria-controls={shown ? id : undefined} onClick={() => onToggle(l.id)}>
              <span className="list-row-text">
                <span className="list-row-title">{l.name}</span>{' '}
                <span className="ps-note">{priced ? <RowPrices cost={l.cost} sell={l.sell} unit={l.unit} /> : l.category}</span>{' '}
                {packs && <><span className="ps-note">{packs}</span>{' '}</>}
                {l.kept && <><span className="ps-note">{l.kept}</span>{' '}</>}
                {l.notes?.map((note) => <span key={note} className="ps-note">{note} </span>)}
                {belowCost(l) && <span className="stock-row-check"><span aria-hidden="true">{icons.warning}</span>Sells below the buying price </span>}
              </span>
              <span className="list-row-end">
                <span className="list-row-amount"><RowQty qty={l.qty} unit={l.unit} /></span>{' '}
                <StockTag word={stockWord(l, levels)} />
              </span>
              <RowChevron />
            </button>
            {shown && <div id={id} className="ps-shops ps-detail">{detail(l)}</div>}
          </li>
        );
      })}
    </ul>
  );
});
