import { Link } from '@tanstack/react-router';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { BusyButton } from '../app/ui/BusyButton';
import { getServerState, getState, isIosDevice, subscribe } from '../install/install';
import { PushFailed, type PushState, blockedHelp, createPush } from './push';
import { dueToAsk, dueToTell, readAsk, recordDone, recordNotNow, recordStoppedNotNow } from './turn-on';

// "Get told when something needs you?" (issue #412, ADR-057). A one-tap card in the staff area, shown the first time someone opens
// the installed app or right after they accept the install, while this device can have notifications and does not yet. The Turn on
// button is the tap a browser requires before it may ask for permission: nothing is asked when the card appears. Not now asks again
// after a few days, at most a few times (turn-on.ts). Once allowed, the staff area re-registers the device quietly on every visit
// (push.sync), so the card is not needed again. The Notifications page keeps its own switch. A try that did not go through stays on
// the card with what to do and Try again (issue #1779); left like that, the card asks again the next time the app opens.
//
// Where notifications were stopped (issue #1792) the card says so, in a browser tab too and whatever was answered to the offer: the person
// signed in again and would otherwise not know that they hear nothing.
//
// The card stands above the page, and what it asks takes seconds to answer. It never comes in over a page that is already drawn, or the
// button under a finger would be another one (Approve of the request above): it is kept, and drawn together with the next page. Home has links
// only, so there it comes at once. A page gone back to is as it was left. It is never on the Sell screen, nor on the Notifications page,
// whose switch says the same.

const defaultPush = createPush();

type Push = Pick<ReturnType<typeof createPush>, 'state' | 'enable' | 'allowed'>;

const HOME = '/staff';
const SWITCH = '/staff/notifications';
const NEVER = ['/staff/retail/sale', SWITCH];

/** `page` is the page that is drawn (useDrawnPage), not the address on its way. */
export function TurnOnCard({ push = defaultPush, now = () => Date.now(), page = HOME }: { push?: Push; now?: () => number; page?: string }) {
  const install = useSyncExternalStore(subscribe, getState, getServerState);
  const moment = install.installed || install.accepted;
  const [asking, setAsking] = useState(() => dueToAsk(readAsk(), now()));
  const [telling, setTelling] = useState(() => dueToTell(readAsk(), now()));
  const offers = moment && asking;
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ title: string; help: string } | null>(null);
  const [failed, setFailed] = useState<{ title: string; help: string } | null>(null);
  const [missed, setMissed] = useState(false);
  const [tries, setTries] = useState(0);

  const stopped = state === 'stopped';
  const wanted = done !== null || (stopped ? telling : offers && state === 'off');

  // Each page drawn so far, and whether the card was drawn with it. Settled while a new page is rendered, so before its first drawing.
  const [drawn, setDrawn] = useState<{ page: string; card: Record<string, boolean> }>({ page, card: { [page]: false } });
  if (drawn.page !== page) {
    setDrawn({ page, card: { ...drawn.card, [page]: wanted && (drawn.card[page] ?? true) } });
    // Not read last time: asked again as the next page opens.
    if (missed) setTries(tries + 1);
  }

  // Only a browser that allowed notifications can have had them stopped, so no other tab asks the server anything.
  const reads = offers || (telling && push.allowed());
  const atSwitch = page === SWITCH;
  const known = useRef<PushState | null>(null);

  useEffect(() => {
    if (!reads) return;
    if (atSwitch) {
      // It may be turned on or off there, so it is read again after it.
      if (known.current === 'stopped' || known.current === 'off') known.current = null;
      setState(null);
      return;
    }
    if (known.current !== null) return;
    let live = true;
    setMissed(false);
    // Only reads what the device can do; never asks the browser anything.
    push
      .state()
      .then((s) => {
        if (!live) return;
        known.current = s;
        setState(s);
      })
      .catch(() => {
        if (!live) return;
        setState(null);
        setMissed(true);
      });
    return () => {
      live = false;
    };
  }, [reads, atSwitch, push, tries]);

  // No internet as the app opened: asked again, quietly, when it is back.
  useEffect(() => {
    if (!missed) return;
    const back = () => setTries((n) => n + 1);
    window.addEventListener('online', back);
    return () => window.removeEventListener('online', back);
  }, [missed]);

  if (!wanted || NEVER.includes(page) || !(drawn.card[page] || page === HOME)) return null;

  if (done) {
    return (
      <aside className="card notify-card notify-card-done" aria-label="Notifications" data-tour="turn-on-card">
        <div role="status">
          <p><strong>{done.title}</strong></p>
          <p>{done.help}</p>
        </div>
        <button type="button" className="btn-ghost btn-sm" onClick={() => setDone(null)}>
          Close
        </button>
      </aside>
    );
  }

  function later() {
    if (stopped) recordStoppedNotNow(now());
    else recordNotNow(now());
    hide();
  }

  function hide() {
    setAsking(false);
    setTelling(false);
  }

  async function turnOn() {
    setBusy(true);
    try {
      // The first thing in the tap: enable asks the browser's question before it waits for anything.
      const next = await push.enable();
      if (next === 'on') {
        recordDone();
        setDone({ title: 'Notifications are on.', help: 'This device will tell you when something needs you.' });
      } else if (next === 'blocked') {
        recordDone();
        setDone({ title: 'Notifications are blocked on this device.', help: blockedHelp(isIosDevice()) });
      } else {
        // The question was closed without an answer: the same as Not now.
        later();
      }
      hide();
    } catch (e) {
      const why = e instanceof PushFailed ? e : new PushFailed('phone', e);
      setFailed({ title: why.title, help: why.message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <aside className="card notify-card" aria-labelledby="turn-on-title" data-tour="turn-on-card">
      <h2 id="turn-on-title">{failed ? failed.title : stopped ? 'Notifications stopped on this device' : 'Get told when something needs you?'}</h2>
      {failed ? (
        <p role="alert">{failed.help}</p>
      ) : stopped ? (
        <p>This device was removed, signed out everywhere, or your password was changed. Turn them on to hear when something needs you.</p>
      ) : (
        <p>
          A new order for your shop, an order you took on its way or delivered, stock running low, credit payments to collect, and the day's
          sales at closing. A notification never shows a customer's name, a phone number or an amount.
        </p>
      )}
      <div className="cluster">
        <BusyButton type="button" className="btn-primary" busy={busy} onClick={() => void turnOn()}>
          {failed ? 'Try again' : 'Turn on'}
        </BusyButton>
        <button type="button" /* busy-exempt: not now is local only and waits for turn on */ className="btn-ghost" disabled={busy} onClick={later}>
          Not now
        </button>
      </div>
      <p className="hint" role="status">
        {busy ? 'This can take up to a minute.' : <>You can change this any time in <Link to="/staff/notifications">Notifications</Link>.</>}
      </p>
    </aside>
  );
}
