import { useEffect, useRef, useState } from 'react';
import { businessToday } from '../../api/business-day';
import { learnServerTime, serverTimeInDoubt } from '../../api/server-time';
import { failureTeller } from '../../areas/staff/retail/toast';
import { useOnline } from '../../offline/offline-context';

/** Save stopped after it waited for the server's time: nothing was sent, and the person looks at the form first. */
export class LookAgain extends Error {}

const ANOTHER_DAY = 'It is another day now.';
/** Why it stopped: the day only when it is another one, for the form or for today. */
const whyStopped = (anotherDay: boolean, amount: boolean, button: string): string =>
  amount ? `${anotherDay ? ANOTHER_DAY + ' Check the amount' : 'The amount is another one now. Check it'}, then tap ${button} again.`
    : `${anotherDay ? ANOTHER_DAY : 'Not saved yet.'} Check the form, then tap ${button} again.`;

interface OnTime<S> {
  /** How the form sends, where that is more than a plain `mutate()`. */
  go?: (save: S) => void;
  /** Whether it may not go any more now that the day is known, by the last render. */
  blocked?: () => boolean;
  /** The amount the form fills in by itself. */
  seen?: unknown;
  /** The day the form is for at the moment of the call (`useDayDraft`); a payment is for today, unless a day was chosen. */
  dayNow?: () => string;
  /** What is saved, naming its record: the subject of "was not saved". */
  what: string;
  /** What the button says, where that is not Save. */
  button?: string;
}

/**
 * The save of a dated form just after the phone slept, before the server has said how late it is (issue #1842): one tap waits for the answer, as long as
 * `learnServerTime` does, and then the form as it stands goes with what is known. At any other time, and with no internet, it goes at once.
 *
 * When the answer changed what is filled in or asks for more, nothing goes, since the person has not seen what would be sent: `error` says why, where the form
 * shows its errors, until the form is changed. A page that was left meanwhile saves all the same, but not for another day than it showed: then the app says that
 * it was not saved, and what was typed is still in the form.
 */
export function useOnTime<S extends { isPending: boolean; error: Error | null; reset: () => void; mutate: (...args: never[]) => void }>(
  save: S, { go = (s) => (s.mutate as () => void)(), blocked = () => false, seen, dayNow = businessToday, what, button = 'Save' }: OnTime<S>,
): Omit<S, 'mutate' | 'error'> & { mutate: () => void; error: Error | null } {
  const online = useOnline();
  const [waiting, setWaiting] = useState(false);
  const [stopped, setStopped] = useState<{ why: LookAgain; seen: unknown; blocked: boolean } | null>(null);
  const asked = useRef<{ seen: unknown; day: string; today: string; tell: (message: string) => void } | null>(null);
  const latest = useRef({ save, go, blocked, seen, dayNow, what });
  latest.current = { save, go, blocked, seen, dayNow, what };
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => void (here.current = false);
  }, []);
  const anotherDay = (tap: { day: string; today: string }) => latest.current.dayNow() !== tap.day || businessToday() !== tap.today;
  const mutate = () => {
    if (asked.current) return;
    setStopped(null);
    if (!online || !serverTimeInDoubt()) return go(save);
    asked.current = { seen, day: dayNow(), today: businessToday(), tell: failureTeller() };
    setWaiting(true);
    void learnServerTime().then(() => {
      if (here.current) return setWaiting(false);
      // The page was left. Nothing draws the form any more, so it can only go as it was.
      const tap = asked.current;
      asked.current = null;
      if (!tap) return;
      if (anotherDay(tap)) tap.tell(`${latest.current.what} was not saved. ${ANOTHER_DAY} Open the form again and tap ${button}.`);
      else latest.current.go(latest.current.save);
    });
  };
  // After the render that knows the day, so what goes is what the form shows.
  useEffect(() => {
    const tap = asked.current;
    if (waiting || !tap) return;
    asked.current = null;
    const now = latest.current;
    const amount = tap.seen !== now.seen;
    if (amount || now.blocked()) setStopped({ why: new LookAgain(whyStopped(anotherDay(tap), amount, button)), seen: now.seen, blocked: now.blocked() });
    else now.go(now.save);
  }, [waiting]);
  // The form was changed since: the words are not about it any more. Not asked while it is drawn, when the form does not know yet whether it may go.
  useEffect(() => {
    if (stopped && (stopped.seen !== latest.current.seen || stopped.blocked !== latest.current.blocked())) setStopped(null);
  });
  return { ...save, isPending: save.isPending || waiting, error: stopped?.why ?? save.error, reset: () => { setStopped(null); save.reset(); }, mutate };
}
