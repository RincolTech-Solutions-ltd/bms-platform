import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createLazyRoute } from '@tanstack/react-router';
import { useState, type ReactNode } from 'react';
import { businessZone } from '../../../api/retail';
import { SmsError, sms, type SmsSettings, type SmsSettingsChange } from '../../../api/sms';
import { ActionBar } from '../../../app/ui/ActionBar';
import { FoldedRow, FoldedRows } from '../../../app/ui/FoldedRow';
import { SettingRow } from '../../../app/ui/SettingRow';
import { BusyButton } from '../../../app/ui/BusyButton';
import { useStaff } from '../context';
import {
  capProblem,
  capWords,
  count,
  changeOf,
  draftOf,
  isChange,
  lends,
  mayManageSettings,
  mayReadSettings,
  modeNote,
  problemsOf,
  type Draft,
} from './state';
import { BesideSave } from '../../../app/ui/edit-form';
import { useUnsavedWork } from '../../../app/unsaved-work';
import { DataPicker } from '../../../app/ui/DataPicker';
import { NoAccess } from '../../../app/ui/EmptyState';
import { Hint } from '../../../app/ui/Hint';

// Tenant SMS settings (extras slice B3, issue #218; ADR-036): the switch with its acknowledgement of what SMS costs, the
// sender id (chosen from the ones the platform approved, never typed), the sending window, the daily and monthly caps (which
// can be lowered, not raised), and whether a savings receipt carries the balance. Every change is saved under the version
// that was read and audited with before and after. The server decides each rule; this screen says the same things first.

export function Field({ id, label, hint, error, children }: { id: string; label: string; hint?: string; error?: string; children: ReactNode }) {
  return (
    <div className="stack">
      <label htmlFor={id}>{label}</label>
      {children}
      {hint && <p id={`${id}-hint`} className="field-hint">{hint}</p>}
      {error && <p id={`${id}-error`} role="alert" className="field-error">{error}</p>}
    </div>
  );
}

function When({ iso }: { iso: string | null }) {
  if (!iso) return null;
  const d = new Date(iso);
  return <>{Number.isNaN(d.getTime()) ? '' : d.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: businessZone() })}</>;
}

/** The message under a failed save: the server's words, with the field messages next to their boxes. */
function failureOf(error: unknown): { message: string | null; fields: Record<string, string> } {
  if (!error) return { message: null, fields: {} };
  if (error instanceof SmsError) return { message: Object.keys(error.fields).length > 0 ? null : error.message, fields: error.fields };
  return { message: error instanceof Error ? error.message : 'Something went wrong.', fields: {} };
}

/** The switch: off shows the notice to acknowledge; on shows who accepted it and the way to switch off. */
export function SwitchPanel({ saved, canManage, busy, error, onChange }: {
  saved: SmsSettings;
  canManage: boolean;
  busy: boolean;
  error: string | null;
  onChange: (change: SmsSettingsChange) => void;
}) {
  const [ticked, setTicked] = useState(false);
  const [opening, setOpening] = useState(false);
  const note = modeNote(saved);
  return (
    <section className="rt-card stack" aria-labelledby="sms-switch" data-tour="sms-switch">
      <h2 id="sms-switch">Send text messages (SMS)</h2>
      <p>
        {saved.enabled ? <span className="badge badge-success">On</span> : <span className="badge">Off</span>}{' '}
        {saved.enabled ? 'Your business sends text messages.' : 'Your business does not send text messages.'}
      </p>
      {note && <p role="note" className="alert alert-info">{note}</p>}
      {saved.enabled && saved.acknowledged_at && (
        <p className="hint">
          Switched on after the notice was accepted on <When iso={saved.acknowledged_at} />.
        </p>
      )}
      {error && <p role="alert" className="alert alert-danger">{error}</p>}
      {canManage && saved.enabled && (
        <p>
          <BusyButton type="button" className="btn-ghost" busy={busy} onClick={() => onChange({ enabled: false })}>
            Switch SMS off
          </BusyButton>
        </p>
      )}
      {canManage && !saved.enabled && !opening && (
        <p>
          <button type="button" className="rt-primary" onClick={() => setOpening(true)}>
            Switch SMS on
          </button>
        </p>
      )}
      {canManage && !saved.enabled && opening && (
        <form
          aria-label="Switch SMS on"
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            if (ticked && !busy) onChange({ enabled: true, acknowledged_text_version: saved.acknowledgement.text_version });
          }}
        >
          <p role="note" className="alert alert-warning pre-line" data-testid="sms-notice">{saved.acknowledgement.text}</p>
          <SettingRow title="I have read this and accept it for my business" checked={ticked} onChange={(e) => setTicked(e.target.checked)} />
          <p className="cluster">
            <BusyButton type="submit" className="rt-primary" busy={busy} disabled={!ticked}>
              Switch SMS on
            </BusyButton>
            <button type="button" /* busy-exempt: cancel waits for the request */ className="btn-ghost" disabled={busy} onClick={() => { setOpening(false); setTicked(false); }}>
              Not now
            </button>
          </p>
        </form>
      )}
      {!canManage && <p className="hint">Only a business administrator can switch SMS on or off.</p>}
    </section>
  );
}

