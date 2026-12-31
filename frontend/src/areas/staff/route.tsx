import { onlineManager, useQuery, useQueryClient } from '@tanstack/react-query';
import { Outlet, createLazyRoute, useNavigate, useRouterState } from '@tanstack/react-router';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { api, fetchMe, fetchSettings, type Me } from '../../api/client';
import { loadRetailMock, retailMockEnabled, setBusinessZone } from '../../api/retail';
import { backFromSignIn, movedTo, type ReturnTo } from '../../auth/return-to';
import { forgetEveryAddName, setKeptAddPolicy } from '../../app/ui/EmptyChoice';
import { endPendingLogout, getAccessToken, logoutPending, markLogoutPending, onSignInPause, refreshFailedOffline, refreshSession, sentToSignIn, showsFor, setAccessToken, SIGN_IN_PAUSE_MS, signInPause, signedInUser, signedOutOnPurpose, subjectOf, subscribe, trySignInNow } from '../../auth/session';
import { onLineMoved, PING_EVERY_MS, REQUEST_DEADLINE_MS } from '../../offline/connectivity';
import { saveWithoutAnswer, signedOutOfTab, useTabWork } from '../../app/tab-work';
import { OfflineProvider, forgetReads, lastProfile, useOfflineSupport, waitingNow } from '../../offline/offline-context';
import { forgetUnansweredCustomers } from './retail/unanswered-customers';
import { dropKeptFor, useKeptSweep } from './lending/kept-form';
import { useNotTheInternet } from '../../offline/not-the-internet';
import { SignOutWarning } from '../../offline/sign-out-warning';
import { OthersWaitingNote, SyncStatus } from '../../offline/sync-status';
import { InstallPrompt } from '../../install/InstallPrompt';
import { NewLogoCard } from '../../install/NewIcon';
import { useDrawnPage } from '../../app/drawn-page';
import { createPush } from '../../push/push';
import { TurnOnCard } from '../../push/TurnOnCard';
import { TourProvider } from '../../tour/host';
import { noteFirstVisit } from '../../whats-new/seen';
import { CrumbProvider, StaffBreadcrumbs } from '../../components/breadcrumbs';
import { icons } from '../../components/icons';
import { MenuItemLink, SideMenu, SideNav, useCloseMenu, useIsPhone, type MenuGroup } from '../../components/side-menu';
import { ExportPlaces } from '../../app/ui/ExportButton';
import { placesOfExport } from './page-scope';
import { BarToolsSlot } from '../../app/ui/bar-tools';
import { BusyButton } from '../../app/ui/BusyButton';
import { RefreshButton } from '../../app/refresh-button';
import { BackArrow } from '../../app/back';
import { useHelpSheet } from '../../tour/host';
import { BrandLoader } from '../../components/states';
import { BillingBanner } from './billing/banner';
import { MenuShop, initials, storedOrDefaultBranch, useActiveBranch, useBranchSwitch } from './branch-picker';
import { BranchTitle, DemoBanner, OfflineBanner, SignOutEverywhere, TopMenu } from './top-bar';
import { StaffContext, useOptionalStaff } from './context';
import { FeatureSearch } from './feature-search';
import { ListBack, PageMenu, useListBar } from './page-menu';
import { PlanNotice } from './plan';
import { FOOT_LINKS, helpLink, roleOf, staffMenu, useMenuCounts } from './menu';
import { litRow } from './page-home';
import { useSells } from './retail/nav';
import { StaffTabBar } from './tabs';
import { canSeeCost, canSeeProfit, showRetail } from './retail/permissions';
import { LAYOUT_HOME, currentLayout, saveLayout, useMainEntry, type Layout } from './layout-choice';
import { rememberPage } from './feedback/feedback-state';
import { useAskEnabled } from './help/ask';
import { HelpButton } from './help/how-do-i';
import { TwoStepNotices } from './two-step/notices';
import { ExportReadyNotice } from './export-notice';
import { OwnTwoStep } from './two-step/own';
import { mustSetUp } from './two-step/state';
import { useFirstStep } from './retail/first-items';
import { NameYourShop, ShopAskOwner, shopGuarded } from './retail/name-your-shop';
import { MyDetailsSheet } from './users/contact-editor';
import { Reach } from '../../offline/not-the-internet';

// Issue #1348 (review of #1350): a name typed in an add sheet outlives it only when the session ended (the person is on the
// way to sign in), and opens its sheet again only on the screen that sign-in brought the same person back to.
setKeptAddPolicy({ reopen: backFromSignIn, keepOnLeave: () => getAccessToken() === null });

// The staff area layout: restores the session from the refresh cookie, shows who is signed in,
// and holds the branch switcher (FR-BR-03). Switching the branch changes what lists show without
// signing out or changing the URL. What a user cannot do is hidden using /me; the API decides.

function useAccessToken() {
  return useSyncExternalStore(subscribe, getAccessToken);
}

// This device's notifications (ADR-050): registered again under whoever is signed in, and dropped on sign-out.
const push = createPush();

