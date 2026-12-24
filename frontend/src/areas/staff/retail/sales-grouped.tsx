import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import { retail, type SalesSummaryQuery, type SummaryLevel } from '../../../api/retail';
import type { DayRange } from './sales-grouped-state';

// The top level of the sales lists (issue #328): the search box above the groups shows how many sales the years hold.
// The groups themselves are in sales-chain.tsx (issue #341).

/** The list's own filters, passed on to every level. */
export type GroupedFilter = Omit<SalesSummaryQuery, 'level' | 'from' | 'to' | 'signal'>;

/** The groups of one level in a range, the rest on request: older days by their date, any other level by its place. Callers with the same arguments share one request. */
export function useGroupLevel(level: SummaryLevel, filter: GroupedFilter, range: DayRange, enabled: boolean) {
  const time = level === 'year' || level === 'month' || level === 'day';
  const query = useInfiniteQuery({
    queryKey: ['retail', 'sales', 'summary', level, filter, range],
    queryFn: ({ pageParam, signal }) => retail.salesSummary({
      ...filter, level, from: range.from, signal,
      ...(typeof pageParam === 'number' ? { to: range.to, offset: pageParam } : { to: pageParam ?? range.to }),
    }),
    initialPageParam: undefined as string | number | undefined,
    getNextPageParam: (last) => (last.has_more ? (time ? last.next_to : last.next_offset) : undefined),
    enabled,
    placeholderData: keepPreviousData,
  });
  return { query, items: (query.data?.pages ?? []).flatMap((p) => p.items ?? []) };
}

/** What the search box above the groups shows: whether the top level is on its way, and how many sales it holds. */
export function useRootFigures(filter: GroupedFilter, range: DayRange, enabled: boolean) {
  const { query, items } = useGroupLevel('year', filter, range, enabled);
  return {
    fetching: query.isPlaceholderData || (query.isFetching && !query.isFetchingNextPage && query.fetchStatus !== 'idle'),
    count: query.data ? items.reduce((n, g) => n + (g.sales_count ?? 0), 0) : undefined,
    more: query.hasNextPage,
    /** The server said there is nothing here, not even a deleted sale (never an answer held while the next one loads): nothing to group and no profit to see. */
    nothing: query.data !== undefined && !query.isPlaceholderData && items.every((g) => !g.sales_count && !g.voided_count),
  };
}
