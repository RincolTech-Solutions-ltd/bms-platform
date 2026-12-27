import { useQueries, useQuery } from '@tanstack/react-query';
import { useRef } from 'react';
import { RETAIL_CURRENCY, retail, type Product, type WholesaleSaved } from '../../../api/retail';
import { Field } from '../../../app/ui/Field';
import { FoldedRow } from '../../../app/ui/FoldedRow';
import { MoneyAmountInput } from '../../../app/ui/MoneyInput';
import { PickOne } from '../../../app/ui/PickOne';
import { useBusinessToday } from '../../../app/ui/useBusinessToday';
import { Amounts } from '../../../components/Amounts';
import { parseMinor } from '../../../components/money';
import { useCatalogue, useOffline, useOnline, useOutbox } from '../../../offline/offline-context';
import { newItemRef } from '../../../offline/outbox';
import { WHOLESALE, keepsPriceLists, refInUse } from '../../../offline/price-lists';
import { useStaff } from '../context';
import { newIdempotencyKey } from './idempotency';
import { priceFlag } from './price-list-state';
import { ScreenLink } from './screen-link';
import { Note, money } from './ui';
import { listState, listToSend, pricesNow, shownPrice, typePrice, wholesaleWrong, type ListName, type ListState, type PricesNow, type TypedPrices } from './wholesale-state';

// The wholesale prices on Quick add and on each line of Buy stock (issue #1613, ADR-243): one folded row under the item's own price, so the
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
}

/** The list the prices of this form go in, and what `items` have in it now: from the server, or from the phone with no internet. */
export function useWholesale(chosen: string | undefined, items: readonly Pick<Product, 'id' | 'unit_id'>[] = []): Wholesale {
  const { me } = useStaff();
  const on = keepsPriceLists(me);
  const offlineMode = useOnline() === false && useOffline() !== null;
  const today = useBusinessToday();
  const outbox = useOutbox().items;
  const copy = useCatalogue();
  // One temporary id for as long as the form is open; an entry still waiting that makes the list lends its own, so there is one list.
  const own = useRef<string>();
  own.current ??= newIdempotencyKey();
  const read = useQuery({ queryKey: ['retail', 'price-lists'], queryFn: () => retail.listPriceLists(), enabled: on && !offlineMode });
  const phone: ListName[] | undefined = copy?.priceLists?.map((l) => ({ id: l.id, name: l.name, ...(l.made ? { made: l.made } : {}) }));
  const server: ListName[] | undefined = read.data?.filter((l) => l.active !== false).map((l) => ({ id: l.id ?? '', name: l.name ?? '' }));
  const fromPhone = phone !== undefined && (offlineMode || server === undefined);
  const state = fromPhone
    ? listState(phone, copy?.listsOff === true, chosen)
    : listState(server, (read.data?.length ?? 0) > 0, chosen);
  const list = state.kind === 'one' ? state.list : undefined;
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
  const nowOf = (productId: string | undefined): PricesNow | undefined => {
    if (state.kind === 'new') return {};
    const at = items.findIndex((p) => p.id === productId);
    const saved = copy?.priceLists?.find((l) => l.id === list?.id)?.prices.filter((p) => p.product_id === productId);
    const rows = (offlineMode ? undefined : asked[at]?.data?.items) ?? saved ?? (added.has(productId ?? '') && list ? [] : undefined);
    return rows && pricesNow(rows.map((r) => (r.unit_id === '' ? { ...r, unit_id: items[at]?.unit_id } : r)), items[at]?.unit_id, today);
  };
  return { on, state, unread: offlineMode ? WHOLESALE_UNREAD : read.isError ? WHOLESALE_FAILED : 'Reading the price lists.', send: listToSend(state, refInUse(outbox) ?? own.current), nowOf };
}

/** A unit the item is sold in: '' for its own, its word ("roll"), and what one costs for whoever may see it. */
export interface WholesaleUnit { id: string; word: string; costMinor?: number | null }

