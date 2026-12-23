import { Link } from '@tanstack/react-router';
import { memo, useCallback, useId, useState, type ReactNode } from 'react';
import type { AllBranchesStock, StockRow } from '../../../api/retail';
import { WORDS } from '../../../app/glossary';
import { HelpTip } from '../../../app/ui/HelpTip';
import { RowChevron } from '../../../app/ui/ListRow';
import { branchLabel } from '../../../auth/branch';
import { icons } from '../../../components/icons';
import { milliOf, qtyString, showQty } from './maths';
import { keptWords } from './orders-state';
import { money } from './ui';
import { packsAndPieces, packsAndPiecesParts, qtyWords, type PackSize } from './units-state';

// One item as one line: its name, then the quantity, the buying price and the selling price in columns. Prices and stock (issue
// #1384) drew it first; My stock on a phone draws the same line (issue #1395, ADR-216), so the two lists read alike.

/** One item as this screen shows it, from either read. An undefined price was not sent; 0 is one nobody has set. */
export interface PriceLine {
  id: string;
  name: string;
  code: string;
  category: string;
  qty: string;
  unit?: string;
  pack?: PackSize;
  /** What open customer orders keep aside, in Stock's words ("3 free, 5 kept for orders"); null when they keep nothing. */
  kept: string | null;
  sell?: number;
  cost?: number;
  /** The quantity in each shop, when every shop is chosen. */
  shops?: { id: string; name: string; qty: string; kept: string | null; worth?: string }[];
  /** What My stock says under the figures as well: where the item is when none is here, or what it is worth (issue #1395). */
  notes?: string[];
}

export type Read = StockRow[] | AllBranchesStock;

/** The lines of one shop's stock list or of every shop's. */
export function linesOf(read: Read): PriceLine[] {
  if (Array.isArray(read)) return read.map((r) => ({ ...basics(r), qty: r.qty ?? '0', kept: keptWords(r.qty, r.reserved_qty) }));
  const names = new Map(read.branches.map((b) => [b.id, `${branchLabel(b)}${b.closed ? ' (closed)' : ''}`]));
  return read.items.map((r) => ({
    ...basics(r),
    qty: r.total_qty ?? '0',
    kept: keptEverywhere(r.balances ?? []),
    shops: (r.balances ?? []).map((b) => ({ id: b.branch_id ?? '', name: names.get(b.branch_id) ?? '', qty: b.qty ?? '0', kept: keptWords(b.qty, b.reserved_qty) })),
  }));
}

/** The shops' own words added up: what is free is counted shop by shop, so one below zero never takes from what another has free. */
function keptEverywhere(shops: { qty?: string; reserved_qty?: string }[]): string | null {
  const reserved = shops.reduce((sum, s) => sum + milliOf(s.reserved_qty ?? '0'), 0);
  const free = shops.reduce((sum, s) => sum + Math.max(0, milliOf(s.qty ?? '0') - milliOf(s.reserved_qty ?? '0')), 0);
  return keptWords(qtyString(free + reserved), qtyString(reserved));
}

const basics = (r: Pick<StockRow, 'product_id' | 'description' | 'code' | 'category' | 'unit' | 'standard_pack' | 'sell_minor' | 'cost_minor'>) => ({
  id: r.product_id ?? '',
  name: r.description ?? '',
  code: r.code ?? '',
  category: r.category ?? '',
  unit: r.unit,
  pack: r.standard_pack,
  sell: r.sell_minor,
  cost: r.cost_minor,
});

/** What an item needs said in words under its figures: a stock below zero, a selling price below the buying price. */
export function warningsOf(l: Pick<PriceLine, 'qty' | 'sell' | 'cost' | 'shops'>): string[] {
  const said: string[] = [];
  if (milliOf(l.qty) < 0) said.push('Stock is below zero');
  else if (l.shops?.some((s) => milliOf(s.qty) < 0)) said.push('Stock is below zero in a shop');
  if (l.cost !== undefined && l.sell !== undefined && l.sell > 0 && l.sell < l.cost) said.push('Sells below the buying price');
  return said;
}

/** Which price columns there are: those the server sent. */
export interface Columns { cost: boolean; sell: boolean }

export const columnsOf = (lines: PriceLine[] | undefined): Columns => ({
  cost: lines?.some((l) => l.cost !== undefined) ?? false,
  sell: lines?.some((l) => l.sell !== undefined) ?? false,
});

const NONE: ReadonlySet<string> = new Set();

/** The lines that are open, and the tap that opens or closes one. */
export function useOpenLines(first?: string): [ReadonlySet<string>, (id: string) => void] {
  const [open, setOpen] = useState(() => (first === undefined ? NONE : new Set([first])));
  const toggle = useCallback((id: string) => setOpen((was) => {
    const next = new Set(was);
    if (!next.delete(id)) next.add(id);
    return next;
  }), []);
  return [open, toggle];
}

/** Out of stock is said only when no shop has any: 4 in one shop and 4 below zero in another add up to 0, and there are 4 on a shelf. */
export function Quantity({ line: { qty, unit, shops } }: { line: PriceLine }) {
  if (milliOf(qty) === 0 && !shops?.some((s) => milliOf(s.qty) > 0)) return <span className="ps-word">Out of stock</span>;
  const number = showQty(qty);
  return <><span className="num">{number}</span><small>{qtyWords(qty, unit).slice(number.length)}</small></>;
}

/** The same quantity in cartons and pieces, for an item that holds at least one whole pack; its prices are for one piece. */
export function inPacks(l: PriceLine): string | null {
  const parts = packsAndPiecesParts(l.qty, l.unit, l.pack);
  return parts.total ? parts.inPacks : null;
}

