import { useQueries, useQuery } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { RETAIL_CURRENCY, retail, type PriceList, type Product, type WholesaleCheck, type WholesaleSaved } from '../../../api/retail';
import { Field } from '../../../app/ui/Field';
import { FoldedRow } from '../../../app/ui/FoldedRow';
import { MoneyAmountInput } from '../../../app/ui/MoneyInput';
import { PickOne } from '../../../app/ui/PickOne';
import { useBusinessToday } from '../../../app/ui/useBusinessToday';
import { useSettledValue } from '../../../app/ui/useLiveSearch';
import { Amounts } from '../../../components/Amounts';
import { parseMinor } from '../../../components/money';
import { useCatalogue, useOffline, useOnline, useOutbox } from '../../../offline/offline-context';
import { newItemRef } from '../../../offline/outbox';
import { WHOLESALE, setsPriceLists, refInUse } from '../../../offline/price-lists';
import { useStaff } from '../context';
import { newIdempotencyKey } from './idempotency';
import { PRICE_EDIT, holds } from './permissions';
import { newerWords } from '../../../offline/entries';
import { PRICE_FLOOR_DELAY_MS } from './price-floor-state';
import { priceFlag } from './price-list-state';
import { asksProfit } from './profit-bands-state';
import { ScreenLink } from './screen-link';
import { StaffStanding } from './staff-switch';
import { Note, money } from './ui';
import { checkToAsk, emptyWords, listState, listToSend, lowWords, nothingShown, pricedFrom, pricesNow, shownPrice, typePrice, typedFor, wholesaleHold, wholesaleWrong, type JudgedItem, type ListName, type ListState, type PricedFrom, type PricesNow, type TypedPrices, type WholesaleHold, type WholesaleUnit } from './wholesale-state';

// The wholesale prices on Quick add, on each line of Buy stock (issue #1613) and on an item's own page (issue #1628, ADR-243): one folded row under the item's own price, so the
// page stays short for a shop that sells only at retail. Whoever may not change price lists has no row; the server refuses the prices too.

export interface Wholesale {
  /** This person may set list prices, and the business uses price lists. */
  on: boolean;
  state: ListState;
  /** Why the lists are not known, while they are not. */
  unread: string;
  /** What the list is called in the request. */
  send: { wholesale_list_id?: string; wholesale_list_ref?: string };
  /** The prices an item has in that list now; undefined while they are not known. */
  nowOf: (productId: string | undefined) => PricesNow | undefined;
  /** The units it has a price for only from a larger quantity. */
  fromOf: (productId: string | undefined) => PricedFrom;
  /** The prices in this list are the least staff may sell at: it is known to have no minimum profit of its own (issue #1787). */
  leastForStaff: boolean;
  /** That list as the server has it, for whether staff may use it (issue #1808); not known with no internet. */
  onServer?: PriceList;
}

