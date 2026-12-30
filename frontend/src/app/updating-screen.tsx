import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { somethingUnanswered } from '../api/sent-keys';
import { standalone } from '../install/standalone';
import { useNotTheInternet } from '../offline/not-the-internet';
import { reviveWorker, stepAside } from '../offline/readiness';
import { BusyButton } from './ui/BusyButton';
import { APP_ICON, updateIcon } from './business-icon';
import { draftWouldBeLost, unansweredInOtherTab } from './tab-work';
import { LOOK_EVERY_MS, phoneIsFull, savedSoFar, SLOW_AFTER, STUCK_AFTER, useUpdateProgress, workerStillThere } from './update-progress';

// The one screen of the app while it gets a new version (issue #1594, ADR-088 decision 9): the calm cover of #1519 with the bar and the
// words under it, drawn by RouteError, ScreenNotSaved and AutoUpdateLayer alike. The icon and the title stand where the cover has them, so
// the change from one to the other shows nothing but the bar going.

/** The title, also of the cover before and after the page loads again (auto-update.tsx, index.html). */
export const UPDATING_WORDS = 'Updating the app';
export const OPENING_WORDS = 'Opening the new version';
/** Nothing new was saved for SLOW_AFTER seconds. Why is not known, so the internet is not blamed (issue #1747). */
export const SLOW_WORDS = 'This part is taking a while. Keep the app open, it goes on from here.';
/** Everything is on the phone, and the page that opens it does not come (issue #1747). */
export const LONG_WORDS = 'This is taking longer than usual. Keep waiting, or tap Open again.';
export const OPEN_AGAIN = 'Open again';
export const NO_INTERNET_WORDS = 'No internet. The update goes on when the internet is back.';
/** The same while the app's own worker does not answer (issue #1760). */
export const NOT_REACHED_WORDS = 'BMS cannot be reached. The update goes on when it answers again.';
export const FAILED_TITLE = 'The app could not finish updating';
export const FAILED_WORDS = 'What is already saved stays on the phone. Try again.';
export const FULL_WORDS = 'The phone is full. Delete some photos or apps, then try again. What is already saved stays on the phone.';
/** Try again was pressed and nothing more came (issue #1717): the browser may have ended the saving, and only a full close lets it begin again. */
export const CLOSE_APP_WORDS = 'Close the app fully, then open it again to finish the update.';
export const CLOSE_BROWSER_WORDS = 'Close the browser fully, then open it again to finish the update.';
/** Said before those two when a draft is not kept on the phone (tab-work.ts): then it lasts through a page load, not through a full close. */
export const DRAFT_APP_WORDS = 'Something you typed is not saved. It will be lost if you close the app.';
export const DRAFT_BROWSER_WORDS = 'Something you typed is not saved. It will be lost if you close the browser.';
export const TRY_AGAIN = 'Try again';

/** `getting`: the new version is on its way. `offline`: it waits for the network. `failed`: it needs the person. */
export type UpdatingState = 'getting' | 'offline' | 'failed';

const BEGUN_MS = 300;

/** Try again was pressed since this page opened. An update that comes through loads another page, so it is of this update. */
let triedHere = false;
/** As a page just opened. */
export const forgetTry = (): void => void (triedHere = false);

/**
 * The words that ask to close the app, each in a line of its own, or null when closing it is no help or no good. With no new worker left its install
 * failed, and closing changes nothing. While a save has no answer, in this tab or in another that is open, the app must not be closed. That is asked
 * last: a save can begin while the rest is looked at.
 */