export interface Notice { kind: 'success' | 'warning'; text: string }

function Editor({ saved, canManage, lender, notice, setNotice }: { saved: SmsSettings; canManage: boolean; /** The business lends, so it has members and savings receipts. */ lender: boolean; notice: Notice | null; setNotice: (notice: Notice | null) => void }) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<Draft>(draftOf(saved));
  const problems = problemsOf(saved, draft);
  const change = changeOf(saved, draft);

  const save = useMutation({
    mutationFn: (c: SmsSettingsChange) => sms.changeSettings(saved.version, c),
    onSuccess: (next) => {
      queryClient.setQueryData(['sms', 'settings'], next);
      void queryClient.invalidateQueries({ queryKey: ['sms', 'templates'] });
      setNotice(null);
    },
    // Someone else's change (or a rule the screen could not see): read it again so the next try carries the right version.
    onError: (error) => {
      if (error instanceof SmsError && error.code === 'version_conflict') setNotice({ kind: 'warning', text: error.message });
      void queryClient.invalidateQueries({ queryKey: ['sms', 'settings'] });
    },
    meta: {
      success: (_: unknown, c: SmsSettingsChange) => (c.enabled === true ? 'SMS turned on' : c.enabled === false ? 'SMS turned off' : 'SMS settings saved'),
      // Turning SMS on can be taken back from the toast (#682), on the version the change made. Turning it off cannot: on again
      // needs the notice read and acknowledged on this screen, so the toast offers no Undo for it.
      undo: (next: { version?: number }, c: SmsSettingsChange) =>
        c.enabled === true && typeof next.version === 'number' ? () => sms.changeSettings(next.version ?? 0, { enabled: false }) : null, what: 'The change to the SMS settings'
    },
  });
  const failure = failureOf(save.error);
  // A failed switch is told in its card, a failed Save above its button. Someone else's change has a notice of its own.
  const switching = save.variables?.enabled !== undefined;
  const conflict = save.error instanceof SmsError && save.error.code === 'version_conflict';
  const unsaved = save.isError && !switching && !conflict ? (failure.message ?? 'Not saved. Look at what is marked above.') : null;
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setNotice(null);
    save.reset();
    setDraft({ ...draft, [key]: value });
  };
  const fieldError = (name: string, local?: string) => local ?? failure.fields[name];
  const submitted = isChange(change) && Object.keys(problems).length === 0;
  const sender = saved.sender_id;
  const people = lender ? 'members' : 'customers';
  // What is typed and not saved yet, right or wrong: the button stands at the bottom only then (issue #1515).
  const typed = JSON.stringify(draft) !== JSON.stringify(draftOf(saved));
  useUnsavedWork(typed, draft);
  const windowError = problems.window ?? failure.fields.window_start ?? failure.fields.window_end;
  const dailyError = fieldError('daily_cap', problems.daily_cap);
  const monthlyError = fieldError('monthly_cap', problems.monthly_cap);
  const zero = [[draft.dailyCap, saved.daily_ceiling], [draft.monthlyCap, saved.monthly_ceiling]].some(([text, ceiling]) => String(text).trim() === '0' && capProblem(String(text), Number(ceiling)) === null);

  return (
    <div className="stack settings-page">
      <SwitchPanel
        saved={saved}
        canManage={canManage}
        busy={save.isPending}
        error={switching ? (failure.fields.acknowledged_text_version ?? failure.message) : null}
        onChange={(c) => { setNotice(null); save.mutate(c); }}
      />
      {/* Brought into view: the button that was pressed may be far below it. */}
      {notice && (notice.kind === 'warning' ? <BesideSave><p>{notice.text}</p></BesideSave> : <p role="status" className="alert alert-success">{notice.text}</p>)}

      <form
        aria-label="SMS settings"
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          if (submitted && !save.isPending) save.mutate(change);
        }}
      >
        <section className="rt-card stack" aria-labelledby="sms-how" data-tour="sms-sender">
          <h2 id="sms-how">How they are sent</h2>
          {!canManage && <Hint full>You can look at these settings. Only a business administrator can change them.</Hint>}
          <DataPicker
            id="sms-sender"
            label="Sender name"
            noun={{ one: 'sender name', many: 'sender names' }}
            options={[
              ...saved.approved_sender_ids.map((id) => ({ value: id, label: id })),
              // A name the platform withdrew stays chosen until another is, so it is shown and named as no longer approved.
              ...(sender && !saved.approved_sender_ids.some((id) => id.toLowerCase() === sender.toLowerCase()) ? [{ value: sender, label: `${sender} (no longer approved)`, disabled: true }] : []),
            ]}
            value={draft.senderId}
            blank="The shared sender (default)"
            disabled={!canManage}
            hint={`The name ${people} see. It must be one approved for your business. Without one, messages come from a shared sender. To get a name approved, ask Rincol Tech.`}
            error={fieldError('sender_id')}
            onChange={(id) => set('senderId', id)}
          />
          {saved.sender_status === 'withdrawn' && (
            <p role="alert" className="alert alert-warning">
              Rincol Tech withdrew the sender name {sender}. Messages now go from the shared sender until you choose another.
            </p>
          )}
        </section>

        <FoldedRows label="Hours and limits">
        <FoldedRow label="Sending hours" value={draft.windowStart !== saved.window_start || draft.windowEnd !== saved.window_end ? 'Not saved yet' : `${saved.window_start} to ${saved.window_end}`} forced={Boolean(windowError)} tour="sms-window">
        <div className="stack">
          <p id="sms-window-hint" className="field-hint">
            Reminders are sent only between these hours, {saved.window_zone} time. Choose from {saved.window_earliest} to{' '}
            {saved.window_latest}, at least {saved.window_min_minutes} minutes apart. Receipts go at any hour.
          </p>
          <div className="cluster">
            <label htmlFor="sms-window-start">From</label>
            <input id="sms-window-start" type="time" value={draft.windowStart} disabled={!canManage} onChange={(e) => set('windowStart', e.target.value)} aria-invalid={problems.window !== undefined} />
            <label htmlFor="sms-window-end">To</label>
            <input id="sms-window-end" type="time" value={draft.windowEnd} disabled={!canManage} onChange={(e) => set('windowEnd', e.target.value)} aria-invalid={problems.window !== undefined} />
          </div>
          {windowError && <p role="alert" className="field-error">{windowError}</p>}
        </div>
        </FoldedRow>

        <FoldedRow label="Limits" value={draft.dailyCap !== draftOf(saved).dailyCap || draft.monthlyCap !== draftOf(saved).monthlyCap ? 'Not saved yet' : `${count(saved.effective_daily_cap)} a day, ${count(saved.effective_monthly_cap)} a month`} forced={Boolean(dailyError ?? monthlyError) || zero} tour="sms-limits">
        <div className="stack">
          <p className="field-hint">
            The most your business can send is {count(saved.daily_ceiling)} a day and {count(saved.monthly_ceiling)} a month. You can set less, not more. Leave a box
            empty to use that limit. <strong>0 stops every message</strong>, receipts included.
          </p>
          <Field
            id="sms-daily-cap"
            label="Most messages a day"
            hint={`Now: ${capWords(saved.effective_daily_cap, 'day')}. Sent today: ${count(saved.used_today)}.`}
            error={dailyError}
          >
            <input id="sms-daily-cap" inputMode="numeric" autoComplete="off" value={draft.dailyCap} placeholder={String(saved.daily_ceiling)} disabled={!canManage} onChange={(e) => set('dailyCap', e.target.value)} aria-invalid={problems.daily_cap !== undefined} />
          </Field>
          <Field
            id="sms-monthly-cap"
            label="Most messages a month"
            hint={`Now: ${capWords(saved.effective_monthly_cap, 'month')}. Sent this month: ${count(saved.used_this_month)}.`}
            error={monthlyError}
          >
            <input id="sms-monthly-cap" inputMode="numeric" autoComplete="off" value={draft.monthlyCap} placeholder={String(saved.monthly_ceiling)} disabled={!canManage} onChange={(e) => set('monthlyCap', e.target.value)} aria-invalid={problems.monthly_cap !== undefined} />
          </Field>
          {zero && <p role="alert" className="alert alert-warning">A limit of 0 stops every message, receipts included. Nothing is sent until you raise it.</p>}
        </div>
        </FoldedRow>
        </FoldedRows>

        {lender && <section className="rt-card stack" aria-labelledby="sms-savings">
          <h2 id="sms-savings">Savings receipts</h2>
          <SettingRow title="Show the account balance in a savings receipt" checked={draft.includeBalance} disabled={!canManage} onChange={(e) => set('includeBalance', e.target.checked)} />
          <p className="field-hint">
            Off by default. A phone is often shared in a household, so a balance tells everyone who sees the message what a member holds. The wording you write yourself never carries a balance.
          </p>
        </section>}

        {unsaved && <BesideSave key={save.submittedAt}><p>{unsaved}</p></BesideSave>}
        {canManage && typed && (
          <ActionBar>
            <button type="button" /* busy-exempt: cancel waits for the request */ className="btn-ghost" disabled={save.isPending} onClick={() => { save.reset(); setDraft(draftOf(saved)); }}>
              Undo
            </button>
            {/* While SMS is off, Switch SMS on is the one brand button (rule 3, issue #798). */}
            <BusyButton type="submit" className={saved.enabled ? 'rt-primary' : undefined} busy={save.isPending} disabled={!submitted}>
              Save changes
            </BusyButton>
          </ActionBar>
        )}
      </form>
    </div>
  );
}

export function SmsSettingsScreen() {
  const { me } = useStaff();
  const settings = useQuery({ queryKey: ['sms', 'settings'], queryFn: sms.settings, enabled: mayReadSettings(me), retry: false });
  // Held here, not in the editor, which starts afresh from every new version (a save is one).
  const [notice, setNotice] = useState<Notice | null>(null);
  if (!mayReadSettings(me)) return <NoAccess what="the SMS settings" />;
  if (settings.isPending) return <p className="loading">Loading the SMS settings</p>;
  if (settings.isError || !settings.data) {
    return <p role="alert" className="alert alert-danger">{settings.error instanceof Error ? settings.error.message : 'Could not load the SMS settings.'}</p>;
  }
  // Keyed by the version, so a fresh read after someone else's change starts from what is saved.
  return <Editor key={settings.data.version} saved={settings.data} canManage={mayManageSettings(me)} lender={lends(me.modules)} notice={notice} setNotice={setNotice} />;
}

export const Route = createLazyRoute('/staff/sms/')({ component: SmsSettingsScreen });
