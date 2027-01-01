import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { retail, type Product } from '../../../api/retail';
import { useAddressText } from '../../../app/back';
import { Segmented } from '../../../app/ui/Segmented';
import { Sheet } from '../../../app/ui/Sheet';
import { Loading } from '../../../components/states';
import { useCopyFollows } from '../../../offline/copy-follows';
import { itemsScope, useReadingAgain, useStockKnown } from '../../../offline/item-figures';
import { useOffline } from '../../../offline/offline-context';
import { READING_AGAIN } from './item-lines';
import { shownPhoto, usePhotoUrl } from './item-photo';
import { searchPriceWords, useSearchPrices, type SearchPrice } from './sale-search-prices';
import { stockWarning } from './sale-state';
import { ALL_ITEMS_KEY, ITEMS_FRESH_MS, StockWarning, money } from './ui';
import { Amounts } from '../../../components/Amounts';

// Sell by picture (issue #1196, ADR-184 decision 7, FR-RET-129): next to the search, a Pictures view shows the shop's items as
// photo cards with their name and price. An item with sizes and colours is one card; tapping it asks for the size and the
// colour as chips, each colour with its photo, and the photo on top follows the colour chosen. It must stay quick on a cheap
// phone: the list is the one the item picker already holds (the phone's offline copy, else the whole list read once), the cards
// come 24 at a time, and a card asks for its 240 px small copy only once it scrolls into view. Search or Pictures is kept per
// phone and is in the address (`pick`), so Back undoes the switch.

export type PickView = 'search' | 'pictures';

/** Where the phone keeps the last view chosen on Sell. */
export const PICK_VIEW_KEY = 'bms.sale.pick-view';

/** The cards drawn at first, and added by each Show more. */
export const CARDS_AT_ONCE = 24;

const isView = (raw: string): raw is PickView => raw === 'search' || raw === 'pictures';

/** The view this phone chose last; Search when it never chose or keeps nothing. */
export function rememberedView(): PickView {
  try {
    const kept = window.localStorage.getItem(PICK_VIEW_KEY);
    return kept !== null && isView(kept) ? kept : 'search';
  } catch {
    return 'search';
  }
}

/** Search or Pictures on Sell: in the address, started on what this phone chose last, and remembered when changed. */
export function usePickView(): [PickView, (view: PickView) => void] {
  const [view, setView] = useAddressText<PickView>('pick', rememberedView(), isView);
  const choose = (next: PickView) => {
    try {
      window.localStorage.setItem(PICK_VIEW_KEY, next);
    } catch {
      // A phone that keeps nothing still switches; it only forgets.
    }
    setView(next);
  };
  return [view, choose];
}

/** The Search or Pictures switch, drawn as part of the search (nothing stands above the search, ADR-181). */
export function PickViewSwitch({ view, onChange }: { view: PickView; onChange: (view: PickView) => void }) {
  return (
    <Segmented<PickView>
      label="Find items by"
      value={view}
      onChange={onChange}
      tour="sale-pick-view"
      options={[{ value: 'search', label: 'Search' }, { value: 'pictures', label: 'Pictures' }]}
    />
  );
}

/** One card of the grid: an item, or an item with sizes and colours and every size and colour of it on sale. */
export type PictureCard = { key: string; name: string; photoId?: string; priceMinor?: number; from: boolean; items: Product[] };

/** The cards of a list of items, A to Z: an item with sizes and colours is one card, priced from its lowest price. */
export function cardsOf(items: Product[]): PictureCard[] {
  const families = new Map<string, Product[]>();
  const cards: PictureCard[] = [];
  for (const p of items) {
    if (p.active === false) continue;
    const family = p.variant?.family_id;
    if (family) {
      const held = families.get(family);
      if (held) held.push(p);
      else families.set(family, [p]);
    } else {
      cards.push({ key: p.id ?? p.code ?? '', name: p.description ?? '', photoId: shownPhoto(p), priceMinor: p.sell_minor, from: false, items: [p] });
    }
  }
  for (const [family, variants] of families) {
    const sorted = [...variants].sort((a, b) => (a.variant?.position ?? 0) - (b.variant?.position ?? 0));
    const prices = sorted.map((v) => v.sell_minor).filter((n): n is number => n !== undefined);
    const lowest = prices.length > 0 ? Math.min(...prices) : undefined;
    cards.push({
      key: `family:${family}`,
      name: sorted[0]?.variant?.family_name ?? sorted[0]?.description ?? '',
      photoId: sorted.map(shownPhoto).find(Boolean),
      priceMinor: lowest,
      from: prices.some((n) => n !== lowest),
      items: sorted,
    });
  }
  return cards.sort((a, b) => a.name.localeCompare(b.name));
}