/**
 * The signed-in business's zone for every default date (#667). Set as the shell draws, so the screens drawn in the same pass
 * already take it, and again in an effect (#670). Only leaving the shell forgets it, so StrictMode's mount, unmount and mount ends
 * on the business's zone and leaving goes back to Kampala (#672) whatever a discarded draw set. A zone that only changes is never
 * forgotten in between, so there is no moment on Kampala (#674).
 */
export function useBusinessZone(zone: string | undefined | null): void {
  setBusinessZone(zone);
  useEffect(() => () => setBusinessZone(undefined), []);
  useEffect(() => {
    setBusinessZone(zone);
  }, [zone]);
}

// A tenant admin who has not dismissed the set-up checklist lands on it once per page load.
let setupShown = false;

/** After this long still blocked, the loading screen says plainly that it is opening what is saved (issue #1032): a
 * patient but finite end, never an unbroken spinner, whatever is still holding the screen back. */
export const PATIENT_LOADING_MS = 8_000;
export const PATIENT_LOADING_LABEL = 'No internet. Opening what is saved on this phone.';
/** The same while the app's own worker does not answer (issue #1760). */
export const PATIENT_UNREACHED_LABEL = 'BMS cannot be reached. Opening what is saved on this phone.';
/** Patient but, unlike the label above, true for no one (issue #1032 review): `usePatientFallbackProfile` itself
 * refuses the saved profile while an offline sign-out is still ending its session, so nothing here is about to open. */
export const PATIENT_SIGNING_OUT_LABEL = 'Finishing your last sign-out.';

/**
 * The loading screen's own label, turned patient but finite, at the latest once `blocked` has held for PATIENT_LOADING_MS
 * straight (issue #1032): never an unbroken spinner, whatever is still blocking the screen, not only the session restore's own
 * first step. Back to plain "Loading" the moment `blocked` clears, so a later, different block waits anew.
 * `patient` is the same turn as a plain boolean, for a caller that goes on with what is saved once it is
 * true (`usePatientFallbackProfile` below) rather than only relabelling the loader. Shared with the offline-start
 * layout fixture, so the same code is what the Playwright test runs.
 *
 * The person counts from opening the app, not from this loader's first moment (issue #1587). So the wait also ends after a silence of a request's
 * whole deadline (REQUEST_DEADLINE_MS, 6 seconds), once the app has been open for PATIENT_LOADING_MS. In practice: 8 seconds from opening the app, and
 * 6 seconds of silence at any later time, a later visit to the staff area and the moments after a sign-in included. Every read that goes out, first or
 * again, and the headers of every answer end the silence (`onLineMoved`), so a slow line that answers keeps its PATIENT_LOADING_MS from here. Two
 * exceptions, both accepted: a body that needs more than those 6 seconds after its headers counts as silence, since nobody hears of it; and a first
 * try with no answer ends the silence at 6 seconds, about 1 second before the second goes out (React Query's own pause), so what is saved shows for
 * that second and the live profile takes over at the same moment as without this rule.
 */
export function usePatientLabel(blocked: boolean): { label: string; patient: boolean } {
  const [patient, setPatient] = useState(false);
  const unreached = useNotTheInternet();
  useEffect(() => {
    if (!blocked) {
      setPatient(false);
      return;
    }
    const timer = window.setTimeout(() => setPatient(true), PATIENT_LOADING_MS);
    return () => window.clearTimeout(timer);
  }, [blocked]);
  useEffect(() => {
    if (!blocked) return;
    let timer: number | undefined;
    const silence = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setPatient(true), Math.max(REQUEST_DEADLINE_MS, PATIENT_LOADING_MS - performance.now()));
    };
    silence();
    const stop = onLineMoved(silence);
    return () => {
      stop();
      window.clearTimeout(timer);
    };
  }, [blocked]);
  return { label: patient ? (unreached ? PATIENT_UNREACHED_LABEL : PATIENT_LOADING_LABEL) : 'Loading', patient };
}

/**
 * The saved profile to go on with once `usePatientLabel` has turned patient and there is still no profile from
 * `useSessionRestore` (issue #1032): a session refresh that itself succeeded, with a `fetchMe` or a stock read still
 * not answering past it, is not `refreshFailedOffline` and so never reaches `useSessionRestore`'s own fallback; this
 * is the same `lastProfile()` ADR-067 decision 9 already saves, asked for again once patience runs out, whatever is
 * still not answering. Never a different person's saved data under a live token for someone else (a phone this
 * device's last person is not the one now signing in), and never while an offline sign-out is still ending its
 * session (`logoutPending`, ADR-067 decision 9): the saved profile may be stale, or may belong to whoever just
 * signed out, while the app is meant to stay on sign-in until that has finished. Both checks are made fresh on every
 * render, not only once `lastProfile()` resolves: a late, abandoned rotation (ADR-146 decision 1) can land under a
 * different person's cookie at any time, and a render between that and the next fetch must never hand back a stale
 * fallback either. Null once a real profile arrives (patient clears, or `have` turns true), the device saved none,
 * or either check refuses it.
 */