/** The list the prices of this form go in, and what `items` have in it now: from the server, or from the phone with no internet. */
export function useWholesale(chosen: string | undefined, items: readonly Pick<Product, 'id' | 'unit_id'>[] = []): Wholesale {
  const { me } = useStaff();
  const on = setsPriceLists(me);
  const offlineMode = useOnline() === false && useOffline() !== null;
  const today = useBusinessToday();
  const outbox = useOutbox().items;
  const copy = useCatalogue();
  // One temporary id for as long as the form is open; an entry still waiting that makes the list lends its own, so there is one list.
  const own = useRef<string>();
  own.current ??= newIdempotencyKey();
  const read = useQuery({ queryKey: ['retail', 'price-lists'], queryFn: () => retail.listPriceLists(), enabled: on && !offlineMode });
  const phone: ListName[] | undefined = copy?.priceLists?.map((l) => ({ id: l.id, name: l.name, ...(l.made ? { made: l.made } : {}), ...(l.strict ? { strict: true as const } : {}) }));
  const server: ListName[] | undefined = read.data?.filter((l) => l.active !== false).map((l) => ({ id: l.id ?? '', name: l.name ?? '', ...(l.strict ? { strict: true as const } : {}) }));
  const fromPhone = phone !== undefined && (offlineMode || server === undefined);
  const state = fromPhone
    ? listState(phone, copy?.listsOff === true, chosen)
    : listState(server, (read.data?.length ?? 0) > 0, chosen);
  const list = state.kind === 'one' ? state.list : undefined;
  const bands = useQuery({ queryKey: ['retail', 'profit-bands'], queryFn: () => retail.profitBands(), enabled: on && !offlineMode && holds(me, PRICE_EDIT), retry: false });
  // Said only when it is known: a list that is still to be made has no set, and one with a set is judged by that set.
  const leastForStaff = state.kind === 'new' || Boolean(list?.made) || (list !== undefined && bands.data !== undefined && !bands.data.sets?.some((s) => s.price_list_ids?.includes(list.id) && asksProfit(s)));
  const added = new Set(outbox.map(newItemRef).filter((r): r is string => r !== undefined));
  const asked = useQueries({
    queries: items.map((p) => ({
      queryKey: ['retail', 'price-list-items', list?.id ?? '', 'item', p.id ?? ''],
      queryFn: () => retail.listPriceListItems(list?.id ?? '', { productId: p.id ?? '', limit: 200 }),
      // An item added on this phone is not known to the server under its temporary id.
      enabled: on && !offlineMode && list !== undefined && !list.made && Boolean(p.id) && !added.has(p.id ?? ''),
      retry: false,
    })),
  });
  const rowsOf = (productId: string | undefined) => {
    const at = items.findIndex((p) => p.id === productId);
    const saved = copy?.priceLists?.find((l) => l.id === list?.id)?.prices.filter((p) => p.product_id === productId);
    const rows = (offlineMode ? undefined : asked[at]?.data?.items) ?? saved ?? (added.has(productId ?? '') && list ? [] : undefined);
    const own = items[at]?.unit_id;
    return rows && { own, rows: rows.map((r) => (r.unit_id === '' ? { ...r, unit_id: own } : r)) };
  };
  const nowOf = (productId: string | undefined): PricesNow | undefined => {
    if (state.kind === 'new') return {};
    const held = rowsOf(productId);
    return held && pricesNow(held.rows, held.own, today);
  };
  const fromOf = (productId: string | undefined): PricedFrom => {
    const held = state.kind === 'new' ? undefined : rowsOf(productId);
    return held ? pricedFrom(held.rows, held.own, today) : {};
  };
  return { on, state, unread: offlineMode ? WHOLESALE_UNREAD : read.isError ? WHOLESALE_FAILED : 'Reading the price lists.', send: listToSend(state, refInUse(outbox) ?? own.current), nowOf, fromOf, leastForStaff, onServer: offlineMode ? undefined : read.data?.find((l) => l.id === list?.id) };
}

export const WHOLESALE_PRICES = 'Wholesale prices';
/** Issue #1787: said under the prices, since a price in a list is the least that staff may sell at. */
export const WHOLESALE_LEAST = 'Staff cannot sell below these prices.';
/** With several lists on, a sale without a list goes by the lowest of them. */
export const WHOLESALE_LEAST_OF_ALL = 'Staff cannot type less than the lowest price your lists have.';
export const WHOLESALE_UNREAD = 'The price lists are not on this phone yet. Connect once, then set wholesale prices.';
export const WHOLESALE_FAILED = 'The price lists could not be read. Check the connection.';
export const WHOLESALE_OFF = 'Your price lists are switched off. Switch one on in Price lists first.';
export const WHOLESALE_CHOOSE = 'Choose the price list first. The prices are typed after that.';

/** Why a form with wholesale prices waits, in one line. */
export function holdWords(hold: WholesaleHold): string {
  switch (hold.kind) {
    case 'unread': return 'Wait until the price lists are read, or take the wholesale prices off.';
    case 'off': return 'Your price lists are switched off. Take the wholesale prices off to save.';
    case 'choose': return 'Choose the price list for the wholesale prices.';
    case 'other': return `These prices were typed for ${hold.name}. Choose what to do with them.`;
    case 'dated': return 'A price here has dates. Empty it, and change it on Price lists.';
    case 'amount': return 'Check the wholesale prices.';
  }
}

