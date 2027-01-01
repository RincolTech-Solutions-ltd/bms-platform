import { keepPreviousData, useInfiniteQuery, useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { createLazyRoute } from '@tanstack/react-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ListSwitches, SettingRow } from '../../../app/ui/SettingRow';
import { NoResults, SearchBox, SearchResults } from '../../../app/ui/SearchBox';
import { useLiveSearch } from '../../../app/ui/useLiveSearch';
import { LIST_PRICE_KEYS, RETAIL_CURRENCY, retail, type PriceList, type PriceListItem, type Product } from '../../../api/retail';
import { formatMinor } from '../../../components/money';
import { WHOLESALE } from '../../../offline/price-lists';
import { useOnline } from '../../../offline/offline-context';
import { useOptionalStaff, useStaff } from '../context';
import { AddPanel } from './catalogue';
import { STATUS_LABEL, afterEnding, belowCostHint, priceFlag, buildItemRequest, emptyItemForm, endDay, fromQty, itemNamed, itemProblem, lastDayWords, mayBeOneItemsList, pricedUnit, pricesIn, singleItemHint, unitChoices, usualList, withProduct, type ItemForm } from './price-list-state';
import { PRICE_EDIT, canSeeProfit, holds } from './permissions';
import { asksProfit } from './profit-bands-state';
import { StaffSwitch, staffMayUseSaid } from './staff-switch';
import { Gate, Note, ProductPicker, Problem, changeFailureText, requireVersion } from './ui';
import { AddHere, ItemLink } from './screen-link';
import { defaultPrice } from './sale-state';
import { unitWords } from './units-state';
import { useUnderTheBars } from './under-the-bars';
import { BusyButton } from '../../../app/ui/BusyButton';
import { Sheet } from '../../../app/ui/Sheet';
import { Hint } from '../../../app/ui/Hint';
import { DateRangeFields } from '../../../app/ui/DateField';
import { showDate } from '../../../app/ui/PeriodPicker';
import { MoneyAmountInput } from '../../../app/ui/MoneyInput';
import { useComeBack } from '../../../app/ui/EmptyChoice';
import { useAddressRecord } from '../../../app/back';
import { useMedia } from '../../../components/side-menu';
import { Amounts } from '../../../components/Amounts';
import { ActionBar } from '../../../app/ui/ActionBar';
import { useBusinessToday } from '../../../app/ui/useBusinessToday';
import { Reach } from '../../../offline/not-the-internet';

// Price lists (ADR-033, issue #195; docs/specs/trade-capabilities.md section 3). A list holds the price of an item in a
// unit (its base unit or a pack) from a quantity and for a date range. The retail price stays the item's own and is
// never copied here. A price is added, never edited: a new open ended price takes over from the current one on its first
// day, an open price is ended on a day, and what was recorded stays. A list is switched off, never deleted. Prices show
// to everyone who can use the list; the warning for a price below the lowest a sale allows is shown only with
// retail.profit.read (issue #1077). On a phone (up to 600px) each price is a card instead of the wide table.
// Issue #1345: an owner made one list per item instead of adding the items to Wholesale. Inside a list, Add a price is the
// main action; a new list is a quiet action under the lists with one line on what a list is; a new list named like an
// item asks first whether a price for that item was meant, in the list it most likely belongs in; and a list named
// after the only item it prices, in a business with two lists or more, says so.

const money = (minor: number): string => formatMinor(minor, RETAIL_CURRENCY);

export function ListCard({ list, selected, busy, hint, ownMinimum, takeFocus, onFocused, onOpen, onChange }: {
  list: PriceList;
  selected: boolean;
  busy?: boolean;
  /** Issue #1345: the hint on a list made for one item, from singleItemHint. */
  hint?: string | null;
  /** The list has a minimum profit of its own, which staff may go down to (issue #1808). */
  ownMinimum?: boolean;
  /** Issue #1345: a list that just moved between the sections takes the focus on its Prices button, once. */
  takeFocus?: boolean;
  onFocused?: () => void;
  onOpen: () => void;
  onChange: (body: { name?: string; strict?: boolean; active?: boolean; staff_may_use?: boolean }) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(list.name ?? '');
  const [pressed, setPressed] = useState<'name' | 'strict' | 'active' | null>(null);
  const off = list.active === false;
  const prices = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!takeFocus) return;
    // A card in the folded section opens it first (only ever opened from code, never closed).
    const fold = prices.current?.closest('details');
    if (fold && !fold.open) fold.open = true;
    prices.current?.focus();
    onFocused?.();
  }, [takeFocus, onFocused]);
  return (
    <li className="rt-card" data-testid="price-list-card">
      <p>
        <strong>{list.name}</strong>{' '}
        {off && <span className="badge badge-warning">Switched off</span>}{' '}
        {list.strict && <span className="badge">Strict</span>}
      </p>
      <p className="hint">{pricesIn(list)}. {list.strict ? 'An item missing from this list cannot be sold to its customers.' : 'An item missing from this list is sold at the retail price.'}</p>
      {hint && <Note>{hint}</Note>}
      <StaffSwitch list={list} ownMinimum={ownMinimum} busy={busy} onChange={(staff_may_use) => onChange({ staff_may_use })} />
      {editing ? (
        <div className="stack">
          <label htmlFor={`list-name-${list.id}`}>Name</label>
          <input id={`list-name-${list.id}`} value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
          <p className="cluster">
            <BusyButton type="button" busy={busy === true && pressed === 'name'} disabled={busy || name.trim() === ''} onClick={() => { setPressed('name'); onChange({ name: name.trim() }); setEditing(false); }}>Save</BusyButton>
            <button type="button" className="btn-ghost" onClick={() => { setName(list.name ?? ''); setEditing(false); }}>Cancel</button>
          </p>
        </div>
      ) : (
        <p className="cluster">
          <button ref={prices} type="button" className="btn-sm" aria-pressed={selected} onClick={onOpen} aria-label={`Prices in ${list.name}`}>{selected ? 'Hide prices' : 'Prices'}</button>
          <button type="button" className="btn-sm" onClick={() => setEditing(true)} aria-label={`Rename ${list.name}`}>Rename</button>
          <BusyButton type="button" className="btn-sm" busy={busy === true && pressed === 'strict'} disabled={busy} onClick={() => { setPressed('strict'); onChange({ strict: !list.strict }); }} aria-label={`${list.strict ? 'Stop requiring' : 'Require'} a price for every item in ${list.name}`}>
            {list.strict ? 'Allow retail fallback' : 'Make strict'}
          </BusyButton>
          <BusyButton type="button" className="btn-sm" busy={busy === true && pressed === 'active'} disabled={busy} onClick={() => { setPressed('active'); onChange({ active: off }); }} aria-label={`${off ? 'Switch on' : 'Switch off'} ${list.name}`}>{off ? 'Switch on' : 'Switch off'}</BusyButton>
        </p>
      )}
    </li>
  );
}