export function usePatientFallbackProfile(patient: boolean, have: boolean): Me | null {
  const [fallback, setFallback] = useState<Me | null>(null);
  useEffect(() => {
    if (!patient || have) {
      setFallback(null);
      return;
    }
    let live = true;
    void lastProfile().then((saved) => {
      if (!live) return;
      // As when the app opens with no network: a different person's sign-in later drops what this profile showed.
      const signedIn = signedInUser();
      if (saved && (signedIn === null || signedIn === saved.user_id)) showsFor(saved.user_id ?? null);
      setFallback(saved);
    });
    return () => {
      live = false;
    };
  }, [patient, have]);
  if (!fallback || logoutPending()) return null;
  const signedIn = signedInUser();
  return signedIn === null || signedIn === fallback.user_id ? fallback : null;
}

/**
 * Restores the session from the refresh cookie at start-up (ADR-067): a saved session opens the real profile; none, or
 * a refresh refused for any reason but offline, goes to sign-in; offline (`refreshFailedOffline`, which a refresh past
 * its own REQUEST_DEADLINE_MS counts as too, issue #1032) opens the last saved profile instead, with no network wait
 * past that deadline.
 */
export function useSessionRestore(token: string | null, mock: boolean, navigate: (options: { to: '/sign-in' }) => Promise<void>, here?: () => ReturnTo): { restoring: boolean; offlineMe: Me | null; setOfflineMe: (me: Me | null) => void } {
  const [restoring, setRestoring] = useState(token === null && !mock);
  // ADR-067: opened with no network, the last person's saved profile lets them sell; the session is restored when online.
  const [offlineMeRaw, setOfflineMe] = useState<Me | null>(null);
  useEffect(() => {
    if (token !== null || mock) return;
    if (logoutPending()) {
      // ADR-067 decision 9: an offline sign-out ends its server session first; the app stays on sign-in until it has.
      void endPendingLogout().then(() => navigate({ to: '/sign-in' }));
      return;
    }
    void refreshSession(true).then(async (ok) => {
      const saved = !ok && refreshFailedOffline() ? await lastProfile() : null;
      // Opened with no network on somebody's saved profile: a different person's sign-in later drops what it showed.
      showsFor(saved?.user_id ?? null);
      setOfflineMe(saved);
      setRestoring(false);
      if (!ok && !saved) {
        // Issue #1348: the screen this person was on is opened again once they sign in.
        if (here) sentToSignIn(here());
        void navigate({ to: '/sign-in' });
      }
    });
  }, [token, navigate, mock, here]);
  // Issue #1032 review: checked fresh on every render, not only once a token change is next noticed: the refresh
  // this offline profile stood in for is abandoned, never aborted (ADR-146 decision 1), so it can land at any time
  // under a different person's cookie than whoever `offlineMeRaw` is, and even one render on the stale profile under
  // that token would send its sales and reads under a token that is no longer its own.
  const offlineMe = offlineMeRaw && (token === null || signedInUser() === offlineMeRaw.user_id) ? offlineMeRaw : null;
  return { restoring, offlineMe, setOfflineMe };
}

/**
 * The profile of the person signed in, kept by person and not by token (issue #1537): the token is renewed every 15 minutes, and
 * a read kept by token had no answer yet under the new one, so the shell drew the loader and every screen under it was built
 * again. Renewed for the same person the page stays as it is, while the profile is read again behind it, as each new token always
 * did. Another person is another key, so nothing of the last one is ever shown; a token this page cannot read is its own key.
 */
function useProfile(token: string | null, mock: boolean) {
  const queryClient = useQueryClient();
  const key = token === null ? null : (subjectOf(token) ?? token);
  const read = useRef(token);
  useEffect(() => {
    const before = read.current;
    read.current = token;
    // A new person's profile is read by its own key; only the same person's needs asking for.
    if (before === null || token === null || before === token || (subjectOf(before) ?? before) !== key) return;
    void queryClient.invalidateQueries({ queryKey: ['me', key] });
  }, [token, key, queryClient]);
  return useQuery({
    queryKey: ['me', key],
    queryFn: (): Promise<Me> => (mock ? loadRetailMock().then((m) => m.mockMe(import.meta.env.VITE_RETAIL_MOCK_ROLE)) : fetchMe()),
    enabled: token !== null || mock,
  });
}

/**
 * Issue #1539: the server refuses every token it gives out, so renewing waits (`signInPause`). Said plainly, with Try again, and the
 * profile is asked for by itself each time the wait is over: the notice goes once the server takes the sign-in.
 */
function SignInUnchecked({ busy, ask }: { busy: boolean; ask: () => unknown }) {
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
      <p>Your sign-in could not be checked. You are still signed in and nothing you saved is lost. The app tries again every minute.</p>
      <p>
        <BusyButton type="button" busy={busy} onClick={() => { trySignInNow(); void ask(); }}>Try again</BusyButton>
      </p>
    </div>
  );
}

