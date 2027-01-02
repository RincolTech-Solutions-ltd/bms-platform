import { useQuery, useQueryClient, type QueryClient, type QueryKey } from '@tanstack/react-query';
import { Fragment, memo, useEffect, useId, useMemo, useRef, type ReactNode } from 'react';
import { retail, type StockLevel } from '../../../api/retail';
import { smallReadsFirst } from '../../../api/saved-items';
import { figuresOf, useListBehind, useReadingAgain, type Scope } from '../../../offline/item-figures';
import { RowChevron } from '../../../app/ui/ListRow';
import { icons } from '../../../components/icons';
import { READING_AGAIN, inPacks, type PriceLine } from './item-lines';
import { milliOf, showQty } from './maths';
import type { StaffPrices } from './staff-prices';
import { money } from './ui';
import { qtyWords, unitWord } from './units-state';

// An item as one row (issue #1512, ADR-235): its name, one grey line with its prices, how many there are at the right and, only when
// it is low or finished, a word in colour under that. My stock draws it on a phone; the word is also on My stock's table and on Items.
//
// Which items are low or finished is the server's to say (ADR-077, ADR-203): the two lists it answers for `stock_level`, the same the
// chips show. The app never works out a level itself, so a row, a chip and its count always agree.

/** One of the two lists: the items in it, and which quantities it may speak for. */
export interface Level {
  ids: ReadonlySet<string>;
  /** Items whose quantity on the screen came after this list was read: it says nothing about them. */
  unsure: ReadonlySet<string>;
}
/** The items the server calls low and out; each absent until its list is here. */
export interface Levels { low?: Level; out?: Level; /** Items just changed whose quantity has not come yet (issue #1603): the number shown is the old one. */ again?: ReadonlySet<string> }

/** Whether an item is in a list; undefined while the list is not here, or older than the item's quantity. */
const says = (level: Level | undefined, id: string) => (level === undefined || level.unsure.has(id) ? undefined : level.ids.has(id));

/** Out of stock is never said of an item with some left, however the two reads crossed. */
export const isOut = (id: string, qty: string, { out }: Levels) => milliOf(qty) <= 0 && says(out, id) === true;
export const isLow = (id: string, { low }: Levels) => says(low, id) === true;

/** What is on the screen: each item with its quantity (over every shop, each shop's too), and when it was read (0: not its own answer). */
export interface OnScreen { rows: readonly { id: string; qty: string }[] | undefined; at: number; /** Which list it is (offline/item-figures.ts): an item just changed was read on its own, after the rest. */ scope: Scope }

interface Where { /** One shop, or null for every shop. */ branchId: string | null; includeInactive: boolean; includeClosed: boolean; /** Only what this finds; empty for the whole shop. */ query?: string }

/** Since when each quantity has been what it is, by shop and item: a search, or a read that changed nothing, makes no list old. */
const SINCE = new WeakMap<QueryClient, Map<string, { qty: string; at: number }>>();

function sinceWhen(client: QueryClient, scope: string, { rows, at: listAt, scope: list }: OnScreen): ReadonlyMap<string, number> {
  const known = figuresOf(client);
  const seen = SINCE.get(client) ?? new Map<string, { qty: string; at: number }>();
  SINCE.set(client, seen);
  const since = new Map<string, number>();
  for (const { id, qty } of rows ?? []) {
    const key = `${scope}|${id}`;
    const before = seen.get(key);
    const at = listAt === 0 ? 0 : Math.max(listAt, known?.readAt(list, id) ?? 0);
    if (before?.qty === qty) since.set(id, before.at);
    else {
      since.set(id, at);
      if (at > 0 && at >= (before?.at ?? 0)) seen.set(key, { qty, at });
    }
  }
  return since;
}

const NONE: ReadonlySet<string> = new Set();

