import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { standalone } from '../install/standalone';
import { APP_ICON, updateIcon } from './business-icon';
import { phoneIsFull, savedSoFar, SLOW_AFTER, STUCK_AFTER, useUpdateProgress, workerStillThere } from './update-progress';

// The one screen of the app while it gets a new version (issue #1594, ADR-088 decision 9): the calm cover of #1519 with the bar and the
// words under it, drawn by RouteError, ScreenNotSaved and AutoUpdateLayer alike. The icon and the title stand where the cover has them, so
// the change from one to the other shows nothing but the bar going.

/** The title, also of the cover before and after the page loads again (auto-update.tsx, index.html). */
export const UPDATING_WORDS = 'Updating the app';
export const OPENING_WORDS = 'Opening the new version';
export const SLOW_WORDS = 'Slow internet. Keep the app open, it goes on from here.';
export const NO_INTERNET_WORDS = 'No internet. The update goes on when the internet is back.';
export const FAILED_TITLE = 'The app could not finish updating';
export const FAILED_WORDS = 'What is already saved stays on the phone. Check your internet, then try again.';
export const FULL_WORDS = 'The phone is full. Delete some photos or apps, then try again. What is already saved stays on the phone.';
/** Try again was pressed and nothing more came (issue #1717): the browser may have ended the saving, and only a full close lets it begin again. */
export const CLOSE_APP_WORDS = 'Close the app fully, then open it again to finish the update.';
export const CLOSE_BROWSER_WORDS = 'Close the browser fully, then open it again to finish the update.';
export const TRY_AGAIN = 'Try again';

/** `getting`: the new version is on its way. `offline`: it waits for the network. `failed`: it needs the person. */
export type UpdatingState = 'getting' | 'offline' | 'failed';

const BEGUN_MS = 300;

const closeWords = () => (standalone() ? CLOSE_APP_WORDS : CLOSE_BROWSER_WORDS);

/** What helps after a failure. `silent`: Try again was pressed on this screen, and for the last minute nothing was saved. */
async function wordsForFailure(silent: boolean): Promise<string> {
  // With no new worker left its install failed, and closing the app would change nothing.
  if (silent && (await workerStillThere())) return closeWords();
  return (await phoneIsFull()) ? FULL_WORDS : FAILED_WORDS;
}

const watchNetwork = (changed: () => void) => {
  window.addEventListener('online', changed);
  window.addEventListener('offline', changed);
  return () => {
    window.removeEventListener('online', changed);
    window.removeEventListener('offline', changed);
  };
};

/** The business's own icon when the phone keeps it (#1672), from the first moment and to the last: it never changes on a screen that
 * stands, unless it cannot be drawn: then the app's. */
function UpdateIcon() {
  const [src, setSrc] = useState(updateIcon);
  return <img src={src} alt="" width={72} height={72} onError={() => setSrc(APP_ICON)} />;
}

/**
 * The moment before the page loads again by itself (AutoUpdateLayer, #1519): the same screen, with what the cover of the next page says
 * (index.html, #1622), so nothing changes on it in between. `whole`: the new version is on the phone; without a service worker it still
 * has to come, which on slow internet takes long enough to say so.
 */
export function OpeningCover({ whole }: { whole: boolean }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_AFTER * 1_000);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div className="update-cover update-cover-on" role="status">
      <UpdateIcon />
      <p>{UPDATING_WORDS}</p>
      <div className="update-more">
        <div className={`update-bar${whole ? '' : ' update-bar-unknown'}`}>
          <span className="update-bar-fill" />
        </div>
        <p className="update-share">{OPENING_WORDS}</p>
        {slow && <p className="update-note">{SLOW_WORDS}</p>}
      </div>
    </div>
  );
}