function StaffLayout() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const token = useAccessToken();
  // VITE_RETAIL_MOCK=1: a fake session so the retail screens run without a backend.
  const mock = retailMockEnabled();
  // Issue #1348: the screen on show, kept when the session ends so the sign-in opens it again for the same person.
  const location = useRouterState({ select: (state) => state.location });
  const screen = useRef<ReturnTo>({ to: location.pathname, search: location.search as Record<string, unknown> });
  screen.current = { to: location.pathname, search: location.search as Record<string, unknown> };
  const here = useCallback(() => screen.current, []);
  const { restoring, offlineMe, setOfflineMe } = useSessionRestore(token, mock, navigate, here);
  const [askSignOut, setAskSignOut] = useState(0);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const [askEverywhere, setAskEverywhere] = useState(false);
  const [myDetails, setMyDetails] = useState(false);

  const me = useProfile(token, mock);
  const signInWaits = useSyncExternalStore(onSignInPause, signInPause) !== null;
  const profileBase = me.data ?? offlineMe ?? undefined;
  // Not when the session is back but the profile is still on its way: with none of the two the loader took the open screen away (#1622).
  const live = me.data !== undefined;
  useEffect(() => {
    if (live) setOfflineMe(null);
  }, [live, setOfflineMe]);
  // Issue #1032: the saved profile is standing in because the last refresh missed its own deadline, so the stock
  // read that would otherwise decide the branch is skipped, not waited on, the same way.
  const active = useActiveBranch(profileBase, refreshFailedOffline());
  // One address per shop (issue #969, ADR-132): opened by the main address, the shell first opens the person's layout.
  // Fed the profile before the patient fallback below (never the fallback one): it only ever decides the installed
  // app's own start-up routing, not a plain reload, so it is never what the fallback itself needs to go on with.
  const entry = useMainEntry(profileBase, me.isError);
  const opening = entry.opening;
  const { label: loadingLabel, patient } = usePatientLabel(restoring || !profileBase || !active.ready || opening);
  // Issue #1032 must-fix: past the patient backstop, go on with what is already on this phone instead of only
  // relabelling the loader, whatever is still not answering once a refresh that itself succeeded leaves a profile
  // read or a stock read hanging past its own deadline (never only a refresh that failed outright).
  const patientProfile = usePatientFallbackProfile(patient, profileBase !== undefined);
  const profileNow = profileBase ?? patientProfile ?? undefined;
  const branch = active.branch ?? (patient && profileNow ? storedOrDefaultBranch(profileNow) : null);
  const ready = active.ready || (patient && profileNow !== undefined);
  const tabReady = useTabWork(mock ? undefined : profileNow?.user_id);
  useBusinessZone(profileNow?.tenant_timezone);
  const { choose, toast: switchToast } = useBranchSwitch(profileNow, branch, active.choose);
  const signedIn = me.data !== undefined;
  const offline = useOfflineSupport(mock ? undefined : profileNow, signedIn, undefined, queryClient);
  useEffect(() => {
    // Back online after opening offline: restore the session, or ask for a sign-in.
    if (!offline || !offlineMe || token !== null) return;
    let live = true;
    let again: number | undefined;
    const ask = () => {
      window.clearTimeout(again);
      if (!offline.connectivity.online()) return;
      void refreshSession(true).then((ok) => {
        if (ok) return; // The saved profile stands until the live one is here (issue #1622, below).
        if (!refreshFailedOffline()) {
          sentToSignIn(here());
          void navigate({ to: '/sign-in' });
        } else if (live) again = window.setTimeout(ask, PING_EVERY_MS); // The server is there but could not say (ADR-222).
      });
    };
    const stop = offline.connectivity.subscribe(ask);
    return () => {
      live = false;
      stop();
      window.clearTimeout(again);
    };
  }, [offline, offlineMe, token, navigate, here]);
  useEffect(() => {
    if (signedIn && !mock) void push.sync();
  }, [signedIn, mock]);
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const drawnPage = useDrawnPage();
  // Feedback sends the page the person came from (issue #447).
  useEffect(() => rememberPage(pathname), [pathname]);
  // Issue #1348: off the screen a sign-in brought the person back to, a kept add sheet no longer opens again.
  useEffect(() => movedTo(pathname), [pathname]);
  // An unfinished form older than 24 hours goes though nobody opens it again (issue #1013, ADR-137).
  useKeptSweep();
  // A new shop's first item and first sale come before anything optional (issue #1153, ADR-180): while either is still to do, or
  // being read, the set-up checklist is not opened by itself and no tour starts by itself.
  const first = useFirstStep(profileNow);
  // Issue #1623: here and not on Home, since a new business opens on its first steps. The invented shop of the how-to videos never has news.
  useLayoutEffect(() => noteFirstVisit(profileNow && mock ? { ...profileNow, tours: {} } : profileNow), [profileNow, mock]);
  const firstOpen = first.pending || first.step !== null;
  // A new business names its shop(s) before any retail page (issue #1153 slice 3, ADR-182): the step stands in place of the page,
  // so a deep link opens on it and opens the page itself once the shop is named. Help, More and Settings stay open.
  const shopStep = first.step === 'shop' || first.step === 'shop-ask' ? first.step : null;
  // The first shop named becomes the branch in use once the profile, read again, lists it. Until then the guard stays up, so the
  // page asked for never opens with Head Office still in use (review of #1191). `namedShop` holds the guard, at most ten seconds
  // while online (offline it waits for the connection, saying so); `wantedShop` is chosen whenever the profile lists it, also after
  // the guard has let go.
  const [namedShop, setNamedShop] = useState<string | null>(null);
  const [wantedShop, setWantedShop] = useState<string | null>(null);
  const online = useSyncExternalStore(onlineManager.subscribe.bind(onlineManager), () => onlineManager.isOnline());
  const guarded = (shopStep !== null || namedShop !== null) && shopGuarded(pathname);
  const wantedListed = wantedShop !== null && (profileNow?.branches ?? []).some((b) => b.id === wantedShop);
  // The latest choose, so the effects below do not run again on every render (it is made anew each render).
  const chooseNow = useRef(choose);
  chooseNow.current = choose;
  const onNamed = useCallback((branchId: string) => {
    setNamedShop(branchId);
    setWantedShop(branchId);
  }, []);
  useEffect(() => {
    if (!wantedShop || !wantedListed) return;
    chooseNow.current(wantedShop);
    setWantedShop(null);
    setNamedShop(null);
  }, [wantedShop, wantedListed]);
  useEffect(() => {
    if (!namedShop || !online) return;
    // A profile that does not list the shop in time (no answer) never holds the page back.
    const giveUp = window.setTimeout(() => setNamedShop(null), 10_000);
    return () => window.clearTimeout(giveUp);
  }, [namedShop, online]);
  const managesSettings = (me.data?.permissions ?? []).includes('core.settings.manage');
  const settings = useQuery({ queryKey: ['settings'], queryFn: fetchSettings, enabled: managesSettings && !mock });

  useEffect(() => {
    // The phone layout's start counts only when the main address just opened it (ADR-132 decision 7): a link to it opens it.
    const home = pathname === '/staff' || pathname === '/staff/' || (entry.routed && (pathname === LAYOUT_HOME.phone || pathname === `${LAYOUT_HOME.phone}/`));
    if (setupShown || !home || firstOpen || !settings.data || settings.data.setup_dismissed) return;
    setupShown = true;
    void navigate({ to: '/staff/setup', replace: true });
  }, [pathname, settings.data, navigate, entry.routed, firstOpen]);

  // Issue #1032 must-fix: once patient, go on regardless of what is still not answering, `restoring` (a stalled
  // `lastProfile()` read) and `opening` (a stuck `useMainEntry`, which only ever clears on a live profile) included,
  // never only `profileNow` and `ready`; the saved branch's layout can still be switched to by hand once it is open.
  // Issue #1734: no form opens before what this person's closed tabs left is back in this one. It waits a few seconds at most by itself.
  if (((restoring || !profileNow || !ready || opening) && !(patient && profileNow !== undefined)) || !tabReady) {
    if (signInWaits) return <SignInUnchecked busy={me.isFetching} ask={me.refetch} />;
    if (me.isError) return <p role="alert" className="alert alert-danger">Could not load your profile.</p>;
    const label = patient && logoutPending() ? PATIENT_SIGNING_OUT_LABEL : loadingLabel;
    return <BrandLoader label={label} />;
  }

  const profile = profileNow;
  if (mock) {
    void loadRetailMock().then((m) => {
      m.setMockProfitAccess(canSeeProfit(profile), canSeeCost(profile));
      m.setMockOwner(profile.is_owner === true);
    });
  }
  async function signOut(confirmed = false, everywhere = false) {
    // ADR-067 decision 9: sales still on this phone are never signed out of without asking (Sign out everywhere asks in its sheet).
    // So is a save with no answer (issue #1734): one question for both.
    if (!confirmed && !everywhere && (waitingNow(offline) > 0 || saveWithoutAnswer(profile.user_id))) {
      setAskSignOut((n) => n + 1);
      return;
    }
    setSigningOut(true);
    setSignOutError(null);
    try {
      // This device stops hearing this person's notifications before the session ends (it needs the session to say so).
      let ended: boolean;
      try {
        if (!mock) await push.forget();
        ended = (await api.POST(everywhere ? '/api/v1/auth/logout-everywhere' : '/api/v1/auth/logout')).response.ok;
      } catch {
        ended = false;
      }
      // Sign out everywhere ends other devices' sessions, which only the server can do: without an answer nothing is signed out.
      if (!ended && everywhere && !mock) {
        // Still signed in here: this device hears this person's notifications again.
        void push.sync();
        setSignOutError('Connect to the internet to sign out everywhere.');
        setAskEverywhere(false);
        return;
      }
      // No answer: the server session (its HttpOnly cookie) is still alive. It is ended on the next start before anything
      // restores it; without a place to note that, this person stays signed in (ADR-067 decision 9).
      if (!ended && !mock && !markLogoutPending()) {
        setSignOutError('Connect to the internet to sign out.');
        return;
      }
      // Keeps the outbox: sales still waiting are sent when this person signs in here again (offline-context.dom.test.tsx).
      // The figures kept for reading offline go too, also for a person who no longer sells (issue #763).
      if (offline) await offline.forget();
      else if (!mock) await forgetReads(profile.user_id, queryClient);
      // An unfinished member or loan application on this phone goes with the session (issue #1013, ADR-137). Only now, when nothing
      // that can fail is left: a sign-out that stops earlier leaves the person signed in with their draft and its form still writing.
      dropKeptFor(profile.user_id);
      signedOutOfTab(profile.user_id);
      forgetUnansweredCustomers(profile.user_id);
      offline?.engine.stop();
      setAskEverywhere(false);
      setOfflineMe(null);
      setBusinessZone(undefined);
      // A sign-out on purpose goes back to no screen (issue #1348) and keeps no name typed in an add sheet (issue #1344).
      signedOutOnPurpose();
      forgetEveryAddName();
      setAccessToken(null);
      queryClient.clear();
      // Replaced, not pushed (issue #1075): Back after signing out never lands on a staff screen.
      await navigate({ to: '/sign-in', replace: true });
    } finally {
      setSigningOut(false);
    }
  }

  const recoveryCodesLeft = profile.unused_recovery_codes ?? 0;

  return (
    <StaffContext.Provider value={{ me: profile, branch, chooseBranch: choose, signOut: () => void signOut(), signingOut }}>
      <ExportPlaces.Provider value={(params) => placesOfExport(profile, params)}>
      <OfflineProvider value={offline}>
      <TourProvider me={profile} saveProgress={!mock} hold={firstOpen}>
        <CrumbProvider>
          <div className="nav-layout">
            <StaffSideNav me={profile} onBranch={choose} busy={signingOut} onSignOut={() => void signOut()} />
            <div className="nav-layout-main">
              <StaffBar me={profile} branch={branch} onBranch={choose} busy={signingOut} onSignOut={() => void signOut()} onSignOutEverywhere={() => setAskEverywhere(true)} onMyDetails={() => setMyDetails(true)} signOutInBar={mustSetUp(profile)} />
              <SignInUnchecked busy={me.isFetching} ask={me.refetch} />
              <InstallPrompt />
              <OthersWaitingNote />
              {!mock && <NewLogoCard />}
              {!mock && <TurnOnCard push={push} page={drawnPage} />}
              {profile.mfa_enabled && recoveryCodesLeft <= 2 && (
                <p role="status" className="alert alert-warning">
                  You have {recoveryCodesLeft} recovery codes left. Ask an admin to reset your MFA if you run out.
                </p>
              )}
              {signOutError && (
                <p role="alert" className="alert alert-danger">
                  {signOutError}
                </p>
              )}
              <TwoStepNotices me={profile} pathname={pathname} />
              {/* Download all my data is ready while the person is on another screen (issue #1241, ADR-188). */}
              <ExportReadyNotice me={profile} pathname={pathname} />
              {!mock && <BillingBanner canOpenBilling={(profile.permissions ?? []).includes('core.billing.read')} />}
              {!mock && <PlanNotice />}
              {mustSetUp(profile) ? (
                <OwnTwoStep blocking />
              ) : guarded ? (
                namedShop !== null ? (
                  <p role="status" data-testid="shop-opening">{online ? 'Opening your shop' : <Reach>Saved. Your shop opens when you are back online.</Reach>}</p>
                ) : shopStep === 'shop' ? (
                  <NameYourShop me={profile} onNamed={onNamed} />
                ) : (
                  <ShopAskOwner />
                )
              ) : (
                <Outlet />
              )}
              <SignOutWarning ask={askSignOut} noAnswer={askSignOut > 0 && saveWithoutAnswer(profile.user_id)} onSignOut={() => void signOut(true)} />
              <SignOutEverywhere open={askEverywhere} waiting={waitingNow(offline)} noAnswer={askEverywhere && saveWithoutAnswer(profile.user_id)} busy={signingOut} onConfirm={() => void signOut(true, true)} onClose={() => setAskEverywhere(false)} />
              <MyDetailsSheet me={profile} open={myDetails} onClose={() => setMyDetails(false)} />
              {switchToast}
            </div>
            {!mustSetUp(profile) && <StaffTabBar me={profile} />}
          </div>
        </CrumbProvider>
      </TourProvider>
      </OfflineProvider>
      </ExportPlaces.Provider>
    </StaffContext.Provider>
  );
}