function useLevel(level: StockLevel, { branchId, includeInactive, includeClosed, query = '' }: Where, since: ReadonlyMap<string, number>, enabled: boolean) {
  const newest = useMemo(() => Math.max(0, ...new Set(since.values())), [since]);
  const read = useQuery({
    // Only the ids, under a key of their own: kept on the phone they are small beside the list itself, and no reader of
    // ['retail', 'stock', ...] takes them for rows.
    queryKey: ['retail', 'stock-level', branchId ?? 'all-branches', level, query, includeClosed, includeInactive],
    queryFn: async ({ signal }) => {
      // After the items just changed, or the list would be older than their rows and be read twice (issue #1603).
      const first = smallReadsFirst(signal);
      if (first) await first;
      // When it was asked, not when it came: a sale in between is not in it.
      const at = Math.max(Date.now(), newest);
      const filter = { query, categoryId: '', negativeOnly: false, level, includeInactive, signal };
      const rows: { product_id?: string }[] = branchId === null
        ? (await retail.listStockAllBranches({ ...filter, includeClosed })).items
        : await retail.listStock({ ...filter, branchId });
      return { at, ids: rows.map((r) => r.product_id ?? '') };
    },
    enabled,
  });
  const { data, isFetching, isError, refetch } = read;
  const at = data?.at;
  // A quantity newer than the list: the list is read again, once for each time that happens, also after a read that failed.
  const asked = useRef(0);
  useEffect(() => {
    if (!enabled || isFetching || at === undefined || at >= newest || asked.current === newest) return;
    asked.current = newest;
    void refetch({ cancelRefetch: false });
  }, [enabled, isFetching, at, newest, refetch]);
  const list = data?.ids;
  const ids = useMemo(() => list && new Set(list), [list]);
  const unsure = useMemo(() => {
    if (at === undefined || at >= newest) return NONE;
    return new Set([...since].filter(([, when]) => when > at).map(([id]) => id));
  }, [since, at, newest]);
  const answer = useMemo<Level | undefined>(() => ids && { ids, unsure }, [ids, unsure]);
  return { level: answer, at, isPending: read.isPending, isError, error: read.error, fetchStatus: read.fetchStatus, refetch };
}

/** The items low and out at a shop, or over every shop, whatever is searched: the list on screen is then narrowed by them on the phone. */
export function useStockLevels(where: Where, screen: OnScreen, enabled: boolean) {
  const client = useQueryClient();
  const scope = `${where.branchId ?? 'all-branches'}|${where.query ?? ''}`;
  const { rows, at, scope: list } = screen;
  const again = useReadingAgain(list);
  const since = useMemo(() => sinceWhen(client, scope, { rows, at, scope: list }), [client, scope, rows, at, list]);
  const low = useLevel('low', where, since, enabled);
  const out = useLevel('out', where, since, enabled);
  const levels = useMemo<Levels>(() => ({ low: low.level, out: out.level, again }), [low.level, out.level, again]);
  return { levels, reads: { low, out } };
}

/** Whether one item with none left is out of stock or was never held, read for that item alone. As the item page's own total, a closed shop is left out (issue #1582). */
export function useIsOut(where: { branchId: string | null; code: string; id: string; qty: string }, at: number): boolean {
  const client = useQueryClient();
  const { branchId, code, id, qty } = where;
  const since = useMemo(() => sinceWhen(client, `item|${branchId ?? ''}`, { rows: [{ id, qty }], at, scope: '' }), [client, branchId, id, qty, at]);
  const { level } = useLevel('out', { branchId, includeInactive: true, includeClosed: false, query: code }, since, milliOf(qty) === 0 && code !== '');
  return isOut(id, qty, { out: level });
}

/** The one quiet sign that the rest of a list is being read again after a save (issue #1603). */
export function ReadingRest({ queryKey, fetching }: { queryKey: QueryKey; fetching: boolean }) {
  return useListBehind(queryKey) && fetching ? <p className="hint" role="status">Reading the rest of the list again.</p> : null;
}

/** What to say of an item's stock in a word or two; `tone` is set only where the person must act. */
export interface StockWord { words: string; tone?: 'warning' | 'danger' }

