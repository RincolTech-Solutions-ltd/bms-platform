import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { advisor, type AdvisorAcknowledgement, type AdvisorSettings } from '../../../api/advisor';
import type { Me } from '../../../api/client';
import { retailAdvisor } from '../../../api/retail-advisor';
import { SETTINGS_MANAGE, canConfigureAdvisor } from '../insights/permissions';
import { canConfigureRetailAdvisor } from '../retail/advisor-card';

// The notice of what the AI assistant sends, after it changed (issue #1364, ADR-209). A business that accepted an earlier notice
// is told on Home and on the assistant's own page; the assistant is never stopped for it, so nobody loses it without a word.

/**
 * The client of the settings the session may configure: the lending assistant's, else a shop's (issue #422). Both read and write
 * the same switch and caps of the business, so a business with both modules has one setting.
 */
export function settingsClientFor(me: Parameters<typeof canConfigureAdvisor>[0]) {
  const lendingSide = { client: advisor, key: ['advisor', 'settings'] };
  const retailSide = { client: retailAdvisor, key: ['retail', 'advisor', 'settings'] };
  // The module first (review of #735): a business without lending always reads the shop settings and sees the shop notice,
  // whatever lending permission a role still carries; a business without retail always reads the lending ones.
  const modules = me.modules;
  if (modules && !modules.includes('lending')) return canConfigureRetailAdvisor(me) ? retailSide : null;
  if (modules && !modules.includes('retail')) return canConfigureAdvisor(me) ? lendingSide : null;
  if (canConfigureAdvisor(me)) return lendingSide;
  if (canConfigureRetailAdvisor(me)) return retailSide;
  return null;
}

/**
 * True while the assistant is on under an earlier notice than the one the server shows now. The record holds the version accepted
 * and a digest of its text (`assistant-2-shop+1a2b3c`); the server raises the version with every change of wording.
 */
export function noticeChanged(saved: Pick<AdvisorSettings, 'enabled' | 'acknowledged_text_version' | 'acknowledgement'>): boolean {
  const accepted = saved.acknowledged_text_version;
  return saved.enabled && !!accepted && accepted.split('+')[0] !== saved.acknowledgement.text_version;
}

/** The first notices (`advisor-1`, `retail-advisor-1`) did not say everything that was sent; the page says so plainly. */
export const firstNotice = (accepted: string | null): boolean => /^(retail-)?advisor-1(\+|$)/.test(accepted ?? '');

/**
 * The notice: the short part always on the screen, and the full list under a native disclosure, which the keyboard opens and a
 * screen reader announces as open or closed. Accepting covers both parts.
 */
export function NoticeText({ notice }: { notice: AdvisorAcknowledgement }) {
  return (
    <div className="ai-notice" data-testid="assistant-notice">
      <p className="pre-line">{notice.short_text}</p>
      <details>
        <summary>See everything that is sent</summary>
        <p className="pre-line">{notice.text}</p>
      </details>
    </div>
  );
}

/** One line on Home for whoever may accept the notice, only while a new one waits. A failed read says nothing here. */
export function NewNoticeLine({ me }: { me: Me }) {
  const side = (me.permissions ?? []).includes(SETTINGS_MANAGE) ? settingsClientFor(me) : null;
  const query = useQuery({
    queryKey: side?.key ?? ['advisor', 'settings'],
    queryFn: () => (side?.client ?? advisor).settings(),
    enabled: side !== null,
    staleTime: 5 * 60_000,
    retry: false,
  });
  if (side === null || !query.data || !noticeChanged(query.data)) return null;
  return (
    <div role="note" className="alert alert-info">
      <span>There is a new notice about what the AI assistant sends. The assistant is still on.</span>
      <Link className="btn btn-sm" to="/staff/assistant">Read it</Link>
    </div>
  );
}