/** What the prices do, and what a unit left empty does then: a package follows the single unit (issue #1621), whose word is `own` where there are packages. */
export const listLine = (list: Pick<ListName, 'name' | 'strict'>, own?: string): string =>
  own ? `Sell takes these prices when ${list.name} is chosen. A package left empty follows the price for one ${own}.`
    : `Sell takes these prices when ${list.name} is chosen; one left empty ${list.strict ? 'is not sold there' : 'sells at its retail price'}.`;

/** What the server says of each price typed, by unit (issue #1625): its own rule for a price too low, asked once the typing rests. */
function useJudged(wholesale: Wholesale, item: JudgedItem, units: readonly WholesaleUnit[], typed: TypedPrices | undefined): Record<string, WholesaleCheck | undefined> {
  const online = useOnline();
  const asked = checkToAsk(item, units, typed, wholesale.state);
  const text = asked ? JSON.stringify(asked.body) : '';
  const settled = useSettledValue(text, PRICE_FLOOR_DELAY_MS, '');
  const read = useQuery({
    queryKey: ['retail', 'wholesale-check', settled],
    queryFn: () => retail.checkWholesalePrices(JSON.parse(settled)),
    enabled: wholesale.on && online && settled !== '',
    retry: false,
    staleTime: 15_000,
  });
  if (!asked || settled !== text || read.error) return {};
  return Object.fromEntries(asked.ids.map((unit, i) => [unit, read.data?.prices?.[i]]));
}