export function ItemRow({ item, showCost, busy, ending, onEnd }: { item: PriceListItem; showCost: boolean; busy?: boolean; ending?: boolean; onEnd: (item: PriceListItem) => void }) {
  const flag = showCost ? priceFlag(item) : null;
  return (
    <tr data-testid="price-item">
      <td><ItemLink productId={item.product_id}>{item.description}</ItemLink> <span className="hint">({item.code})</span></td>
      <td>{item.unit}</td>
      <td>{fromQty(item.min_qty)}</td>
      <td className="num"><Amounts>{money(item.price_minor ?? 0)}</Amounts>{flag && <> <span className="badge badge-warning"><span><Amounts>{flag}</Amounts></span></span></>}</td>
      <td>{showDate(item.valid_from)}</td>
      <td>{lastDayWords(item, showDate)}</td>
      <td>{STATUS_LABEL[item.status ?? 'current'] ?? item.status}</td>
      <td>
        {!item.valid_to && item.status !== 'ended' && (
          <BusyButton type="button" className="btn-sm" busy={ending === true} disabled={busy} onClick={() => onEnd(item)} aria-label={`End the price of ${item.description} in ${item.unit}`}>End</BusyButton>
        )}
      </td>
    </tr>
  );
}

/** Issue #1077: one price as a card on a phone, the same facts and End as a table row (the first day too, issue #1081), nothing wider than the screen. */
export function PriceCard({ item, showCost, busy, ending, onEnd }: { item: PriceListItem; showCost: boolean; busy?: boolean; ending?: boolean; onEnd: (item: PriceListItem) => void }) {
  const flag = showCost ? priceFlag(item) : null;
  return (
    <li className="rt-card price-card" data-testid="price-item">
      <strong><ItemLink productId={item.product_id}>{item.description}</ItemLink></strong>
      <span className="hint">{item.code}</span>
      <dl className="price-card-facts">
        <div><dt>Unit</dt><dd>{item.unit}</dd></div>
        <div><dt>Quantity</dt><dd>{fromQty(item.min_qty)}</dd></div>
        <div><dt>Selling price</dt><dd className="num"><Amounts>{money(item.price_minor ?? 0)}</Amounts></dd></div>
        {item.valid_from && <div><dt>First day</dt><dd>{showDate(item.valid_from)}</dd></div>}
        <div><dt>Status</dt><dd>{STATUS_LABEL[item.status ?? 'current'] ?? item.status}{!item.valid_to ? '' : item.valid_to < (item.valid_from ?? '') ? ', changed by its first day' : `, last day ${showDate(item.valid_to)}`}</dd></div>
      </dl>
      {flag && <p><span className="badge badge-warning"><span><Amounts>{flag}</Amounts></span></span></p>}
      {!item.valid_to && item.status !== 'ended' && (
        <BusyButton type="button" className="btn-sm" busy={ending === true} disabled={busy} onClick={() => onEnd(item)} aria-label={`End the price of ${item.description} in ${item.unit}`}>End</BusyButton>
      )}
    </li>
  );
}

