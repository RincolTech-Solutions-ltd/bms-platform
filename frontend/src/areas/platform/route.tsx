import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createLazyRoute, Outlet, useNavigate } from '@tanstack/react-router';
import { type ReactNode, useEffect, useState, useSyncExternalStore } from 'react';
import { api } from '../../api/client';
import { platformMe } from '../../api/onboarding';
import { saveWithoutAnswer, signedOutOfTab, useTabWork } from '../../app/tab-work';
import { BusyButton } from '../../app/ui/BusyButton';
import { SignInUnchecked } from '../../app/ui/SignInUnchecked';
import { SideMenu, SideNav, useIsPhone } from '../../components/side-menu';
import { getAccessToken, onSignInPause, refreshSession, setAccessToken, setSessionScope, signInPause, subscribe } from '../../auth/session';
import { SignOutWarning } from '../../offline/sign-out-warning';
import { TourProvider } from '../../tour/host';
import { OPERATOR } from '../../tour/tours-operator';
import { AREAS } from './operator-areas';

// The operator portal (ADR-024 decision 8, spec section 8) on the platform host: a protected area
// for platform operators only. It restores the operator session from the platform refresh cookie
// and sends anyone without one to /platform/sign-in. The API decides every permission.

setSessionScope('platform');

function PortalLayout() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const token = useSyncExternalStore(subscribe, getAccessToken);
  const signInWaits = useSyncExternalStore(onSignInPause, signInPause) !== null;
  const [restoring, setRestoring] = useState(token === null);
  const [busy, setBusy] = useState(false);
  const [askSignOut, setAskSignOut] = useState(0);

  useEffect(() => {
    setSessionScope('platform');
    if (token !== null) return;
    void refreshSession(true).then((ok) => {
      setRestoring(false);
      if (!ok) void navigate({ to: '/platform/sign-in' });
    });
  }, [token, navigate]);

  const me = useQuery({ queryKey: ['platform-me', token], queryFn: platformMe, enabled: token !== null });

  const person = me.data?.user_id;
  const tabReady = useTabWork(person);

  async function signOut(confirmed = false) {
    // A payment with no answer is never signed out of without asking (issue #1734).
    if (!confirmed && saveWithoutAnswer(person)) return setAskSignOut((n) => n + 1);
    setBusy(true);
    try {
      await api.POST('/api/v1/platform/auth/logout');
      signedOutOfTab(person);
      setAccessToken(null);
      queryClient.clear();
      await navigate({ to: '/platform/sign-in' });
    } finally {
      setBusy(false);
    }
  }

  if (restoring || !me.data || !tabReady) {
    if (signInWaits) return <SignInUnchecked busy={me.isFetching} ask={me.refetch} />;
    return me.isError ? (
      <div role="alert" className="alert alert-danger stack">
        <p>Could not load your profile.</p>
        <p>
          <BusyButton type="button" busy={me.isFetching} onClick={() => void me.refetch()}>
            Try again
          </BusyButton>
        </p>
      </div>
    ) : (
      <p role="status" className="loading">
        Loading
      </p>
    );
  }
  // The operator's page tours (issue #407) start only from the page's own "Show me this page" button and save nothing: an
  // operator is not a tenant user, so there is no tour progress to keep, and no staff tour may start by itself here.
  return (
    <TourProvider me={OPERATOR} saveProgress={false}>
      <PortalFrame name={me.data.full_name} busy={busy} onSignOut={() => void signOut()}>
        <Outlet />
        <SignOutWarning ask={askSignOut} noAnswer={askSignOut > 0 && saveWithoutAnswer(person)} onSignOut={() => void signOut(true)} />
      </PortalFrame>
    </TourProvider>
  );
}

/** The portal's side menu, its bar with the operator's name and Sign out, and the page beside them (issue #455). */
export function PortalFrame({
  name,
  busy = false,
  onSignOut,
  children,
}: {
  name?: string;
  busy?: boolean;
  onSignOut: () => void;
  children: ReactNode;
}) {
  const phone = useIsPhone();
  return (
    <div className="nav-layout">
      {!phone && <SideNav label="Operator portal" links={AREAS} />}
      <div className="nav-layout-main">
        <header className="staff-bar">
          <div className="staff-bar-top">
            {phone && <SideMenu label="Operator portal" links={AREAS} name={name} busy={busy} onSignOut={onSignOut} />}
            <span className="staff-user">
              <span className="staff-user-name">{name}</span>
            </span>
            {!phone && (
              <BusyButton type="button" className="btn-ghost btn-sm" busy={busy} onClick={onSignOut}>
                Sign out
              </BusyButton>
            )}
          </div>
        </header>
        {children}
      </div>
    </div>
  );
}

export const Route = createLazyRoute('/platform')({ component: PortalLayout });
