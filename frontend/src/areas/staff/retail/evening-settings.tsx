import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { RetailError } from '../../../api/retail';
import { evening, type EveningSettings, type EveningSettingsChange } from '../../../api/evening';
import { ActionBar } from '../../../app/ui/ActionBar';
import { BusyButton } from '../../../app/ui/BusyButton';
import { Field } from '../../../app/ui/Field';
import { Hint } from '../../../app/ui/Hint';
import { Segmented } from '../../../app/ui/Segmented';
import { SkeletonList } from '../../../components/states';
import { useStaff } from '../context';
import { Note, Problem } from './ui';

// JUSTIFICATION-A3: issue #1144 asks the owner to choose the time, the numbers and the shops; no existing card holds a time and numbers.
// The evening report on WhatsApp (issue #1144, ADR-170 decision 6): on or off, the time, up to three WhatsApp numbers, which
// shops, and whether to add the AI lines (off by default, ADR-173). The operator opens it for a business first; until then the
// card says so and cannot be switched on. A changed list of numbers asks for the person's password or authenticator code,
// and every administrator is emailed. Saved under If-Match on the card's own version; the server audits it without the
// numbers.

const SETTINGS_KEY = ['retail', 'evening-settings'];

const ON_OFF = [
  { value: 'on' as const, label: 'On' },
  { value: 'off' as const, label: 'Off' },
];

/** Every half hour from 16:00 to 23:30, the owner's evening; a saved time outside them is offered too. */
export const TIMES: readonly string[] = Array.from({ length: 16 }, (_, i) => `${String(16 + Math.floor(i / 2)).padStart(2, '0')}:${i % 2 === 0 ? '00' : '30'}`);

/** The numbers typed, trimmed, the empty boxes left out. */
export const phonesOf = (boxes: string[]): string[] => boxes.map((p) => p.trim()).filter((p) => p !== '');

/** Why the AI lines cannot be switched on, in plain words; null when they can. */
export function aiBlocked(refusal: string | null | undefined): string | null {
  if (refusal === 'ai_off') return 'Switch on the AI assistant in Business set-up first. Until then the report goes without these lines.';
  if (refusal === 'not_acknowledged') return 'An administrator must first read and accept what the AI assistant sends, in Business set-up.';
  return null;
}