/** The form for one new price: an item found with the usual search, the unit, the quantity break, the price and the dates. */
export function AddPriceForm({ today, initial, aside = false, busy, error, onSubmit, onCancel }: {
  today: string;
  /** The item to price, when it is already known (issue #1345: chosen from a new list's name). */
  initial?: Product;
  /** Another form is open on the page and has the bar. */
  aside?: boolean;
  busy?: boolean;
  error?: unknown;
  onSubmit: (form: ItemForm) => void;
  onCancel: () => void;
}) {
  const [form, setForm] = useState<ItemForm>(() => (initial ? withProduct(emptyItemForm(today), initial) : emptyItemForm(today)));
  const problem = itemProblem(form, today);
  const me = useOptionalStaff()?.me;
  const warn = me && canSeeProfit(me) ? belowCostHint(form) : null;
  const units = form.product ? unitChoices(form.product) : [];
  const unit = pricedUnit(form);
  const box = useRef<HTMLElement>(null);
  useUnderTheBars();
  // Issue #1610: the button stays at the bottom of the screen while the form opens above the prices or below the lists, so the form is
  // brought under the bars at the top, with the focus in the item to choose, or in the price when the item is known (issue #1345).
  useEffect(() => {
    box.current?.scrollIntoView?.({ block: 'start' });
    const first = initial ? '#price-amount' : '#price-item-search-open, #price-item-search';
    box.current?.querySelector<HTMLElement>(first)?.focus();
  }, [initial]);
  return (
    <section ref={box} className="rt-card price-form" aria-label="Add a price" data-tour="price-list-add">
      <ProductPicker id="price-item-search" showPrice showStock={false} addLabel="Choose" onAdd={(p) => setForm((f) => withProduct(f, p))} />
      {form.product && (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            if (!problem && !busy) onSubmit(form);
          }}
        >
          <p><strong>{form.product.description}</strong> ({form.product.code}), retail price <Amounts>{money(defaultPrice(form.product, form.unitId))}</Amounts> per {unit}</p>
          <label htmlFor="price-unit">Price for</label>
          {/* empty: the item's own unit is always the first choice. */}
          <select id="price-unit" value={form.unitId} onChange={(e) => setForm({ ...form, unitId: e.target.value })}>
            {units.map((u) => <option key={u.id} value={u.id}>{u.label}</option>)}
          </select>
          <label htmlFor="price-min">From how many {unitWords(unit).toLowerCase()} (leave empty for any number)</label>
          <input id="price-min" inputMode="decimal" value={form.minQty} onChange={(e) => setForm({ ...form, minQty: e.target.value })} />
          <label htmlFor="price-amount">Price for one {unit}</label>
          <MoneyAmountInput id="price-amount" value={form.price} onChange={(v) => setForm({ ...form, price: v })} aria-invalid={form.price !== '' && problem !== null} />
          <DateRangeFields
            id="price"
            from={form.validFrom}
            to={form.validTo}
            fromMin={today}
            fromLabel="First day"
            toLabel="Last day (leave empty for no end)"
            onFrom={(v) => setForm({ ...form, validFrom: v })}
            onTo={(v) => setForm({ ...form, validTo: v })}
          />
          {warn && <p role="alert" className="rt-flag">This price is below the item's buying price. It can be saved, but a seller needs permission to sell below the buying price.</p>}
          {problem && form.price !== '' && <Note>{problem}</Note>}
          <Problem error={error} />
          <ActionBar aside={aside}>
            <button type="button" className="btn-ghost" onClick={onCancel}>Cancel</button>
            <BusyButton type="submit" className={aside ? undefined : 'rt-primary'} busy={busy === true} notReady={problem !== null}>Save price</BusyButton>
          </ActionBar>
        </form>
      )}
      {!form.product && <button type="button" className="btn-ghost" onClick={onCancel}>Cancel</button>}
    </section>
  );
}

