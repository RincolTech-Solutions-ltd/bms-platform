import { Link, useRouter, useRouterState } from '@tanstack/react-router';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { icons } from './icons';

// Breadcrumbs for the staff area. The trail is not a second map of the app: every staff route carries
// a `crumb` label in its static data (app/router.tsx) and the trail is the routes whose path is a
// prefix of the current one, so a new route gets its place by declaring a label. A screen that has
// loaded an entity names the page with useCrumbLabel (a routed detail page) or adds a last crumb with
// useCrumbTail (a detail view inside a screen). Without a provider both hooks do nothing, and the
// label stays the route's generic one, so no request is made for a name.

export type Crumb = { label: string; to?: string; onSelect?: () => void };

const fill = (pattern: string, params: Record<string, string>) =>
  pattern.replace(/\$(\w+)/g, (_, name: string) => encodeURIComponent(params[name] ?? ''));

/** The routes on the way to `fullPath` that have a label, in order, each with its address; `under` is the page's home when that is not its parent address. */
export function trailFor(fullPath: string, params: Record<string, string>, labelAt: (pattern: string) => string | undefined, under?: string): Crumb[] {
  const segments = fullPath.split('/').filter(Boolean);
  const trail: Crumb[] = [];
  for (let i = 1; i <= segments.length; i++) {
    const pattern = `/${segments.slice(0, i).join('/')}`;
    // A page whose home is not where its address says (issue #1412): the pages between its home and itself are left out.
    if (under && i < segments.length && pattern.startsWith(`${under}/`)) continue;
    const label = labelAt(pattern);
    if (label) trail.push({ label, to: fill(pattern, params) });
  }
  return trail;
}

/** The page's own label replaced by the entity's name, and a detail view's crumb added after it. */
export function withExtras(trail: Crumb[], extras: Extras): Crumb[] {
  const items = trail.map((c) => ({ ...c }));
  const last = items[items.length - 1];
  if (last && extras.label) last.label = extras.label;
  if (extras.tail) {
    if (last && extras.tail.onBack) {
      last.onSelect = extras.tail.onBack;
      delete last.to;
    }
    items.push({ label: extras.tail.label });
  }
  return items;
}

type Extras = { label?: string; tail?: { label: string; onBack?: () => void } };
const CrumbContext = createContext<{ extras: Extras; patch: (p: Extras) => void } | null>(null);

/** Holds what the open screen says about its crumbs; drawn once by the staff layout. */
export function CrumbProvider({ children }: { children: ReactNode }) {
  const [extras, setExtras] = useState<Extras>({});
  const patch = useCallback((p: Extras) => setExtras((prev) => ({ ...prev, ...p })), []);
  const value = useMemo(() => ({ extras, patch }), [extras, patch]);
  return <CrumbContext.Provider value={value}>{children}</CrumbContext.Provider>;
}

/** Name this page's crumb after the entity it shows, once the screen has loaded it. */
export function useCrumbLabel(label: string | undefined) {
  const patch = useContext(CrumbContext)?.patch;
  useEffect(() => {
    if (!patch || !label) return;
    patch({ label });
    return () => patch({ label: undefined });
  }, [patch, label]);
}

/** Add a last crumb for a detail view shown inside the screen; `onBack` makes the screen's own crumb a way back to its list. */
export function useCrumbTail(label: string | undefined, onBack?: () => void) {
  const patch = useContext(CrumbContext)?.patch;
  const back = useRef(onBack);
  back.current = onBack;
  const goes = onBack !== undefined;
  useEffect(() => {
    if (!patch || !label) return;
    patch({ tail: { label, onBack: goes ? () => back.current?.() : undefined } });
    return () => patch({ tail: undefined });
  }, [patch, label, goes]);
}

/**
 * The list itself: a nav with an ordered list, the last item the current page. Wide screens show every crumb with a slash between
 * them; a phone shows only a back chevron and "Back to" the parent, with no slash, since the page's own title is the heading under
 * it (CSS, issue #526).
 */
export function Breadcrumbs({ items, besideArrow = false }: { items: Crumb[]; besideArrow?: boolean }) {
  if (items.length < 2) return null;
  const parent = items.length - 2;
  // `besideArrow`: the header's back arrow is on screen (issue #1075), so a phone, which would show only "Back to" the parent,
  // shows no trail at all rather than a second way back next to the arrow (review of 3b52dde). Wide screens keep the trail.
  return (
    <nav aria-label="Breadcrumb" className={besideArrow ? 'breadcrumbs breadcrumbs-beside-arrow' : 'breadcrumbs'}>
      <ol>
        {items.map((c, i) => {
          const current = i === items.length - 1;
          const prefix = i === parent ? <><span className="crumb-chevron" aria-hidden="true">{icons.chevron}</span><span className="crumb-back">Back to </span></> : null;
          return (
            <li key={`${i}-${c.label}`} className={i === parent ? 'crumb-parent' : undefined}>
              {current ? (
                <span aria-current="page" title={c.label}>{c.label}</span>
              ) : c.onSelect ? (
                <button type="button" className="crumb-link" onClick={c.onSelect} title={c.label}>{prefix}<span className="crumb-text">{c.label}</span></button>
              ) : (
                <Link to={(c.to ?? '/staff') as never} activeOptions={{ exact: true }} title={c.label}>{prefix}<span className="crumb-text">{c.label}</span></Link>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/** The trail of the open staff screen, read from the router's route table, with what the screen added to it. */
function useStaffTrail(): Crumb[] {
  const router = useRouter();
  const leaf = useRouterState({ select: (s) => s.matches[s.matches.length - 1] });
  const extras = useContext(CrumbContext)?.extras ?? {};
  return useMemo(() => {
    if (!leaf) return [];
    const route = (router.routesById as Record<string, { fullPath: string } | undefined>)[leaf.routeId];
    const byId = router.routesById as unknown as Record<string, { options: { staticData?: { crumb?: string; under?: string } } } | undefined>;
    const full = (route?.fullPath ?? leaf.pathname).replace(/\/+$/, '') || '/';
    const trail = trailFor(full, leaf.params as Record<string, string>, (p) => byId[p]?.options.staticData?.crumb, byId[full]?.options.staticData?.under);
    // The first page of a section has its own name: Lending holds Loans (issue #1412).
    const own = byId[leaf.routeId]?.options.staticData?.crumb;
    return withExtras(own && trail.length > 0 ? [...trail.slice(0, -1), { ...trail[trail.length - 1]!, label: own }] : trail, extras);
  }, [router, leaf, extras]);
}

/** The crumb just above the open screen: where the header's back arrow goes when there is no earlier step (issue #1075). */
export function useParentCrumb(): Crumb | undefined {
  const items = useStaffTrail();
  return items.length >= 2 ? items[items.length - 2] : undefined;
}

export function StaffBreadcrumbs({ besideArrow = false }: { besideArrow?: boolean }) {
  return <Breadcrumbs items={useStaffTrail()} besideArrow={besideArrow} />;
}
