import { Link, Outlet, createLazyRoute } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { useStaff } from '../context';
import { showSms } from './state';
import { PageTitle } from '../../../app/ui/PageFrame';
import { NoAccess } from '../../../app/ui/EmptyState';

// The SMS pages (extras slice B3, issue #218): settings, the numbers that get no texts (the opt-out list) and the wording, under one heading with a small
// menu. Who sees what is decided by the server; the menu only hides what the session cannot open.

/** The heading and the small menu round one of the three pages. Only Settings is plain rows (`settings-page`, in settings.tsx): the preview
    of a message on Wording keeps its frame, which says where the message begins and ends. */
export function SmsShell({ children }: { children: ReactNode }) {
  const { me } = useStaff();
  if (!showSms(me)) {
    return (
      <main className="rt ln">
        <PageTitle title="Text messages" />
        <NoAccess />
      </main>
    );
  }
  return (
    <main className="rt ln">
      <PageTitle title="Text messages" />
      <nav className="sv-nav" aria-label="Text message pages">
        <Link to="/staff/sms" activeOptions={{ exact: true }}>Settings</Link>
        <Link to="/staff/sms/wording">Wording</Link>
        <Link to="/staff/sms/opt-outs">No texts to</Link>
      </nav>
      {children}
    </main>
  );
}

export function SmsLayout() {
  return <SmsShell><Outlet /></SmsShell>;
}

export const Route = createLazyRoute('/staff/sms')({ component: SmsLayout });
