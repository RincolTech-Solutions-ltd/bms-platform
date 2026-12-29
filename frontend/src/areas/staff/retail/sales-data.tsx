import { hashKey, useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { retail, type SalesQuery } from '../../../api/retail';
import { isSavedCopy } from '../../../offline/read-cache';
import { heldWhile } from './held-answer';

/** Pages of sales for a filter, newest first, with a Show more button. */
export function useSales(filter: Omit<SalesQuery, 'cursor' | 'signal'>, enabled: boolean) {
  const queryKey = ['retail', 'sales', filter];
  const query = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam, signal }) => retail.listSales({ ...filter, cursor: pageParam, signal }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor,
    enabled,
    placeholderData: heldWhile(['buyer'], queryKey),
  });
  const fetching = query.isPlaceholderData || (query.isFetching && !query.isFetchingNextPage && query.fetchStatus !== 'idle');
  // Still the copy put back from the phone (issue #976, ADR-133), or the rows of the last search shown while this one loads
  // (which may be such a copy): never live. The hash is the query's own; dataUpdatedAt is read through the result, so a server
  // answer equal to the copy still renders the list live again.
  const queryHash = useQueryClient().getQueryCache().find({ queryKey, exact: true })?.queryHash ?? hashKey(queryKey);
  const saved = query.isPlaceholderData || isSavedCopy({ queryHash, state: { data: query.data, dataUpdatedAt: query.dataUpdatedAt } });
  return { query, fetching, saved, items: (query.data?.pages ?? []).flatMap((p) => p.items ?? []) };
}

export function More({ query }: { query: ReturnType<typeof useSales>['query'] }) {
  if (!query.hasNextPage) return null;
  return (
    <button type="button" disabled={query.isFetchingNextPage || query.isPlaceholderData} onClick={() => void query.fetchNextPage()}>
      {query.isFetchingNextPage ? 'Loading' : 'Show more'}
    </button>
  );
}
