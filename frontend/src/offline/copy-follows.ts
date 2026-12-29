import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import type { Product } from '../api/retail';
import { smallReadsFirst } from '../api/saved-items';
import { figuresOf, itemsScope, useReadingAgain } from './item-figures';
import { useOffline, useOnline } from './offline-context';

/** How long after a read of the copy that failed it is tried once more. */
export const COPY_AGAIN_MS = 10_000;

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
  // outbox. Only an item the copy itself holds is a reason to read it: one switched off is not in the next copy, so no read would ever free it
  // and each later sale would ask for the whole copy again. A call while the copy is being read is given that read.
  const scope = itemsScope(branchId);
  const left = useReadingAgain(scope);
  const rows = useRef<Product[]>([]);
  rows.current = offline?.catalogue?.products[branchId ?? ''] ?? [];
  useEffect(() => {
    if (!on || !online || left.size === 0) return undefined;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waits = () => {
      const now = figuresOf(queryClient)?.again(scope);
      return live && now !== undefined && rows.current.some((r) => now.has(r.id ?? ''));
    };
    void (async () => {
      await smallReadsFirst();
      if (!waits()) return;
      await refresh.current?.();
      // The read failed. It is tried once more; after that the next save, the internet coming back or the 15 minutes ask for it.
      if (live) timer = setTimeout(() => { if (waits()) void refresh.current?.(); }, COPY_AGAIN_MS);
    })();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [on, online, left, scope, queryClient]);
}