export function EveningSettingsForm({ settings, branches, mfa = false, busy, error, onSave }: {
  settings: EveningSettings;
  branches: { id?: string; name?: string }[];
  /** The person has an authenticator app, so a change of numbers asks for its code instead of the password. */
  mfa?: boolean;
  busy?: boolean;
  error?: unknown;
  onSave: (change: EveningSettingsChange) => void;
}) {
  const saved = {
    enabled: settings.enabled === true,
    sendAt: settings.send_at ?? '21:30',
    phones: settings.phones ?? [],
    shops: settings.branch_ids ?? null,
    aiLines: settings.ai_lines === true,
  };
  const [enabled, setEnabled] = useState(saved.enabled);
  const [sendAt, setSendAt] = useState(saved.sendAt);
  const [boxes, setBoxes] = useState(() => [0, 1, 2].map((i) => saved.phones[i] ?? ''));
  const [shops, setShops] = useState<string[] | null>(saved.shops);
  const [aiLines, setAiLines] = useState(saved.aiLines);
  const [proof, setProof] = useState('');
  const [sent, setSent] = useState(false);
  const phones = phonesOf(boxes);
  const noNumber = enabled && phones.length === 0 ? 'Enter at least one WhatsApp number to switch it on.' : null;
  const numbersChanged = [...phones].sort().join(',') !== [...saved.phones].sort().join(',');
  const noProof = numbersChanged && proof.trim() === ''
    ? (mfa ? 'Enter the code from your authenticator app to change the numbers.' : 'Enter your password to change the numbers.')
    : null;
  const blocked = aiBlocked(settings.ai_refusal);
  const dirty = enabled !== saved.enabled || sendAt !== saved.sendAt || JSON.stringify(phones) !== JSON.stringify(saved.phones)
    || JSON.stringify(shops) !== JSON.stringify(saved.shops) || aiLines !== saved.aiLines;
  const ids = branches.map((b) => b.id ?? '').filter((id) => id !== '');
  const ticked = (id: string) => shops === null || shops.includes(id);
  const tick = (id: string, on: boolean) => {
    const next = ids.filter((x) => (x === id ? on : ticked(x)));
    setShops(next.length === ids.length ? null : next);
  };
  const closed = settings.allowed !== true;

  return (
    <form
      className="stack"
      aria-label="Evening report on WhatsApp"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        setSent(true);
        if (noNumber) {
          e.currentTarget.querySelector<HTMLInputElement>('#evening-phone-1')?.focus();
          return;
        }
        if (noProof) {
          e.currentTarget.querySelector<HTMLInputElement>('#evening-proof')?.focus();
          return;
        }
        const proved = !numbersChanged ? {} : mfa ? { totp_code: proof.trim() } : { password: proof };
        if (dirty && !busy) onSave({ enabled, send_at: sendAt, phones, branch_ids: shops ?? undefined, ai_lines: aiLines, ...proved });
      }}
    >
      <h2>Evening report on WhatsApp</h2>
      <Hint full>
        Every evening at the time you choose, one picture of every shop&apos;s day goes to your WhatsApp: sales, profit, cash,
        top items, what is about to run out, who owes most and who recorded what. The same is on the Evening report page.
      </Hint>
      {closed && <Note>This is not open for your business yet. Ask us to open it, then switch it on here.</Note>}
      <fieldset className="stack">
        <legend>Send it every evening</legend>
        <Segmented label="Send it every evening" options={ON_OFF} value={enabled ? 'on' : 'off'} onChange={(v) => setEnabled(v === 'on' && !closed)} />
      </fieldset>
      <label htmlFor="evening-time">Time</label>
      <select id="evening-time" value={sendAt} onChange={(e) => setSendAt(e.target.value)}>
        {!TIMES.includes(saved.sendAt) && <option value={saved.sendAt}>{saved.sendAt}</option>}
        {TIMES.map((t) => <option key={t} value={t}>{t}</option>)}
      </select>
      {boxes.map((value, i) => (
        <Field
          key={i}
          id={`evening-phone-${i + 1}`}
          label={i === 0 ? 'WhatsApp number' : `Another number ${i}`}
          optional={i > 0}
          type="tel"
          inputMode="tel"
          autoComplete={i === 0 ? 'tel' : 'off'}
          value={value}
          onChange={(e) => setBoxes(boxes.map((b, j) => (j === i ? e.target.value : b)))}
          error={i === 0 ? noNumber : null}
          showError={sent}
          hint={i === 0 ? 'Your own number, such as 0772 123456 or +256 772 123456.' : undefined}
        />
      ))}
      {numbersChanged && (
        <Field
          id="evening-proof"
          label={mfa ? 'Code from your authenticator app' : 'Your password'}
          type={mfa ? 'text' : 'password'}
          inputMode={mfa ? 'numeric' : undefined}
          autoComplete={mfa ? 'one-time-code' : 'current-password'}
          value={proof}
          onChange={(e) => setProof(e.target.value)}
          error={noProof}
          showError={sent}
          hint="The numbers get every shop's day, so we check it is you. The other administrators are emailed."
        />
      )}
      {ids.length > 1 && (
        <fieldset className="stack">
          <legend>Shops in the report</legend>
          {branches.filter((b) => b.id).map((b) => (
            <label key={b.id}>
              <input type="checkbox" checked={ticked(b.id ?? '')} onChange={(e) => tick(b.id ?? '', e.target.checked)} />
              <span>{b.name}</span>
            </label>
          ))}
        </fieldset>
      )}
      <fieldset className="stack">
        <legend>Add &quot;What to look at&quot;</legend>
        <Segmented label="Add What to look at" options={ON_OFF} value={aiLines ? 'on' : 'off'} onChange={(v) => setAiLines(v === 'on' && (blocked === null || saved.aiLines))} />
        <Hint full>
          Up to three short lines written by AI. When this is on, the day&apos;s amounts and percentages leave BMS for an AI service
          (Google Gemini, else Groq, else DeepSeek). Shops, items and buyers go as codes such as S1; names, phone numbers, staff
          and notes never leave BMS. A line with a number that was not sent is left out.
          {settings.provider_configured === false && ' The AI is not set up on this server yet, so the report goes without them.'}
        </Hint>
        {blocked && <Note>{blocked}</Note>}
      </fieldset>
      <Problem error={error} />
      {dirty && (
        <ActionBar testId="evening-settings-bar">
          <BusyButton type="submit" className="rt-primary" busy={busy === true}>Save evening report</BusyButton>
        </ActionBar>
      )}
    </form>
  );
}

class StaleSettings extends Error {}

/** The card on Retail settings. */
export function EveningSettingsCard() {
  const { me } = useStaff();
  const queryClient = useQueryClient();
  const [reloads, setReloads] = useState(0);
  const read = useQuery({ queryKey: SETTINGS_KEY, queryFn: () => evening.settings() });
  const save = useMutation({
    mutationFn: async (change: EveningSettingsChange) => {
      try {
        return await evening.changeSettings(read.data?.version ?? 0, change);
      } catch (e) {
        if (e instanceof RetailError && e.status === 409) {
          throw new StaleSettings('Someone else changed the evening report since you opened it. The saved values are shown again: check them and save.');
        }
        throw e;
      }
    },
    onSuccess: (next) => queryClient.setQueryData(SETTINGS_KEY, next),
    onError: async (e) => {
      if (!(e instanceof StaleSettings)) return;
      await queryClient.invalidateQueries({ queryKey: SETTINGS_KEY });
      setReloads((n) => n + 1);
    },
    meta: { success: 'Evening report saved' },
  });
  return (
    <section className="rt-card" data-tour="evening-settings">
      {read.isPending && <SkeletonList label="Loading the evening report settings" />}
      <Problem error={read.error} />
      {read.data && (
        <EveningSettingsForm
          key={`${read.data.version ?? 0}-${reloads}`}
          settings={read.data}
          branches={me.branches ?? []}
          mfa={me.mfa_enabled === true}
          busy={save.isPending}
          error={save.error}
          onSave={(change) => save.mutate(change)}
        />
      )}
    </section>
  );
}
