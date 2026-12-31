import { Link } from '@tanstack/react-router';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { BusyButton } from '../app/ui/BusyButton';
import { getServerState, getState, isIosDevice, subscribe } from '../install/install';
import { PushFailed, type PushState, blockedHelp, createPush } from './push';
import { dueToAsk, readAsk, recordDone, recordNotNow } from './turn-on';

// "Get told when something needs you?" (issue #412, ADR-057). A one-tap card in the staff area, shown the first time someone opens
// the installed app or right after they accept the install, while this device can have notifications and does not yet. The Turn on
// button is the tap a browser requires before it may ask for permission: nothing is asked when the card appears. Not now asks again
// after a few days, at most a few times (turn-on.ts). Once allowed, the staff area re-registers the device quietly on every visit
// (push.sync), so the card is not needed again. The Notifications page keeps its own switch. A try that did not go through stays on
// the card with what to do and Try again (issue #1779); left like that, the card asks again the next time the app opens.

const defaultPush = createPush();

type Push = Pick<ReturnType<typeof createPush>, 'state' | 'enable'>;

export function TurnOnCard({ push = defaultPush, now = () => Date.now() }: { push?: Push; now?: () => number }) {
  const install = useSyncExternalStore(subscribe, getState, getServerState);
  const moment = install.installed || install.accepted;
  const [asking, setAsking] = useState(() => dueToAsk(readAsk(), now()));
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ title: string; help: string } | null>(null);
  const [failed, setFailed] = useState<{ title: string; help: string } | null>(null);

  useEffect(() => {
    if (!moment || !asking) return;
    let live = true;
    // Only reads what the device can do; never asks the browser anything.
    push
      .state()
      .then((s) => {
        if (live) setState(s);
      })
      .catch(() => {
        if (live) setState(null);
      });
    return () => {
      live = false;
    };
  }, [moment, asking, push]);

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
  if (!moment || !asking || (state !== 'off' && state !== 'stopped')) return null;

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
        recordNotNow(now());
      }
      setAsking(false);
    } catch (e) {
      const why = e instanceof PushFailed ? e : new PushFailed('phone', e);
      setFailed({ title: why.title, help: why.message });
    } finally {
      setBusy(false);
    }
  }

  function notNow() {
    recordNotNow(now());
    setAsking(false);
  }

  return (
    <aside className="card notify-card" aria-labelledby="turn-on-title" data-tour="turn-on-card">
      <h2 id="turn-on-title">{failed ? failed.title : 'Get told when something needs you?'}</h2>
      {failed ? (
        <p role="alert">{failed.help}</p>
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
        <button type="button" /* busy-exempt: not now is local only and waits for turn on */ className="btn-ghost" disabled={busy} onClick={notNow}>
          Not now
        </button>
      </div>
      <p className="hint" role="status">
        {busy ? 'This can take up to a minute.' : <>You can change this any time in <Link to="/staff/notifications">Notifications</Link>.</>}
      </p>
    </aside>
  );
}