export function WholesaleRow({ id, wholesale, item, units, typed, now, onTyped, onList, showErrors = false, disabled = false, standing = false, name }: {
  id: string;
  wholesale: Wholesale;
  item: JudgedItem;
  units: readonly WholesaleUnit[];
  typed: TypedPrices | undefined;
  /** What the item has in the list now; undefined when it is not known. */
  now: PricesNow | undefined;
  onTyped: (next: TypedPrices) => void;
  onList: (list: ListName) => void;
  showErrors?: boolean;
  /** Being saved, or sent with an answer that is not known yet. */
  disabled?: boolean;
  /** Say who can use the list (issue #1808): in the form of one item, not on each line of a delivery. */
  standing?: boolean;
  /** The item, said to a screen reader where several items have this row. */
  name?: string;
}) {
  const { state } = wholesale;
  const ids = units.map((u) => u.id);
  const hold = wholesaleHold(typed, ids, state, now);
  // Prices typed for another list stay out of the fields of this one until the person says where they go.
  const ready = (state.kind === 'new' || state.kind === 'one') && hold?.kind !== 'other';
  const said = units.flatMap((u) => {
    const minor = parseMinor(shownPrice(typed, now, u.id), RETAIL_CURRENCY);
    return minor === null ? [] : [`${money(minor)} for one ${u.word}`];
  });
  const list = state.kind === 'one' ? state.list : { name: WHOLESALE };
  const empty = emptyWords(units, typed, now, list, wholesale.fromOf(item.productId));
  const judged = useJudged(wholesale, item, units, typed);
  const set = [...said, ...(empty.row ? [empty.row] : [])];
  const stopped = showErrors && hold !== null;
  const why = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (stopped) why.current?.scrollIntoView?.({ block: 'nearest' });
  }, [stopped]);
  return (
    <FoldedRow
      label={WHOLESALE_PRICES}
      testId={`${id}-wholesale`}
      forced={stopped}
      disabled={disabled}
      value={state.kind === 'choose' ? 'Choose the list' : set.length === 0 ? nothingShown(state, now) : undefined}
      meta={state.kind !== 'choose' && set.length > 0 ? set.join(', ') : undefined}
    >
      {name && <p className="visually-hidden">{name}</p>}
      {hold && (stopped || !ready) && (
        <div ref={why} className="stack" data-testid={`${id}-wholesale-hold`}>
          <p role="alert" className="rt-flag">{holdWords(hold)}</p>
          {!ready && (
            <p className="cluster">
              {hold.kind === 'other' && state.kind === 'one' && <button type="button" className="btn-sm" onClick={() => onList(state.list)}>{`Save them in ${state.list.name}`}</button>}
              <button type="button" className="btn-sm" onClick={() => onTyped({})}>Take them off</button>
            </p>
          )}
        </div>
      )}
      {state.kind === 'unread' && <Note>{wholesale.unread}</Note>}
      {state.kind === 'off' && <><Note>{WHOLESALE_OFF}</Note><p><ScreenLink screen="priceLists" to="/staff/retail/price-lists">Open Price lists</ScreenLink></p></>}
      {state.on.length > 1 && (
        <PickOne label="Price list" value={state.kind === 'one' ? state.list.id : null} options={state.on.map((l) => ({ value: l.id, label: l.name }))} onChange={(value) => { const list = state.on.find((l) => l.id === value); if (list) onList(list); }} />
      )}
      {state.kind === 'choose' && <p className="hint">{WHOLESALE_CHOOSE}</p>}
      {ready && <p className="hint" data-testid={`${id}-wholesale-list`}>{listLine(list, units.length > 1 ? units.find((u) => u.id === '')?.word : undefined)}</p>}
      {ready && units.map((u) => {
        const text = shownPrice(typed, now, u.id);
        const minor = parseMinor(text, RETAIL_CURRENCY);
        const dated = now?.[u.id]?.dated === true;
        const hint = dated ? 'This price has dates. Change it on Price lists.'
          : typed?.[u.id] && text.trim() === '' ? 'This price is taken off when you save.'
            : now === undefined && text.trim() === '' ? 'Leave it empty to keep the price it has now.'
              : lowWords(minor, u.costMinor, judged[u.id]) ?? empty.under(u.id) ?? undefined;
        return (
          <Field
            key={u.id}
            id={`${id}-wholesale-${u.id || 'own'}`}
            label={`Wholesale price for one ${u.word} (${RETAIL_CURRENCY})`}
            hint={hint}
            error={wholesaleWrong(typed, [u.id]) ? `Type the price in ${RETAIL_CURRENCY}, or leave it empty.` : null}
            showError={showErrors}
            control={(props) => <MoneyAmountInput {...props} value={text} disabled={dated && !typed?.[u.id]} onChange={(v) => onTyped(typePrice(typed, now, u.id, v, typedFor(state)))} autoComplete="off" />}
          />
        );
      })}
      {ready && wholesale.leastForStaff && <p className="hint" data-testid={`${id}-wholesale-least`}>{state.on.length > 1 ? WHOLESALE_LEAST_OF_ALL : WHOLESALE_LEAST}</p>}
      {ready && standing && wholesale.onServer && <StaffStanding id={`${id}-wholesale`} list={wholesale.onServer} />}
    </FoldedRow>
  );
}

/** What was saved in the list, on the screen that says the item or the delivery is saved. */
export function WholesaleSavedNote({ saved }: { saved: WholesaleSaved | undefined }) {
  const prices = saved?.prices ?? [];
  if (prices.length === 0) return null;
  return (
    <ul data-testid="wholesale-saved">
      {prices.map((p) => {
        const flag = priceFlag(p);
        return (
          <li key={`${p.product_id}-${p.unit_id}`}>
            <Amounts>{p.newer_kept ? newerWords(p) : p.price_minor === undefined ? `${p.description}: price for one ${(p.unit ?? 'item').toLowerCase()} taken off ${saved?.price_list}.` : `${p.description}: ${money(p.price_minor)} for one ${(p.unit ?? 'item').toLowerCase()} in ${saved?.price_list}.`}</Amounts>
            {flag && <>{' '}<span className="badge badge-warning"><span><Amounts>{flag}</Amounts></span></span></>}
          </li>
        );
      })}
    </ul>
  );
}