const [NOTIFICATIONS] = FOOT_LINKS;
const HELP_PAGE = helpLink(false).to;
// The anchors of the menu's head and foot, which the drawer opens for as it does for its links.
const FOOT_TOURS = ['nav-notifications', 'nav-feedback'];

/** The staff menu's groups for the session, with the open orders and the items low on stock (issue #564). */
function useStaffGroups(me: Me) {
  const sells = useSells(me);
  const counts = useMenuCounts(me);
  const ask = useAskEnabled();
  return staffMenu(me, { sells, counts, ask });
}

/** The one row that is lit on the page on screen (page-home.ts, issue #1505): detail pages light the row they belong to. */
function useLitRow(groups: MenuGroup[]): string {
  const place = useRouterState({ select: (state) => state.location });
  return litRow(groups.flatMap((g) => g.links), { pathname: place.pathname, search: place.search as Record<string, unknown>, hash: place.hash });
}

/**
 * The foot of the staff menu (issue #564): Notifications, then the person's initials, name and role, and Sign out. In the drawer also
 * Help and feedback (`onHelp`), which closes the drawer and opens the Help sheet with its tours and Send feedback; a laptop has all of
 * that behind the one help button of its top bar (issue #1505), and its foot is short, so the list above it has the room.
 */
function StaffMenuFoot({ me, busy, onSignOut, onHelp }: { me: Me; busy: boolean; onSignOut: () => void; onHelp?: () => void }) {
  const close = useCloseMenu();
  const role = roleOf(me);
  return (
    <>
      <ul className="side-menu-foot-list">
        <li>
          <MenuItemLink to={NOTIFICATIONS?.to ?? '/staff/notifications'} label="Notifications" icon={icons.bell} tour="nav-notifications" />
        </li>
        <LayoutSwitch me={me} />
        {onHelp && (
          <li>
            <button
              type="button"
              className="side-menu-help"
              aria-haspopup="dialog"
              data-tour="nav-feedback"
              onClick={() => {
                close();
                window.setTimeout(onHelp, 0);
              }}
            >
              {icons.help}
              <span className="side-menu-label">Help and feedback</span>
            </button>
          </li>
        )}
      </ul>
      <div className="side-menu-me">
        <span className="side-menu-avatar" aria-hidden="true">
          {initials(me.full_name ?? '')}
        </span>
        <span className="side-menu-me-text">
          <span className="side-menu-me-name">{me.full_name}</span>
          {role && <span className="side-menu-me-role">{role}</span>}
        </span>
        <BusyButton type="button" className="btn-ghost side-menu-sign-out" busy={busy} onClick={onSignOut}>
          {icons.signOut}
          Sign out
        </BusyButton>
      </div>
    </>
  );
}

