import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createLazyRoute } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import type { TenantSettings } from '../../../api/client';
import { users } from '../../../api/users';
import { type Choice, type Policy, TwoStepError, twoStep } from '../../../api/two-step';
import { PageTitle } from '../../../app/ui/PageFrame';
import { SettingRow } from '../../../app/ui/SettingRow';
import { BusyButton } from '../../../app/ui/BusyButton';
import { HeldNote, useClash } from '../../../app/ui/clash';
import { ChangedByOther, ChangedMeanwhile, alreadyIn, useEditForm } from '../../../app/ui/edit-form';
import { useStaff } from '../context';
import { DEFAULT_GRACE, canManageTwoStep, choiceOf, deadlineWords, differs, graceChoices, needsProof, policyOf, ready, reviewLines } from './state';
import { NoAccess } from '../../../app/ui/EmptyState';
import { useSayDone } from '../retail/toast';

// Two-step sign-in (issue #348; ADR-046): who must use a code from their phone as well as their password. It is optional until an
// administrator chooses otherwise. Three choices (nobody, chosen roles, everyone), a grace period, and a plain-words review that is read
// and confirmed before anything is saved. The tenant admin is covered too when the choice includes them, and the review says so.

const messageOf = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong. Try again.');

const CHOICES: { policy: Policy; title: string; words: string }[] = [
  { policy: 'off', title: 'Optional', words: 'Nobody has to. Each person can still turn it on for themselves.' },
  { policy: 'roles', title: 'Required for the roles I choose', words: 'For example the cashiers, or the administrators.' },
  { policy: 'everyone', title: 'Required for everyone', words: 'Everyone who signs in to the staff area.' },
];

/** The choice in its two parts, so a role someone else added is not put back by a change of the days, and the other way round. */
interface Parts { who: { policy: Policy; roles: string[] }; days: number }
const partsOf = (c: Choice): Parts => ({ who: { policy: c.policy, roles: c.roles }, days: c.graceDays });
const choiceFrom = (p: Parts): Choice => ({ ...p.who, graceDays: p.days });
/** The roles count only for "chosen roles", in any order. */
const partValue = (key: string, p: Parts): unknown => (key === 'days' ? p.days : [p.who.policy, p.who.policy === 'roles' ? [...p.who.roles].sort() : []]);

