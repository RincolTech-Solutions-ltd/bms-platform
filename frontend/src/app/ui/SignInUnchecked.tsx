import { useEffect, useRef, useSyncExternalStore } from 'react';
import { onSignInPause, SIGN_IN_PAUSE_MS, SIGN_IN_UNCHECKED, signInPause, trySignInNow } from '../../auth/session';
import { BusyButton } from './BusyButton';

/**
 * Issue #1539: the server refuses every token it gives out, so renewing waits (`signInPause`). Said plainly, with Try again, and the
 * profile is asked for by itself each time the wait is over: the notice goes once the server takes the sign-in.
 */
export function SignInUnchecked({ busy, ask }: { busy: boolean; ask: () => unknown }) {
  const paused = useSyncExternalStore(onSignInPause, signInPause);
  const askNow = useRef(ask);
  askNow.current = ask;
  useEffect(() => {
    if (paused === null) return;
    const id = window.setInterval(() => void askNow.current(), SIGN_IN_PAUSE_MS);
    return () => window.clearInterval(id);
  }, [paused]);
  if (paused === null) return null;
  return (
    <div role="alert" className="alert alert-warning stack">
      <p>{SIGN_IN_UNCHECKED} The app tries again every minute.</p>
      <p>
        <BusyButton type="button" busy={busy} onClick={() => { trySignInNow(); void ask(); }}>Try again</BusyButton>
      </p>
    </div>
  );
}
