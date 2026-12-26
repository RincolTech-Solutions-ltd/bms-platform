import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, createLazyRoute } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { type ApprovalRule, type ApprovalRules, approvalRules } from '../../../api/approval-rules';
import { PageTitle } from '../../../app/ui/PageFrame';
import { SettingRow } from '../../../app/ui/SettingRow';
import { BusyButton } from '../../../app/ui/BusyButton';
import { HeldNote, useClash } from '../../../app/ui/clash';
import { ChangedByOther, ChangedMeanwhile, alreadyIn, useEditForm } from '../../../app/ui/edit-form';
import { useHashSection } from '../../../app/ui/useHashSection';
import { NoAccess } from '../../../app/ui/EmptyState';
import { Hint } from '../../../app/ui/Hint';
import { MoneyInput } from '../../../app/ui/MoneyInput';
import { useSayDone } from '../retail/toast';
import { useStaff } from '../context';
import { type Draft, GENERIC_WAIT, MODULE_TITLES, WHILE_IT_WAITS, changesOf, draftOf, loosens, reviewLines, ruleWords, zeroWords } from './state';
import { Amounts } from '../../../components/Amounts';

// Approval rules (issue #343, ADR-091): which actions of the business need a second person before they happen, and from what amount.
// Lending actions always ask (a licensed lender keeps the second person); retail ones are switches, off unless the business had them
// on. Every change is read back in plain words and confirmed with the administrator's own code or password, then audited.

const MANAGE = 'core.settings.manage';
/** A rule as it is sent: an amount only where the action has one. */
const ruleValue = (type: string, d: Draft): unknown => [d[type]?.on === true, d[type]?.amount ?? 0];
const messageOf = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong. Try again.');

function RuleCard({ rule, draft, busy, onChange }: {
  rule: ApprovalRule;
  draft: Draft;
  busy: boolean;
  onChange: (on: boolean, amount: number | null) => void;
}) {
  const type = rule.action_type ?? '';
  const entry = draft[type] ?? { on: rule.on === true, amount: rule.threshold_minor ?? 0 };
  return (
    <li className="rt-card stack" data-testid={`rule-${type}`} id={`rule-${type}`}>
      {rule.switchable ? (
        <SettingRow title={rule.label} hint="Ask an administrator first" checked={entry.on} disabled={busy} onChange={(e) => onChange(e.target.checked, entry.amount)} />
      ) : (
        <p>
          <strong>{rule.label}</strong> <span className="badge">Always on</span>
        </p>
      )}
      {entry.on && rule.has_amount && (
        <MoneyInput
          id={`rule-${type}-amount`}
          label={`${rule.label} from this amount`}
          valueMinor={entry.amount}
          onChange={(amount) => onChange(entry.on, amount)}
          hint={zeroWords(rule.action_type)}
        />
      )}
      <Hint>{WHILE_IT_WAITS[type] ?? GENERIC_WAIT}</Hint>
    </li>
  );
}