/** The sizes and colours of an item's variants, each once, in the item's order. */
export function optionsOf(items: Product[]): { sizes: string[]; colours: string[] } {
  const sizes: string[] = [];
  const colours: string[] = [];
  for (const v of items) {
    const s = v.variant?.size;
    const c = v.variant?.colour;
    if (s && !sizes.includes(s)) sizes.push(s);
    if (c && !colours.includes(c)) colours.push(c);
  }
  return { sizes, colours };
}

/** The variant of this size and colour, when the item has it (a choice left open matches an item that has none of that kind). */
export function variantFor(items: Product[], size: string | null, colour: string | null): Product | undefined {
  return items.find((v) => (v.variant?.size ?? null) === size && (v.variant?.colour ?? null) === colour);
}

/** A card's photo, asked for only once the card is near the screen (no IntersectionObserver: at once). */
function CardPhoto({ photoId, label }: { photoId?: string; label: string }) {
  const box = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (near || !box.current || typeof IntersectionObserver === 'undefined') return undefined;
    const watch = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        setNear(true);
        watch.disconnect();
      }
    }, { rootMargin: '200px' });
    watch.observe(box.current);
    return () => watch.disconnect();
  }, [near]);
  const url = usePhotoUrl(photoId, true, near);
  return (
    <span ref={box} className="pic-card-photo" aria-hidden="true">
      {url ? <img src={url} alt="" loading="lazy" decoding="async" /> : <span className="pic-card-none">{photoId ? '' : label.slice(0, 1).toUpperCase()}</span>}
    </span>
  );
}

/** What a card says of its price: on the sale being made (issue #1610), else the item's own; an item with sizes from its lowest. */
function cardPrice(card: PictureCard, inSale: (SearchPrice | undefined)[]): string | null {
  const known = inSale.filter((p) => p !== undefined);
  // Every size of an item is asked for or none is: with none, the card's own price is the one the sale takes.
  if (known.length < card.items.length) return card.priceMinor === undefined ? null : `${card.from ? 'from ' : ''}${money(card.priceMinor)}`;
  const priced = known.filter((p) => typeof p !== 'string').sort((a, b) => a.minor - b.minor);
  const [lowest] = priced;
  if (!lowest || known.includes('checking')) return searchPriceWords(known.includes('checking') ? 'checking' : known[0] ?? 'failed');
  return `${priced.some((p) => p.minor !== lowest.minor) ? 'from ' : ''}${searchPriceWords(lowest)}`;
}

function CardButton({ card, again, onTap }: { card: PictureCard; /** Items whose quantity is the one from before a save (issue #1618). */ again: ReadonlySet<string>; onTap: () => void }) {
  const only = card.items.length === 1 ? card.items[0] : undefined;
  const price = cardPrice(card, useSearchPrices(card.items));
  return (
    <button type="button" className="pic-card" onClick={onTap} aria-label={`${card.name}, ${price ?? 'no price'}${card.key.startsWith('family:') ? ', choose size and colour' : ''}`}>
      <CardPhoto photoId={card.photoId} label={card.name} />
      <span className="pic-card-name">{card.name}</span>
      {price !== null && <span className="pic-card-price"><Amounts>{price}</Amounts></span>}
      {only && (again.has(only.id ?? '') ? stockWarning(only) !== null && <span className="hint">{READING_AGAIN}</span> : <StockWarning product={only} />)}
    </button>
  );
}

/**
 * The Pictures view: the cards of the items on sale at `branchId`. `onAdd` gets the item (the variant chosen, for an item with
 * sizes and colours) and when its price was read, as the search's picks do.
 */
export function PictureGrid({ branchId, onAdd }: { branchId: string; onAdd: (p: Product, readAt?: string) => void }) {
  const offline = useOffline();
  const copy = offline?.catalogue?.products[branchId];
  const whole = useQuery({
    queryKey: [...ALL_ITEMS_KEY, branchId],
    queryFn: ({ signal }) => retail.listAllProducts({ branchId, signal }),
    enabled: copy === undefined,
    staleTime: ITEMS_FRESH_MS,
    retry: 1,
  });
  const items = copy ?? whole.data;
  const again = useReadingAgain(itemsScope(branchId));
  const known = useStockKnown(branchId);
  useCopyFollows(branchId, copy !== undefined);
  const readAt = copy !== undefined ? offline?.catalogue?.pricesAsOf : whole.dataUpdatedAt ? new Date(whole.dataUpdatedAt).toISOString() : undefined;
  const cards = useMemo(() => cardsOf(items ?? []), [items]);
  const [shown, setShown] = useState(CARDS_AT_ONCE);
  const [choosing, setChoosing] = useState<PictureCard | null>(null);
  if (items === undefined) {
    if (whole.isError) return <p role="alert" className="rt-flag">The items could not be read. Use Search, or try again when the connection is better.</p>;
    return <Loading>Loading the items</Loading>;
  }
  if (cards.length === 0) return <p className="empty-state">No items on sale here yet.</p>;
  const tap = (card: PictureCard) => {
    const only = card.items.length === 1 && !card.key.startsWith('family:') ? card.items[0] : undefined;
    if (only) onAdd(known(only), readAt);
    else setChoosing(card);
  };
  return (
    <div className="pic-grid-wrap" data-testid="picture-grid">
      <ul className="pic-grid">
        {cards.slice(0, shown).map((card) => (
          <li key={card.key}>
            <CardButton card={card} again={again} onTap={() => tap(card)} />
          </li>
        ))}
      </ul>
      {cards.length > shown && (
        <p>
          <button type="button" className="btn-ghost" onClick={() => setShown((n) => n + CARDS_AT_ONCE)}>{`Show more (${cards.length - shown} more)`}</button>
        </p>
      )}
      <VariantChooser card={choosing} onClose={() => setChoosing(null)} onPick={(p) => { setChoosing(null); onAdd(known(p), readAt); }} />
    </div>
  );
}

