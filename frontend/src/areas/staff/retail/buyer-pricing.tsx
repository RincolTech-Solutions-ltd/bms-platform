import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { BusyButton } from '../../../app/ui/BusyButton';
import { retail, type Customer } from '../../../api/retail';
import { useStaff } from '../context';
import { lateWords, nowIn, useLateOutcome } from '../../../app/ui/PickerWithAdd';
import { useSayLate } from './toast';
import { PRICELIST_MANAGE, PRICE_LISTS, capabilityOn, holds } from './permissions';
import { ChangedMeanwhile, inWords, isStale, useEditForm } from '../../../app/ui/edit-form';
import { Problem, reloadIfStale } from './ui';
import { EmptyChoice, showsEmptyChoice } from '../../../app/ui/EmptyChoice';
import { addOn } from './screen-link';

// A credit buyer's customer group and own price list (ADR-033, issue #195). Shown on the Credit buyers page only while
// the price_lists feature is on and only to retail.pricelist.manage: the list a buyer is on is what that buyer pays. The buyer's own list wins
// over the group's list; with neither, the buyer pays the retail price.

export function BuyerPricing({ row, onSaved, onRead }: { row: Customer; onSaved?: (row: Customer) => void; /** The customer as they are now, read after a save was refused. */ onRead?: (row: Customer) => Promise<Customer | undefined> }) {
  const { me } = useStaff();
  // The lists and groups are read with retail.pricelist.manage (they are negotiated prices); without it a buyer shows nothing here.
  const on = capabilityOn(me, 'retail', PRICE_LISTS) && holds(me, PRICELIST_MANAGE);
  const queryClient = useQueryClient();
  const say = useSayLate();
  // Over the customer as they were when the form opened (issue #1436). The server takes both choices together, so an untouched one goes
  // as it was then, with that version: a newer change by someone else is refused, never undone.
  const form = useEditForm<Customer>();
  const { from } = form;
  const [groupId, setGroupId] = useState('');
  const late = useLateOutcome(groupId);
  const [listId, setListId] = useState('');
  const [filled, setFilled] = useState(0);
  if (from && filled !== form.round) {
    setFilled(form.round);
    setGroupId(from.customer_group_id ?? '');
    setListId(from.price_list_id ?? '');
  }
  const editing = from !== null;
  const groups = useQuery({ queryKey: ['retail', 'customer-groups'], queryFn: () => retail.listCustomerGroups(), enabled: on });
  const lists = useQuery({ queryKey: ['retail', 'price-lists'], queryFn: () => retail.listPriceLists(), enabled: on });
  const save = useMutation({
    mutationFn: (opened: Customer) => form.save({
      send: (version) => retail.setCustomerPricing(opened.id ?? '', version, { ...(groupId ? { customer_group_id: groupId } : {}), ...(listId ? { price_list_id: listId } : {}) }),
      read: async () => onRead?.(opened),
      fields: (c) => [c.customer_group_id ?? '', c.price_list_id ?? ''],
    }, inWords(
      groupId !== (opened.customer_group_id ?? '') && (groupId ? `customer group ${(groups.data ?? []).find((g) => g.id === groupId)?.name ?? ''}` : 'no customer group'),
      listId !== (opened.price_list_id ?? '') && (listId ? `own price list ${(lists.data ?? []).find((l) => l.id === listId)?.name ?? ''}` : 'no own price list'),
    )),
    onSuccess: (saved) => { form.close(); onSaved?.(saved); void queryClient.invalidateQueries({ queryKey: ['retail'] }); },
    onError: (error) => reloadIfStale(error, queryClient),
    meta: { success: `Prices saved for ${row.name ?? 'the customer'}`, what: `The prices for ${row.name ?? 'the customer'}` },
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
      {!editing && <p><button type="button" className="btn-sm" onClick={() => { save.reset(); form.open(row); }} aria-label={`Change the prices of ${row.name}`}>Change prices</button></p>}
      {from && (
        <div className="stack">
          <ChangedMeanwhile name={row.name ?? 'the customer'} refused={form.refused} />
          {showsEmptyChoice(groups, groups.data && groupChoices) ? (
            <EmptyChoice id={`buyer-group-${row.id}`} label="Customer group" load={groups} text="No customer groups yet." add={{
              label: 'Add a customer group', name: 'Name of the new group', send: 'Add group',
              create: (name) => retail.createCustomerGroup({ name }),
              onAdded: (group, open) => {
                void queryClient.invalidateQueries({ queryKey: ['retail', 'customer-groups'] });
                if (open) setGroupId(group.id ?? '');
                else say(lateWords(late(group.id), nowIn(group.name, 'customer groups')));
              },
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
            <BusyButton busy={save.isPending} type="button" onClick={() => {
              if (groupId !== (from.customer_group_id ?? '') || listId !== (from.price_list_id ?? '')) save.mutate(from);
              else if (!form.nothingToSave()) form.close();
            }}>Save</BusyButton>
            <button type="button" className="btn-ghost" onClick={() => { form.close(); save.reset(); }}>Cancel</button>
          </p>
        </div>
      )}
    </div>
  );
}
