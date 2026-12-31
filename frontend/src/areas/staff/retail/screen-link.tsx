import { Link, useRouter } from '@tanstack/react-router';
import { useCallback, useEffect, useSyncExternalStore, type MouseEvent, type ReactNode } from 'react';
import type { Me } from '../../../api/client';
import type { ChoiceAdd } from '../../../app/ui/EmptyChoice';
import { useOptionalStaff, useStaff } from '../context';
import { canOpenAccount, canUse, type RetailScreen } from './permissions';
import { RowChevron } from '../../../app/ui/ListRow';
import { ActionBar } from '../../../app/ui/ActionBar';
import { DRILL_PARAM, overlayOpen, readParam, viewParams, writeParams } from '../../../app/back';

// A link to another retail screen, drawn only for a session that may open it (issue #336). `to` is a route of the retail area,
// `search` the query string some screens read, `tour` the optional data-tour anchor of a page tour step. A related screen is a
// row with a chevron; an `action` (Record an expense) is a button in the brand fill (issue #526): never an underlined word. A
// `step` of a Next row (issue #700) is a plain full size button; `onClick` runs before it opens (a branch switch), and may keep it from opening.
export function ScreenLink({ screen, to, search, children, label, tour, action = false, step = false, onClick }: { screen: RetailScreen; to: string; search?: Record<string, string>; children: ReactNode; label?: string; tour?: string; action?: boolean; step?: boolean; onClick?: (event: MouseEvent<HTMLAnchorElement>) => void }) {
  const { me } = useStaff();
  if (!canUse(me, screen)) return null;
  const button = action || step;
  return (
    <Link className={action ? 'btn btn-primary' : step ? 'btn' : 'link-row'} to={to as never} {...(search ? { search: search as never } : {})} aria-label={label} data-tour={tour} onClick={onClick}>
      {children}
      {!button && <RowChevron />}
    </Link>
  );
}

/**
 * The main button of a list or report page (issues #1142, #1506, ADR-169, ADR-229): it opens the entry form's own page from the same bar at
 * the bottom as Save on a form, saying in words what it adds ("Add expense"). Drawn only for a session that may open the form.
 */
export function AddButton({ screen, to, search, label, tour, holds }: { screen: RetailScreen; to: string; /** What the form starts from. */ search?: Record<string, string>; label: string; tour?: string; holds?: string }) {
  const { me } = useStaff();
  return canUse(me, screen) ? <AddLink to={to} search={search} label={label} tour={tour} holds={holds} /> : null;
}

/** The button itself, for a page that has already decided the person may add (the lender's lists, issue #1404). */
export function AddLink({ to, search, label, tour, holds }: { to: string; search?: Record<string, string>; label: string; tour?: string; holds?: string }) {
  return <ActionBar><Link className="btn rt-primary" to={to as never} {...(search ? { search: search as never } : {})} data-tour={tour} data-tour-also={holds}>{label}</Link></ActionBar>;
}

/** The same button where the form opens on the page itself (issue #1402). `holds` names the other ways in that a tour points at. */
export function AddHere({ label, onClick, tour, holds, disabled }: { label: string; onClick: () => void; tour?: string; holds?: string; disabled?: boolean }) {
  return <ActionBar><button type="button" className="rt-primary" data-tour={tour} data-tour-also={holds} disabled={disabled} onClick={onClick}>{label}</button></ActionBar>;
}

/**
 * A sale number that opens that sale (issue #336): the sale's own page `/staff/retail/sales/<id>` for a person who may read
 * sales, else Credit sales with `?sale=<id>` with `credit` (a credit sale, or a row that may be one, such as a credit note:
 * Credit sales opens any sale by its id), else the number as plain text. Both addresses are stable, so they can be shared.
 */
export function SaleLink({ saleId, credit = false, children }: { saleId: string | undefined; credit?: boolean; children: ReactNode }) {
  const staff = useOptionalStaff();
  const router = useRouter({ warn: false });
  const me = staff?.me;
  if (!saleId || !me || !router) return <>{children}</>;
  if (canUse(me, 'salesHistory')) return <Link className="figure-link" to="/staff/retail/sales/$saleId" params={{ saleId }}>{children}</Link>;
  if (credit && canUse(me, 'creditSales')) return <Link className="figure-link" to="/staff/retail/credit-sales" search={{ sale: saleId } as never}>{children}</Link>;
  return <>{children}</>;
}

/**
 * A buyer's name that opens the buyer's account `/staff/retail/accounts/<id>` (issue #936): only for a buyer with a customer
 * record and a session that may open accounts (`canOpenAccount`, the account page's own test, so it never leads to a refusal).
 * A buyer with no record, a session that may not, or a render outside a router: the name as plain text.
 */
export function BuyerLink({ customerId, children }: { customerId: string | undefined; children: ReactNode }) {
  if (!useBuyerOpens()(customerId) || !customerId) return <>{children}</>;
  return <Link className="figure-link" to="/staff/retail/accounts/$customerId" params={{ customerId }}>{children}</Link>;
}

/** Whether `BuyerLink` draws a link for a buyer here, so a line is a `.target-line` only while it holds a target (issue #936). */
export function useBuyerOpens(): (customerId: string | undefined) => boolean {
  const me = useOptionalStaff()?.me;
  const router = useRouter({ warn: false });
  return (customerId) => Boolean(customerId && me && router && canOpenAccount(me));
}

