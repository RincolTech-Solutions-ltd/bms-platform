import { useEffect, useMemo, useState } from 'react';
import { RetailError, type Category, type Product } from '../../../api/retail';
import { branchLabel } from '../../../auth/branch';
import { Amounts } from '../../../components/Amounts';
import { useCopyFollows } from '../../../offline/copy-follows';
import { itemsScope, useReadingAgain } from '../../../offline/item-figures';
import { READING_AGAIN } from './item-lines';
import { copyReadAt, findItems, realItemOf, savedItems } from '../../../offline/catalogue';
import { useCatalogue, useOffline, useOnline, useOutbox } from '../../../offline/offline-context';
import { useNotTheInternet } from '../../../offline/not-the-internet';
import { asOfWords } from '../../../offline/saved-stock';
import { useStaff } from '../context';
import { findByBarcodeIn } from './barcode-state';
import { ChangeItem } from './change-item';
import { holds, holdsAt } from './permissions';
import { looksLikeBarcode } from './phone-find-state';
import { money, useCostAccess } from './ui';
import { qtyWords } from './units-state';

// Items from the phone's own copy (issue #1597): the copy Sell and Buy stock search with no internet (ADR-067 decision 2) stands in for
// the server's list on the Items page while that has not come, and for one item opened from it. It holds the items in use only.

/** A list with no answer for this long shows the phone's copy meanwhile. The same wait as the ping that says offline. */
export const SLOW_AFTER_MS = 3_000;
/** The rows shown at a time, as many as a page of the server's list. */
export const ROWS_AT_A_TIME = 50;

export const DELETED_NOT_KEPT = 'This phone keeps only the items in use, so deleted items need the internet.';
export const NEW_NOT_SENT = 'This item was added on this phone, so it can be changed here once it is sent.';
export const SENT_NOT_READ = 'This item was sent, and it can be changed here once this phone reads its list again.';
export const REST_NEEDS_NET = 'Changing the rest of an item needs the internet.';

/** The server refused this read, also while the app tries it once more by itself, when the read has no error of its own yet. */
export const wasRefused = (read: { error: unknown; failureReason: unknown }): boolean => saidNo(read.error ?? read.failureReason);

/** Whether `waiting` has lasted SLOW_AFTER_MS. It goes on over a new search or filter, so typing on a weak signal does not start it again. */
export function useSlow(waiting: boolean): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setSlow(true), SLOW_AFTER_MS);
    return () => { clearTimeout(timer); setSlow(false); };
  }, [waiting]);
  return waiting && slow;
}

/** The server answered and said no (a right taken away): the phone's copy never stands in for that answer. */
export const saidNo = (error: unknown): boolean => error instanceof RetailError && error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429;

export interface PhoneCopy {
  /** Every item in use, in the server's order, those added on this phone first. */
  items: Product[];
  /** The categories of those items, for when the category list itself is not here. */
  categories: Category[];
  /** When the phone read it. */
  at: number;
}

/** The phone's copy of a shop's items, or of every shop's once each; null when this phone has none. */
export function usePhoneCopy(branchId: string | undefined): PhoneCopy | null {
  const read = useOffline()?.catalogue ?? null;
  const withNew = useCatalogue();
  return useMemo(() => {
    if (!read || !withNew || Object.keys(read.products).length === 0) return null;
    const sent = new Set(Object.values(read.products).flat().map((p) => p.id));
    // How many there are of an item added here is known once the server has it: that is not the same as none.
    const items = savedItems(withNew, branchId).map((p) => (sent.has(p.id) ? p : { ...p, qty: undefined }));
    const categories = new Map<string, Category>();
    for (const p of items) if (p.category_id && !categories.has(p.category_id)) categories.set(p.category_id, { id: p.category_id, name: p.category, active: true });
    return { items, categories: [...categories.values()].sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '')), at: copyReadAt(read) };
  }, [read, withNew, branchId]);
}

/** What the phone's copy answers to a search, a unit and a category, and how many of what it finds are in each category. */
export function findOnPhone(items: Product[], { term, unitId, categoryId }: { term: string; unitId: string; categoryId: string }): { found: Product[]; counts: ReadonlyMap<string, number> } {
  const scanned = looksLikeBarcode(term) ? findByBarcodeIn(items, term)?.product : undefined;
  const inUnit = (p: Product) => unitId === '' || p.unit_id === unitId || (p.packs ?? []).some((k) => k.unit_id === unitId && k.active !== false);
  const matches = (scanned ? [scanned] : findItems(items, term)).filter(inUnit);
  const counts = new Map<string, number>();
  for (const p of matches) if (p.category_id) counts.set(p.category_id, (counts.get(p.category_id) ?? 0) + 1);
  return { found: categoryId === '' ? matches : matches.filter((p) => p.category_id === categoryId), counts };
}

/** Why the phone's copy is on screen. */
export type PhoneWhy = 'offline' | 'slow' | 'failed';

export function phoneListWords(why: PhoneWhy, at: number, now: number = Date.now(), reached = 'No internet'): string {
  const when = asOfWords(at, Math.max(now, at));
  if (why === 'failed') return `Could not load the list, so this is the one saved on this phone at ${when}.`;
  return `${why === 'slow' ? 'The internet is slow' : reached}, so this is the list saved on this phone at ${when}.`;
}

