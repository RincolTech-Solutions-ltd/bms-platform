import { useEffect, useMemo, useRef } from 'react';
import { RETAIL_CURRENCY, type Product } from '../../../api/retail';
import { useBusinessToday } from '../../../app/ui/useBusinessToday';
import { Amounts } from '../../../components/Amounts';
import { formatMinor } from '../../../components/money';
import { copyReadAt } from '../../../offline/catalogue';
import { useCatalogue, useOffline } from '../../../offline/offline-context';
import { listPrice, resolvedHere, type SavedPriceList } from '../../../offline/price-lists';
import type { Catalogue } from '../../../offline/store';
import { milliOf } from './maths';
import { defaultPrice } from './sale-state';
import { qtyWords, sellingPacks, unitWord } from './units-state';

// The prices of the lists the owner opened to everyone who sells (issue #1808, FR-RET-155), beside an item's own price on My stock and on
// Prices and stock. They are read from the copy on the phone, the one Sell takes them from with no network, so both pages show them
// offline too and an item costs here what it costs on a sale. The owner sees what the staff see: a list that is not opened is not here.

export interface OpenList { id: string; name: string; strict: boolean }
/** A price in a list: `from` is the quantity it starts at, absent for a price of one. */
interface Listed { listId: string; name: string; minor: number; from?: string }
/** One of the item, or one of a package of it. */
interface UnitPrices { unit: string; retail: number; listed: Listed[] }
export interface StaffPrices { own: UnitPrices; packs: UnitPrices[] }
export interface OpenPrices { lists: readonly OpenList[]; of: (productId: string) => StaffPrices | undefined }

const NONE: OpenPrices = { lists: [], of: () => undefined };
const ONE = 1000;
/** A copy older than this is read again when the page opens, as the item picker does (issue #999). */
const FRESH_MS = 2 * 60 * 1000;

function pricesOf(product: Product, lists: readonly SavedPriceList[], today: string): StaffPrices | undefined {
  const inUnit = (unitId: string | undefined, unit: string): UnitPrices => {
    const retail = defaultPrice(product, unitId);
    const listed = lists.flatMap((l): Listed[] => {
      const one = resolvedHere(l, product, unitId, ONE, retail, today);
      const has = one.price_source === 'list' || one.piece_price_minor !== undefined;
      const larger = [...new Set(l.prices.filter((p) => milliOf(p.min_qty) > ONE).map((p) => p.min_qty))]
        .map((qty) => ({ qty, hit: listPrice(l, product, unitId, milliOf(qty), today) }))
        .filter(({ qty, hit }) => hit !== undefined && milliOf(hit.min_qty) === milliOf(qty))
        .sort((a, b) => milliOf(a.qty) - milliOf(b.qty));
      return [
        ...(has ? [{ listId: l.id, name: l.name, minor: one.unit_price_minor ?? retail }] : []),
        ...larger.map(({ qty, hit }) => ({ listId: l.id, name: l.name, minor: hit?.price_minor ?? 0, from: qty })),
      ];
    });
    return { unit, retail, listed };
  };
  const own = inUnit(undefined, product.unit ?? '');
  const packs = sellingPacks(product).map((k) => inUnit(k.unit_id, k.unit ?? '')).filter((p) => p.listed.length > 0);
  return own.listed.length > 0 || packs.length > 0 ? { own, packs } : undefined;
}

/** What the copy on the phone has of the lists opened to staff, by item. */
export function openPrices(copy: Catalogue | null, today: string): OpenPrices {
  const open = (copy?.priceLists ?? []).filter((l) => l.staff);
  if (!copy || open.length === 0) return NONE;
  // By item first: a shop of a thousand items is read through once, not once for each of them.
  const byItem = new Map<string, Map<string, SavedPriceList>>();
  for (const l of open) {
    for (const p of l.prices) {
      const lists = byItem.get(p.product_id) ?? new Map<string, SavedPriceList>();
      byItem.set(p.product_id, lists);
      const own = lists.get(l.id) ?? { ...l, prices: [] };
      own.prices.push(p);
      lists.set(l.id, own);
    }
  }
  const found = new Map<string, StaffPrices>();
  for (const product of Object.values(copy.products).flat()) {
    const lists = byItem.get(product.id ?? '');
    if (!lists || found.has(product.id ?? '')) continue;
    const prices = pricesOf(product, [...lists.values()], today);
    if (prices) found.set(product.id ?? '', prices);
  }
  const named = open.map(({ id, name, strict }) => ({ id, name, strict })).sort((a, b) => a.name.localeCompare(b.name));
  return found.size === 0 ? NONE : { lists: named, of: (id) => found.get(id) };
}

