import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createLazyRoute } from '@tanstack/react-router';
import { useState } from 'react';
import { businessZone } from '../../../api/retail';
import { advisor, type AdvisorSettings, type AdvisorSettingsChange } from '../../../api/advisor';
import { PageTitle } from '../../../app/ui/PageFrame';
import { BusyButton } from '../../../app/ui/BusyButton';
import { useStaff } from '../context';
import { ASK_STATUS_KEY, useAskStatus } from '../insights/ask-business';
import { SETTINGS_MANAGE } from '../insights/permissions';
import { NoticeText, acceptedAnother, firstNotice, modulesChanged, noticeChanged, settingsClientFor } from './notice';
import { NoAccess } from '../../../app/ui/EmptyState';
import { HelpTip } from '../../../app/ui/HelpTip';
import { SettingRow } from '../../../app/ui/SettingRow';

// The AI assistant's settings (extras slice C3, issue #226; ADR-037; spec 5.2): the switch with the acknowledgement of what is
// sent and where, the two daily caps (a cap of 0 stops every call), and what was used today. Off until a business administrator
// switches it on, and only possible when the platform has named the business. Saved under the version that was read. When the
// notice changes after a business accepted an earlier one (issue #1364, ADR-210), the page shows the new one to accept; the
// assistant stays on meanwhile, and the page says so.

function When({ iso }: { iso: string | null }) {
  if (!iso) return null;
  const d = new Date(iso);
  return <>{Number.isNaN(d.getTime()) ? '' : d.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: businessZone() })}</>;
}

const messageOf = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.');

export function AssistantSwitch({ saved, canManage, busy, error, onChange }: {
  saved: AdvisorSettings;
  canManage: boolean;
  busy: boolean;
  error: string | null;
  onChange: (change: { enabled: boolean; acknowledged_text_version?: string }) => void;
}) {
  const [ticked, setTicked] = useState(false);
  const [opening, setOpening] = useState(false);
  const changed = noticeChanged(saved);
  return (
    <section className="rt-card stack" aria-labelledby="assistant-switch">
      <h2 id="assistant-switch">AI assistant (advisory)</h2>
      <p>
        {saved.enabled && saved.allowed ? <span className="badge badge-success">On</span> : <span className="badge">Off</span>}{' '}
        {saved.enabled && saved.allowed
          ? 'A summary of your business figures is made each morning. It only advises and changes nothing.'
          : 'Off. The assistant sends nothing.'}
      </p>
      {!saved.allowed && <p role="note" className="alert alert-info">The AI assistant is an add-on to your plan. The platform has not opened it for your business yet. Ask the platform operator to switch it on.</p>}
      {saved.allowed && !saved.provider_configured && <p role="note" className="alert alert-info">No provider is set up on the platform, so the automatic summary is shown.</p>}
      {saved.enabled && saved.acknowledged_at && !changed && (
        <p className="hint">{acceptedAnother(saved) ? 'An earlier notice' : 'The notice'} was accepted on <When iso={saved.acknowledged_at} />.</p>
      )}
      {saved.enabled && !changed && (
        <NoticeText notice={saved.acknowledgement} />
      )}
      {changed && (
        <form
          aria-label="Accept the new notice"
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            if (canManage && ticked && !busy) onChange({ enabled: true, acknowledged_text_version: saved.acknowledgement.text_version });
          }}
        >
          <p role="note" className="alert alert-info">
            <span>
              {modulesChanged(saved) ? 'This notice is for the parts of BMS your business uses now.' : 'This notice is new.'} Your business accepted an earlier one{saved.acknowledged_at && <> on <When iso={saved.acknowledged_at} /></>}
              {firstNotice(saved.acknowledged_text_version) ? ', which did not say everything that is sent' : ''}.
              {' '}The assistant is still on. {canManage ? 'Read the new notice and accept it, or switch the assistant off.' : 'A business administrator has to read it and accept it.'}
            </span>
          </p>
          <NoticeText notice={saved.acknowledgement} />
          {canManage && (
            <>
              <SettingRow title="I have read this and accept it for my business" checked={ticked} onChange={(e) => setTicked(e.target.checked)} />
              <p>
                <BusyButton type="submit" className="rt-primary" busy={busy} disabled={!ticked}>Accept the new notice</BusyButton>
              </p>
            </>
          )}
        </form>
      )}
      {error && <p role="alert" className="alert alert-danger">{error}</p>}
      {canManage && saved.enabled && (
        <p>
          <BusyButton type="button" className="btn-ghost" busy={busy} onClick={() => onChange({ enabled: false })}>Switch the assistant off</BusyButton>
        </p>
      )}
      {canManage && !saved.enabled && saved.allowed && !opening && (
        <p><button type="button" className="rt-primary" onClick={() => setOpening(true)}>Switch the assistant on</button></p>
      )}
      {canManage && !saved.enabled && saved.allowed && opening && (
        <form
          aria-label="Switch the assistant on"
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            if (ticked && !busy) onChange({ enabled: true, acknowledged_text_version: saved.acknowledgement.text_version });
          }}
        >
          <NoticeText notice={saved.acknowledgement} />
          <SettingRow title="I have read this and accept it for my business" checked={ticked} onChange={(e) => setTicked(e.target.checked)} />
          <p className="cluster">
            <BusyButton type="submit" className="rt-primary" busy={busy} disabled={!ticked}>Switch the assistant on</BusyButton>
            <button type="button" /* busy-exempt: not now waits for the request */ className="btn-ghost" disabled={busy} onClick={() => { setOpening(false); setTicked(false); }}>Not now</button>
          </p>
        </form>
      )}
      {!canManage && <p className="hint">Only a business administrator can switch the assistant on or off.</p>}
    </section>
  );
}