/**
 * Start on Retail or Start on Home (issues #969 and #1511, ADR-132 as amended by ADR-236): opens the other of the two pages and keeps
 * the choice on this device, so the main address opens it from now on. Only with the shop.
 */
export function LayoutSwitch({ me }: { me: Me }) {
  const navigate = useNavigate();
  const close = useCloseMenu();
  // Drawn again after the choice, which is kept on the device: the page may already be the one it opens.
  const [, chosen] = useState(0);
  if (!showRetail(me)) return null;
  // Named from the choice in force, so it always offers the start the person does not have.
  const other: Layout = currentLayout(me) === 'phone' ? 'office' : 'phone';
  return (
    <li>
      <button
        type="button"
        className="side-menu-help"
        data-testid="layout-switch"
        onClick={() => {
          saveLayout(me.user_id, other);
          chosen((n) => n + 1);
          close();
          void navigate({ to: LAYOUT_HOME[other] });
        }}
      >
        {other === 'office' ? icons.home : icons.retail}
        <span className="side-menu-label">{other === 'office' ? 'Start on Home' : 'Start on Retail'}</span>
      </button>
    </li>
  );
}

/**
 * The staff menu as a fixed sidebar at the left from 720px (issues #455, #564): the business, its role and the branch at the top,
 * the groups, then the foot; nothing on a phone, where the menu button of the top bar opens the same list in a drawer.
 */