/**
 * An item name that opens the item page (issue #336, #813): its stock in each shop and every movement of it. With `branch` the
 * page starts on that shop's movements. Plain text for a session that may not read stock, or outside a router.
 */
export function ItemLink({ productId, branch, children }: { productId: string | undefined; branch?: string; children: ReactNode }) {
  const me = useOptionalStaff()?.me;
  const router = useRouter({ warn: false });
  if (!productId || !me || !router || !canUse(me, 'stock')) return <>{children}</>;
  return <Link className="figure-link" to="/staff/retail/items/$productId" params={{ productId }} search={{ branch }}>{children}</Link>;
}

/**
 * A branch name that opens the branch page (issue #336): what the branch is, and its stock, usage and moves. Plain text for a
 * session that may not read stock, for a branch this person does not work at (the page would only refuse), or outside a router.
 */
export function BranchLink({ branchId, children }: { branchId: string | undefined; children: ReactNode }) {
  const me = useOptionalStaff()?.me;
  const router = useRouter({ warn: false });
  const works = (me?.branches ?? []).some((b) => b.id === branchId);
  if (!branchId || !me || !router || !works || !canUse(me, 'stock')) return <>{children}</>;
  return <Link className="figure-link" to="/staff/retail/branches/$branchId" params={{ branchId }}>{children}</Link>;
}

const NO_SEARCH: Record<string, unknown> = {};

/** A text as the router writes it in the address: one that would read as a number or other JSON stands in quotes. */
function asRouterText(value: string): string {
  try {
    JSON.parse(value);
    return JSON.stringify(value);
  } catch {
    return value;
  }
}

/**
 * The query of the address a screen was opened with (issue #336: `?sale=`, `?item=`, `?branch=`) and a way to change it. Outside
 * a router (a test that draws one screen alone) `routed` is false, the query is empty and `go` does nothing, so the screen keeps
 * its own state as before.
 */
export function useAddress(): { routed: boolean; search: Record<string, unknown>; go: (to: string, search: Record<string, string>, replace?: boolean) => void } {
  const router = useRouter({ warn: false });
  const read = () => (router ? (router.state.location.search as Record<string, unknown>) : NO_SEARCH);
  // The same read serves a static render (the page tour tests draw screens to a string).
  const search = useSyncExternalStore((changed) => (router ? router.subscribe('onResolved', changed) : () => undefined), read, read);
  // Issue #1075 (review of b292d9a): a write to the screen's own address keeps the views open on it (the drill-down level,
  // a tab, a filter: back.tsx viewParams), so a period, a branch or an opened sale never drops them; another screen starts
  // without them.
  const go = useCallback((to: string, next: Record<string, string>, replace = false) => {
    const here = (path: string) => path.replace(/\/+$/, '') || '/';
    const kept: Record<string, unknown> = {};
    if (here(to) === here(window.location.pathname)) {
      for (const name of viewParams()) {
        const raw = readParam(name);
        if (raw === null || name in next) continue;
        if (name !== DRILL_PARAM) kept[name] = raw;
        else {
          // A cut or hand typed level is dropped here, never thrown (review of 3b52dde): the screen then opens at the top.
          try {
            kept[name] = JSON.parse(raw) as unknown;
          } catch {
            /* not kept */
          }
        }
      }
    }
    // Written while a sheet's own step is current (days chosen in the days sheet, issue #1507), the router would put the new
    // address in place of the sheet's step and leave the old one under it, where Back lands: written in place instead, so the
    // screen's own step takes it as soon as the sheet's is off (back.tsx underOverlay).
    if (router && replace && overlayOpen() && here(to) === here(window.location.pathname)) {
      const changes: Record<string, string | null> = {};
      for (const name of new URLSearchParams(window.location.search).keys()) if (!(name in kept)) changes[name] = null;
      for (const [name, value] of Object.entries(next)) changes[name] = asRouterText(value);
      writeParams(changes, false);
      return;
    }
    void router?.navigate({ to, search: { ...kept, ...next } as never, replace });
  }, [router]);
  return { routed: router !== undefined && router !== null, search, go };
}

/**
 * `?branch=<id>` on a screen that shows the branch in use (Stock, issue #336; Past usage and damage, issue #798): switches to that
 * branch once, when this person works there, then rewrites the address to `path` with `keep`. Returns the branch asked for that
 * this person cannot switch to, so the screen can say so, never dropping it in silence.
 */
export function useBranchFromAddress(branch: string | undefined, go: ReturnType<typeof useAddress>['go'], path: string, keep: Record<string, string> = {}): string | null {
  const { me, branch: current, chooseBranch } = useStaff();
  const known = branch !== undefined && chooseBranch !== undefined && (me.branches ?? []).some((b) => b.id === branch);
  const kept = JSON.stringify(keep);
  useEffect(() => {
    if (branch === undefined || !known) return;
    if (branch !== current) chooseBranch?.(branch);
    go(path, JSON.parse(kept) as Record<string, string>, true);
  }, [branch, known, current, chooseBranch, go, path, kept]);
  return branch !== undefined && !known ? branch : null;
}

/** The way an empty choice (issue #619) adds what is missing on another screen, which comes back once it is added: only for a session that may open it. */
export function addOn(me: Me, screen: RetailScreen, label: string, to: string): ChoiceAdd<never> | null {
  return canUse(me, screen) ? { label, to } : null;
}
