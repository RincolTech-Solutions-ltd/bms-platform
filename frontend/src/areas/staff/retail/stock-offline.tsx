import { hashKey, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { Reach } from '../../../offline/not-the-internet';
import { useMadeHere } from '../../../offline/stock-on-phone';
import { figuresTime } from '../../../offline/read-cache';
import { useReportOffline } from '../../../offline/saved-report';
import { stockAsk } from '../../../offline/whole-stock';
import { useStaff } from '../context';
import type { StockChainLevel, StockLevel } from '../../../api/retail';
import type { ListSelection } from './list-chain-state';
import type { StockFilter } from './stock-grouped';

// What the stock pages say with no internet about a list made on the phone from the whole one (issue #1391, ADR-262): one plain line for each thing
// the whole list does not hold, so nothing missing looks like no stock.

/** Under the buying prices of one shop made from the list of every shop, which has one average of them all. */
export function AveragesOfAllShops({ queryKey, shown }: { queryKey: QueryKey; /** A buying price is on screen. */ shown: boolean }) {
  const { me } = useStaff();
  const made = useMadeHere(queryKey);
  if (!made || !shown || stockAsk(queryKey)?.branchId === null || (me.branches ?? []).length < 2) return null;
  return <p className="hint" data-testid="averages-of-all"><Reach>With no internet, a buying price is the average of all your shops.</Reach></p>;
}

/** Inactive items and closed shops were asked for, and only the server has them. */
export function NotInTheCopy({ queryKey, inactive, closed }: { queryKey: QueryKey; inactive: boolean; closed: boolean }) {
  const made = useMadeHere(queryKey);
  if (!made || (!inactive && !closed)) return null;
  const what = inactive && closed ? 'Inactive items and closed shops' : inactive ? 'Inactive items' : 'Closed shops';
  return <p className="hint" role="status" data-testid="not-in-the-copy"><Reach>{`${what} show when you are online.`}</Reach></p>;
}

/** Which items are low or out is the server's to say (ADR-235): with no internet the phone has what it said last, if it ever asked. */
export const noLevelWords = (level: StockLevel): string => `Which items are ${level === 'low' ? 'low' : 'out of stock'} is not on this phone yet. It shows when you are online. Tap All to see every item.`;

/** The list is newer than what the server last said of which items are low or out. */
export function LevelFrom({ level, readAt, listAt }: { level: StockLevel | ''; readAt: number | undefined; listAt: number }) {
  const offline = useReportOffline();
  if (!offline || level === '' || readAt === undefined || readAt >= listAt) return null;
  return <p className="hint" role="status" data-testid="level-from">{`Which items are ${level === 'low' ? 'low' : 'out of stock'} was last checked ${figuresTime(readAt, Date.now())}.`}</p>;
}

/** Said over every item, in place of the totals by category and by shop. */
export const NO_TOTALS = 'Totals show when you are online. Here is every item.';

/** With no internet, whether the first page of the grouped list is not on the phone: what stock is worth is added up by the server (issue #1397). */
export function useNoTotals(filter: StockFilter, chain: StockChainLevel[], range: ListSelection): boolean {
  const offline = useReportOffline();
  const cache = useQueryClient().getQueryCache();
  if (!offline) return false;
  const first = hashKey(['retail', 'stock', 'summary', chain[0], chain, filter, range]);
  return cache.get(first)?.state.data === undefined;
}