/**
 * Issue #1624: End asks once, and says first what the item sells at afterwards. The prices of the item are read again for it, so the
 * answer is true also when the list is long, searched or changed by someone else: a price that was ended or replaced meanwhile is said to be
 * so, and there is nothing left to end (issue #1646).
 */
function EndPrice({ list, item, today, busy, error, onEnd, onClose }: {
  list: PriceList;
  item: PriceListItem | null;
  today: string;
  busy: boolean;
  error: string | null;
  onEnd: (item: PriceListItem) => void;
  /** `changed`: the list on the page is older than what the sheet read. */
  onClose: (changed: boolean) => void;
}) {
  const online = useOnline();
  const rows = useQuery({
    queryKey: ['retail', 'price-list-items', list.id, 'ending', item?.id],
    queryFn: ({ signal }) => retail.listPriceListItems(list.id ?? '', { productId: item?.product_id, limit: 200, signal }),
    enabled: item !== null,
    staleTime: 0,
    gcTime: 0,
  });
  // Its packages, for what a package sells at with no price of its own (issue #1621).
  const product = useQuery({ queryKey: ['retail', 'product', item?.product_id], queryFn: () => retail.getProduct(item?.product_id ?? ''), enabled: item !== null });
  const known = rows.data && product.data && !rows.isFetching ? rows.data.items ?? [] : undefined;
  const mine = known?.find((r) => r.id === item?.id);
  // Only a complete answer says that a price is not there any more.
  const changed = !busy && known !== undefined && (mine ? Boolean(mine.valid_to) : !rows.data?.next_cursor);
  const close = () => onClose(changed);
  return (
    <Sheet
      open={item !== null}
      onClose={close}
      title="End this price?"
      actions={
        <>
          <button type="button" className="btn-ghost" onClick={close}>{changed ? 'Close' : 'Cancel'}</button>
          {!changed && <BusyButton type="button" className="btn-primary" busy={busy} disabled={busy || !online || known === undefined} onClick={() => { if (item) onEnd(item); }}>End price</BusyButton>}
        </>
      }
    >
      {item && (
        <>
          <p><strong>{item.description}</strong>, {item.unit}, {fromQty(item.min_qty).toLowerCase()}: <Amounts>{money(item.price_minor ?? 0)}</Amounts></p>
          {changed && !error && <p role="status" data-testid="changed-already">This price was changed already, so there is nothing to end.</p>}
          {!changed && <p>{(item.valid_from ?? '') > today ? `It will not start on ${showDate(item.valid_from)}.` : (item.valid_from ?? '') === today ? 'It stops now.' : 'Today is its last day.'}</p>}
          {known && !changed && <p role="status" data-testid="after-ending"><Amounts>{afterEnding(item, known, list.strict === true, today, showDate, product.data)}</Amounts></p>}
          {!online && <p role="status"><Reach>You are offline. Ending a price needs the internet.</Reach></p>}
          {online && !known && !rows.error && !product.error && <p className="loading">Loading</p>}
          <Problem error={rows.error ?? product.error} />
          <Problem error={error && new Error(error)} />
        </>
      )}
    </Sheet>
  );
}