export function ApprovalRulesScreen() {
  const sayDone = useSayDone();
  const { me } = useStaff();
  const queryClient = useQueryClient();
  const allowed = (me.permissions ?? []).includes(MANAGE);
  const read = useQuery({ queryKey: ['approval-rules'], queryFn: approvalRules.get, enabled: allowed });
  // The administrator's edits; until the first one the form shows the saved rules, so a refresh after saving never wipes an edit.
  const [edited, setDraft] = useState<Draft | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [proof, setProof] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One save at a time: a second tap before the first answer must not send a second request.
  const working = useRef(false);

  // The rules as they were at the first edit (issue #1436): what is sent is told against those, with their version, so a rule another
  // administrator changed meanwhile is never put back.
  const form = useEditForm<ApprovalRules>();
  const saved: ApprovalRules | undefined = form.from ?? read.data;
  // A link to one rule (Retail settings' returns Hint, #575) names its row in the hash; the rows exist only once the rules have
  // loaded, so the page scrolls to it then, not on arrival (the helper Set-up's section links use too, issue #783).
  // The row itself takes the focus, not its amount field, so a phone's keyboard never opens over it on arrival.
  useHashSection(saved !== undefined, 'section');
  const draft: Draft | null = edited ?? (saved ? draftOf(saved.rules ?? []) : null);

  // Who needs a second person is permission: where both changed the same rule, the save waits until one is chosen.
  const ruleOf = (type: string) => (saved?.rules ?? []).find((r) => r.action_type === type) ?? { action_type: type };
  const clash = useClash<Draft>({
    id: 'rules', saveId: 'approval-rules-review', value: ruleValue, label: (type) => ruleOf(type).label ?? type,
    words: (type, d) => ruleWords(ruleOf(type), d[type] ?? { on: false, amount: null }, saved?.currency ?? 'UGX'),
  });

  if (!allowed) {
    return (
      <main className="rt ln settings-page" data-tour="approval-rules-page">
        <PageTitle title="Approval rules" />
        <NoAccess />
      </main>
    );
  }

  const rules = saved?.rules ?? [];
  const currency = saved?.currency ?? 'UGX';
  const changes = draft ? changesOf(rules, draft) : [];
  const held = draft !== null && clash.open(draft).length > 0;
  const modules = [...new Set(rules.map((r) => r.module ?? ''))];

  function edit(type: string, on: boolean, amount: number | null) {
    if (!draft || !saved) return;
    if (!form.from) form.open(saved);
    setReviewing(false);
    setDraft({ ...draft, [type]: { on, amount } });
  }

  async function save() {
    if (!saved || !draft || working.current) return;
    working.current = true;
    setBusy(true);
    setError(null);
    try {
      const told = loosens(rules, draft);
      const after = await form.save({
        send: (version) => approvalRules.save(version, changes, me.mfa_enabled ? { totp_code: proof.trim() } : { password: proof }),
        read: approvalRules.get,
        fields: (r) => draftOf(r.rules ?? []),
        already: (r) => alreadyIn(draftOf(rules), draft, draftOf(r.rules ?? []), ruleValue),
        // A code from the authenticator app works once.
        again: me.mfa_enabled !== true,
      }, reviewLines(rules, draft, currency).map((line) => line.replace(/\.$/, '')).join('; '));
      setProof('');
      setReviewing(false);
      form.close();
      clash.clear();
      setDraft(null);
      queryClient.setQueryData(['approval-rules'], after);
      sayDone(told ? 'Rules saved, administrators told' : 'Approval rules saved');
      // Retail settings and the purchasing settings show the returns and order amounts.
      await queryClient.invalidateQueries({ queryKey: ['retail'] });
    } catch (e) {
      setProof('');
      if (e instanceof ChangedByOther) {
        // Said beside the button: what was chosen here stays, over the newest rules.
        if (e.now) setDraft(clash.refuse(draftOf(rules), draft, draftOf((e.now as ApprovalRules).rules ?? [])));
        setReviewing(false);
        void queryClient.invalidateQueries({ queryKey: ['approval-rules'] });
      } else setError(messageOf(e));
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  return (
    <main className="rt ln stack settings-page" data-tour="approval-rules-page">
      <PageTitle title="Approval rules" />
      <p data-tour="approval-rules-intro">Choose which actions need an administrator to approve them first, and from what amount.</p>
      <Hint>
        While an action waits, nothing changes. The person who asked sees it on Approvals and can cancel it. The administrators are told on
        their phones and decide on Approvals. Every change here is recorded with your name.
      </Hint>
      {read.isPending && <p className="loading">Loading the rules</p>}
      {read.isError && (
        <p role="alert" className="alert alert-danger">
          {messageOf(read.error)}
        </p>
      )}
      {draft &&
        modules.map((module) => (
          <section key={module} className="stack" aria-label={MODULE_TITLES[module] ?? module} data-tour={`approval-rules-${module}`}>
            <h2>{MODULE_TITLES[module] ?? module}</h2>
            {module === 'lending' && <p className="hint">A licensed lender keeps a second person on these.</p>}
            <ul className="set-cards">
              {rules
                .filter((r) => r.module === module)
                .map((r) => (
                  <RuleCard key={r.action_type} rule={r} draft={draft} busy={busy} onChange={(on, amount) => edit(r.action_type ?? '', on, amount)} />
                ))}
            </ul>
            {module === 'retail' && (
              <p className="hint" data-testid="below-cost-note">
                Selling below cost is not an approval. Who may do it is set in <Link to="/staff/users">Staff</Link>.
              </p>
            )}
          </section>
        ))}
      {error && (
        <p role="alert" className="alert alert-danger">
          {error}
        </p>
      )}
      {form.refused && !form.refused.fresh && <ChangedMeanwhile name="the approval rules" refused={form.refused} />}
      {draft && !reviewing && clash.notice('the approval rules', draft, (type, entry) => setDraft((d) => ({ ...(d ?? draft), [type]: entry })))}
      {draft && !reviewing && (
        <p className="cluster">
          <button id="approval-rules-review" type="button" /* busy-exempt: opens the review */ className="rt-primary" disabled={busy || held || changes.length === 0} onClick={() => setReviewing(true)} data-tour="approval-rules-save">
            Review and save
          </button>
          {held && <HeldNote id="rules" />}
          {!held && changes.length === 0 && <span className="hint">Nothing has changed yet.</span>}
        </p>
      )}
      {draft && reviewing && (
        <div className="rt-card stack" role="group" aria-label="Check before you save">
          <p>
            <strong>Please check this before you save.</strong>
          </p>
          <ul className="stack">
            {reviewLines(rules, draft, currency).map((line) => (
              <li key={line}><Amounts>{line}</Amounts></li>
            ))}
          </ul>
          {loosens(rules, draft) && <p>The other administrators will be told, because fewer actions will need a second person.</p>}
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
          <p className="cluster">
            <BusyButton type="button" className="rt-primary" busy={busy} notReady={proof.trim() === ''} onClick={() => void save()}>
              Yes, save this
            </BusyButton>
            <button type="button" /* busy-exempt: going back waits for the request */ className="btn-ghost" disabled={busy} onClick={() => setReviewing(false)}>
              Go back
            </button>
          </p>
        </div>
      )}
    </main>
  );
}

export const Route = createLazyRoute('/staff/setup/approvals')({ component: ApprovalRulesScreen });
