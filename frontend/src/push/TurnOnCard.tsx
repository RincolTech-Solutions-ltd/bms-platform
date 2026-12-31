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
// signed in again and would otherwise not know that they hear nothing. It keeps away from the Sell screen, where it would push a sale in
// hand down, and from the Notifications page, whose switch says the same.

const defaultPush = createPush();

type Push = Pick<ReturnType<typeof createPush>, 'state' | 'enable' | 'allowed'>;

const STOPPED_KEEPS_OFF = /^\/staff\/(retail\/sale|notifications)\/?$/;

export function TurnOnCard({ push = defaultPush, now = () => Date.now(), pathname = '' }: { push?: Push; now?: () => number; pathname?: string }) {
  const install = useSyncExternalStore(subscribe, getState, getServerState);
  const moment = install.installed || install.accepted;
  const [asking, setAsking] = useState(() => dueToAsk(readAsk(), now()));
  const [telling, setTelling] = useState(() => dueToTell(readAsk(), now()));
  const offers = moment && asking;
  const away = STOPPED_KEEPS_OFF.test(pathname);
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ title: string; help: string } | null>(null);
  const [failed, setFailed] = useState<{ title: string; help: string } | null>(null);

  const known = useRef<PushState | null>(null);

  useEffect(() => {
    // Only a browser that allowed notifications can have had them stopped, so no other tab asks the server anything.
    if (!offers && !(telling && push.allowed())) return;
    // Read once. A stopped device is read again after the pages where the card keeps away: it may have been turned on there.
    if (known.current !== null && known.current !== 'stopped') return;
    if (known.current === 'stopped' && away) {
      setState(null);
      return;
    }
    let live = true;
    // Only reads what the device can do; never asks the browser anything.
    push
      .state()
      .then((s) => {
        if (!live) return;
        known.current = s;
        setState(s === 'stopped' && away ? null : s);
      })
      .catch(() => {
        if (live) setState(null);
      });
    return () => {
      live = false;
    };
  }, [offers, telling, away, push]);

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
  const stopped = state === 'stopped';
  if (stopped ? !telling : !offers || state !== 'off') return null;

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