function Items({ busyElsewhere = false, list, showCost, startWith }: { /** Another form is open on the page and has the bar. */ busyElsewhere?: boolean; list: PriceList; showCost: boolean; startWith?: Product }) {
  const queryClient = useQueryClient();
  const search = useLiveSearch();
  const [ended, setEnded] = useState(false);
  const [adding, setAdding] = useState(startWith !== undefined);
  const [failure, setFailure] = useState<string | null>(null);
  const [ending, setEnding] = useState<PriceListItem | null>(null);
  const query = search.term;
  const today = useBusinessToday();
  const rows = useInfiniteQuery({
    queryKey: ['retail', 'price-list-items', list.id, query, ended],
    queryFn: ({ pageParam, signal }) => retail.listPriceListItems(list.id ?? '', { query, includeEnded: ended, ...(pageParam ? { cursor: pageParam } : {}), signal }),
    initialPageParam: '',
    getNextPageParam: (last) => last.next_cursor || undefined,
    placeholderData: keepPreviousData,
  });
  const finding = rows.isPlaceholderData || (rows.isFetching && !rows.isFetchingNextPage);
  const phone = useMedia('(max-width: 600px)');
  const items = (rows.data?.pages ?? []).flatMap((p) => p.items ?? []);
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ['retail'] });
  const add = useMutation({
    mutationFn: (form: ItemForm) => retail.addPriceListItem(list.id ?? '', buildItemRequest(form)),
    onSuccess: () => {
      setAdding(false);
      refresh();
    },
    meta: { success: (item: PriceListItem) => (item.description ? `Price saved for ${item.description}` : 'Price saved'), what: (form: ItemForm) => `The price of ${form.product?.description ?? 'the item'} on ${list.name ?? 'the price list'}` },
  });
  const end = useMutation({
    mutationFn: (item: PriceListItem) => retail.endPriceListItem(list.id ?? '', item.id ?? '', endDay(item, today)),
    onMutate: () => setFailure(null),
    onSuccess: () => {
      setEnding(null);
      refresh();
    },
    onError: (error) => {
      // Someone else ended it first: the list shows how it stands now.
      setFailure(changeFailureText(error, queryClient));
      refresh();
    },
    meta: { success: (item: PriceListItem) => (item.description ? `Price ended for ${item.description}` : 'Price ended'), what: (item: PriceListItem) => `The ending of the price of ${item.description ?? 'the item'}` },
  });
  return (
    <section aria-label={`Prices in ${list.name}`} data-tour="price-list-items">
      <h2>{list.name}</h2>
      {list.active === false && <Note>This list is switched off, so sales do not use it.</Note>}
      {adding ? (
        <AddPriceForm today={today} initial={startWith} aside={busyElsewhere} busy={add.isPending} error={add.error} onSubmit={(f) => add.mutate(f)} onCancel={() => { setAdding(false); add.reset(); }} />
      ) : (
        !busyElsewhere && <AddHere label="Add a price" onClick={() => setAdding(true)} />
      )}
      <EndPrice list={list} item={ending} today={today} busy={end.isPending} error={failure} onEnd={(x) => end.mutate(x)} onClose={(changed) => { setEnding(null); setFailure(null); if (changed) refresh(); }} />
      <SearchBox id="price-search" label="Search prices by item name or code" search={search} fetching={finding} count={rows.data ? items.length : undefined} more={rows.hasNextPage} />
      <ListSwitches><SettingRow type="switch" title="Show ended prices" checked={ended} onChange={(e) => setEnded(e.target.checked)} /></ListSwitches>
      {rows.isPending && <p className="loading">Loading</p>}
      <Problem error={rows.error} />
      {rows.data && items.length === 0 && (query ? <NoResults term={query} onClear={search.clear} noun="prices" /> : <p className="empty-state">No prices in this list yet. Items without a price are sold at the retail price.</p>)}
      <SearchResults fetching={finding}>
      {items.length > 0 && phone && (
        <ul className="price-cards">
          {items.map((i) => <PriceCard key={i.id} item={i} showCost={showCost} busy={end.isPending} ending={end.isPending && end.variables?.id === i.id} onEnd={setEnding} />)}
        </ul>
      )}
      {items.length > 0 && !phone && (
        <div className="table-wrap" tabIndex={0}>
          <table>
            <thead>
              <tr><th>Item</th><th>Unit</th><th>Quantity</th><th className="num">Selling price</th><th>First day</th><th>Last day</th><th>Status</th><th><span className="visually-hidden">Actions</span></th></tr>
            </thead>
            <tbody>
              {items.map((i) => <ItemRow key={i.id} item={i} showCost={showCost} busy={end.isPending} ending={end.isPending && end.variables?.id === i.id} onEnd={setEnding} />)}
            </tbody>
          </table>
        </div>
      )}
      </SearchResults>
      {rows.hasNextPage && <button type="button" onClick={() => void rows.fetchNextPage()} disabled={rows.isFetchingNextPage}>{rows.isFetchingNextPage ? 'Loading' : 'Show more prices'}</button>}
    </section>
  );
}

