import { Link, useRouterState } from '@tanstack/react-router';
import { PageFrame } from './ui/PageFrame';

// An address that has no page (issue #1515): a mistyped link, or one from an older version of the app. The person reads what happened and
// has one way on. In the staff area it stands under the area's own bar and menu, as any page does.

const WORDS = 'The link may be old or typed wrong. Nothing you saved is lost.';

export function NotFound() {
  const path = useRouterState({ select: (state) => state.location.pathname });
  if (/^\/staff(\/|$)/.test(path)) {
    return (
      <PageFrame title="This page is not here">
        <p>{WORDS}</p>
        <p>
          <Link to="/staff" className="btn btn-primary">Go to Home</Link>
        </p>
      </PageFrame>
    );
  }
  return (
    <main className="card auth-card stack">
      <h1>This page is not here</h1>
      <p>{WORDS}</p>
      <p>
        <Link to={/^\/platform\//.test(path) ? '/platform' : '/'} className="btn btn-primary btn-lg btn-block">Go to the first page</Link>
      </p>
    </main>
  );
}
