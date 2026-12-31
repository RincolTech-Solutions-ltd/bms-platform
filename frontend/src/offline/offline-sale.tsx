import { qtyWords } from '../areas/staff/retail/units-state';
import { useMemo, type ReactNode } from 'react';
import type { Product } from '../api/retail';
import { useIsPhone } from '../components/side-menu';
import { scanBeside } from '../areas/staff/retail/scan-button';
import { filterItems } from '../app/ui/itemFilter';
import { ItemCombobox } from '../app/ui/ItemCombobox';
import { Highlight } from '../app/ui/SearchBox';
import { useLiveSearch } from '../app/ui/useLiveSearch';
import { showQty } from '../areas/staff/retail/maths';
import { AlsoCalled, StockWarning, money, productOtherNames } from '../areas/staff/retail/ui';
import { searchPriceWords, useSearchPrices } from '../areas/staff/retail/sale-search-prices';
import { pricesAsOfWords, searchCatalogue } from './catalogue';
import { useCutOffWords, useSentWhenWords } from './not-the-internet';
import { useCatalogue, useOffline, useOutbox } from './offline-context';
import { READING_AGAIN } from '../areas/staff/retail/item-lines';
import { itemsScope, useReadingAgain, useStockKnown } from './item-figures';
import { MAY_BE_RECORDED_WORDS, NO_CUSTOMER_WORDS } from './entry-state';
import { mayBeRecorded, type OutboxItem } from './outbox';
import { Amounts } from '../components/Amounts';

// The sale screen with no network (issue #458, ADR-067 decision 3): items found in the copy on the phone, a note that the
// sale stays on the phone, and the provisional receipt that the server's number replaces once the sale is sent.

/** The banner at the top of the sale form while offline; says plainly when the branch's items are not on the phone yet (issue #769). */
export function OfflineNote({ branchId }: { branchId: string }) {
  const offline = useOffline();
  const catalogue = useCatalogue();
  const noItems = offline !== null && !offline.catalogueLoading && (catalogue?.products[branchId] ?? []).length === 0;
  return (
    <div role="status" className="alert alert-warning" data-testid="offline-note">
      <p>
        <strong>{useCutOffWords()}</strong> This sale is kept on this phone and {useSentWhenWords()}
      </p>
      {noItems ? (
        <p data-testid="no-items-on-phone">
          <strong>The items are not on this phone yet, so you cannot sell offline here.</strong> Open Sell once with the internet on, and the items are saved on this phone for next time.
        </p>
      ) : (
        <p className="muted">{pricesAsOfWords(offline?.catalogue?.pricesAsOf)}</p>
      )}
    </div>
  );
}

/** One saved item: its price is the one the kept sale takes, so the list's while a list is chosen (issue #1613). */
function SavedOption({ product: p, term, again }: { product: Product; term: string; /** Its quantity is the one from before a save (issue #1618). */ again: boolean }) {
  const inSale = useSearchPrices([p])[0];
  const price = inSale !== undefined ? searchPriceWords(inSale, ' each') : p.sell_minor !== undefined ? `${money(p.sell_minor)} each` : null;
  return (
    <>
      <span className="cb-text">
        <strong><Highlight text={p.description ?? ''} term={term} /></strong> (<Highlight text={p.code ?? ''} term={term} />)
        <AlsoCalled product={p} term={term} />
        <span className="cb-meta">
          <Amounts>{price !== null && `${price}, `}</Amounts>
          in stock when saved: {qtyWords(p.qty ?? '0', p.unit)}{again && `. ${READING_AGAIN}`}
        </span>
        {!again && <StockWarning product={p} />}
      </span>
      <span className="cb-verb" aria-hidden="true">Add</span>
    </>
  );
}