/** How long the new list form waits for the item lookup before it makes the list without asking. */
export const LOOKUP_MS = 5_000;

/**
 * The new list form (issue #1345). Before a list is made, a name that is an item's name or code stops and asks whether a
 * price for that item was meant, in the list it most likely belongs in; adding the price there is the main answer, and a
 * new list of that name stays one tap away. When the item lookup fails, the list is made as asked.
 */
export function NewListForm({ lists, onMade, onAddPrice }: {
  lists: readonly PriceList[];
  onMade: (list: PriceList) => void;
  onAddPrice: (item: Product, list: PriceList) => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [strict, setStrict] = useState(false);
  const [checking, setChecking] = useState(false);
  const [guess, setGuess] = useState<{ asked: string; item: Product; list: PriceList } | null>(null);
  const typed = name.trim();
  const create = useMutation({
    mutationFn: () => retail.createPriceList({ name: typed, strict }),
    onSuccess: (l) => {
      setName(''); setStrict(false); setGuess(null);
      void queryClient.invalidateQueries({ queryKey: ['retail'] });
      onMade(l);
    },
    meta: { success: (l: PriceList) => `Price list ${l?.name ?? typed} added`, what: `The price list ${typed}` },
  });
  const ask = guess !== null && guess.asked === typed ? guess : null;
  const submit = async () => {
    if (typed === '' || checking || create.isPending) return;
    const target = usualList(lists);
    let item: Product | undefined;
    if (target) {
      setChecking(true);
      // A lookup that takes longer than LOOKUP_MS is given up and the list is made as asked.
      const stop = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => { stop.abort(); reject(new Error('timeout')); }, LOOKUP_MS);
      });
      try {
        item = itemNamed(typed, await Promise.race([retail.listProducts({ query: typed, signal: stop.signal }), late]));
      } catch {
        item = undefined;
      } finally {
        clearTimeout(timer);
        setChecking(false);
      }
    }
    if (item && target) setGuess({ asked: typed, item, list: target });
    else create.mutate();
  };
  return (
    <form onSubmit={(e) => { e.preventDefault(); void submit(); }} data-tour="price-list-new">
      <label htmlFor="new-list-name">Name</label>
      <input id="new-list-name" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} autoComplete="off" />
      <label><input type="checkbox" checked={strict} onChange={(e) => setStrict(e.target.checked)} /> Strict: an item that is not in this list cannot be sold to its customers</label>
      {ask ? (
        <div role="group" aria-labelledby="new-list-guess" className="alert alert-info stack" data-testid="new-list-guess">
          <p id="new-list-guess">Did you mean to add a price for {ask.item.description} to {ask.list.name}?</p>
          <p className="cluster">
            <button type="button" className="rt-primary" autoFocus onClick={() => { setName(''); setGuess(null); onAddPrice(ask.item, ask.list); }}>Add a price to {ask.list.name}</button>
            <BusyButton type="button" className="btn-ghost" busy={create.isPending} onClick={() => create.mutate()}>Make a new list named {typed}</BusyButton>
          </p>
        </div>
      ) : (
        <ActionBar><BusyButton type="submit" className="rt-primary" busy={create.isPending || checking} notReady={typed === ''}>Add price list</BusyButton></ActionBar>
      )}
      <Problem error={create.error} />
    </form>
  );
}