export function UpdatingScreen({ state = 'getting', onTry, online = false }: { state?: UpdatingState; onTry?: () => void; online?: boolean }) {
  const title = useId();
  const button = useRef<HTMLButtonElement>(null);
  const cover = useRef<HTMLDivElement>(null);
  const failed = state === 'failed';
  /** How often Try again was pressed on this screen. */
  const [tries, setTries] = useState(0);
  const { share, whole, still } = useUpdateProgress(!failed, tries);
  // `online` says that the server has just answered, so the browser is wrong (#1687).
  // The browser's own word only: on a slow line the app's health check goes unanswered while files still arrive.
  const cutOff = useSyncExternalStore(watchNetwork, () => navigator.onLine === false);
  const offline = state === 'offline' || (state === 'getting' && cutOff && !online && !whole);
  const slow = state === 'getting' && !offline && !whole && still >= SLOW_AFTER;
  const [help, setHelp] = useState(FAILED_WORDS);
  const silent = tries > 0 && still >= STUCK_AFTER;
  // Try again brought nothing for a minute (issue #1717): the button is back at once. The load goes on underneath, and a file that is saved after all
  // brings the bar back.
  const [stuck, setStuck] = useState(false);
  /** What had been saved when it last said so: with nothing more since, a load that then fails says the same, however soon. */
  const stuckAt = useRef<number | null>(null);
  const waitsInVain = silent && !failed && !offline;
  useEffect(() => {
    if (!waitsInVain) return;
    let over = false;
    void workerStillThere().then((there) => {
      if (over || !there) return;
      stuckAt.current = savedSoFar();
      setHelp(closeWords());
      setStuck(true);
    });
    return () => {
      over = true;
      setStuck(false);
    };
  }, [waitsInVain, tries]);
  const stopped = failed || (stuck && waitsInVain);
  // An open Sheet (Radix) listens on the document and takes the focus back whenever it goes elsewhere, so Try again could not have it. What
  // moves the focus to this screen stops at the body, below that listener and where React, which must still hear it, has its own. Before the
  // effect that moves the focus.
  useEffect(() => {
    const toHere = (e: FocusEvent) => {
      const to = e.type === 'focusin' ? e.target : e.relatedTarget;
      if (to instanceof Node && cover.current?.contains(to)) e.stopPropagation();
    };
    document.body.addEventListener('focusin', toHere);
    document.body.addEventListener('focusout', toHere);
    return () => {
      document.body.removeEventListener('focusin', toHere);
      document.body.removeEventListener('focusout', toHere);
    };
  }, []);
  useEffect(() => {
    if (stopped) button.current?.focus();
  }, [stopped]);
  useEffect(() => {
    if (!failed) return;
    let over = false;
    void wordsForFailure(silent || stuckAt.current === savedSoFar()).then((words) => !over && setHelp(words));
    return () => void (over = true);
    // As it was when it failed: nothing is counted after that.
  }, [failed]);
  // A screen reader says what changes in a line that is there already, so the first words come a moment after the screen.
  const [begun, setBegun] = useState(false);
  useEffect(() => {
    // The browser draws an open dialog over everything, this screen and its button included: it closes.
    document.querySelectorAll('dialog').forEach((d) => d.open && d.close?.());
    const timer = setTimeout(() => setBegun(true), BEGUN_MS);
    return () => clearTimeout(timer);
  }, []);

  const tryAgain = () => {
    setTries(tries + 1);
    // The load of the last try is still running: a second one beside it would bring nothing more.
    if (failed) onTry?.();
  };
  const note = stopped ? help : offline ? NO_INTERNET_WORDS : slow ? SLOW_WORDS : null;
  const shareWords = whole ? OPENING_WORDS : share === null ? null : `${share}%`;
  // A screen reader hears each quarter, not every percent, and each change of what is going on.
  const quarter = share === null ? 0 : Math.floor(share / 25) * 25;
  const spoken = note ?? (whole ? OPENING_WORDS : quarter > 0 ? `${quarter}% saved` : begun ? UPDATING_WORDS : '');
  return createPortal(
    <div ref={cover} className="update-cover update-cover-on" role="alertdialog" aria-modal="true" aria-labelledby={title}>
      <UpdateIcon />
      <p id={title}>{stopped ? FAILED_TITLE : UPDATING_WORDS}</p>
      <div className={stopped ? 'update-more update-more-failed' : 'update-more'}>
        {!stopped && (
          <div
            className={`update-bar${share === null ? ' update-bar-unknown' : ''}${offline ? ' update-bar-still' : ''}`}
            role="progressbar"
            aria-labelledby={title}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={share ?? undefined}
            aria-valuetext={shareWords ?? undefined}
          >
            <span className="update-bar-fill" style={share === null ? undefined : { transform: `translateX(${share - 100}%)` }} />
          </div>
        )}
        {!stopped && shareWords && (
          <p className="update-share" aria-hidden="true">
            {shareWords}
          </p>
        )}
        {note && (
          <p className="update-note" aria-hidden="true">
            {note}
          </p>
        )}
        {stopped && (
          <button ref={button} type="button" className="btn btn-primary" onClick={tryAgain}>
            {TRY_AGAIN}
          </button>
        )}
        <p className="visually-hidden" role="status">
          {spoken}
        </p>
      </div>
    </div>,
    document.body,
  );
}
