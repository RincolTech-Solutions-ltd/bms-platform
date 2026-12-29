import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { smallReadsFirst } from '../api/saved-items';
import { figuresOf, itemsScope, useReadingAgain } from './item-figures';
import { useOffline, useOnline } from './offline-context';

/**
 * Keeps the phone's copy of a shop's items up with the saves, for a screen that shows it (`on`). Every such screen calls this: nothing else
 * reads the copy again before its 15 minutes are over, and until then its rows would say Reading again while nothing is read (issue #1618).
 */
export function useCopyFollows(branchId: string | undefined, on: boolean): void {
  const queryClient = useQueryClient();
  const offline = useOffline();
  const online = useOnline();
  const refresh = useRef(offline?.refresh);
  refresh.current = offline?.refresh;
  const queryKey = ['retail', 'products', 'copy-follows', branchId ?? ''];
  // A sale, a stock change or an item change invalidates ['retail', 'products']; this entry, which only a screen with the copy keeps
  // active, is refetched by that and then refreshes the copy through its own path (`refresh` of the offline context).
  useQuery({
    queryKey,
    queryFn: async () => {
      if (queryClient.getQueryData(queryKey) !== undefined) await refresh.current?.();
      return Date.now();
    },
    enabled: on,
    staleTime: Infinity,
  });
  // Items the small reads of a save left out, or could not bring, also when that save was made before this screen was opened, or sent by the
  // outbox. The set is a new one with each change, and a call while the copy is being read is given that read, so this never goes round.
  const scope = itemsScope(branchId);
  const left = useReadingAgain(scope);
  useEffect(() => {
    if (!on || !online || left.size === 0) return undefined;
    let live = true;
    void Promise.resolve(smallReadsFirst()).then(() => {
      if (live && figuresOf(queryClient)?.again(scope).size) void refresh.current?.();
    });
    return () => { live = false; };
  }, [on, online, left, scope, queryClient]);
}
