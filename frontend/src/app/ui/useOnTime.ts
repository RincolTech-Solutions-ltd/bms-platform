import { useEffect, useRef, useState } from 'react';
import { learnServerTime, serverTimeInDoubt } from '../../api/server-time';
import { useOnline } from '../../offline/offline-context';

/** Said when the day turned while Save waited, and the amount the form filled in by itself is another one now. */
export const ANOTHER_DAY = 'It is another day now. Check the amount, then tap Save again.';

/**
 * The save of a dated form just after the phone slept, before the server has said how late it is (issue #1842): one tap waits for the answer, as long as
 * `learnServerTime` does, and then the form as it stands goes with what is known. At any other time, and with no internet, it goes at once.
 *
 * `blocked`: whether it may not go any more now that the day is known, by the last render. `seen`: the amount the form fills in by itself. When the answer
 * changed either, nothing goes: the person has not seen what would be sent, so `moved` asks them to look.
 * `go`: how the form sends, where that is more than a plain `mutate()`.
 */
export function useOnTime<S extends { isPending: boolean; mutate: (...args: never[]) => void }>(
  save: S, { go = (s) => (s.mutate as () => void)(), blocked, seen }: { go?: (save: S) => void; blocked?: () => boolean; seen?: unknown } = {},
): Omit<S, 'mutate'> & { mutate: () => void; moved: boolean } {
  const online = useOnline();
  const [waiting, setWaiting] = useState(false);
  const [moved, setMoved] = useState(false);
  const asked = useRef<{ seen: unknown } | null>(null);
  const latest = useRef({ save, go, blocked, seen });
  latest.current = { save, go, blocked, seen };
  const mutate = () => {
    if (asked.current) return;
    setMoved(false);
    if (!online || !serverTimeInDoubt()) return go(save);
    asked.current = { seen };
    setWaiting(true);
    void learnServerTime().then(() => setWaiting(false));
  };
  // After the render that knows the day, so what goes is what the form shows.
  useEffect(() => {
    const tap = asked.current;
    if (waiting || !tap) return;
    asked.current = null;
    const now = latest.current;
    if (tap.seen !== now.seen || now.blocked?.()) setMoved(true);
    else now.go(now.save);
  }, [waiting]);
  // The page was left while it waited: it was saved, so it goes now.
  useEffect(() => () => {
    if (!asked.current) return;
    asked.current = null;
    latest.current.go(latest.current.save);
  }, []);
  return { ...save, isPending: save.isPending || waiting, mutate, moved };
}