export function TwoStepPolicyScreen() {
  const sayDone = useSayDone();
  const { me } = useStaff();
  const queryClient = useQueryClient();
  const allowed = canManageTwoStep(me);
  const settings = useQuery({ queryKey: ['settings'], queryFn: twoStep.settings, enabled: allowed });
  const roles = useQuery({ queryKey: ['staff-roles'], queryFn: users.roles, enabled: allowed });
  // The administrator's edit; until the first one the page shows the saved choice, and follows it.
  const [edited, setChoice] = useState<Choice | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  // The proof of an administrator who relaxes the rule: a code from their authenticator, or their own password when they have none.
  const [proof, setProof] = useState('');
  // The server asked for the proof the screen did not think was needed (the settings changed meanwhile, issue #377).
  const [serverAsks, setServerAsks] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One save at a time: a second tap before the first answer must not send a second request.
  const working = useRef(false);

  // The settings as they were at the first edit (issue #1436): what is sent is told against those, with their version, so what another
  // administrator chose meanwhile is never put back, and never offered to be when nothing was touched here.
  const form = useEditForm<TenantSettings>();
  const saved = form.from ?? settings.data;
  const choice = edited ?? (saved ? choiceOf(saved) : null);
  const change = (next: Choice) => {
    if (!form.from && saved) form.open(saved);
    setChoice(next);
  };

  // Who may sign in without a second step is permission: where both changed the same part, the save waits until one is chosen.
  const roleName = (key: string) => roles.data?.find((r) => r.key === key)?.name ?? key;
  const clash = useClash<Parts>({
    id: 'twostep', saveId: 'twostep-review', value: partValue, label: (key) => (key === 'days' ? 'How long people have' : 'Who must use it'),
    words: (key, p) => (key === 'days' ? (graceChoices(p.days).find((g) => g.days === p.days)?.label ?? `${p.days} days`)
      : p.who.policy === 'roles' ? `only the roles ${p.who.roles.map(roleName).sort().join(', ')}` : p.who.policy === 'everyone' ? 'everyone' : 'nobody, it is optional'),
  });

  if (!allowed) {
    return (
      <main className="rt ln settings-page" data-tour="twostep-page">
        <PageTitle title="Two-step sign-in" />
        <NoAccess />
      </main>
    );
  }

  const staffRoles = (roles.data ?? []).filter((r) => r.key);
  const names: Record<string, string> = Object.fromEntries(staffRoles.map((r) => [r.key as string, r.name ?? (r.key as string)]));
  const current = saved ? choiceOf(saved) : null;
  const savedState = saved && current ? { choice: current, enforceFrom: saved.mfa_enforce_from, timezone: saved.timezone } : null;
  const held = choice !== null && clash.open(partsOf(choice)).length > 0;
  const changed = choice !== null && current !== null && differs(choice, current);
  const proofAsked = (c: Choice) => serverAsks || (savedState !== null && needsProof(savedState, c, new Date()));

  function pick(policy: Policy) {
    if (!choice) return;
    setReviewing(false);
    setProof('');
    setServerAsks(false);
    change({ ...choice, policy });
  }

  function toggle(key: string) {
    if (!choice) return;
    setReviewing(false);
    setServerAsks(false);
    const has = choice.roles.includes(key);
    change({ ...choice, roles: has ? choice.roles.filter((k) => k !== key) : [...choice.roles, key] });
  }

  async function save() {
    if (!choice || !saved || !current || working.current) return;
    // The days mean nothing while nobody has to use it, and are not sent.
    const mine = partsOf(choice.policy === 'off' ? { ...choice, graceDays: current.graceDays } : choice);
    working.current = true;
    setBusy(true);
    setError(null);
    try {
      const asked = proofAsked(choice) ? (me.mfa_enabled ? { totp_code: proof.trim() } : { password: proof }) : {};
      const after = await form.save({
        send: (version) => twoStep.save(version, choice, current, asked), read: twoStep.settings, fields: choiceOf,
        already: (now) => alreadyIn(partsOf(current), mine, partsOf(choiceOf(now)), partValue),
        // A code from the authenticator app works once.
        again: !('totp_code' in asked),
      }, reviewLines(choice, names, me, new Date(), savedState ?? undefined)[0]?.replace(/\.$/, '') ?? '');
      setProof('');
      setServerAsks(false);
      const now = policyOf(after);
      const date = deadlineWords(after.mfa_enforce_from, after.timezone);
      sayDone(now === 'off' ? 'Two-step sign-in is now optional' : date ? `Two-step sign-in is due by ${date}` : 'Two-step sign-in is now asked at sign in');
      setReviewing(false);
      setChoice(choiceOf(after));
      await queryClient.invalidateQueries({ queryKey: ['settings'] });
      form.close();
      clash.clear();
      setChoice(null);
      // The recommendation and the reminders follow the policy.
      await queryClient.invalidateQueries({ queryKey: ['me'] });
    } catch (e) {
      if (e instanceof ChangedByOther) {
        // Said beside the button: what was chosen here stays, over the newest settings.
        if (e.now) setChoice(choiceFrom(clash.refuse(partsOf(current), mine, partsOf(choiceOf(e.now as TenantSettings)))));
        setProof('');
        setReviewing(false);
        void queryClient.invalidateQueries({ queryKey: ['settings'] });
        return;
      }
      setError(messageOf(e));
      if (e instanceof TwoStepError && (e.code === 'proof_required' || e.code === 'totp_required' || e.code === 'password_required')) {
        // Show the proof field and read the settings again (the version moved). A code or password asked for that /me does not
        // expect means /me is out of date: read it again so the field asks for the right one.
        setServerAsks(true);
        void queryClient.invalidateQueries({ queryKey: ['settings'] });
        if (e.code !== 'proof_required') void queryClient.invalidateQueries({ queryKey: ['me'] });
      }
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  return (
    <main className="rt ln stack settings-page" data-tour="twostep-page">
      <PageTitle title="Two-step sign-in" />
      <p data-tour="twostep-intro">
        Two-step sign-in asks for a code from a person&apos;s phone as well as their password. Then nobody can sign in as them, even if they learn
        the password. It takes each person about two minutes to set up.
      </p>
      {settings.isPending && <p className="loading">Loading your choice</p>}
      {settings.isError && (
        <p role="alert" className="alert alert-danger">
          {messageOf(settings.error)}
        </p>
      )}
      <fieldset className="stack" data-tour="twostep-choice">
        <legend>Who must use it?</legend>
        {CHOICES.map((c) => (
          <SettingRow
            key={c.policy}
            type="radio"
            group="two-step-policy"
            value={c.policy}
            title={c.title}
            hint={c.words}
            checked={choice?.policy === c.policy}
            disabled={choice === null || busy}
            onChange={() => pick(c.policy)}
          />
        ))}
        {choice?.policy === 'roles' && (
          <div className="stack" role="group" aria-label="Roles that must use it">
            {roles.isPending && <p className="loading">Loading the roles</p>}
            {roles.isError && (
              <p role="alert" className="alert alert-danger">
                Could not load the roles.
              </p>
            )}
            {staffRoles.map((r) => (
              <SettingRow key={r.key} title={r.name ?? r.key} checked={choice.roles.includes(r.key as string)} disabled={busy} onChange={() => toggle(r.key as string)} />
            ))}
            {!ready(choice) && <p className="hint">Tick at least one role.</p>}
          </div>
        )}
      </fieldset>
      {choice && choice.policy !== 'off' && (
        <div data-tour="twostep-grace">
          <label>
            How long do people have to set it up?
            {/* empty: graceChoices always holds the fixed choices of days. */}
            <select
              value={choice.graceDays}
              disabled={busy}
              onChange={(e) => {
                setReviewing(false);
                change({ ...choice, graceDays: Number(e.target.value) });
              }}
            >
              {graceChoices(choice.graceDays).map((g) => (
                <option key={g.days} value={g.days}>
                  {g.label}
                </option>
              ))}
            </select>
          </label>
          <p className="hint">
            Until then they can keep signing in and see a reminder. {DEFAULT_GRACE} days is a good time for most businesses.
          </p>
        </div>
      )}
      {error && (
        <p role="alert" className="alert alert-danger">
          {error}
        </p>
      )}
      {form.refused && !form.refused.fresh && <ChangedMeanwhile name="the two-step sign-in settings" refused={form.refused} />}
      {choice && !reviewing && clash.notice('the two-step sign-in settings', partsOf(choice), (key, value) => setChoice((c) => choiceFrom({ ...partsOf(c ?? choice), [key]: value })))}
      {choice && !reviewing && (
        <p className="cluster">
          <button id="twostep-review" type="button" /* busy-exempt: opens the review */ className="rt-primary" disabled={busy || held || !changed || !ready(choice)} onClick={() => setReviewing(true)}>
            Review and save
          </button>
          {held && <HeldNote id="twostep" />}
          {!held && !changed && <span className="hint">Nothing has changed yet.</span>}
        </p>
      )}
      {choice && reviewing && (
        <div className="alert alert-warning stack" role="group" aria-label="Check before you save">
          <p>
            <strong>Please check this before you save.</strong>
          </p>
          <ul className="stack">
            {reviewLines(choice, names, me, new Date(), savedState ?? undefined).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          {proofAsked(choice) && (
            <label>
              {me.mfa_enabled ? 'The current code from your authenticator app' : 'Your own password'}
              <input
                type={me.mfa_enabled ? 'text' : 'password'}
                inputMode={me.mfa_enabled ? 'numeric' : undefined}
                autoComplete={me.mfa_enabled ? 'one-time-code' : 'current-password'}
                value={proof}
                disabled={busy}
                onChange={(e) => setProof(e.target.value)}
              />
            </label>
          )}
          <p className="cluster">
            <BusyButton type="button" className="rt-primary" busy={busy} notReady={proofAsked(choice) && proof.trim() === ''} onClick={() => void save()}>
              {choice.policy === 'off' ? 'Yes, make it optional' : 'Yes, save this'}
            </BusyButton>
            <button type="button" /* busy-exempt: cancel waits for the request */ className="btn-ghost" disabled={busy} onClick={() => setReviewing(false)}>
              Go back
            </button>
          </p>
        </div>
      )}
    </main>
  );
}

export const Route = createLazyRoute('/staff/setup/two-step')({ component: TwoStepPolicyScreen });
