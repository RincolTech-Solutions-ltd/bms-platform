import { useEffect, useRef, useState } from 'react';
import { useBackCloses } from '../app/back';
import { waiting } from './outbox';
import { useOffline, useOnline, useOutbox } from './offline-context';

// Sign-out with sales still on the phone (issue #458, ADR-067 decision 9): it asks first. Sync now sends them; Keep them (or it) and
// sign out leaves them in this person's outbox on this phone, sent when the same person signs in here again. A save with no answer
// (issue #1734) is asked about in the same dialog: it stays too, for the same person alone.

/** "1 sale is waiting to sync." or "3 sales are waiting to sync." */
export function waitingSentence(count: number): string {
  return count === 1 ? '1 sale is waiting to sync.' : `${count} sales are waiting to sync.`;
}

export const NO_ANSWER_TITLE = 'A save has no answer yet';
export const NO_ANSWER_WORDS = 'It may be recorded already. If you sign out, it stays on this phone for you to check.';

/** `noAnswer`: a save of this person has no certain answer. With nothing waiting beside it there is nothing to sync, so only that is asked. */
export function SignOutWarning({ ask, noAnswer = false, onSignOut }: { ask: number; noAnswer?: boolean; onSignOut: () => void }) {
  const offline = useOffline();
  const online = useOnline();
  const outbox = useOutbox();
  const dialog = useRef<HTMLDialogElement>(null);
  // Every item on the phone, one a form still waits on too, as `waitingNow` counts it (issue #844).
  const count = waiting(outbox.items).length;
  const one = count === 1;

  // Open or not, for the phone's Back (issue #1075): the question closes first and the person stays signed in.
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const d = dialog.current;
    if (ask === 0 || !d) return;
    if (typeof d.showModal === 'function') d.showModal();
    else d.setAttribute('open', '');
    setShown(true);
  }, [ask]);

  const close = () => {
    setShown(false);
    const d = dialog.current;
    if (!d) return;
    if (typeof d.close === 'function') d.close();
    else d.removeAttribute('open');
  };
  useBackCloses(shown, close);

  const signOut = () => {
    close();
    onSignOut();
  };
  if (noAnswer && count === 0) {
    return (
      <dialog ref={dialog} className="sheet" aria-labelledby="sign-out-title" data-testid="sign-out-warning" onClose={() => setShown(false)}>
        <div className="stack">
          <h2 id="sign-out-title">{NO_ANSWER_TITLE}</h2>
          <p>{NO_ANSWER_WORDS}</p>
          <div className="form-actions dialog-actions">
            <button type="button" className="btn-primary" onClick={close}>
              Stay signed in
            </button>
            <button type="button" onClick={signOut}>
              Sign out
            </button>
          </div>
        </div>
      </dialog>
    );
  }
  if (!offline) return null;
  return (
    <dialog ref={dialog} className="sheet" aria-labelledby="sign-out-title" data-testid="sign-out-warning" onClose={() => setShown(false)}>
      <div className="stack">
        <h2 id="sign-out-title">{one ? 'A sale is still on this phone' : 'Sales are still on this phone'}</h2>
        <p>{waitingSentence(count)} {one ? 'It has' : 'They have'} not reached the server yet.</p>
        <p className="muted">{one ? 'If you sign out, it stays on this phone. It is sent when you sign in here again.' : 'If you sign out, they stay on this phone. They are sent when you sign in here again.'}</p>
        {noAnswer && (
          <p>
            {NO_ANSWER_TITLE}. {NO_ANSWER_WORDS}
          </p>
        )}
        <div className="form-actions dialog-actions">
          <button
            type="button"
            className="btn-primary"
            disabled={!online || outbox.syncing}
            onClick={() => {
              close();
              void offline.engine.syncNow();
            }}
          >
            Sync now
          </button>
          <button
            type="button"
            onClick={signOut}
          >
            {one ? 'Keep it and sign out' : 'Keep them and sign out'}
          </button>
          <button type="button" className="btn-ghost" onClick={close}>
            Cancel
          </button>
        </div>
      </div>
    </dialog>
  );
}