async function closeWords(): Promise<string[] | null> {
  if (!(await workerStillThere())) return null;
  const lost = await draftWouldBeLost();
  if ((await unansweredInOtherTab()) || somethingUnanswered()) return null;
  const app = standalone();
  const close = app ? CLOSE_APP_WORDS : CLOSE_BROWSER_WORDS;
  return lost ? [app ? DRAFT_APP_WORDS : DRAFT_BROWSER_WORDS, close] : [close];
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

/** Loads the page round the worker, which may be what does not answer. Only from a screen that covers the app as its page loads anyway. */
const openAgain = () =>
  void stepAside()
    .then((answered) => (answered ? null : reviveWorker()))
    .finally(() => location.reload());

/** What stands under a full bar once it takes long. */
function TakesLong() {
  const [busy, setBusy] = useState(false);
  return (
    <>
      <p className="update-note">{LONG_WORDS}</p>
      <BusyButton type="button" className="btn btn-primary" busy={busy} onClick={() => (setBusy(true), openAgain())}>
        {OPEN_AGAIN}
      </BusyButton>
    </>
  );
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
        {slow && <TakesLong />}
      </div>
    </div>
  );
}

export function UpdatingScreen({ state = 'getting', onTry, online = false }: { state?: UpdatingState; onTry?: () => void; online?: boolean }) {
  const title = useId();
  const button = useRef<HTMLButtonElement>(null);
  const cover = useRef<HTMLDivElement>(null);
  const failed = state === 'failed';
  /** Try again was pressed. It lasts as long as the page: the screen may close for words about unsaved work and open again (#1729). */
  const [tried, setTried] = useState(triedHere);
  // Looked at after a failure too, since the worker may go on saving. Each new try begins with nothing seen, whoever starts it.
  const [round, setRound] = useState(0);
  const [hadFailed, setHadFailed] = useState(failed);
  if (hadFailed !== failed) {
    setHadFailed(failed);
    if (!failed) setRound(round + 1);
  }
  const { share, whole, still } = useUpdateProgress(round);
  // `online` says that the server has just answered, so the browser is wrong (#1687).
  // The browser's own word only: on a slow line the app's health check goes unanswered while files still arrive.
  const cutOff = useSyncExternalStore(watchNetwork, () => navigator.onLine === false);
  const offline = state === 'offline' || (state === 'getting' && cutOff && !online && !whole);
  const unreached = useNotTheInternet();
  const slow = state === 'getting' && !offline && !whole && still >= SLOW_AFTER;
  const [full, setFull] = useState(false);
  // Try again brought nothing for a minute (issue #1717): the screen says how to get out, with the button. The load goes on underneath, and a file that
  // is saved after all takes the words away, also once the load has given up. Looked at each second: the worker may go, or a save be answered.
  const [close, setClose] = useState<string[] | null>(null);
  /** What had been saved when it last said so: with nothing more since, a load that then fails says the same, however soon. */
  const closeAt = useRef<number | null>(null);
  const inVain = tried && !offline && !(failed && cutOff) && (still >= STUCK_AFTER || (failed && closeAt.current === savedSoFar()));
  useEffect(() => {
    if (!inVain) return;
    let over = false;
    const look = async () => {
      const words = await closeWords();
      if (over) return;
      if (words) closeAt.current = savedSoFar();
      setClose(words);
    };
    void look();
    const looking = setInterval(() => void look(), LOOK_EVERY_MS);
    return () => {
      over = true;
      clearInterval(looking);
      setClose(null);
    };
  }, [inVain, round]);
  const closing = inVain ? close : null;
  const stopped = failed || closing !== null;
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
    void phoneIsFull().then((is) => !over && setFull(is));
    return () => void (over = true);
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
    triedHere = true;
    setTried(true);
    if (failed) return onTry?.();
    // The load of the last try is still running: a second one beside it would bring nothing more.
    setRound(round + 1);
  };
  const note = closing?.join(' ') ?? (failed ? (full ? FULL_WORDS : FAILED_WORDS) : offline ? (unreached ? NOT_REACHED_WORDS : NO_INTERNET_WORDS) : slow ? SLOW_WORDS : null);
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
        {note &&
          (closing ?? [note]).map((line) => (
            <p key={line} className="update-note" aria-hidden="true">
              {line}
            </p>
          ))}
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
