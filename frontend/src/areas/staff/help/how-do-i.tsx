import { Link, useRouterState } from '@tanstack/react-router';
import type { Me } from '../../../api/client';
import { NewDot, useIsNew } from '../../../app/ui/NewBadge';
import { icons } from '../../../components/icons';
import { articleForScreen } from '../../../help/corpus';
import { HELP_FEATURE, HELP_NAME } from '../menu';
import { useAskEnabled } from './ask';
import { useSells } from '../retail/nav';
import { featuresFor } from '../feature-search-state';

// The small "How this page works" link of a screen (issue #598; it was How do I?, one mark away from the page of all the answers, until
// issue #1412): drawn by the staff layout under the breadcrumbs when an article this person
// may read names the page among its screens, and opening that article. Nothing shows on a page with no article.

export function HowDoILink({ pathname, me }: { pathname: string; me: Me }) {
  const article = pathname.startsWith('/staff/help') ? undefined : articleForScreen(pathname, me);
  if (!article) return null;
  return (
    <p className="how-do-i">
      <Link to="/staff/help/$articleId" params={{ articleId: article.id }} aria-label={`How this page works: ${article.title}`} data-tour="how-do-i">
        {icons.help}
        How this page works
      </Link>
    </p>
  );
}

/** The same three ways to help as rows of the account menu, on a phone's list with the one-row bar (issue #1395, ADR-216). */
export function HelpItems({ pathname, me }: { pathname: string; me: Me }) {
  const ask = useAskEnabled();
  const sells = useSells(me);
  const fresh = useIsNew(HELP_FEATURE);
  const article = articleForScreen(pathname, me);
  const name = ask ? screenNameOf(pathname, me, sells) : null;
  return (
    <>
      {article && (
        <Link to="/staff/help/$articleId" params={{ articleId: article.id }} className="btn btn-ghost top-menu-item" aria-label={`How this page works: ${article.title}`} data-tour="how-do-i">
          {icons.help}
          How this page works
        </Link>
      )}
      {name && (
        <Link to="/staff/help" search={{ about: name, screen: pathname.replace(/\/$/, '') } as never} hash="ask" className="btn btn-ghost top-menu-item" data-testid="screen-ask">
          {icons.help}
          {`Ask about ${name}`}
        </Link>
      )}
      <Link to="/staff/help" hash="ask" className="btn btn-ghost top-menu-item" aria-label={fresh ? `${HELP_NAME}, New` : HELP_NAME}>
        {icons.ask}
        {HELP_NAME}
        <NewDot feature={HELP_FEATURE} />
      </Link>
    </>
  );
}

/**
 * The Ask button of a laptop's top bar (issue #603, round 2), next to Search on every staff screen but /staff/help itself; on a phone
 * asking is in the account menu (HelpItems, issue #1412). It says the name of the page it opens, How do I...?, whether Ask BMS is on
 * or off (never Help, which names the top menu's tours sheet, WCAG 3.2.4). It opens /staff/help#ask, where the cursor lands in the question box,
 * and carries the help page's New dot, said as ", New" in its name, until the person has opened it once. Below 1000px only the
 * icon shows, beside the sidebar; its name stays.
 */
export function AskButton() {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const fresh = useIsNew(HELP_FEATURE);
  if (pathname.replace(/\/$/, '') === '/staff/help') return null;
  return (
    <Link to="/staff/help" hash="ask" className="btn btn-ghost btn-icon ask-open" aria-label={fresh ? `${HELP_NAME}, New` : HELP_NAME}>
      {icons.ask}
      <span className="ask-open-word">{HELP_NAME}</span>
      <NewDot feature={HELP_FEATURE} />
    </Link>
  );
}

/**
 * The name feature search gives the screen at this address (Sell, My stock, Margins), when the person may open it; null for a
 * page that is not a screen of its own (a record, a form inside a screen) or one they may not open.
 */
export function screenNameOf(pathname: string, me: Me, sells: boolean): string | null {
  const path = pathname.replace(/\/$/, '') || '/staff';
  return featuresFor(me, { sells, ask: true }).find((f) => f.to === path && !f.search)?.label ?? null;
}

/**
 * The ? of a staff screen's header (issue #1242, ADR-189, FR-HLP-26): while Ask BMS is on, a small question mark beside the
 * link to the screen's article opens Ask with "How do I use <screen>?" in the box and the screen sent with the question, so the answer is about
 * that screen (its article first, else the screen itself). 48px, quiet, no glow; named "Ask about <screen>". Not drawn on the
 * help page itself, nor on a page that is not a screen of feature search.
 */
export function ScreenAsk({ pathname, me }: { pathname: string; me: Me }) {
  const ask = useAskEnabled();
  const sells = useSells(me);
  if (!ask || pathname.startsWith('/staff/help')) return null;
  const name = screenNameOf(pathname, me, sells);
  if (!name) return null;
  const path = pathname.replace(/\/$/, '') || '/staff';
  return (
    <Link
      to="/staff/help"
      search={{ about: name, screen: path } as never}
      hash="ask"
      className="btn btn-ghost btn-icon screen-ask"
      aria-label={`Ask about ${name}`}
      data-testid="screen-ask"
    >
      <span aria-hidden="true">?</span>
    </Link>
  );
}