export function stockWord({ id, qty, shops }: { id: string; qty: string; shops?: readonly { qty: string }[] }, levels: Levels): StockWord | null {
  if (levels.again?.has(id)) return { words: READING_AGAIN };
  if (milliOf(qty) < 0) return { words: 'Below zero', tone: 'danger' };
  // 4 in one shop and 4 below zero in another add up to 0, and there are 4 on a shelf.
  if (shops?.some((s) => milliOf(s.qty) < 0)) return { words: 'Below zero in a shop', tone: 'danger' };
  if (isOut(id, qty, levels)) return { words: 'Out of stock', tone: 'danger' };
  if (isLow(id, levels)) return { words: shops && shops.length > 1 ? 'Low in a shop' : 'Low', tone: 'warning' };
  if (milliOf(qty) !== 0) return null;
  // An item no shop ever had is not finished (ADR-077). Until the server has said so of this very 0 it is said plainly, with no colour.
  return { words: says(levels.out, id) === false ? 'None yet' : 'Out of stock' };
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

/** "Buy 2,000, sell 3,000, Wholesale 2,500 a metre": the prices the server sent, one that nobody has set said in words, and those of the lists opened to staff. */
export function RowPrices({ cost, sell, unit, open }: { cost?: number; sell?: number; unit?: string; open?: StaffPrices }) {
  if (cost === undefined && sell === undefined) return null;
  const each = isPiece(unit) ? '' : ` ${/^[aeiou]/i.test(unitWord(unit)) ? 'an' : 'a'} ${unitWord(unit).toLowerCase()}`;
  const buy = cost === undefined ? null : cost > 0 ? <>Buy <Bare minor={cost} /></> : <>No buying price yet</>;
  const price = sell === undefined ? null : sell > 0 ? <>{buy ? 'sell' : 'Sell'} <Bare minor={sell} /></> : <>{buy ? 'no' : 'No'} selling price yet</>;
  const listed = sell === undefined ? [] : open?.own.listed.filter((p) => p.from === undefined) ?? [];
  return <>{buy}{buy && price && ', '}{price}{listed.map((p) => <Fragment key={p.listId}>, {p.name} <Bare minor={p.minor} /></Fragment>)}{(cost || sell || listed.length > 0) ? each : ''}</>;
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

interface RowProps extends Pick<StockRowsProps, 'onToggle' | 'detail'> {
  line: PriceLine;
  shown: boolean;
  /** The two parts of its word apart, so a row is drawn again only when its own word changes. */
  words?: string;
  tone?: StockWord['tone'];
}

const StockItem = memo(function StockItem({ line: l, shown, words, tone, onToggle, detail }: RowProps) {
  const id = useId();
  const packs = inPacks(l);
  const priced = l.cost !== undefined || l.sell !== undefined;
  return (
    <li>
      <button type="button" className="ps-line stock-row" aria-expanded={shown} aria-controls={shown ? id : undefined} onClick={() => onToggle(l.id)}>
        <span className="list-row-text">
          <span className="list-row-title">{l.name}</span>{' '}
          <span className="ps-note">{priced ? <RowPrices cost={l.cost} sell={l.sell} unit={l.unit} open={l.open} /> : l.category}</span>{' '}
          {packs && <><span className="ps-note">{packs}</span>{' '}</>}
          {l.kept && <><span className="ps-note">{l.kept}</span>{' '}</>}
          {l.notes?.map((note) => <span key={note} className="ps-note">{note} </span>)}
          {belowCost(l) && <span className="stock-row-check"><span aria-hidden="true">{icons.warning}</span>Sells below the buying price </span>}
        </span>
        <span className="list-row-end">
          <span className="list-row-amount"><RowQty qty={l.qty} unit={l.unit} /></span>{' '}
          <StockTag word={words === undefined ? null : { words, tone }} />
        </span>
        <RowChevron />
      </button>
      {shown && <div id={id} className="ps-shops ps-detail">{detail(l)}</div>}
    </li>
  );
});

export const StockRows = memo(function StockRows({ lines, levels, open, onToggle, detail }: StockRowsProps) {
  return (
    <ul className="ps-list stock-rows" aria-label="Items">
      {lines.map((l) => {
        const word = stockWord(l, levels);
        return <StockItem key={l.id} line={l} shown={open.has(l.id)} words={word?.words} tone={word?.tone} onToggle={onToggle} detail={detail} />;
      })}
    </ul>
  );
});
