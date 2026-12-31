import { useEffect, useRef, useState } from 'react';
import type { PriceList } from '../../../api/retail';
import { pageHasWork } from '../../../app/page-work';
import { SettingRow } from '../../../app/ui/SettingRow';
import { ScreenLink } from './screen-link';

// The owner's switch that opens a price list to everyone who sells (issue #1808, ADR-254). It counts the moment it is tapped, and stands in
// one place, on the list's own card in Price lists. Quick add and Change only say how the list stands, with the way there: a switch for the
// whole list has no place in the form of one item.

export const STAFF_MAY_USE = 'Everyone who sells can use these prices';
export const STAFF_MAY_USE_HINT = 'Staff see them beside the selling price and can choose them on Sell. Keep it off for a list you made for one customer.';
/** Said only on a list with a minimum profit of its own: its prices are then not the least staff may sell at (issue #1787). */
export const STAFF_OWN_MINIMUM = 'This list has its own minimum profit. Staff who may change a price can go below these prices, down to that minimum.';

/** What a change of the switch says once it is saved. */
export const staffMayUseSaid = (name: string | undefined, on: boolean): string => (on ? `Everyone who sells can use ${name ?? 'the price list'}` : `Staff no longer see ${name ?? 'the price list'}`);

/** Nothing for a list that is switched off, which nobody sells from, and with a server from before the switch. */
export function StaffSwitch({ list, ownMinimum = false, busy, onChange }: { list: PriceList; /** The list has a minimum profit of its own. */ ownMinimum?: boolean; busy?: boolean; onChange: (on: boolean) => void }) {
  if (list.active === false || list.staff_may_use === undefined) return null;
  return (
    <>
      <SettingRow type="switch" title={STAFF_MAY_USE} hint={STAFF_MAY_USE_HINT} checked={list.staff_may_use} disabled={busy} onChange={(e) => onChange(e.target.checked)} />
      {ownMinimum && <p className="hint">{STAFF_OWN_MINIMUM}</p>}
    </>
  );
}

/** "Everyone who sells can use Wholesale prices.": a closed list is for whoever holds the rights to price lists, who are the administrators. */
export const staffStanding = (list: Pick<PriceList, 'name' | 'staff_may_use'>): string => {
  const name = list.name ?? '';
  return `${list.staff_may_use ? 'Everyone who sells' : 'Only administrators'} can use ${/\bprices?$/i.test(name) ? name : `${name} prices`}.`;
};

/** How the list of an item's wholesale prices stands, and the way to change it, which asks first while something typed here is not saved. */
export function StaffStanding({ id, list }: { id: string; list: PriceList }) {
  const [asking, setAsking] = useState(false);
  const stay = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (asking) stay.current?.focus();
  }, [asking]);
  if (list.staff_may_use === undefined) return null;
  const to = '/staff/retail/price-lists';
  return (
    <div className="list-standing" data-testid={`${id}-staff`}>
      <p className="hint">{staffStanding(list)}</p>
      <ScreenLink screen="priceLists" to={to} onClick={(e) => { if (pageHasWork()) { e.preventDefault(); setAsking(true); } }}>Change in Price lists</ScreenLink>
      {asking && (
        <div role="alert" className="alert alert-warning alert-stack">
          <p>What you typed here is not saved yet. If you leave, it is lost.</p>
          <p className="cluster">
            <button ref={stay} type="button" onClick={() => setAsking(false)}>Stay here</button>
            <ScreenLink step screen="priceLists" to={to}>Leave without saving</ScreenLink>
          </p>
        </div>
      )}
    </div>
  );
}
