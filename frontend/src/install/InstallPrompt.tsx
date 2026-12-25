import { Suspense, lazy, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useOptionalStaff } from '../areas/staff/context';
import { handheld, installWay, type InstallWay } from './browser';
import { dismiss, getServerState, getState, isIosDevice, requestInstall, standalone, subscribe } from './install';
import { OpenElsewhere } from './open-elsewhere';
import { addButton, addToHomeScreen, chromeMenu, chromeShare, safariTab, shareButton } from './ios-pictures';

// "Install the app" (ADR-050). Two pieces share one store (install.ts):
//   InstallPrompt: the offer. On the sign-in page, the invitation and first password page and the forgot and reset password pages it
//     is a card; after the sign-in of staff on a phone or tablet it is one full page, once a day (InstallPage.tsx, issue #1520). Only when this device can actually install the app (the browser gave us a prompt, or it is
//     an iPhone or iPad, where the person is told the taps). "Not now" is remembered on this device.
//   InstallPanel: the permanent control on the Notifications and app page, which stays whatever was dismissed.

export function useInstall() {
  return useSyncExternalStore(subscribe, getState, getServerState);
}

/** How the browser in hand installs the app; null on a laptop. */
export function useInstallWay(): InstallWay | null {
  const { canPrompt, offered } = useInstall();
  return installWay(canPrompt, offered);
}

function Step({ picture, children }: { picture: ReactNode; children: ReactNode }) {
  return (
    <li>
      <div className="ios-step">
        <span className="ios-step-text">{children}</span>
        {picture}
      </div>
    </li>
  );
}

/**
 * The taps on an iPhone or iPad, in plain words, as Apple and Google write them down (checked for #1520 against Apple's iPhone User
 * Guide, "Turn a website into an app in Safari", and Google's Chrome Help for iPhone and iPad). Safari's Share button is often out
 * of sight: since iOS 26 it sits behind the ⋯ button beside the address, in some layouts it is in a toolbar that folds away as the
 * page scrolls, and on an iPad it is at the top right. A first pilot owner stopped at "tap Share" because she could not see it, so
 * the step says what to do when it is not there, rather than which layout she has, which she cannot be expected to know. View More
 * is what a pilot owner's iPhone showed; Edit Actions is Apple's own way to a missing Add to Home Screen. Each step has a small
 * drawing beside its words (issue #448, ios-pictures.tsx).
 *
 * `here`: the person is in that browser already, so the step that names it is left out.
 */
export function IosSteps({ browser = 'safari', here = false }: { browser?: 'safari' | 'ios-chrome'; here?: boolean }) {
  return (
    <ol className="stack" data-testid="ios-install-steps">
      {!here && (
        <Step picture={safariTab}>
          Use <strong>Safari</strong>, in a normal tab, not a Private one (a Private tab forgets your sign-in).
        </Step>
      )}
      {browser === 'ios-chrome' ? (
        <Step picture={chromeShare}>
          Tap <strong>Share</strong>: the square with an arrow, at the right end of the address bar.
        </Step>
      ) : (
        <Step picture={shareButton}>
          Tap <strong>Share</strong>: the square with an arrow. Not there? Tap the address once, or tap <strong>⋯</strong> beside it
          and Share is there.{handheld() !== 'phone' && ' On an iPad, Share is at the top right.'}
        </Step>
      )}
      <Step picture={addToHomeScreen}>
        Tap <strong>Add to Home Screen</strong>. Not in the list? Scroll down, or tap <strong>View More</strong>.
        {browser === 'safari' && (
          <>
            {' '}Still missing? Tap <strong>Edit Actions</strong> and add it.
          </>
        )}
      </Step>
      <Step picture={addButton}>
        Turn on <strong>Open as Web App</strong> if you see it. Tap <strong>Add</strong>. Then open BMS from its new icon and sign in
        there once more.
      </Step>
    </ol>
  );
}

/** Chrome on Android before it offers its own prompt, as Google's Chrome Help writes it. */
export function AndroidSteps() {
  return (
    <ol className="stack" data-testid="android-install-steps">
      <Step picture={chromeMenu}>
        Tap the three dots at the right of the address bar. Choose <strong>Install and create shortcut</strong>,{' '}
        <strong>Install app</strong> or <strong>Add to Home screen</strong>: Chrome shows one of them.
      </Step>
      <li>
        Tap <strong>Install</strong>. Then open BMS from its new icon.
      </li>
    </ol>
  );
}

/** Another browser that has the install in a menu of its own. */
export function BrowserMenu() {
  return (
    <p>
      Open your browser's menu and choose <strong>Install app</strong> or <strong>Add to Home screen</strong>.
    </p>
  );
}

/** The taps of the browser in hand on an iPhone or iPad; in any other browser there, the way to Safari. */
function IosHow({ way }: { way: InstallWay | null }) {
  if (way === 'open-safari') return <OpenElsewhere browser="Safari" />;
  return <IosSteps browser={way === 'ios-chrome' ? 'ios-chrome' : 'safari'} here={way === 'ios-chrome'} />;
}