/** Search the items saved on this phone for the branch, with the price and the stock when the copy was made. */
export function OfflineProductPicker({ branchId, onAdd, offerWhenEmpty }: { branchId: string; onAdd: (p: Product) => void; /** See ItemCombobox (issue #1746). */ offerWhenEmpty?: (typed: string, close: () => void) => ReactNode }) {
  const search = useLiveSearch();
  const again = useReadingAgain(itemsScope(branchId));
  const known = useStockKnown(branchId);
  // Issue #1055: the saved items and the new items added on this phone, which show at once.
  const catalogue = useCatalogue();
  // Issue #999: on a phone the whole saved list shows before anything is typed and is filtered on each key.
  const phone = useIsPhone();
  const everything = useMemo(() => (phone ? [...(catalogue?.products[branchId] ?? [])].sort((a, b) => (a.description ?? '').localeCompare(b.description ?? '')) : []), [phone, catalogue, branchId]);
  const found = useMemo(
    () => (phone ? filterItems(everything, search.text, (p) => [p.description ?? '', p.code ?? '', p.category ?? ''], productOtherNames) : search.term === '' ? undefined : searchCatalogue(catalogue, branchId, search.term)),
    [phone, everything, search.text, search.term, catalogue, branchId],
  );
  return (
    <ItemCombobox
      id="sale-search"
      beside={scanBeside('sale-scan')}
      fullScreen
      local={phone}
      label="Find an item by name, code or category"
      search={search}
      results={found}
      offerWhenEmpty={offerWhenEmpty}
      hint="Only the items saved on this phone show. Items are saved while the phone is online."
      emptyText={(term) => (catalogue ? `No item on this phone matches "${term}". Items are saved while the phone is online.` : 'No items are saved on this phone yet. Items are saved while the phone is online.')}
      optionKey={(p) => p.id ?? p.code ?? ''}
      onPick={(p) => onAdd(known(p))}
      renderOption={(p) => <SavedOption product={p} term={search.term} again={again.has(p.id ?? '')} />}
    />
  );
}

/** The receipt of a sale saved on the phone: provisional until sent, then with the server's number. */
export function ProvisionalReceipt({ item, onNew, note }: { item: OutboxItem; onNew: () => void; /** What did not go with the sale: its photo (issue #1739), or a changed buyer (issue #1793). */ note?: string | null }) {
  const outbox = useOutbox();
  const now = outbox.items.find((i) => i.id === item.id) ?? item;
  const sent = now.state === 'sent' && now.sale;
  return (
    <section aria-label="Sale receipt">
      <h2>{sent ? 'Sale sent' : 'Sale saved on this phone'}</h2>
      <p data-testid="receipt-number">
        {sent ? (
          <>
            Receipt <strong>{now.sale?.saleNo}</strong>
          </>
        ) : (
          <>
            Receipt <strong>{now.provisionalNo}</strong> (provisional)
          </>
        )}
      </p>
      <div className="table-wrap" tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th>Item</th>
              <th className="num">Qty</th>
              <th className="num">Selling price</th>
              <th className="num">Total</th>
            </tr>
          </thead>
          <tbody>
            {now.lines.map((l, i) => (
              <tr key={i}>
                <td>{l.description}</td>
                <td className="num">{showQty(l.qty)}</td>
                <td className="num">{money(l.unitPriceMinor)}</td>
                <td className="num">{money(l.totalMinor)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="rt-total">Total <Amounts>{money(now.totalMinor)}</Amounts></p>
      {now.state === 'discarded' ? (
        <p role="alert" className="alert alert-danger">
          A manager discarded this sale, so it is not recorded and is not sent again.
        </p>
      ) : now.state === 'failed' ? (
        <p role="alert" className="alert alert-danger">
          {mayBeRecorded(now) ? MAY_BE_RECORDED_WORDS : 'The server did not record this sale:'} {now.error?.message}{!mayBeRecorded(now) && ' A manager can discard it.'}
        </p>
      ) : (
        !sent && <p className="muted">Saved on this phone, it will send when the connection is better.</p>
      )}
      {sent && now.noCustomer && <p className="alert alert-warning" data-testid="no-customer">{NO_CUSTOMER_WORDS}</p>}
      {note && now.state !== 'discarded' && <p className="alert alert-warning" data-testid="kept-photo-note">{note}</p>}
      <button type="button" className="rt-primary" onClick={onNew}>
        New sale
      </button>
    </section>
  );
}