export function StaffSideNav(props: { me: Me; onBranch?: (selection: string) => void; busy?: boolean; onSignOut?: () => void }) {
  // The phone check comes first, so on a phone the menu's reads and the Help sheet run once, in the drawer.
  return useIsPhone() ? null : <StaffSidebar {...props} />;
}

function StaffSidebar({ me, onBranch = () => undefined, busy = false, onSignOut = () => undefined }: { me: Me; onBranch?: (selection: string) => void; busy?: boolean; onSignOut?: () => void }) {
  // How do I...? is the button of the top bar, on every page (issue #1505), so the list does not repeat it. While two-step set-up
  // blocks the page the bar has no such button, and no page opens either.
  const groups = useStaffGroups(me).map((g) => ({ ...g, links: g.links.filter((l) => l.to !== HELP_PAGE) }));
  const branch = useOptionalStaff()?.branch ?? null;
  return (
    <SideNav
      label="Staff areas"
      tour="nav-areas"
      groups={groups}
      lit={useLitRow(groups)}
      head={<MenuShop me={me} branch={branch} role={roleOf(me)} onChoose={onBranch} tour="branch-picker" />}
      foot={<StaffMenuFoot me={me} busy={busy} onSignOut={onSignOut} />}
    />
  );
}

/** The menu button at the top left of the phone's top bar and its drawer: the same list as the sidebar (issue #564). */
function StaffDrawer({ me, branch, onBranch, busy, onSignOut }: { me: Me; branch: string | null; onBranch: (selection: string) => void; busy: boolean; onSignOut: () => void }) {
  const groups = useStaffGroups(me);
  const help = useHelpSheet(true);
  return (
    <>
      <SideMenu
        label="Staff areas"
        tour="nav-areas"
        groups={groups}
        lit={useLitRow(groups)}
        tours={FOOT_TOURS}
        onSignOut={onSignOut}
        busy={busy}
        head={<MenuShop me={me} branch={branch} role={roleOf(me)} onChoose={onBranch} />}
        foot={<StaffMenuFoot me={me} busy={busy} onSignOut={onSignOut} onHelp={help.open} />}
      />
      {help.sheet}
    </>
  );
}

