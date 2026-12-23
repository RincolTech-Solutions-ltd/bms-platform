import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { BusyButton } from '../../../app/ui/BusyButton';
import { retail, type Customer } from '../../../api/retail';
import { useStaff } from '../context';
import { PRICELIST_MANAGE, PRICE_LISTS, capabilityOn, holds } from './permissions';
import { ChangedMeanwhile, Problem, isStale, reloadIfStale, requireVersion, type Refused } from './ui';
import { EmptyChoice, showsEmptyChoice } from '../../../app/ui/EmptyChoice';
import { addOn } from './screen-link';

// A credit buyer's customer group and own price list (ADR-033, issue #195). Shown on the Credit buyers page only while
// the price_lists feature is on and only to retail.pricelist.manage: the list a buyer is on is what that buyer pays. The buyer's own list wins
// over the group's list; with neither, the buyer pays the retail price.

export function BuyerPricing({ row, onSaved, onStale }: { row: Customer; onSaved?: (row: Customer) => void; /** The save was refused as changed by someone else: reads the customer again. */ onStale?: (row: Customer) => Promise<Customer | undefined> }) {
  const { me } = useStaff();
  // The lists and groups are read with retail.pricelist.manage (they are negotiated prices); without it a buyer shows nothing here.
  const on = capabilityOn(me, 'retail', PRICE_LISTS) && holds(me, PRICELIST_MANAGE);
  const queryClient = useQueryClient();
  // The customer as they were when the form opened. The server takes both choices together, so an untouched one goes as it was then,
  // with that version: a newer change by someone else is refused, never undone (review of #1424).
  const [from, setFrom] = useState<Customer | null>(null);
  const [groupId, setGroupId] = useState('');
  const [listId, setListId] = useState('');
  const [refused, setRefused] = useState<Refused | null>(null);
  const editing = from !== null;
  const start = (customer: Customer) => { setFrom(customer); setGroupId(customer.customer_group_id ?? ''); setListId(customer.price_list_id ?? ''); };
  const close = () => { setFrom(null); setRefused(null); };
  const groups = useQuery({ queryKey: ['retail', 'customer-groups'], queryFn: () => retail.listCustomerGroups(), enabled: on });
  const lists = useQuery({ queryKey: ['retail', 'price-lists'], queryFn: () => retail.listPriceLists(), enabled: on });
  const save = useMutation({
    mutationFn: (opened: Customer) => retail.setCustomerPricing(opened.id ?? '', requireVersion(opened.version), { ...(groupId ? { customer_group_id: groupId } : {}), ...(listId ? { price_list_id: listId } : {}) }),
    onSuccess: (saved) => { close(); onSaved?.(saved); void queryClient.invalidateQueries({ queryKey: ['retail'] }); },
    onError: async (error, opened) => {
      reloadIfStale(error, queryClient);
      if (!isStale(error)) return;
      const chose = [
        groupId !== (opened.customer_group_id ?? '') && (groupId ? `customer group ${(groups.data ?? []).find((g) => g.id === groupId)?.name ?? ''}` : 'no customer group'),
        listId !== (opened.price_list_id ?? '') && (listId ? `own price list ${(lists.data ?? []).find((l) => l.id === listId)?.name ?? ''}` : 'no own price list'),
      ].filter(Boolean).join(', ');
      const now = await onStale?.(opened);
      setRefused({ yours: chose, fresh: now !== undefined });
      if (now) start(now);
    },
    meta: { success: `Prices saved for ${row.name ?? 'the customer'}` },
  });
  if (!on) return null;
  const group = (groups.data ?? []).find((g) => g.id === row.customer_group_id);
  const list = (lists.data ?? []).find((l) => l.id === row.price_list_id);
  const groupChoices = (groups.data ?? []).filter((g) => g.active || g.id === row.customer_group_id || g.id === groupId);
  const listChoices = (lists.data ?? []).filter((l) => l.active || l.id === row.price_list_id || l.id === listId);
  return (
    <div data-tour="buyer-pricing" data-testid="buyer-pricing">
      <p className="hint">
        {group ? `Group: ${group.name}. ` : 'No group. '}
        {list ? `Own price list: ${list.name}.` : group?.price_list ? `Priced from the group's list ${group.price_list}.` : 'Pays the retail price.'}
      </p>
      {!editing && <p><button type="button" className="btn-sm" onClick={() => { save.reset(); start(row); }} aria-label={`Change the prices of ${row.name}`}>Change prices</button></p>}
      {from && (
        <div className="stack">
          {refused && <ChangedMeanwhile name={row.name ?? 'the customer'} refused={refused} />}
          {showsEmptyChoice(groups, groups.data && groupChoices) ? (
            <EmptyChoice id={`buyer-group-${row.id}`} label="Customer group" load={groups} text="No customer groups yet." add={{
              label: 'Add a customer group', name: 'Name of the new group', send: 'Add group',
              create: (name) => retail.createCustomerGroup({ name }),
              onAdded: (group) => { void queryClient.invalidateQueries({ queryKey: ['retail', 'customer-groups'] }); setGroupId(group.id ?? ''); },
            }} />
          ) : (
            <>
              <label htmlFor={`buyer-group-${row.id}`}>Customer group</label>
              <select id={`buyer-group-${row.id}`} value={groupId} onChange={(e) => setGroupId(e.target.value)}>
                <option value="">No group</option>
                {groupChoices.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
              </select>
            </>
          )}
          {showsEmptyChoice(lists, lists.data && listChoices) ? (
            <EmptyChoice id={`buyer-list-${row.id}`} label="Own price list (wins over the group's)" load={lists} text="No price lists yet." ask="Ask the owner to add a price list first."
              add={addOn(me, 'priceLists', 'Add a price list', '/staff/retail/price-lists')} />
          ) : (
            <>
              <label htmlFor={`buyer-list-${row.id}`}>Own price list (wins over the group's)</label>
              <select id={`buyer-list-${row.id}`} value={listId} onChange={(e) => setListId(e.target.value)}>
                <option value="">No own list</option>
                {listChoices.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </select>
            </>
          )}
          <Problem error={save.error && !isStale(save.error) ? save.error : null} />
          <p className="cluster">
            <BusyButton busy={save.isPending} type="button" onClick={() => (groupId === (from.customer_group_id ?? '') && listId === (from.price_list_id ?? '') ? close() : save.mutate(from))}>Save</BusyButton>
            <button type="button" className="btn-ghost" onClick={() => { close(); save.reset(); }}>Cancel</button>
          </p>
        </div>
      )}
    </div>
  );
}
