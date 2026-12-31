import { useMutation, useQueryClient } from '@tanstack/react-query';
import { LIST_PRICE_KEYS, retail, type PriceList } from '../../../api/retail';
import { SettingRow } from '../../../app/ui/SettingRow';
import { Problem, requireVersion } from './ui';

// The owner's switch that opens a price list to everyone who sells (issue #1808, ADR-254). It counts the moment it is tapped, on the list's
// own card and beside the wholesale prices of an item.

export const STAFF_MAY_USE = 'Everyone who sells can use these prices';
export const STAFF_MAY_USE_HINT = 'Staff see them beside the selling price and can choose them on Sell. Keep it off for a list you made for one customer.';

/** What a change of the switch says once it is saved. */
export const staffMayUseSaid = (name: string | undefined, on: boolean): string => (on ? `Everyone who sells can use ${name ?? 'the price list'}` : `Staff no longer see ${name ?? 'the price list'}`);

/** Nothing for a list that is switched off, which nobody sells from, and with a server from before the switch. */
export function StaffSwitch({ list, busy, onChange }: { list: PriceList; busy?: boolean; onChange: (on: boolean) => void }) {
  if (list.active === false || list.staff_may_use === undefined) return null;
  return <SettingRow type="switch" title={STAFF_MAY_USE} hint={STAFF_MAY_USE_HINT} checked={list.staff_may_use} disabled={busy} onChange={(e) => onChange(e.target.checked)} />;
}

/** The switch beside the wholesale prices of an item: it is the list's, for every item in it, and is not part of the form round it. */
export function StaffSwitchHere({ list }: { list: PriceList }) {
  const client = useQueryClient();
  const change = useMutation({
    mutationFn: (on: boolean) => retail.updatePriceList(list.id ?? '', requireVersion(list.version), { staff_may_use: on }),
    onSuccess: (saved) => client.setQueryData<PriceList[]>(['retail', 'price-lists'], (was) => was?.map((l) => (l.id === saved.id ? saved : l))),
    // After a refusal too: someone else may have changed the list, and the switch then shows how it stands.
    onSettled: () => { for (const key of LIST_PRICE_KEYS) void client.invalidateQueries({ queryKey: [...key] }); },
    meta: { success: (_: unknown, on: boolean) => staffMayUseSaid(list.name, on), what: `The change to price list ${list.name ?? ''}` },
  });
  return (
    <>
      <StaffSwitch list={list} busy={change.isPending} onChange={(on) => change.mutate(on)} />
      <Problem error={change.error} />
    </>
  );
}