export function PriceLists() {
  const { me } = useStaff();
  const queryClient = useQueryClient();
  const back = useComeBack();
  // Issue #1075 (review of b292d9a): the list opened is in the address, a history step.
  const [open, setOpen, closeList] = useAddressRecord('list');
  const [adding, setAdding] = useState(false);
  // Issue #1345: the item to price when a new list's name turned out to be an item's, and the list it goes in.
  const [start, setStart] = useState<{ listId: string; item: Product; n: number } | null>(null);
  // Issue #1345: the list switched on or off this moment, so focus follows it to its new place.
  const [moved, setMoved] = useState<{ id: string; active: boolean } | null>(null);
  const folded = useRef<HTMLDetailsElement>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const lists = useQuery({ queryKey: ['retail', 'price-lists'], queryFn: () => retail.listPriceLists() });
  const change = useMutation({
    mutationFn: (v: { list: PriceList; body: { name?: string; strict?: boolean; active?: boolean; staff_may_use?: boolean } }) => retail.updatePriceList(v.list.id ?? '', requireVersion(v.list.version), v.body),
    onMutate: () => setFailure(null),
    onSuccess: (_, v) => {
      if (v.body.active !== undefined && v.list.id) setMoved({ id: v.list.id, active: v.body.active });
      void queryClient.invalidateQueries({ queryKey: ['retail'] });
    },
    onError: (error) => setFailure(changeFailureText(error, queryClient)),
    meta: {
      success: (_: unknown, v: { list: PriceList; body: { active?: boolean; staff_may_use?: boolean } }) =>
        v.body.staff_may_use !== undefined ? staffMayUseSaid(v.list.name, v.body.staff_may_use) : `${v.list.name ? `Price list ${v.list.name}` : 'Price list'} ${v.body.active === false ? 'switched off' : v.body.active === true ? 'switched on' : 'saved'}`,
      // A switch on or off can be taken back from the toast (#682): the same change the other way, on the version it made.
      undo: (r: PriceList, v: { body: { active?: boolean } }) =>
        v.body.active === undefined ? null : () => retail.updatePriceList(r.id ?? '', requireVersion(r.version), { active: !v.body.active }), what: (v: { list: PriceList }) => `The change to ${v.list.name ? `price list ${v.list.name}` : 'the price list'}`
    },
  });
  // toast-exempt: opens the list every business has; the first price saved in it is what is said.
  // toast-exempt: success note: Wholesale, already on the page as a card, opens with its prices
  const first = useMutation({
    meta: { what: `The price list ${WHOLESALE}` },
    mutationFn: () => retail.openWholesaleList(),
    onSuccess: (l) => {
      queryClient.setQueryData<PriceList[]>(['retail', 'price-lists'], (was) => [...(was ?? []).filter((x) => x.id !== l.id), l]);
      for (const key of LIST_PRICE_KEYS) void queryClient.invalidateQueries({ queryKey: [...key] });
      if (l.id) setOpen(l.id);
    },
  });
  const all = lists.data ?? [];
  const clearMoved = useCallback(() => setMoved(null), []);
  const selected = all.find((l) => l.id === open);
  const startWith = start && selected && start.listId === selected.id ? start : null;
  const active = all.filter((l) => l.active !== false);
  const off = all.filter((l) => l.active === false);
  // The folded section is only ever opened from code, never closed: the person closes it (review of #1346).
  const openOff = selected?.active === false || (moved !== null && !moved.active && off.some((l) => l.id === moved.id));
  useEffect(() => {
    if (openOff && folded.current) folded.current.open = true;
  }, [openOff]);
  // Issue #1610: a list with a single item is only advised against when it is named after that item, so the item is read.
  const single = all.filter((l) => mayBeOneItemsList(l, all));
  const only = useQueries({
    queries: single.map((l) => ({ queryKey: ['retail', 'price-list-items', l.id, 'only-item'], queryFn: () => retail.listPriceListItems(l.id ?? '', {}) })),
  });
  const onlyItem = (l: PriceList) => only[single.indexOf(l)]?.data?.items?.[0];
  const bands = useQuery({ queryKey: ['retail', 'profit-bands'], queryFn: () => retail.profitBands(), enabled: holds(me, PRICE_EDIT), retry: false });
  const ownMinimum = (l: PriceList) => bands.data?.sets?.some((s) => s.price_list_ids?.includes(l.id ?? '') && asksProfit(s)) === true;
  const card = (l: PriceList) => (
    <ListCard key={l.id} list={l} selected={open === l.id} busy={change.isPending} hint={singleItemHint(l, all, onlyItem(l))} ownMinimum={ownMinimum(l)} takeFocus={moved !== null && moved.id === l.id && (l.active !== false) === moved.active} onFocused={clearMoved} onOpen={() => { setStart(null); if (open === l.id) closeList(); else if (l.id) setOpen(l.id); }} onChange={(body) => change.mutate({ list: l, body })} />
  );
  return (
    <Gate screen="priceLists" title="Price lists">
      <p data-tour="price-list-help">A price list gives some customers their own prices, with a lower price for larger quantities. An item that is not in a list is sold at its retail price. A package with no price of its own follows the price of the single unit.</p>
      <Problem error={failure && new Error(failure)} />
      {lists.isPending && <p className="loading">Loading</p>}
      <Problem error={lists.error} />
      <ul className="price-list-cards" data-tour="price-list-lists">
        {lists.data && lists.data.length === 0 && (
          // Issue #1613 (ADR-243): Wholesale is there from the start. It is made on the server when it is first opened.
          <li className="rt-card" data-testid="price-list-card">
            <p><strong>{WHOLESALE}</strong></p>
            <p className="hint">No prices yet, so every item is sold at its retail price.</p>
            <p className="cluster"><BusyButton type="button" className="btn-sm" busy={first.isPending} onClick={() => first.mutate()} aria-label={`Prices in ${WHOLESALE}`}>Prices</BusyButton></p>
            <Problem error={first.error} />
          </li>
        )}
        {active.map(card)}
      </ul>
      {selected && <Items key={`${selected.id}:${startWith?.n ?? 0}`} list={selected} busyElsewhere={adding} startWith={startWith?.item} showCost={(me.permissions ?? []).includes('retail.profit.read')} />}
      {adding ? (
        <AddPanel label="Add a price list" open onOpen={() => setAdding(true)} onClose={() => setAdding(false)}>
          <NewListForm
            lists={all}
            onMade={(l) => {
              setAdding(false); if (l.id) setOpen(l.id);
              // Opened from an empty list on a form (issue #619): what was added takes the person back to that form.
              back?.();
            }}
            onAddPrice={(item, l) => {
              setAdding(false);
              if (l.id) { setStart({ listId: l.id, item, n: (start?.n ?? 0) + 1 }); setOpen(l.id); }
            }}
          />
        </AddPanel>
      ) : (
        <div className="stack" data-testid="new-list-quiet">
          <p><button type="button" className="btn-ghost" onClick={() => setAdding(true)}>Add a price list</button></p>
          <Hint full>A price list is for a group of customers, not for one item. To price an item, open a list and tap Add a price.</Hint>
        </div>
      )}
      {/* Issue #1345: lists switched off are folded at the bottom, each with its Switch on. */}
      {off.length > 0 && (
        <details ref={folded} className="price-lists-off" data-testid="price-lists-off">
          <summary>Switched off ({off.length})</summary>
          <ul className="price-list-cards">
            {off.map(card)}
          </ul>
        </details>
      )}
    </Gate>
  );
}

export const Route = createLazyRoute('/staff/retail/price-lists')({ component: PriceLists });