export function Price({ minor }: { minor: number | undefined }) {
  if (!minor) return <span className="ps-word">No price yet</span>;
  const [code, amount] = money(minor).split(' ');
  return <span className="num"><small>{code} </small>{amount}</span>;
}

export function Warnings({ line }: { line: PriceLine }) {
  const said = warningsOf(line);
  if (said.length === 0) return null;
  return <span className="ps-warning"><span aria-hidden="true">{icons.warning}</span>{said.join('. ')}</span>;
}

/** A figure of a phone line; its heading is over the list, so the name is for a screen reader, and shows when large text stacks the figures. */
export function Figure({ name, children }: { name: string; children: ReactNode }) {
  return <span className="ps-figure"><span className="ps-figure-name">{name} </span><span>{children}</span></span>;
}

export const IN_STOCK = 'In stock';

export const IN_ALL = 'In all shops';

function LineBody({ line, columns, chevron }: { line: PriceLine; columns: Columns; chevron: ReactNode }) {
  return (
    <>
      <span className="ps-name">
        <span className="ps-title"><span>{line.name} </span>{inPacks(line) && <span className="ps-note">{inPacks(line)}</span>}</span>
        {chevron}
      </span>
      <span className="ps-figures">
        <Figure name={line.shops ? IN_ALL : IN_STOCK}><Quantity line={line} /></Figure>
        {columns.cost && <Figure name={WORDS.buyingPrice}><Price minor={line.cost} /></Figure>}
        {columns.sell && <Figure name={WORDS.sellingPrice}><Price minor={line.sell} /></Figure>}
      </span>
      {line.kept && <span className="ps-note">{line.kept}</span>}
      {line.notes?.map((note) => <span key={note} className="ps-note">{note}</span>)}
      <Warnings line={line} />
    </>
  );
}

/** The way to the item's own page, under an opened line. */
export function OpenItem({ line }: { line: Pick<PriceLine, 'id' | 'name'> }) {
  return <Link className="link-row" to="/staff/retail/items/$productId" params={{ productId: line.id }} aria-label={`Open ${line.name}`}>Open the item<RowChevron /></Link>;
}

/** The quantity in each shop, with what it is worth when My stock shows value. */
export function ShopLines({ line }: { line: PriceLine }) {
  return (
    <ul aria-label={`${line.name} in each shop`}>
      {(line.shops ?? []).map((s) => (
        <li key={s.id}>
          <span>{s.name}</span>
          <span className="num">{packsAndPieces(s.qty, line.unit, line.pack)}{milliOf(s.qty) < 0 && ', below zero'}{s.kept && <span className="ps-note">{s.kept}</span>}{s.worth && <span className="ps-note">{s.worth}</span>}</span>
        </li>
      ))}
    </ul>
  );
}

/** The quantity in each shop, and the way to the item. */
export function EachShop({ line, id }: { line: PriceLine; id: string }) {
  return <div id={id} className="ps-shops"><ShopLines line={line} /><OpenItem line={line} /></div>;
}

export interface LinesProps { lines: PriceLine[]; columns: Columns; open: ReadonlySet<string>; onToggle: (id: string) => void }

/**
 * On a phone: a line is one tap target, which opens the item, or with every shop chosen opens the quantity in each shop. My stock
 * gives `detail`, what every line opens there: the category, each shop, the item and Correct (issue #1395).
 */
export const PhoneLines = memo(function PhoneLines({ lines, columns, open, onToggle, detail }: LinesProps & { detail?: (line: PriceLine) => ReactNode }) {
  const base = useId();
  return (
    <ul className="ps-list" data-columns={1 + Number(columns.cost) + Number(columns.sell)} aria-label="Items">
      {lines.map((l) => {
        const opens = detail !== undefined || l.shops !== undefined;
        const id = `${base}-${l.id}`;
        return (
          <li key={l.id}>
            {opens ? (
              <button type="button" className="ps-line" aria-expanded={open.has(l.id)} aria-controls={open.has(l.id) ? id : undefined} onClick={() => onToggle(l.id)}>
                <LineBody line={l} columns={columns} chevron={<RowChevron />} />
              </button>
            ) : (
              <Link className="ps-line" to="/staff/retail/items/$productId" params={{ productId: l.id }}>
                <LineBody line={l} columns={columns} chevron={<RowChevron />} />
              </Link>
            )}
            {opens && open.has(l.id) && (detail ? <div id={id} className="ps-shops ps-detail">{detail(l)}</div> : <EachShop line={l} id={id} />)}
          </li>
        );
      })}
    </ul>
  );
});

/** The headings of a phone's figures, in the sticky search bar, so they stay in view while the list scrolls. */
export function PhoneHeadings({ columns, all, tip = true }: { columns: Columns; all: boolean; /** False where the row must stay low: My stock keeps the tip in its Filter sheet. */ tip?: boolean }) {
  return (
    <div className="ps-headings" data-columns={1 + Number(columns.cost) + Number(columns.sell)}>
      <span aria-hidden="true">{all ? IN_ALL : IN_STOCK}</span>
      {columns.cost && (tip
        ? <span><HelpTip tip="averageBuyingPrice" /><span aria-hidden="true">{WORDS.buyingPrice}</span></span>
        : <span aria-hidden="true">{WORDS.buyingPrice}</span>)}
      {columns.sell && <span aria-hidden="true">{WORDS.sellingPrice}</span>}
    </div>
  );
}
