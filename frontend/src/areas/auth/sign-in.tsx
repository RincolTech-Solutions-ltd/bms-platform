import { Link, createLazyRoute, useNavigate } from '@tanstack/react-router';
import { QueryClientContext } from '@tanstack/react-query';
import { type FormEvent, useContext, useEffect, useState } from 'react';
import { api, droppedConnection, type MfaEnrolment, problemOf, type SignInResponse } from '../../api/client';
import { signInLogin } from '../../api/sign-in-reset';
import { BusyButton } from '../../app/ui/BusyButton';
import { normaliseSecondFactor, plainProblem } from '../../auth/codes';
import { cancelPendingLogout, endPendingLogout, logoutPending, openMainAddress, refreshFailedOffline, refreshSession, setAccessToken } from '../../auth/session';
import { UNREACHABLE_WORDS } from '../../offline/reach';
import { illustrations } from '../../components/illustrations';
import { InstallPrompt } from '../../install/InstallPrompt';
import { TOAST_MS, useToast } from '../staff/retail/toast';
import { ErrorLine, RecoveryCodes, StepHeader, TwoStepSetup } from './steps';
import { VersionNote } from '../../app/about';
import { useDemoBusiness } from '../../app/branding';
import { useUnsavedWork } from '../../app/unsaved-work';

// Staff sign-in (FR-IAM-04 to FR-IAM-06, FR-IAM-11): password, then the second factor when the
// account has one, or TOTP enrolment when the role requires it. Recovery codes are shown once,
// right after enrolment, and never again. The screens share their pieces with the first run of
// accept-invitation.tsx (issue #86).

/** How often this page asks again for a session it could not ask the server about. */
const ASK_AGAIN_MS = 15_000;

type Step =
  | { kind: 'password' }
  | { kind: 'challenge'; mfaToken: string }
  | { kind: 'enrol'; mfaToken: string; enrolment: MfaEnrolment }
  | { kind: 'codes'; codes: string[] };

/**
 * The demo business's sign-in hint (issue #1106, ADR-163 decision 4): its one shared login, shown on its own sign-in page so a
 * visitor signs in at once, with a button that fills both fields. Nothing on any other business's host.
 */
export function DemoSignInHint({ onUse }: { onUse: (email: string, password: string) => void }) {
  // The page can be drawn without the app's query client (its own tests); then there is no branding to read, and no hint.
  if (!useContext(QueryClientContext)) return null;
  return <DemoSignInHintShown onUse={onUse} />;
}

function DemoSignInHintShown({ onUse }: { onUse: (email: string, password: string) => void }) {
  const { login } = useDemoBusiness();
  if (!login) return null;
  return (
    <div role="note" className="demo-hint stack">
      <p>This is a demo shop. Anyone can try it, and everything is cleared every night.</p>
      <p>
        Email: <strong>{login.email}</strong>
        <br />
        Password: <strong>{login.password}</strong>
      </p>
      <button type="button" className="btn-sm" onClick={() => onUse(login.email, login.password)}>
        Use the demo login
      </button>
    </div>
  );
}

