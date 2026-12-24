import * as Dialog from '@radix-ui/react-dialog';
import { useRouterState } from '@tanstack/react-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Me } from '../api/client';
import { useBackCloses } from '../app/back';
import { useUnsavedWork } from '../app/unsaved-work';
import { useFirstStep } from '../areas/staff/retail/first-items';
import { mustSetUp } from '../areas/staff/two-step/state';
import { useTour } from '../tour/host';
import { autoTourFor, stepsFor, type Progress } from '../tour/model';
import { TOURS } from '../tour/tours';
import { AndroidSteps, IosSteps, useInstall } from './InstallPrompt';
import { askedToday, busyNow, isHome, rememberAsked, unsentHere } from './asking';
import { handheld, installWay, startsEmpty, type InstallWay } from './browser';
import { forgetInstalledHere, requestInstall, standalone } from './install';
import { KeptHere } from './kept-here';
import { OpenElsewhere } from './open-elsewhere';
import './install-page.css';

// The install page (issue #1520, ADR-050): staff who use BMS in the browser of a phone or tablet are asked, on one full page, to
// install it. It is not a block: "Carry on in the browser" closes it, and so do Back and Escape. It opens at most once a calendar
// day, only as Home opens (which is where a sign-in lands), and never over a form, a sale, a record, a tour or a shop's first steps,
// nor while something is unsent (asking.ts).

/** Home opened longer ago than this, or was touched since: the person has started, and the page waits for the next opening. */
export const OPENING_MS = 10_000;

export function InstallPage({ me }: { me: Me }) {
  const { installed, canPrompt, installedHere } = useInstall();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const home = isHome(pathname);
  const way = installWay(canPrompt);
  const { running } = useTour();
  const first = useFirstStep(me);
  const [open, setOpen] = useState(false);

  // The tour that starts by itself comes first; the page then waits until Home opens again after it.
  const [toured, setToured] = useState(false);
  useEffect(() => {
    if (running) setToured(true);
  }, [running]);
  const tourWaits = useMemo(() => {
    const tour = autoTourFor(TOURS, me, me.tours as Progress | undefined);
    return tour !== undefined && stepsFor(tour, me).length > 0;
  }, [me]);

  const free = !standalone() && (!installed || installedHere) && way !== null && import.meta.env.VITE_RETAIL_MOCK !== '1'
    && !running && (toured || !tourWaits) && !mustSetUp(me) && !first.pending && first.step === null;

  // An opening of Home: this person came to it, or came back to the app with Home on the screen.
  const [opening, setOpening] = useState(0);
  const openedAt = useRef(0);
  const touched = useRef(false);
  useEffect(() => {
    if (!home || running) return;
    const opened = () => {
      openedAt.current = Date.now();
      touched.current = false;
    };
    opened();
    const touch = () => {
      touched.current = true;
    };
    const seen = () => {
      if (document.visibilityState !== 'visible') return;
      opened();
      setOpening((n) => n + 1);
    };
    document.addEventListener('pointerdown', touch, true);
    document.addEventListener('keydown', touch, true);
    document.addEventListener('visibilitychange', seen);
    return () => {
      document.removeEventListener('pointerdown', touch, true);
      document.removeEventListener('keydown', touch, true);
      document.removeEventListener('visibilitychange', seen);
    };
  }, [home, running]);

  const userId = me.user_id;
  useEffect(() => {
    if (!home || !free || open || askedToday()) return;
    let live = true;
    void unsentHere(userId).then((unsent) => {
      if (!live || unsent || touched.current || Date.now() - openedAt.current > OPENING_MS || busyNow() || askedToday()) return;
      if (rememberAsked()) setOpen(true);
    });
    return () => {
      live = false;
    };
  }, [home, free, open, opening, userId]);

  // A tour started from elsewhere while the page is up stands in front of nothing: the page gives way.
  useEffect(() => {
    if (running) setOpen(false);
  }, [running]);

  // Signed out, or the app opened from its icon: the page goes with the layout that draws it.
  if (!open || way === null) return null;
  return <InstallPageView way={way} onClose={() => setOpen(false)} />;
}

const WHY = 'It opens from its own icon, it is always the newest version, and it works when the internet is off.';

/** The page itself, for the browser in hand. */
export function InstallPageView({ way, onClose }: { way: InstallWay; onClose: () => void }) {
  const { accepted, installedHere } = useInstall();
  const [refused, setRefused] = useState(false);
  const [icon, setIcon] = useState(true);
  const title = useRef<HTMLHeadingElement>(null);
  const device = handheld() === 'tablet' ? 'tablet' : 'phone';
  const done = accepted || installedHere;
  useBackCloses(true, onClose);
  // The app's own update never reloads the page away while it is being read, since it is not shown twice in a day.
  useUnsavedWork(true);

  async function install() {
    setRefused((await requestInstall()) !== 'accepted');
  }

  return (
    <Dialog.Root open onOpenChange={(next) => next || onClose()}>
      <Dialog.Portal>
        <Dialog.Content
          className="install-page"
          aria-describedby={undefined}
          data-testid="install-page"
          onOpenAutoFocus={(e) => {
            // The title, so a screen reader starts at the top and no button is pressed by a key already on its way.
            e.preventDefault();
            title.current?.focus();
          }}
        >
          <div className="install-page-in stack">
            {icon && (
              // The icon that will stand on the home screen, the business's own.
              <img className="install-icon" src="/api/v1/branding/app/icon-192.png" width="64" height="64" alt="" onError={() => setIcon(false)} />
            )}
            <Dialog.Title ref={title} tabIndex={-1}>
              {done ? 'Open BMS from its icon' : `Install BMS on this ${device}`}
            </Dialog.Title>
            {done ? (
              <>
                <p role="status">
                  {installedHere
                    ? `BMS was installed on this ${device}. Look for its icon on your home screen or in your app list, and open it from there.`
                    : 'BMS is being installed. When its icon shows on your home screen or in your app list, open it from there.'}
                </p>
                <button type="button" onClick={forgetInstalledHere}>
                  I cannot find the icon
                </button>
              </>
            ) : (
              <>
                <p>{WHY}</p>
                {startsEmpty(way) && <KeptHere />}
                {way === 'prompt' && (
                  <button type="button" className="btn-primary btn-lg install-main" onClick={() => void install()}>
                    Install the app
                  </button>
                )}
                {refused && <p role="status">BMS was not installed.</p>}
                {way === 'safari' && <IosSteps here />}
                {way === 'ios-chrome' && <IosSteps browser="ios-chrome" here />}
                {way === 'android-menu' && <AndroidSteps />}
                {way === 'open-safari' && <OpenElsewhere browser="Safari" primary />}
                {way === 'open-chrome' && <OpenElsewhere browser="Chrome" primary />}
                {way !== 'prompt' && <p className="muted">Do you have the BMS icon already? Open BMS from it.</p>}
              </>
            )}
            <button type="button" className="btn-ghost install-later" onClick={onClose}>
              Carry on in the browser
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