/** The same for a page, read again when it opens on an old copy. */
export function useOpenPrices(): OpenPrices {
  const offline = useOffline();
  const copy = useCatalogue();
  const today = useBusinessToday();
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current || !offline?.catalogue) return;
    asked.current = true;
    if (offline.connectivity.online() && Date.now() - copyReadAt(offline.catalogue) > FRESH_MS) void offline.refresh();
  }, [offline]);
  return useMemo(() => openPrices(copy, today), [copy, today]);
}

/** The lines with the prices staff may use, or the lines themselves when there are none. */
export const withOpenPrices = <T extends { id: string }>(lines: T[], prices: OpenPrices): (T & { open?: StaffPrices })[] =>
  (prices.lists.length === 0 ? lines : lines.map((l) => { const open = prices.of(l.id); return open ? { ...l, open } : l; }));

const amount = (minor: number) => formatMinor(minor, RETAIL_CURRENCY);
const word = (unit: string) => unitWord(unit).toLowerCase();
const retailWords = (minor: number) => (minor > 0 ? amount(minor) : 'No price yet');

/** The price of one in a list, where it has one. */
export const inList = (prices: StaffPrices | undefined, listId: string): number | undefined => prices?.own.listed.find((p) => p.listId === listId && p.from === undefined)?.minor;

/** What is said under the prices of an item: "Wholesale UGX 2,500" unless it has a column of its own, larger quantities, and each package. */
export function openPriceWords({ own, packs }: StaffPrices, withOwn: boolean): string[] {
  const from = (u: UnitPrices) => u.listed.filter((p) => p.from !== undefined).map((p) => `${p.name} from ${qtyWords(p.from ?? '', u.unit)}: ${amount(p.minor)}`);
  const one = (u: UnitPrices) => u.listed.filter((p) => p.from === undefined).map((p) => `${p.name} ${amount(p.minor)}`);
  return [
    ...(withOwn ? one(own) : []),
    ...from(own),
    ...packs.flatMap((k) => [`One ${word(k.unit)}: ${[retailWords(k.retail), ...one(k)].join(', ')}`, ...from(k)]),
  ];
}

/** The words of {@link openPriceWords}, each on its line under the selling price of a table. */
export function OpenPriceHints({ prices, withOwn = true }: { prices: StaffPrices | undefined; withOwn?: boolean }) {
  return <>{prices && openPriceWords(prices, withOwn).map((said) => <div key={said} className="hint"><Amounts>{said}</Amounts></div>)}</>;
}

/** Every price of one item, one to a line: what My stock opens under the row. */
export function OpenPriceList({ name, prices, sell }: { name: string; prices: StaffPrices | undefined; /** The selling price of the row, newer than the copy. */ sell?: number }) {
  if (!prices) return null;
  const { own, packs } = prices;
  const rows = [{ ...own, retail: sell ?? own.retail }, ...packs].flatMap((u) => [
    { label: `Retail, one ${word(u.unit)}`, said: retailWords(u.retail) },
    ...u.listed.map((p) => ({ label: `${p.name}, ${p.from === undefined ? `one ${word(u.unit)}` : `from ${qtyWords(p.from, u.unit)}`}`, said: amount(p.minor) })),
  ]);
  return (
    <ul aria-label={`Prices of ${name}`}>
      {rows.map(({ label, said }) => <li key={label}><span>{label}</span><span className="num">{said}</span></li>)}
    </ul>
  );
}