export function SignIn() {
  const navigate = useNavigate();
  const [step, setStep] = useState<Step>({ kind: 'password' });
  // The code step, the set-up secret and the recovery codes are only on this page: coming back from the
  // authenticator app must find them, so the app never reloads itself here (#1429).
  useUnsavedWork(step.kind !== 'password');
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  // Issue #122: an error is said in a toast as well as in the error line, which stays on the page. The line already reads it
  // out as an alert, so the toast is silent, and it never carries a button. The toast shows only while the error line does:
  // each attempt clears the line first, so a new try, and the next step after it, never keep an old error. A second failure
  // replaces the toast (one toast at a time).
  const { show, toast } = useToast(TOAST_MS, true);
  const fail = (words: string) => {
    setMessage(words);
    show(words, 'error');
  };
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState(false);
  // ADR-067 decision 9: a sign-out whose server session could not be ended yet. The installed app has no address bar, so
  // the page itself offers the retry. While it runs the form is shut: the retry rotates the last person's cookie, and its
  // answer must not land on top of a new sign-in's.
  const [pendingLogout, setPendingLogout] = useState(logoutPending);
  const [ending, setEnding] = useState(false);

  // ADR-222: sent here because the server could not be reached, not because it refused: the session may well be alive, so it is asked for
  // again until the server says, as a reload of the page would. Never after a sign-out, and not once somebody types to sign in.
  const [down, setDown] = useState(() => refreshFailedOffline() && !logoutPending());
  const typing = login !== '' || password !== '' || step.kind !== 'password';
  useEffect(() => {
    if (!down || typing) return;
    let live = true;
    const id = window.setInterval(() => {
      void refreshSession(true).then((ok) => {
        if (!live) return;
        if (ok) void openMainAddress(navigate);
        else if (!refreshFailedOffline()) setDown(false);
      });
    }, ASK_AGAIN_MS);
    return () => {
      live = false;
      window.clearInterval(id);
    };
  }, [down, typing, navigate]);

  async function retryLogout() {
    if (ending) return;
    setEnding(true);
    try {
      await endPendingLogout();
      setPendingLogout(logoutPending());
    } finally {
      setEnding(false);
    }
  }

  async function afterSignIn(body: SignInResponse) {
    if (body.status === 'signed_in' && body.access_token) {
      setAccessToken(body.access_token);
      if (body.recovery_codes && body.recovery_codes.length > 0) {
        setStep({ kind: 'codes', codes: body.recovery_codes });
      } else {
        await openMainAddress(navigate);
      }
      return;
    }
    const mfaToken = body.mfa_token ?? '';
    if (body.status === 'mfa_required') {
      setStep({ kind: 'challenge', mfaToken });
    } else if (body.status === 'mfa_enrolment_required') {
      const { data, error } = await api.POST('/api/v1/auth/staff/mfa/enrol', { body: { mfa_token: mfaToken } });
      if (error || !data) throw error;
      setStep({ kind: 'enrol', mfaToken, enrolment: data });
    }
  }

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      await action();
    } catch (error) {
      fail(droppedConnection(error) ? UNREACHABLE_WORDS : plainProblem(problemOf(error), 'Something went wrong. Try again.'));
    } finally {
      setBusy(false);
    }
  }

  function submitPassword(e: FormEvent) {
    e.preventDefault();
    if (ending) return;
    cancelPendingLogout();
    void run(async () => {
      const { data, error } = await api.POST('/api/v1/auth/staff/login', { body: { login: signInLogin(login), password } });
      if (error || !data) throw error;
      setPassword('');
      await afterSignIn(data);
    });
  }

  function submitChallenge(e: FormEvent, mfaToken: string) {
    e.preventDefault();
    const factor = normaliseSecondFactor(code);
    if (factor.kind === 'invalid') {
      fail('Enter the 6 digit code from your app, or one recovery code.');
      return;
    }
    void run(async () => {
      const { data, error } = await api.POST('/api/v1/auth/staff/mfa/verify', {
        body: { mfa_token: mfaToken, code: factor.code },
      });
      if (error || !data) throw error;
      setCode('');
      await afterSignIn(data);
    });
  }

  function submitEnrolment(e: FormEvent, mfaToken: string) {
    e.preventDefault();
    void run(async () => {
      const { data, error } = await api.POST('/api/v1/auth/staff/mfa/confirm', {
        body: { mfa_token: mfaToken, code: code.replace(/\s+/g, '') },
      });
      if (error || !data) throw error;
      setCode('');
      await afterSignIn(data);
    });
  }

  return (
    <main className="card auth-card">
      {step.kind === 'password' && (
        <>
          <span className="auth-art">{illustrations.secure}</span>
          <StepHeader title="Sign in" lead="First time here? Open the link you were sent to choose a password." />
          {pendingLogout && (
            <div role="status" className="alert alert-warning stack">
              <p>Could not finish signing out. Connect to the internet and try again.</p>
              <BusyButton type="button" busy={ending} onClick={() => void retryLogout()}>Try again</BusyButton>
            </div>
          )}
          {down && !message && <p role="status" className="alert alert-warning">{UNREACHABLE_WORDS}</p>}
          <DemoSignInHint
            onUse={(email, demoPassword) => {
              setLogin(email);
              setPassword(demoPassword);
            }}
          />
          <ErrorLine message={message} />
          <form onSubmit={submitPassword} className="form-stack">
            <div>
              <label htmlFor="login">Email or phone</label>
              <input id="login" value={login} onChange={(e) => setLogin(e.target.value)} autoComplete="username" disabled={ending} required />
            </div>
            <div>
              <label htmlFor="password">Password</label>
              <div className="password-row">
                <input
                  id="password"
                  type={shown ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="current-password"
                  disabled={ending}
                  required
                />
                <button type="button" className="btn-sm" aria-pressed={shown} onClick={() => setShown(!shown)}>
                  {shown ? 'Hide' : 'Show'}
                </button>
              </div>
            </div>
            <BusyButton className="btn-primary btn-lg" busy={busy} disabled={ending}>Sign in</BusyButton>
          </form>
          {/* What is this app? is for someone sent this address to see the app (issue #1107): the public page that explains it. */}
          <ul className="auth-links">
            <li><Link to="/forgot-password">Forgot password?</Link></li>
            <li><Link to="/about">What is this app?</Link></li>
          </ul>
          <InstallPrompt />
          <VersionNote />
        </>
      )}

      {step.kind === 'challenge' && (
        <>
          <StepHeader title="Enter your code" lead="Open your authenticator app and type the 6 digit code it shows." />
          <ErrorLine message={message} />
          <form onSubmit={(e) => submitChallenge(e, step.mfaToken)} className="form-stack">
            <div>
              <label htmlFor="challenge-code">Code</label>
              <input id="challenge-code" className="input-code" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="one-time-code" required />
              <span className="field-hint">Lost your phone? Type one of your recovery codes instead.</span>
            </div>
            <BusyButton className="btn-primary btn-lg" busy={busy}>Continue</BusyButton>
          </form>
        </>
      )}

      {step.kind === 'enrol' && (
        <>
          <StepHeader step={1} of={2} title="Set up two-step sign-in" lead="Your role needs a code from your phone as well as your password." />
          <ErrorLine message={message} />
          <TwoStepSetup enrolment={step.enrolment} code={code} onCode={setCode} busy={busy} onSubmit={(e) => submitEnrolment(e, step.mfaToken)} />
        </>
      )}

      {step.kind === 'codes' && (
        <>
          <StepHeader step={2} of={2} title="Save your recovery codes" />
          <RecoveryCodes codes={step.codes} onDone={() => void openMainAddress(navigate)} />
        </>
      )}
      {message && toast}
    </main>
  );
}

export const Route = createLazyRoute('/sign-in')({ component: SignIn });