/**
 * The daily limit. A lender's questions have an allowance of their own, so for them the questions used and left are told: "0 tokens"
 * after a morning of questions read as if none had been asked. While the assistant is off, or a new notice waits, that is the one brand button (rule 3, issue #798), so Save the limit is plain. */
export function AssistantCaps({ saved, asked, busy, error, onSave }: { saved: AdvisorSettings; asked?: { used: number; left: number } | null; busy: boolean; error: string | null; onSave: (tokens: number) => void }) {
  const [tokens, setTokens] = useState(String(saved.daily_token_cap));
  const valid = /^\d{1,9}$/.test(tokens.trim());
  return (
    <section className="rt-card stack" aria-labelledby="assistant-caps">
      <h2 id="assistant-caps">Daily limit</h2>
      {asked ? (
        <>
          <p>{`Questions to Ask your business today: ${asked.used} used, ${asked.left} left.`}</p>
          <p className="hint">This limit is for Explain this only; 0 stops it.</p>
        </>
      ) : (
        <p className="hint">
          Used today: {saved.tokens_used_today.toLocaleString('en-GB')} tokens. When the limit is reached the automatic summary is
          shown. 0 stops every call.
        </p>
      )}
      <form
        className="stack"
        aria-label="Daily limit"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid && !busy) onSave(Number(tokens.trim()));
        }}
      >
        <div className="help-tip-heading"><label htmlFor="assistant-token-cap">{asked ? 'Most that Explain this may use in a day' : 'Most the assistant may use in a day'}</label> <HelpTip tip="tokensADay" /></div>
        <input id="assistant-token-cap" inputMode="numeric" value={tokens} onChange={(e) => setTokens(e.target.value)} aria-invalid={!valid} />
        {!valid && <p role="alert" className="field-error">Use a whole number, 0 or more.</p>}
        {error && <p role="alert" className="alert alert-danger">{error}</p>}
        <p><BusyButton type="submit" className={saved.enabled && !noticeChanged(saved) ? 'rt-primary' : undefined} busy={busy} notReady={!valid}>Save the limit</BusyButton></p>
      </form>
    </section>
  );
}

export function AssistantSettingsPage() {
  const { me } = useStaff();
  const queryClient = useQueryClient();
  const side = settingsClientFor(me);
  const query = useQuery({
    queryKey: side?.key ?? ['advisor', 'settings'],
    queryFn: () => (side ? side.client.settings() : advisor.settings()),
    enabled: side !== null,
  });
  // Only a lender is offered questions; a shop's page has no such line.
  const ask = useAskStatus((me.modules ?? []).includes('lending')).status.data;
  const asked = ask && ask.used !== undefined && (ask.on || ask.reason === 'daily_limit' || ask.reason === 'unavailable') ? { used: ask.used, left: ask.left } : null;
  const save = useMutation({
    mutationFn: (change: AdvisorSettingsChange) => (side ?? { client: advisor }).client.changeSettings(query.data?.version ?? 0, change),
    onSuccess: (saved) => {
      queryClient.setQueryData(side?.key ?? ['advisor', 'settings'], saved);
      void queryClient.invalidateQueries({ queryKey: ['advisor', 'brief'] });
      // Accepted: the box of Ask your business opens at once, and closes with the switch.
      void queryClient.invalidateQueries({ queryKey: ASK_STATUS_KEY });
      void queryClient.invalidateQueries({ queryKey: ['retail', 'advisor', 'brief'] });
    },
    onError: () => void queryClient.invalidateQueries({ queryKey: side?.key ?? ['advisor', 'settings'] }),
    meta: { success: 'Assistant settings saved', what: 'The change to the assistant settings' },
  });
  if (side === null) {
    return (
      <main className="rt ln settings-page">
        <PageTitle title="AI assistant" />
        <NoAccess />
      </main>
    );
  }
  const saved = query.data;
  return (
    <main className="rt ln stack settings-page">
      <PageTitle title="AI assistant" />
      {query.error && <p role="alert" className="alert alert-danger">{messageOf(query.error)}</p>}
      {!saved && !query.error && <p className="loading">Loading</p>}
      <div data-tour="assistant-switch">
        {saved && (
          <AssistantSwitch
            key={saved.acknowledgement.text_version + String(saved.enabled)}
            saved={saved}
            canManage={(me.permissions ?? []).includes(SETTINGS_MANAGE)}
            busy={save.isPending}
            error={save.error ? messageOf(save.error) : null}
            onChange={(change) => save.mutate(change)}
          />
        )}
      </div>
      <div data-tour="assistant-caps">
        {saved && (
          <AssistantCaps
            key={saved.version}
            saved={saved}
            asked={asked}
            busy={save.isPending}
            error={save.error ? messageOf(save.error) : null}
            onSave={(tokens) => save.mutate({ daily_token_cap: tokens })}
          />
        )}
      </div>
    </main>
  );
}

export const Route = createLazyRoute('/staff/assistant')({ component: AssistantSettingsPage });