const InstallPage = lazy(() =>
  import('./InstallPage').then(
    (m) => ({ default: m.InstallPage }),
    // The part did not arrive (no network, a newer release): nothing is asked on this visit. With nothing unsaved the app may load
    // itself again once for it, as for any missing part (vite:preloadError in main.tsx).
    () => ({ default: () => null }),
  ),
);

// Only for signed-in staff, and it reads what the offline part keeps, so the pages before the sign-in never load it.
const KeptHere = lazy(() => import('./kept-here').then((m) => ({ default: m.KeptHere }), () => ({ default: () => null })));

/**
 * The offer. For signed-in staff on a phone or tablet it is one full page, once a day (issue #1520, InstallPage.tsx); on a laptop, and
 * on the pages before the sign-in, it is a small card.
 */
export function InstallPrompt() {
  const staff = useOptionalStaff();
  if (staff === null || handheld() === null) return <InstallCard />;
  return (
    <Suspense fallback={null}>
      <InstallPage me={staff.me} />
    </Suspense>
  );
}

function InstallCard() {
  const { installed, canPrompt, dismissed } = useInstall();
  const [message, setMessage] = useState<string | null>(null);
  const [showSteps, setShowSteps] = useState(false);
  const ios = isIosDevice();
  const way = useInstallWay();
  if (installed || dismissed || (!canPrompt && !ios)) return null;

  async function install() {
    const outcome = await requestInstall();
    if (outcome === 'accepted') setMessage('Installed. Open BMS from your home screen or your app list.');
    else if (outcome === 'unavailable') setMessage('Your browser did not offer the install. Open its menu and choose Install app.');
  }

  // Install is a plain button (issue #1153): the card sits above every page, whose own action stays the one primary.
  return (
    <aside className="card stack" aria-label="Install the app" data-tour="install-prompt">
      <h2>Install the app</h2>
      <p>
        {ios
          ? 'Add BMS to your home screen. It opens like any other app and can tell you when something needs you.'
          : 'Add BMS to your phone or computer. It opens like any other app, starts faster and can tell you when something needs you.'}
      </p>
      {ios && !canPrompt && showSteps && <IosHow way={way} />}
      {message && <p role="status">{message}</p>}
      <p className="cluster">
        {canPrompt && (
          <button type="button" onClick={() => void install()}>
            Install
          </button>
        )}
        {ios && !canPrompt && !showSteps && (
          // An iPhone cannot install from a button (Apple allows only Share, then Add to Home Screen), so the button shows the taps.
          <button type="button" onClick={() => setShowSteps(true)}>
            Install
          </button>
        )}
        <button type="button" className="btn-ghost" onClick={dismiss}>
          Not now
        </button>
      </p>
    </aside>
  );
}

/** The permanent control: whether the app is installed, and how to install it on this device. */
export function InstallPanel() {
  const { installed, canPrompt, installedHere } = useInstall();
  const [message, setMessage] = useState<string | null>(null);
  const [showSteps, setShowSteps] = useState(false);
  const ios = isIosDevice();
  const way = useInstallWay();

  async function install() {
    const outcome = await requestInstall();
    if (outcome === 'accepted') setMessage('Installed. Open BMS from your home screen or your app list.');
    else if (outcome === 'unavailable') setMessage('Your browser did not offer the install. Open its menu and choose Install app.');
  }

  if (installedHere && !standalone()) {
    return (
      <p role="status">
        <span className="badge badge-success">Installed</span> BMS was installed from this browser. Open it from its icon on your home
        screen or in your app list.
      </p>
    );
  }
  if (installed) {
    return (
      <p>
        <span className="badge badge-success">Installed</span> You are using the installed app on this device.
      </p>
    );
  }
  return (
    <div className="stack">
      <p>
        <span className="badge">Not installed</span> Installing puts BMS on your home screen or app list, opens it without the browser bars,
        and lets it tell you when something needs you.
      </p>
      {canPrompt && (
        <p>
          <button type="button" className="btn-primary" onClick={() => void install()}>
            Install the app
          </button>
        </p>
      )}
      {!canPrompt && ios && !showSteps && (
        <p>
          <button type="button" className="btn-primary" onClick={() => setShowSteps(true)}>
            Install the app
          </button>
        </p>
      )}
      {!canPrompt && ios && showSteps && (
        <>
          <Suspense fallback={null}>
            <KeptHere />
          </Suspense>
          <IosHow way={way} />
        </>
      )}
      {!canPrompt && way === 'android-menu' && <AndroidSteps />}
      {!canPrompt && way === 'browser-menu' && <BrowserMenu />}
      {!canPrompt && way === 'open-chrome' && <OpenElsewhere browser="Chrome" />}
      {!canPrompt && way === null && (
        <p>
          Open your browser's menu and choose <strong>Install app</strong> or <strong>Add to Home screen</strong>. If you do not see it, this
          browser cannot install the app, and BMS keeps working as a normal page.
        </p>
      )}
      {message && <p role="status">{message}</p>}
    </div>
  );
}
