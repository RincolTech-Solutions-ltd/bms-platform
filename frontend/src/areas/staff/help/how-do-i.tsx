import { Link, useRouterState } from '@tanstack/react-router';
import type { Me } from '../../../api/client';
import { NewDot, useIsNew } from '../../../app/ui/NewBadge';
import { icons } from '../../../components/icons';
import { articleForScreen } from '../../../help/corpus';
import { useHelpSheet } from '../../../tour/host';
import { HELP_FEATURE, HELP_NAME } from '../menu';
import { useAskEnabled } from './ask';
import { useSells } from '../retail/nav';
import { featuresFor } from '../feature-search-state';

// The ways to help of the staff area (issues #598, #603, #1242). A laptop has one help button, in the top bar (HelpButton, issue #1505):
// it opens one sheet with all of them, where there used to be four places that each opened one or two. A phone has the same rows in
// its account menu (issue #1412).

/**
 * The help rows that depend on the page: the help page itself, the article of this page when this person may read one (issue #598),
 * and while Ask BMS is on a question about this screen, "How do I use <screen>?", with the screen sent along so the answer is about it
 * (issue #1242, ADR-189). `sheet`: in the laptop's sheet, which has the help page's own name over it, so its row says what it is for.
 */
export function HelpItems({ pathname, me, sheet = false }: { pathname: string; me: Me; sheet?: boolean }) {
  const ask = useAskEnabled();
  const sells = useSells(me);
  const fresh = useIsNew(HELP_FEATURE);
  const inHelp = pathname.startsWith('/staff/help');
  const article = inHelp ? undefined : articleForScreen(pathname, me);
  const name = ask && !inHelp ? screenNameOf(pathname, me, sells) : null;
  const words = !sheet ? HELP_NAME : ask ? 'Ask a question or find an answer' : 'Find an answer';
  // On the help page already, the address does not change, so the page would not hear it: the cursor goes to the question box from here,
  // once the sheet or the menu has closed and given the focus back (issue #1505).
  const askAgain = () => {
    if (pathname.replace(/\/$/, '') === '/staff/help') requestAnimationFrame(() => document.getElementById('help-q')?.focus());
  };
  const page = (
    <Link to="/staff/help" hash="ask" onClick={askAgain} className="btn btn-ghost top-menu-item" aria-label={fresh ? `${words}, New` : words} data-tour={sheet ? 'help-how-do-i' : undefined}>
      {icons.ask}
      {words}
      <NewDot feature={HELP_FEATURE} />
    </Link>
  );
  return (
    <>
      {sheet && page}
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
      {!sheet && page}
    </>
  );
}

const HELP_PAGES = ['/staff/help', '/staff/feedback'];

/**
 * The one help button of a laptop (issue #1505), at the top right on every staff page. It says How do I...?, the one name of help
 * (issue #1412), and opens a sheet under that name with every way to help: ask a question or find an answer, how this page works, ask
 * about this screen, show me this page, take the tour, and send feedback. It carries the help page's New dot, said as ", New" in its
 * name, until the person has opened that page once, and is lit on the help and feedback pages, which no row of the menu opens. Below
 * 1100px only its icon shows, beside the sidebar; its name stays.
 */
export function HelpButton({ me }: { me: Me }) {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const fresh = useIsNew(HELP_FEATURE);
  const help = useHelpSheet(true, { title: HELP_NAME, ways: <HelpItems pathname={pathname} me={me} sheet /> });
  const here = HELP_PAGES.some((page) => pathname === page || pathname.startsWith(`${page}/`));
  return (
    <>
      <button
        type="button"
        className="btn-ghost help-open"
        aria-haspopup="dialog"
        aria-current={here ? 'page' : undefined}
        aria-label={fresh ? `${HELP_NAME}, New` : HELP_NAME}
        data-tour="help-open"
        data-tour-also="nav-feedback how-do-i"
        onClick={help.open}
      >
        {icons.ask}
        <span className="help-open-word">{HELP_NAME}</span>
        <NewDot feature={HELP_FEATURE} />
      </button>
      {help.sheet}
    </>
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