/** A colour chip with that colour's photo (its sizes show the colour's own photo, ADR-184 decision 4). */
function ColourChip({ colour, photoId, chosen, disabled, onChoose }: { colour: string; photoId?: string; chosen: boolean; disabled: boolean; onChoose: () => void }) {
  const url = usePhotoUrl(photoId, true);
  return (
    <button type="button" className="photo-chip" aria-pressed={chosen} disabled={disabled} onClick={onChoose}>
      {url && <img src={url} alt="" width={32} height={32} />}
      {colour}
    </button>
  );
}

/** The size and colour of an item picked by its picture, as chips; Add puts that size and colour on the sale. */
export function VariantChooser({ card, onClose, onPick }: { card: PictureCard | null; onClose: () => void; onPick: (p: Product) => void }) {
  const items = card?.items ?? [];
  const { sizes, colours } = optionsOf(items);
  const [size, setSize] = useState<string | null>(null);
  const [colour, setColour] = useState<string | null>(null);
  const [asked, setAsked] = useState(false);
  useEffect(() => {
    setAsked(false);
    // A new card starts afresh; a kind with one choice is chosen already.
    setSize(sizes.length === 1 ? (sizes[0] ?? null) : null);
    setColour(colours.length === 1 ? (colours[0] ?? null) : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card?.key]);
  const picked = (sizes.length === 0 || size !== null) && (colours.length === 0 || colour !== null) ? variantFor(items, size, colour) : undefined;
  const inSale = useSearchPrices(picked ? [picked] : [])[0];
  const pickedPrice = inSale !== undefined ? searchPriceWords(inSale) : picked?.sell_minor !== undefined ? money(picked.sell_minor) : null;
  const ofColour = (c: string | null) => items.find((v) => (v.variant?.colour ?? null) === c);
  const heroId = shownPhoto(picked ?? ofColour(colour) ?? items[0] ?? {}) ?? card?.photoId;
  const hero = usePhotoUrl(heroId, true);
  const has = (s: string | null, c: string | null) => items.some((v) => (s === null || v.variant?.size === s) && (c === null || v.variant?.colour === c));
  return (
    <Sheet
      open={card !== null}
      onClose={onClose}
      title={card?.name ?? ''}
      actions={
        <button type="button" className="rt-primary" onClick={() => (picked ? onPick(picked) : setAsked(true))}>
          {picked ? `Add ${picked.description ?? ''}` : 'Add'}
        </button>
      }
    >
      <div className="pic-choose" data-testid="variant-chooser">
        <span className="pic-choose-photo">{hero ? <img src={hero} alt={`Photo of ${card?.name ?? ''}${colour ? `, ${colour}` : ''}`} data-photo={heroId} /> : <span className="pic-card-none" aria-hidden="true" />}</span>
        {pickedPrice !== null && <p className="pic-card-price"><Amounts>{pickedPrice}</Amounts></p>}
        {asked && !picked && <p role="alert" className="rt-flag">{`Choose ${[sizes.length > 0 && size === null ? 'a size' : null, colours.length > 0 && colour === null ? 'a colour' : null].filter(Boolean).join(' and ') || 'a size and colour the item has'} first.`}</p>}
        {colours.length > 0 && (
          <div className="chip-row" role="group" aria-label="Colour">
            {colours.map((c) => (
              <ColourChip key={c} colour={c} photoId={shownPhoto(ofColour(c) ?? {})} chosen={colour === c} disabled={!has(size, c)} onChoose={() => setColour(colour === c ? null : c)} />
            ))}
          </div>
        )}
        {sizes.length > 0 && (
          <div className="chip-row" role="group" aria-label="Size">
            {sizes.map((s) => (
              <button key={s} type="button" className="photo-chip" aria-pressed={size === s} disabled={!has(s, colour)} onClick={() => setSize(size === s ? null : s)}>{s}</button>
            ))}
          </div>
        )}
      </div>
    </Sheet>
  );
}