export const WHOLESALE_PRICES = 'Wholesale prices';
export const WHOLESALE_UNREAD = 'The price lists are not on this phone yet. Connect once, then set wholesale prices.';
export const WHOLESALE_FAILED = 'The price lists could not be read. Check the connection.';
export const WHOLESALE_OFF = 'Your price lists are switched off. Switch one on in Price lists first.';
export const WHOLESALE_CHOOSE = 'Choose the price list first. The prices are typed after that.';

export function WholesaleRow({ id, wholesale, units, typed, now, onTyped, onList, showErrors = false, name }: {
  id: string;
  wholesale: Wholesale;
  units: readonly WholesaleUnit[];
  typed: TypedPrices | undefined;
  /** What the item has in the list now; undefined when it is not known. */
  now: PricesNow | undefined;
  onTyped: (next: TypedPrices) => void;
  onList: (listId: string) => void;
  showErrors?: boolean;
  /** The item, said to a screen reader where several items have this row. */
  name?: string;
}) {
  const { state } = wholesale;
  const ready = state.kind === 'new' || state.kind === 'one';
  const said = units.flatMap((u) => {
    const minor = parseMinor(shownPrice(typed, now, u.id), RETAIL_CURRENCY);
    return minor === null ? [] : [`${money(minor)} for one ${u.word}`];
  });
  const listName = state.kind === 'one' ? state.list.name : WHOLESALE;
  return (
    <FoldedRow
      label={WHOLESALE_PRICES}
      testId={`${id}-wholesale`}
      forced={showErrors && wholesaleWrong(typed, units.map((u) => u.id))}
      value={state.kind === 'choose' ? 'Choose the list' : said.length === 0 ? 'None' : undefined}
      meta={ready && said.length > 0 ? said.join(', ') : undefined}
    >
      {name && <p className="visually-hidden">{name}</p>}
      {state.kind === 'unread' && <Note>{wholesale.unread}</Note>}
      {state.kind === 'off' && <><Note>{WHOLESALE_OFF}</Note><p><ScreenLink screen="priceLists" to="/staff/retail/price-lists">Open Price lists</ScreenLink></p></>}
      {state.on.length > 1 && (
        <PickOne label="Price list" value={state.kind === 'one' ? state.list.id : null} options={state.on.map((l) => ({ value: l.id, label: l.name }))} onChange={onList} />
      )}
      {state.kind === 'choose' && <p className="hint">{WHOLESALE_CHOOSE}</p>}
      {ready && <p className="hint" data-testid={`${id}-wholesale-list`}>{`Sell takes these prices when ${listName} is chosen. Leave one empty for none.`}</p>}
      {ready && units.map((u) => {
        const text = shownPrice(typed, now, u.id);
        const minor = parseMinor(text, RETAIL_CURRENCY);
        const dated = now?.[u.id]?.dated === true;
        const hint = dated ? 'This price has dates. Change it on Price lists.'
          : typed?.[u.id] && text.trim() === '' ? 'This price is taken off when you save.'
            : now === undefined && text.trim() === '' ? 'Leave it empty to keep the price it has now.'
              : minor !== null && u.costMinor !== undefined && u.costMinor !== null && u.costMinor > 0 && minor <= u.costMinor ? `This is not above the cost, ${money(u.costMinor)}.` : undefined;
        return (
          <Field
            key={u.id}
            id={`${id}-wholesale-${u.id || 'own'}`}
            label={`Wholesale price for one ${u.word} (${RETAIL_CURRENCY})`}
            hint={hint}
            error={wholesaleWrong(typed, [u.id]) ? `Type the price in ${RETAIL_CURRENCY}, or leave it empty.` : null}
            showError={showErrors}
            control={(props) => <MoneyAmountInput {...props} value={text} disabled={dated} onChange={(v) => onTyped(typePrice(typed, now, u.id, v))} autoComplete="off" />}
          />
        );
      })}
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
            <Amounts>{p.price_minor === undefined ? `${p.description}: price for one ${(p.unit ?? 'item').toLowerCase()} taken off ${saved?.price_list}.` : `${p.description}: ${money(p.price_minor)} for one ${(p.unit ?? 'item').toLowerCase()} in ${saved?.price_list}.`}</Amounts>
            {flag && <>{' '}<span className="badge badge-warning"><span><Amounts>{flag}</Amounts></span></span></>}
          </li>
        );
      })}
    </ul>
  );
}