/**
 * The one top bar of the staff area (issue #526, replacing the brand bar and the staff bar of two rows). On a phone it is one row on
 * every page (ADR-216, issue #1412): the shop in use as the title, which switches shop (from 720px it is at the top of the sidebar only,
 * #564), and Search, Refresh and the ways to help are in the account menu (PageMenu). On a laptop the bar holds the way back and the
 * trail to this page, then Refresh (issue #631), Search (issue #551) and the one help button (issue #1505), which opens every way to
 * help. On both, the Online dot only while it has something to say, and one menu holding who is signed in, Light or dark and Sign out (Help too on a phone). Below 720px the menu button at its left opens
 * the staff menu's drawer (issue #564), the back arrow before it on every screen but Home (issue #1075), Sign out moves to the drawer and the More tab's page (it stays in the top menu while
 * two-step set-up blocks the page, which has no tabs) and Sell is the first bottom tab (issue #539). With StaffSideNav and the tab
 * bar it carries the data-tour anchors the first-run tours light up (tour/tours.ts).
 */
export function StaffBar({
  me,
  branch,
  onBranch,
  onSignOut,
  onSignOutEverywhere,
  onMyDetails,
  busy = false,
  signOutInBar = false,
}: {
  me: Me;
  branch: string | null;
  onBranch: (selection: string) => void;
  onSignOut: () => void;
  /** Opens the sheet that asks before signing out on every device (issue #647). */
  onSignOutEverywhere?: () => void;
  /** Opens My details, the signed-in person's name, phone and email (issue #883). */
  onMyDetails?: () => void;
  /** True while signing out runs: Sign out shows its spinner and takes no second press. */
  busy?: boolean;
  /** Sign out in the menu on a phone too: while two-step set-up blocks the page there are no tabs and no More page to reach it. */
  signOutInBar?: boolean;
}) {
  const phone = useIsPhone();
  const list = useListBar(me);
  const openSync = useRef<(() => void) | null>(null);
  // Issue #1395 (ADR-216): on a phone's list one row, the menu, the shop and the account, with the sync sign only when it has news.
  if (list) {
    return (
      <>
        <header className="staff-bar staff-bar-list" data-tour-also="staff-home-header">
          <div className="staff-bar-top">
            <ListBack me={me} />
            <StaffDrawer me={me} branch={branch} onBranch={onBranch} busy={busy} onSignOut={onSignOut} />
            <BranchTitle me={me} branch={branch} onChoose={onBranch} />
            <SyncStatus quiet opener={openSync} />
            <BarToolsSlot />
            <TopMenu me={me} busy={busy} onSignOut={onSignOut} onSignOutEverywhere={onSignOutEverywhere} onMyDetails={onMyDetails} signOut={signOutInBar} page={<PageMenu me={me} openSync={openSync} />} />
          </div>
        </header>
        <OfflineBanner me={me} />
        <DemoBanner />
      </>
    );
  }
  return (
    <>
      <header className="staff-bar">
        <div className="staff-bar-top">
          {/* Back one step at a time (issue #1075, ADR-159): at the top left on every screen but Home, before the menu button. */}
          <BackArrow home={LAYOUT_HOME[currentLayout(me)]} />
          {phone && <StaffDrawer me={me} branch={branch} onBranch={onBranch} busy={busy} onSignOut={onSignOut} />}
          {/* From 720px the sidebar's top holds the logo, the business and the branch picker, so the bar does not repeat them (#564). */}
          {phone ? <BranchTitle me={me} branch={branch} onChoose={onBranch} /> : <div className="staff-bar-trail"><StaffBreadcrumbs besideArrow /></div>}
          <SyncStatus />
          {/* Refresh beside Search on every staff screen (issue #631): its icon alone below 720px, a 48px target named Refresh. */}
          <RefreshButton />
          <FeatureSearch me={me} />
          {/* The one help button; none while two-step set-up blocks the page, whose header is kept minimal: Help is then in the menu. */}
          {!mustSetUp(me) && <HelpButton me={me} />}
          <TopMenu me={me} busy={busy} onSignOut={onSignOut} onSignOutEverywhere={onSignOutEverywhere} onMyDetails={onMyDetails} signOut={!phone || signOutInBar} />
        </div>
      </header>
      <OfflineBanner me={me} />
      <DemoBanner />
    </>
  );
}

export const Route = createLazyRoute('/staff')({ component: StaffLayout });
