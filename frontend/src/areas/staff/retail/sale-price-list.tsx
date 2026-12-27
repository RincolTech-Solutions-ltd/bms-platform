import { useQuery } from '@tanstack/react-query';
import { droppedConnection } from '../../../api/client';
import { RetailError, retail, type Customer, type CustomerGroup, type PriceList, type PriceResolution } from '../../../api/retail';
import { EmptyChoice } from '../../../app/ui/EmptyChoice';
import { PickOne } from '../../../app/ui/PickOne';
import { Problem } from './ui';

// The prices of the sale being made (issue #1502): the item's own price or one of the shop's lists, one tap above the items, for whoever
// may choose a list. A customer with a list of their own, or whose group has one, brings it in, and the choice shows it at once. A
// list the seller chose stays whatever customer is chosen after it, as the server takes it (ADR-033).

/** The value of the item's own price: no list. */
const NORMAL = '';

type Own = { id: string; from: 'customer' | 'group' };

/** The list a sale takes when none is chosen, by the server's rule: the customer's own, else the group's; a list switched off is passed over. */
export function ownListOf(customer: Customer | undefined, groups: readonly CustomerGroup[] | undefined, active: readonly PriceList[]): Own | null {
  const usable = (id: string | undefined) => (id !== undefined && active.some((l) => l.id === id) ? id : undefined);
  const own = usable(customer?.price_list_id);
  if (own) return { id: own, from: 'customer' };
  const group = usable(groups?.find((g) => g.id === customer?.customer_group_id && g.active !== false)?.price_list_id);
  return group ? { id: group, from: 'group' } : null;
}

/** What the item's own price is called beside the shop's lists: Retail, or Normal price where a list of the shop has that name. */
export const normalName = (active: readonly PriceList[]): string => (active.some((l) => /\bretail\b/i.test(l.name ?? '')) ? 'Normal price' : 'Retail');

/** True when the server refused the prices because the chosen list is not there, or is switched off. */
export const listRefused = (error: unknown): boolean =>
  error instanceof RetailError && Array.isArray(error.problem?.errors) && error.problem.errors.some((e: { field?: string }) => e.field === 'price_list_id');

export function PriceListChoice({ value, onChange, customer, answer, refused = false, saved }: {
  /** The list the seller chose, if any. */
  value: string | undefined;
  onChange: (listId: string | undefined) => void;
  customer: Customer | undefined;
  /** What the server last answered for this sale: it knows the customer's list when the customer's own row does not say. */
  answer: PriceResolution | undefined;
  /** The server refused the chosen list (listRefused). */
  refused?: boolean;
  /** Issue #1613: the lists on the phone, for a sale kept there; the server is then not asked. */
  saved?: readonly { id: string; name: string }[];
}) {
  const lists = useQuery({ queryKey: ['retail', 'price-lists'], queryFn: () => retail.listPriceLists(), enabled: saved === undefined });
  const groups = useQuery({ queryKey: ['retail', 'customer-groups'], queryFn: () => retail.listCustomerGroups(), enabled: customer?.customer_group_id !== undefined });
  if (lists.isError && !saved) return <EmptyChoice id="price-list" label="Prices for this sale" load={lists} text="No price lists yet." />;
  const active: PriceList[] = saved ? saved.map((l) => ({ ...l, active: true })) : (lists.data ?? []).filter((l) => l.active && !(refused && l.id === value));
  // Issue #1613 (ADR-243): with no price that counts today in any list there is nothing to choose, so a retail shop sees nothing here. A
  // server from before says no figure, and the lists show as they did.
  if (value === undefined && !saved && active.every((l) => l.prices_today === 0)) return null;
  // A sale kept from before may hold a list switched off since: the server refuses it, so the way out is said here.
  const off = value !== undefined && lists.data !== undefined && !saved && !active.some((l) => l.id === value);
  if (active.length === 0 && !off) return null;
  const said: Own | null = customer && answer?.price_list_id && answer.origin !== 'request' ? { id: answer.price_list_id, from: answer.origin === 'customer' ? 'customer' : 'group' } : null;
  const own = ownListOf(customer, groups.data, active) ?? said;
  const now = value ?? own?.id ?? NORMAL;
  const names = new Map(active.map((l) => [l.id ?? '', l.name ?? '']));
  return (
    <>
      {off && (
        <div role="alert" className="alert alert-warning alert-stack" data-testid="price-list-off">
          <p>The price list chosen for this sale is switched off, so the sale cannot be saved with it.</p>
          <p><button type="button" onClick={() => onChange(undefined)}>Use {own ? names.get(own.id) ?? "the customer's list" : 'the normal prices'}</button></p>
        </div>
      )}
      {active.length > 0 && <PickOne
        label="Prices for this sale"
        tour="sale-price-list"
        testId="price-list"
        value={now === NORMAL || names.has(now) ? now : null}
        // The customer's own list is what the sale takes with none chosen: a tap on it undoes the choice, so it never stays for the next.
        onChange={(id) => onChange(id === NORMAL || id === own?.id ? undefined : id)}
        // With no list chosen the server takes the customer's own, so the normal price cannot be asked for beside it.
        options={[{ value: NORMAL, label: normalName(active), disabled: own !== null }, ...active.map((l) => ({ value: l.id ?? '', label: l.name ?? '' }))]}
      />}
      {own && (
        <p className="hint price-list-own" role="status" data-testid="price-list-in-force">
          {names.get(own.id) ?? answer?.price_list} is the list of {own.from === 'customer' ? 'this customer' : "this customer's group"}, so {normalName(active)} is not offered.
        </p>
      )}
    </>
  );
}

/** Prices that could not be read, on a sale or a quotation, and the way to ask again. */
export function PricesNotRead({ error, onAgain }: { /** Why the lines have no price; without it only some units have none. */ error: unknown; onAgain: () => void }) {
  return (
    <div data-testid="prices-not-read">
      {/* Nothing was sent to be saved, so a lost connection never says here that something may have been. */}
      {error instanceof RetailError && !droppedConnection(error) ? <Problem error={error} />
        : <p role="alert" className="rt-flag">{error ? 'The prices could not be read. Check the connection.' : 'The prices of some units could not be read.'}</p>}
      <p><button type="button" className="btn-sm" onClick={onAgain}>Check the prices again</button></p>
    </div>
  );
}