/** The one line over the phone's own list: that it is, and from when. */
export function PhoneListNote({ why, at, onRetry }: { why: PhoneWhy; at: number; onRetry: () => void }) {
  const reached = useNotTheInternet() ? 'BMS cannot be reached' : undefined;
  return (
    <>
      <p className="hint" role="status" data-testid="phone-list">{phoneListWords(why, at, undefined, reached)}</p>
      {why === 'failed' && <p><button type="button" className="btn-sm" onClick={onRetry}>Try again</button></p>}
    </>
  );
}

export interface SavedItem {
  product: Product;
  /** Added on this phone, and not in the phone's copy yet: no version to change, no stock and no time it was read. */
  added: boolean;
  /** Added on this phone, with no id of the server known here: it is never asked for. */
  noServerId: boolean;
  /** Such an item that was sent all the same, by an app that did not keep the id (review of #1601). */
  sent: boolean;
  /** How many each shop the person may read held, when the phone read it. */
  shops: { id: string; name: string; qty: string }[];
  at: number;
}

/** The id the server gave an item added on this phone, once it was sent; any other id as it is. The server knows no temporary id. */
export function useSentId(id: string): string {
  const read = useOffline()?.catalogue;
  const item = useOutbox().items.find((i) => i.entry?.newItem?.id === id && i.state === 'sent');
  return useMemo(() => (item && (item.recorded?.id || realItemOf(item, Object.values(read?.products ?? {}).flat())?.id)) || id, [item, read, id]);
}

/** One item as this phone has it: in the shop in use, or in every shop it has. `id` may be the temporary one of an item added here. */
export function useSavedItem(id: string, branchId: string | null): SavedItem | null {
  const realId = useSentId(id);
  const sent = useOutbox().items.some((i) => i.entry?.newItem?.id === id && i.state === 'sent');
  const { me } = useStaff();
  const read = useOffline()?.catalogue ?? null;
  const withNew = useCatalogue();
  return useMemo(() => {
    if (!read || !withNew) return null;
    const real = Object.values(read.products).flat().find((p) => p.id === realId);
    const product = real ?? Object.values(withNew.products).flat().find((p) => p.id === id);
    if (!product) return null;
    const shops = (me.branches ?? []).flatMap((b) => {
      const qty = read.products[b.id ?? '']?.find((p) => p.id === realId)?.qty;
      return b.id && qty !== undefined && (branchId === null || branchId === b.id) && holdsAt(me, 'retail.stock.read', b.id) ? [{ id: b.id, name: branchLabel(b), qty }] : [];
    });
    return { product, added: real === undefined, noServerId: real === undefined && realId === id, sent, shops, at: copyReadAt(read) };
  }, [read, withNew, id, realId, sent, branchId, me]);
}

/**
 * The item a page shows from the phone, or null. An item whose price is being changed stays, whatever comes meanwhile (the internet, the
 * server's own item, a newer copy without it), until its sheet is closed: what was typed there is only in that sheet.
 */
export function useKeepWhileChanging(id: string, saved: SavedItem | null, wanted: boolean): { shown: SavedItem | null; onChanging: (open: boolean) => void } {
  const [held, setHeld] = useState<{ id: string; saved: SavedItem } | null>(null);
  const changing = held?.id === id ? (saved ?? held.saved) : null;
  const shown = changing ?? (wanted ? saved : null);
  return { shown, onChanging: (open) => setHeld(open && shown ? { id, saved: shown } : null) };
}

/** How many a shop had when the copy was read, or that the number is from before a save (issue #1618). */
function ShopStock({ shop, item }: { shop: SavedItem['shops'][number]; item: SavedItem['product'] }) {
  const again = useReadingAgain(itemsScope(shop.id)).has(item.id ?? '');
  useCopyFollows(shop.id, true);
  return <p>In stock at {shop.name}: <strong className="num">{qtyWords(shop.qty, item.unit)}</strong>{again && <> <span className="hint">{READING_AGAIN}</span></>}</p>;
}

/** One item read from the phone while the server's own cannot be had: what it is, what it sells for and how many there were. */
export function ItemOnPhone({ saved: { product: p, added, noServerId, sent, shops, at }, branchId, onChanging }: { saved: SavedItem; branchId: string | null; /** The price sheet was opened or closed. */ onChanging: (open: boolean) => void }) {
  const { me } = useStaff();
  const online = useOnline();
  const canCost = useCostAccess();
  const [changing, setChanging] = useState(false);
  // The price is the one thing changed offline (ADR-152), on a copy that carries its version. A sheet that is open stays when the internet is back.
  const mayPrice = !online && !added && typeof p.version === 'number' && holds(me, 'retail.price.edit');
  return (
    <section aria-label={p.description} data-testid="item-on-phone">
      <h2>{p.description}</h2>
      <p className="hint">{[p.code, p.category, p.unit && `per ${p.unit}`].filter(Boolean).join(', ')}</p>
      {p.sell_minor !== undefined && <p>Sells at <strong><Amounts>{money(p.sell_minor)}</Amounts></strong>{canCost && p.cost_minor !== undefined && <>, last paid <Amounts>{money(p.cost_minor)}</Amounts></>}</p>}
      {shops.map((s) => <ShopStock key={s.id} shop={s} item={p} />)}
      {!added && <p className="hint">Saved on this phone at {asOfWords(at, Math.max(Date.now(), at))}.</p>}
      {(mayPrice || changing) && <p><ChangeItem main productId={p.id ?? ''} name={p.description ?? 'this item'} branchId={branchId} label="Change the price" onOpen={(open) => { setChanging(open); onChanging(open); }} /></p>}
      <p className="hint">{!noServerId ? REST_NEEDS_NET : sent ? SENT_NOT_READ : NEW_NOT_SENT}</p>
    </section>
  );
}
