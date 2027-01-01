import { QueryClientContext, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { PlacedTitle, ReportToolsPlace } from '../../../app/ui/PeriodPicker';
import { Link, useRouter } from '@tanstack/react-router';
import { useContext, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type FocusEvent, type KeyboardEvent, type ReactNode } from 'react';
import { TOAST_MS, useToast as useToastOf } from './toast';
import { Highlight } from '../../../app/ui/SearchBox';
import { ItemCombobox } from '../../../app/ui/ItemCombobox';
import { useLiveSearch } from '../../../app/ui/useLiveSearch';
import { CountInput, countChangeHandler, countDigits, groupDigitRuns, groupedCount, nextCaretKept } from '../../../app/ui/MoneyInput';
import { SIGN_IN_READ, repeatable, type Me } from '../../../api/client';
import { onSignInPause, signInPause } from '../../../auth/session';
import { readsItselfAgain } from '../../../app/sign-in-back';
import { RETAIL_CURRENCY, RetailError, retail, type BranchRole, type Product } from '../../../api/retail';
import { ALL_BRANCHES, branchLabel } from '../../../auth/branch';
import { Amounts } from '../../../components/Amounts';
import { formatMinor } from '../../../components/money';
import { useStockedBranches } from '../branch-picker';
import { useOptionalStaff, useStaff } from '../context';
import { scanBeside } from './scan-button';
import { ItemPhoto, shownPhoto } from './item-photo';
import { parseCount, qtyString } from './maths';
import { ladderLevels, packsAndPieces, packsAndPiecesMilli, packsAndPiecesProblem, qtyWords, unitWords, type PackSize } from './units-state';
import { plural } from '../../../app/glossary';
import { BRANCH_ROLES, branchesWhere, canSeeCost, canSeeProfit, canUse, capabilityOn, sellingBranches, type RetailScreen } from './permissions';
import { keptWords } from './orders-state';
import { searchPriceWords, useSearchPrices } from './sale-search-prices';
import { stockWarning } from './sale-state';
import { READING_AGAIN } from './item-lines';
import { icons } from '../../../components/icons';
import { copyReadAt, newItemsOf, searchSaved, withAdded } from '../../../offline/catalogue';
import { useCopyFollows } from '../../../offline/copy-follows';
import { itemsScope, useReadingAgain, useStockKnown } from '../../../offline/item-figures';
import { useCatalogue, useOffline, useOnline, useOutbox } from '../../../offline/offline-context';
import { useIsPhone } from '../../../components/side-menu';
import { filterItems, otherNameMatched, warmItems } from '../../../app/ui/itemFilter';
import { RefusedPage, retailOff } from '../switched-off';
import { useReachWords } from '../../../offline/not-the-internet';
import { SavedReportNotice } from '../../../offline/saved-report';

// Shared pieces of the retail screens. Phone first: one column, 44px tap targets, labels on every
// input, a visible focus ring, and state shown in words as well as colour.

export const money = (minor: number): string => formatMinor(minor, RETAIL_CURRENCY);
/** The amount a main button carries (ActionWords, issue #1506): none while there is no amount yet. */
export const buttonAmount = (minor: number | null | undefined): string | undefined => (minor ? money(minor) : undefined);

/**
 * An amount on the screen, always in tabular figures (docs/ui-rules.md rule 8), so amounts in a list or a statement line up digit
 * by digit. Use it wherever an amount is drawn; money() stays for words built as text (a label, a toast, an aria-label).
 */
export function Money({ minor }: { minor: number }) {
  return <span className="num amount"><Amounts>{money(minor)}</Amounts></span>;
}

// The look lives in src/app/ui/retail.css with the shared design tokens (#95). The screens used to
// carry an inline <style> here, which the production CSP (style-src 'self') refuses; this stays as
// a no-op so a screen that still renders it keeps compiling.
export function RetailStyles() {
  return null;
}

export function Note({ children }: { children: ReactNode }) {
  return (
    <p role="note" className="alert alert-info">
      {children}
    </p>
  );
}

/** A success message on the screen (read by assistive technology); the toast of {@link useToast} repeats it for a few seconds. */
export function Success({ children }: { children: ReactNode }) {
  return <p role="status" className="alert alert-success">{children}</p>;
}

/** Where one request stands on Approvals (issue #1811): the id of its row, and the hash of a link to it. */
export const requestAnchor = (approvalId: string): string => `approval-${approvalId}`;

/**
 * What the person who asked sees while a void, a stock correction or an expense waits for an administrator (issue #343, ADR-091
 * decision 9): nothing changed yet, an administrator was told, and the request is on Approvals or My requests, where they can see or cancel it.
 * A neutral note, not a success: the action has not happened. On a record everybody opens (a purchase order, issue #1811) `title`
 * says that it waits, `who` who may approve it, and `see` is the request to open: false for somebody who may not see it.
 * Whoever may not read the approvals finds it on My requests (issue #1850).
 */
export function WaitingForApproval({ what, title = 'Sent for approval.', who = 'Nothing changes until an administrator approves it.', see = true }: { what: string; title?: string; who?: ReactNode; see?: boolean | string }) {
  const mayRead = (useOptionalStaff()?.me.permissions ?? []).includes('core.approvals.read');
  return (
    <div role="status" className="alert alert-info stack" data-testid="approval-waiting">
      <p>
        <strong>{title}</strong> {what} {who}
      </p>
      {see !== false && <Link to={mayRead ? '/staff/approvals' : '/staff/my-requests'} hash={typeof see === 'string' ? requestAnchor(see) : undefined} className="link-row">See it, or cancel it, on {mayRead ? 'Approvals' : 'My requests'}</Link>}
    </div>
  );
}

/**
 * A short toast above the bottom bar (`.toast`), gone after four seconds. It repeats the on-screen
 * success message and is hidden from assistive technology, which already has that message (#146).
 * Render `toast` anywhere in the screen and call `show(text, 'success')` when a save succeeds, or `'info'` when it only waits
 * for an approval.
 */
export function useToast() {
  return useToastOf(TOAST_MS, true);
}

/** The debounce of the shared search hook (#241), kept here for the screens that import it from this file. */
export { createDebouncer } from '../../../app/ui/useLiveSearch';

export const STALE_TEXT = 'This was changed by someone else. The list has been reloaded; please try again.';

/** A row with no version cannot be changed safely: that is a bug in the screen, so say so rather than guess. */
export function requireVersion(version: number | undefined): number {
  if (version === undefined) {
    throw new Error('This row has no version, so it cannot be changed safely. Reload the page and try again.');
  }
  return version;
}

/**
 * A stale version reloads the lists, so the retry carries the new version. Call it once, from a save's onError, never
 * while rendering (issue #1074): from a render it ran again on every keystroke after a 409 and reloaded every retail
 * query each time.
 */
export function reloadIfStale(error: unknown, queryClient: QueryClient): void {
  if (error instanceof RetailError && error.code === 'version_conflict') void queryClient.invalidateQueries({ queryKey: ['retail'] });
}

/** A browser's own words for a connection that dropped: Chrome, Safari (three of them), Firefox and React Native's web view. */
const BROWSER_WORDS = /failed to fetch|load failed|networkerror|network request failed|network connection was lost|internet connection appears to be offline/i;

/**
 * What an error says, in plain words: never the browser's own, such as "Failed to fetch" for a connection that dropped (issue #1407).
 * "Try again" is said only where trying again cannot save twice (a read, or a write with an Idempotency-Key). The API client's own
 * words, such as the app updating or a server that did not answer in time, are left as they are.
 */
export function errorWords(error: unknown): string {
  if (error instanceof TypeError && BROWSER_WORDS.test(error.message)) {
    return repeatable(error)
      ? 'The connection dropped before an answer came back. Check the connection, then try again.'
      : 'The connection dropped, so this may have been saved. Check before you try again.';
  }
  return error instanceof Error ? error.message : 'Something went wrong.';
}

/**
 * Words for a failed change, pure, so it is safe while rendering. A caller in an onError handler may pass the query
 * client to reload a stale list there too ({@link reloadIfStale}); a caller in a render passes none and calls
 * reloadIfStale from its save's onError instead.
 */
export function changeFailureText(error: unknown, queryClient?: QueryClient): string {
  if (queryClient) reloadIfStale(error, queryClient);
  if (error instanceof RetailError && error.code === 'version_conflict') return STALE_TEXT;
  return errorWords(error);
}

/**
 * What went wrong, and `retry` as its Try again under it, so neither is ever there without the other. `what` says first what is not on the
 * page, where nothing else there does.
 */
export function Problem({ error, retry, what }: { error: unknown; retry?: () => void; what?: string }) {
  // While the notice above the page says the sign-in could not be checked, with a Try again of its own, a list that is read again by itself
  // says nothing (issue #1816). Anything else that failed keeps its words and its button.
  const noticeUp = useSyncExternalStore(onSignInPause, signInPause, signInPause) !== null;
  const reads = useContext(QueryClientContext)?.getQueryCache();
  if (!error) return null;
  const words = errorWords(error);
  if (noticeUp && words === SIGN_IN_READ && reads?.getAll().some((q) => q.state.error === error && readsItselfAgain(q))) return null;
  return (
    <>
      <p role="alert" className="alert alert-danger">{what ? `${what} ${words}` : words}</p>
      {retry && <button type="button" onClick={retry}>Try again</button>}
    </>
  );
}

/**
 * True when the server says this is not for the person, or is not there. A part of a page that the person did not ask for is then left
 * out, never a red box under a page that works (issue #1774, docs/ui-rules.md rule 21); any other failure is said by Problem.
 */
export const partLeftOut = (error: unknown): boolean => error instanceof RetailError && (error.status === 403 || error.status === 404);

// The screens that are one form to fill in: they keep the readable width of a form, at the same left edge as every page (issue #1505).
const FORM_SCREENS: ReadonlySet<RetailScreen> = new Set<RetailScreen>([
  'quickAdd', 'restock', 'usage', 'transfer', 'recordSavings', 'recordBanking', 'recordExpense', 'recordWithdrawal', 'recordAdvance', 'repayAdvance', 'shopSetup',
]);

/**
 * The screens with no Saved at line under the title (issue #1864): the reports that say it themselves (ADR-133), and the screens to work on, where
 * the banner says from when the figures are. Past purchases shares its name with the form of Buy stock.
 */
const NO_SAVED_LINE: ReadonlySet<RetailScreen> = new Set<RetailScreen>([...[...FORM_SCREENS].filter((s) => s !== 'restock'), 'creditSales', 'profit', 'salesAnalysis', 'salesHistory', 'cashSummary', 'closeDay', 'sale', 'stocktake', 'products', 'catalogue', 'categories', 'labels', 'orders', 'quotations']);

/**
 * Shows its children only when the session may use the screen; otherwise nothing of the screen. The page and its title are the one
 * frame of every page (PageFrame.tsx, issue #1505): the title is in sight at the same place on a phone and a laptop.
 */
export function Gate({ screen, title, tag, children, head, settings = false }: { screen: RetailScreen; title: string; /** The state of the one record on the page, right after its name (Unpaid, Voided; issue #1509); null while it loads. A record is not a page to fill in, so it has the width of a record. */ tag?: ReactNode; children: ReactNode; /** What stands beside the title: the days, and on a phone Filter (issue #1410). */ head?: ReactNode; /** A settings page: plain rows, and no box inside a card (issue #1412). */ settings?: boolean }) {
  const { me } = useStaff();
  const off = retailOff(me, screen);
  if (off || !canUse(me, screen)) return <RefusedPage title={title} off={off} />;
  return (
    <main className={settings ? 'rt settings-page' : tag === undefined && FORM_SCREENS.has(screen) ? 'rt page-form' : 'rt'}>
      {/* The days and the small icon buttons (Export, Group by) stand beside the title, wherever they are drawn (#1159, #1507). */}
      <ReportToolsPlace>
        <PlacedTitle title={tag ? <>{title} {tag}</> : title}>{head}</PlacedTitle>
        {!NO_SAVED_LINE.has(screen) && <SavedReportNotice report="other" />}
        {children}
      </ReportToolsPlace>
    </main>
  );
}

/**
 * The roles of the branches (ADR-033): undefined while the capability is off, the session cannot read
 * stock, or the read is on its way, and then every branch behaves as before roles existed.
 */
export function useBranchRoles(me: Pick<Me, 'permissions' | 'module_capabilities'>, wanted = true): BranchRole[] | undefined {
  return useBranchRolesRead(me, wanted).roles;
}

/** As {@link useBranchRoles}, with `loading` true while roles it wants are still being read (a failed read counts as read). */
export function useBranchRolesRead(me: Pick<Me, 'permissions' | 'module_capabilities'>, wanted = true): { roles: BranchRole[] | undefined; loading: boolean } {
  const enabled = wanted && capabilityOn(me, 'retail', BRANCH_ROLES) && (me.permissions ?? []).includes('retail.stock.read');
  const roles = useQuery({ queryKey: ['retail', 'branch-roles'], queryFn: () => retail.branchRoles(), enabled, staleTime: 60_000, retry: 1 });
  return { roles: enabled ? roles.data : undefined, loading: enabled && roles.isPending };
}

/** True unless branch roles are on and every branch the session can sell at is a store. `wanted` false skips the branch roles read. */
export function useCanSellAnywhere(me: Me, wanted = true): boolean {
  const roles = useBranchRoles(me, wanted);
  return sellingBranches(branchesWhere(me, 'retail.sale.create'), roles).length > 0;
}

/** The active branch as one concrete branch, or a prompt to choose one. */
export function useSingleBranch(): { branchId: string | null; branchName: string } {
  const { me, branch } = useStaff();
  const found = (me.branches ?? []).find((b) => b.id === branch);
  return { branchId: found?.id ?? null, branchName: branchLabel(found) };
}

/**
 * As {@link useSingleBranch} for a screen that sells, moves or counts goods: a branch that keeps no goods (a head office, #329) is
 * not a branch to work in, so `branchId` is null there and {@link BranchRequired} says so and offers the branches that keep goods.
 */
export function useStockingBranch(): { branchId: string | null; branchName: string } {
  const { me } = useStaff();
  const one = useSingleBranch();
  const found = (me.branches ?? []).find((b) => b.id === one.branchId);
  return found?.stocks_goods === false ? { branchId: null, branchName: one.branchName } : one;
}

/**
 * The branch choice of a read screen: one concrete branch, or "All branches" (#144). The write screens
 * keep using {@link useSingleBranch}.
 */
export function useBranchView(): { all: boolean; branchId: string | null; branchName: string } {
  const { branch } = useStaff();
  const one = useSingleBranch();
  return { all: branch === ALL_BRANCHES, ...one };
}

/** The name of a branch of the session, for a branch id the server sent. */
export function useBranchName(): (id: string | undefined) => string {
  const { me } = useStaff();
  return (id) => branchLabel((me.branches ?? []).find((b) => b.id === id));
}

/** What a report row may say of its own branch (issue #1582): its name and code, and whether it is closed. */
export type NamedBranchRow = { branch_id?: string; branch_name?: string; branch_code?: string; closed?: boolean };

/**
 * A report's branch names (issue #1582): the name the answer gives on its own rows first, since a closed branch (ADR-041) is
 * counted but left out of me.branches, then the user's own list, and at worst "Another shop", never an empty title.
 */
export function useReportBranchName(rows: NamedBranchRow[] | undefined): (id: string | undefined) => string {
  const ofMe = useBranchName();
  const named = new Map<string, string>();
  for (const r of rows ?? []) {
    const label = branchLabel({ name: r.branch_name, code: r.branch_code });
    if (r.branch_id && label && !named.has(r.branch_id)) named.set(r.branch_id, `${label}${r.closed ? ' (closed)' : ''}`);
  }
  return (id) => (id && named.get(id)) || ofMe(id) || 'Another shop';
}

/** The stock of a closed shop is in no total (ADR-041 amendment, issue #1582): how many were left out, one line wherever stock is summed. */
export function ClosedNotCounted({ count }: { count: number | undefined }) {
  if (!count) return null;
  return <p className="hint">{count === 1 ? '1 closed shop with stock is not counted.' : `${count} closed shops with stock are not counted.`}</p>;
}

/** True below 720px, where a wide table gives way to one card per row. Shared with the phone side menu (issue #455). */
export { useIsPhone } from '../../../components/side-menu';

/**
 * Says plainly when the chosen branch holds no stock (#103), with a button for each of the user's
 * branches that does. Shows nothing while that is unknown or for a session without a stock read.
 */
export function NoStockHere({ branchId }: { branchId: string }) {
  const { me, chooseBranch } = useStaff();
  const stocked = useStockedBranches(me);
  if (!stocked.data || stocked.data.includes(branchId)) return null;
  const others = (me.branches ?? []).filter((b) => b.id && stocked.data.includes(b.id));
  return (
    <div role="status" className="alert alert-warning">
      <div className="stack">
        <p>This branch holds no stock. Switch branch?</p>
        {chooseBranch && others.length > 0 && (
          <p className="cluster">
            {others.map((b) => (
              <button key={b.id} type="button" className="btn-sm" onClick={() => chooseBranch(b.id ?? '')}>
                {branchLabel(b)}
              </button>
            ))}
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * Opens the item page (issue #813): what each shop holds of the item and every movement of it. Shown only to whoever may read
 * stock; a full size tap target.
 */
export function ItemPageLink({ productId, name }: { productId?: string; name?: string }) {
  // Nothing outside the staff layout, and a plain link outside a router (a screen test), as NoAccess does.
  const me = useOptionalStaff()?.me;
  const router = useRouter({ warn: false });
  if (!productId || !me || !canUse(me, 'stock')) return null;
  const label = name ? `Open ${name}: stock in each shop and every movement` : undefined;
  return router ? (
    <Link className="btn btn-ghost item-page-link" to="/staff/retail/items/$productId" params={{ productId }} aria-label={label}>
      Open the item
    </Link>
  ) : (
    <a className="btn btn-ghost item-page-link" href={`/staff/retail/items/${encodeURIComponent(productId)}`} aria-label={label}>
      Open the item
    </a>
  );
}

/** The product's category as a small grey label under its name; nothing when the product has none. */
export function CategoryLabel({ category }: { category?: string }) {
  return category ? <span className="hint">{category}</span> : null;
}

/**
 * A screen that writes works on one branch. With "All branches" chosen it offers each of the user's
 * branches where the screen's `permissions` are all held as a button instead of pointing at the Branch
 * box (#144). With no such branch it says so.
 */
export function BranchRequired({ permissions, stocking = false }: { permissions: string[]; stocking?: boolean }) {
  const { me, chooseBranch, branch } = useStaff();
  const branches = (me.branches ?? []).filter(
    (b) => b.id && (!stocking || b.stocks_goods !== false) && permissions.every((p) => branchesWhere(me, p).some((x) => x.id === b.id)),
  );
  // The chosen branch keeps no goods (#329): say so before the list.
  const chosen = stocking ? (me.branches ?? []).find((b) => b.id === branch && b.stocks_goods === false) : undefined;
  if (branches.length === 0) {
    return (
      <div role="note" className="alert alert-info">
        <p>You have no branch where you can do this. Ask an administrator for access.</p>
      </div>
    );
  }
  return (
    <div role="note" className="alert alert-info">
      <div className="stack">
        {chosen && <p><strong>{branchLabel(chosen)}</strong> keeps no goods, so nothing is sold, bought in, moved or counted there.</p>}
        <p>Choose a branch to continue:</p>
        <p className="cluster">
          {branches.map((b) => (
            <button key={b.id} type="button" className="btn-sm" disabled={!chooseBranch} onClick={() => chooseBranch?.(b.id ?? '')}>
              {branchLabel(b)}
            </button>
          ))}
        </p>
      </div>
    </div>
  );
}

export function useProfitAccess(): boolean {
  return canSeeProfit(useStaff().me);
}

/** The buying price of an item, and what the stock cost, may be shown (ADR-247); never a profit, which is {@link useProfitAccess}. */
export function useCostAccess(): boolean {
  return canSeeCost(useStaff().me);
}

/** Issue #815: Out of stock or Only N left as a tinted badge with an icon and the words, never colour alone; nothing otherwise. */
export function StockWarning({ product }: { product: Product }) {
  const words = stockWarning(product);
  if (words === null) return null;
  const out = words === 'Out of stock';
  return (
    <span className={`badge stock-warning ${out ? 'badge-danger' : 'badge-warning'}`} data-testid="stock-warning">
      <span aria-hidden="true">{out ? icons.error : icons.warning}</span>
      {words}
    </span>
  );
}

/** Issue #1286: "Also called ..." under an item found only by one of its other names, so the seller sees why it is there. */
export function AlsoCalled({ product: p, term }: { product: Product; term: string }) {
  const other = otherNameMatched(productTexts(p), p.also_called, term);
  if (other === null) return null;
  return <span className="cb-meta" data-testid="also-called">Also called <Highlight text={other} term={term} /></span>;
}

/** The full screen picker's row (issue #996): name and code, then the price, the stock and Out or Low; no photo and no verb. */
export function PickerRow({ product: p, term, showPrice, showStock, warnStock, again = false, showCategory = false }: { product: Product; term: string; showPrice: boolean; showStock: boolean; warnStock: boolean; /** Its quantity is the one from before a save (issue #1618). */ again?: boolean; /** Count stock, whose sheet is walked shelf by shelf. */ showCategory?: boolean }) {
  const words = !again && (showStock || warnStock) && p.qty !== undefined ? stockWarning(p) : null;
  const inSale = useSearchPrices([p])[0];
  return (
    <span className="cb-text">
      <span className="pr-name"><strong><Highlight text={p.description ?? ''} term={term} /></strong> (<Highlight text={p.code ?? ''} term={term} />)</span>
      <AlsoCalled product={p} term={term} />
      <span className="cb-meta">
        {showCategory && p.category && <span>{p.category}</span>}
        {showPrice && inSale !== undefined && <span className="num"><Amounts>{searchPriceWords(inSale)}</Amounts></span>}
        {showPrice && inSale === undefined && p.sell_minor !== undefined && <Money minor={p.sell_minor} />}
        {showStock && p.qty !== undefined && <span>{p.qty !== undefined && p.qty.startsWith('-') ? `${qtyWords(p.qty, p.unit)} (negative)` : qtyWords(p.qty ?? '0', p.unit)}</span>}
        {again && showStock && p.qty !== undefined && <span>{READING_AGAIN}</span>}
        {words !== null && (
          <span className={`badge stock-warning ${words === 'Out of stock' ? 'badge-danger' : 'badge-warning'}`} data-testid="stock-warning">
            {words === 'Out of stock' ? 'Out' : 'Low'}
          </span>
        )}
      </span>
    </span>
  );
}

/** The same facts as a row of the list under the box on a laptop: the photo, the name and code, then the price and the stock. */
export function PickerOption({ product: p, term, showPrice, showStock, warnStock, again = false, verb }: { product: Product; term: string; showPrice: boolean; showStock: boolean; warnStock: boolean; again?: boolean; verb: string }) {
  const inSale = useSearchPrices([p])[0];
  const price = inSale !== undefined ? searchPriceWords(inSale, ' each') : p.sell_minor !== undefined ? `${money(p.sell_minor)} each` : null;
  const facts = [p.category, showPrice ? price : null].filter(Boolean).join(', ');
  return (
    <>
      <ItemPhoto photoId={shownPhoto(p)} label={p.description ?? ''} size={40} />
      <span className="cb-text">
        <strong><Highlight text={p.description ?? ''} term={term} /></strong> (<Highlight text={p.code ?? ''} term={term} />)
        <AlsoCalled product={p} term={term} />
        <span className="cb-meta">
          <Amounts>{facts}</Amounts>
          {showStock && (
            <>
              {facts && ', '}
              in stock here:{' '}
              {p.qty !== undefined && p.qty.startsWith('-') ? <span className="rt-flag">{qtyWords(p.qty, p.unit)} (negative)</span> : qtyWords(p.qty ?? '0', p.unit)}
              {keptWords(p.qty, p.reserved_qty) && <> ({keptWords(p.qty, p.reserved_qty)})</>}
              {again && `. ${READING_AGAIN}`}
            </>
          )}
        </span>
        {warnStock && !again && <StockWarning product={p} />}
      </span>
      <span className="cb-verb" aria-hidden="true">{verb}</span>
    </>
  );
}

/** Issue #999: the query key of the whole item list; under ['retail', 'products'], so every write that refreshes items refreshes it. */
export const ALL_ITEMS_KEY = ['retail', 'products', 'all-active'] as const;
/** The list is read again when the picker opens if it was read longer ago than this. */
export const ITEMS_FRESH_MS = 2 * 60 * 1000;
/** How long an unused list is kept in memory. */
export const ITEMS_KEPT_MS = 30 * 60 * 1000;
/** The texts of an item the phone's search matches the words in: the name, the code, then the category (the label says all three). */
const productTexts = (p: Product): string[] => [p.description ?? '', p.code ?? '', p.category ?? ''];
/** Issue #1286: the item's other names, matched too but ranked after every match on its own texts. */
export const productOtherNames = (p: Product): readonly string[] | undefined => p.also_called;
/** The list in name order, once, as it is read. */
export const sortedItems = (items: Product[]): Product[] => warmProducts([...items].sort((a, b) => (a.description ?? '').localeCompare(b.description ?? '')));
/** Folds the text of every item now, as the list is read, so the first key typed does not pay for it. */
export const warmProducts = (items: Product[]): Product[] => warmItems(items, productTexts, productOtherNames) as Product[];

type Read = { product: Product; at: number };
/** Each item as this phone last read it from the server, from every search and list still in memory (issue #1508). */
function latestReads(client: QueryClient): Map<string, Read> {
  const out = new Map<string, Read>();
  for (const q of client.getQueryCache().findAll({ queryKey: ['retail', 'products'] })) {
    if (!Array.isArray(q.state.data)) continue;
    const at = q.state.dataUpdatedAt;
    for (const p of q.state.data as Product[]) if (p.id && at > (out.get(p.id)?.at ?? 0)) out.set(p.id, { product: p, at });
  }
  return out;
}
/** The item with the prices of a later read, if there is one; its stock stays that of the branch it was listed for. */
function withLatestPrices(p: Product, readAt: number, latest: Map<string, Read>): Product {
  const later = latest.get(p.id ?? '');
  if (!later || later.at <= readAt) return p;
  const { sell_minor = p.sell_minor, cost_minor = p.cost_minor, packs = p.packs } = later.product;
  return { ...p, sell_minor, cost_minor, packs };
}

/** A search that found nothing: what was typed, and the way to empty the box. */
export type NotFound = { term: string; clear: () => void };

/**
 * Search the catalogue and add an item, each with what `branchId` holds (negative flagged). The
 * sale screen shows the price too; the stock move screen shows the source branch's stock. The matches
 * show only while something is typed and close once one is picked (ItemCombobox, issue #534): there is
 * no browsable list here, the Stock page has the whole list.
 */
export function ProductPicker({ id, branchId, onAdd, showPrice = false, showStock = true, warnStock = false, addLabel = 'Add', label = 'Find an item by name, code or category', onNotFound, offerWhenEmpty, newItems = false, scanBar, live = false }: {
  id: string;
  /**
   * Issue #1508: for a form that writes the price it was given back to the item (Buy stock). Online the item comes from the server, never
   * from the copy on this phone, which may be some minutes old. Offline the newer of the two is used, the list this screen has read or the
   * copy, and an item read later still, in another search, brings its prices.
   */
  live?: boolean;
  /** The id of the form's ScanBar: its scan button stands in this box on a phone (issue #1407). */
  scanBar?: string;
  /**
   * Issue #1055 (ADR-151): offer the new items added on this phone (offline all of them, online those the server has). Only a
   * screen whose route resolves a temporary id may: Sell and Buy stock (review of #1056), Move stock and usage (ADR-154).
   */
  newItems?: boolean;
  /** Issue #815, the sale screen: Out of stock or Only N left on each match. */
  warnStock?: boolean;
  /**
   * Told once a search has found nothing, with what was typed and the way to empty the box, and told null when that is no longer so
   * or the picker goes. The screen draws what it offers (Sell's Add it here, issue #615), so it outlives this picker (issue #1746).
   */
  onNotFound?: (missing: NotFound | null) => void;
  /** The same offer inside the phone's full screen picker, which covers the page (issue #1746); see ItemCombobox. */
  offerWhenEmpty?: (typed: string, close: () => void) => ReactNode;
  /** The box's label; a second picker on a screen has its own, so the two are told apart. */
  label?: string;
  /** Absent for a screen that is about an item and not a branch's stock (the price list editor), which also sets showStock false. */
  branchId?: string;
  /** `readAt`: when the item was read from the server (ms), which may be earlier than the pick when the answer was cached. */
  onAdd: (p: Product, readAt?: number) => void;
  showPrice?: boolean;
  showStock?: boolean;
  addLabel?: string;
}) {
  const reach = useReachWords();
  const search = useLiveSearch();
  const phone = useIsPhone();
  const queryClient = useQueryClient();
  const offline = useOffline();
  const online = useOnline();
  // Issue #999: on a phone the picker lists and filters a whole list held in memory. Where the phone already keeps the branch's
  // items (the offline copy of ADR-067, `offline/catalogue.ts`, refreshed every 15 minutes) that copy is the list, online or off:
  // no second store and no second fetch. A screen with no copy for the branch (Buy stock, damaged or used items, a store) reads the
  // whole list once, when the picker first opens, and keeps it in memory.
  // Issue #1055: on a screen that may name them, the copy with the new items added on this phone; online, only those sent.
  const withNew = useCatalogue(online);
  const catalogue = newItems ? withNew : offline?.catalogue ?? null;
  const outbox = useOutbox();
  const inMemory = live ? queryClient.getQueryState<Product[]>([...ALL_ITEMS_KEY, branchId ?? '']) : undefined;
  const memoryNewer = inMemory?.data !== undefined && inMemory.dataUpdatedAt >= copyReadAt(offline?.catalogue);
  const copy = live && (online || memoryNewer) ? undefined : catalogue?.products[branchId ?? ''];
  // A branch whose copy is legitimately empty is still its list (a full read of the server would only find nothing).
  const fromCopy = phone && copy !== undefined;
  const copyItems = useMemo(() => (fromCopy ? sortedItems(copy) : undefined), [fromCopy, copy]);
  const [opened, setOpened] = useState(false);
  const refreshing = useRef(false);
  const whole = useQuery({
    queryKey: [...ALL_ITEMS_KEY, branchId ?? ''],
    queryFn: ({ signal }) => retail.listAllProducts({ branchId, signal }).then(sortedItems),
    enabled: phone && !fromCopy && opened,
    // A weak connection: one more try of the whole read (a list is whole or fails, never partial), then the server's search per term
    // carries on until the list can be read.
    retry: 1,
    retryDelay: 500,
    staleTime: ITEMS_FRESH_MS,
    gcTime: ITEMS_KEPT_MS,
  });
  useCopyFollows(branchId, fromCopy);
  // A list read whole from the server holds no item added on this phone yet: those show first (issue #1055).
  const wholeData = whole.data;
  const heldAll = useMemo(
    () => copyItems ?? (newItems ? withAdded(wholeData, newItemsOf(outbox.items, wholeData, online)) : wholeData),
    [copyItems, wholeData, outbox.items, newItems, online],
  );
  // Local while the list is held or on its way; the server's search is the way when it could not be read and none is held.
  const local = phone && (heldAll !== undefined || (whole.isPending && opened && online));
  const products = useQuery({
    queryKey: ['retail', 'products', branchId, search.term],
    queryFn: ({ signal }) => retail.listProducts({ query: search.term, branchId, signal }),
    enabled: search.term !== '' && !local,
  });
  const filtered = useMemo(() => (heldAll ? filterItems(heldAll, search.text, productTexts, productOtherNames) : undefined), [heldAll, search.text]);
  const readAt = fromCopy ? Date.parse(offline?.catalogue?.pricesAsOf ?? '') : whole.dataUpdatedAt;
  // The held list can be behind the server (another phone added an item a minute ago). Online, a miss in it is confirmed by one server
  // search before the picker says there is no such item, so a seller is never offered to add an item that already exists.
  const typed = search.text.trim() !== '';
  const missed = local && typed && filtered?.length === 0;
  const confirm = useQuery({
    queryKey: ['retail', 'products', branchId, 'confirm', search.term],
    queryFn: ({ signal }) => retail.listProducts({ query: search.term, branchId, signal }),
    enabled: missed && online && search.term !== '' && !search.pending,
    // Never an old answer: a term asked before is asked again, and until that answer lands nothing is claimed (another phone may
    // have added the item since).
    gcTime: 0,
    staleTime: 0,
  });
  const confirmed = missed && online && !search.pending && !confirm.isFetching && confirm.data !== undefined && search.term !== '' ? confirm.data : undefined;
  const nothing = onNotFound !== undefined && (local ? missed && (!online || (confirmed !== undefined && confirmed.length === 0)) : search.term !== '' && !search.pending && products.data !== undefined && products.data.length === 0);
  // The latest functions are used, and only a change of the answer or of the term tells the screen.
  const tell = useRef(onNotFound);
  const empty = useRef(search.clear);
  useLayoutEffect(() => { tell.current = onNotFound; empty.current = search.clear; });
  useLayoutEffect(() => {
    if (!nothing) return;
    tell.current?.({ term: search.term, clear: () => empty.current() });
    return () => tell.current?.(null);
  }, [nothing, search.term]);
  const saved = offline && !online && search.term !== '' && !local ? searchSaved(catalogue, branchId, search.term) : undefined;
  const results = local ? (missed && online && !confirm.isError ? confirmed : filtered) : search.term === '' ? undefined : saved ?? products.data;
  const resultsAt = saved || fromCopy ? copyReadAt(offline?.catalogue) : local ? whole.dataUpdatedAt : products.dataUpdatedAt;
  // Issue #1618: an item of a long delivery may get no small read of its own, and shows the old number until its list is read.
  const again = useReadingAgain(itemsScope(branchId));
  const known = useStockKnown(branchId);
  const latest = useMemo(() => (live && !online ? latestReads(queryClient) : null), [live, online, queryClient, search.term]);
  return (
    <>
    <ItemCombobox
      id={id}
      label={label}
      search={search}
      local={local}
      // The list is a day's work old at worst on a phone that stays open, so it is read again when the picker opens past 2 minutes.
      onOpen={() => {
        if (!phone) return;
        if (fromCopy) {
          // The copy is refreshed by its own path, and not again while one is on its way (this picker's flag; the offline context also
          // hands any second call the read already on its way).
          if (online && !(Date.now() - readAt <= ITEMS_FRESH_MS) && !refreshing.current) {
            refreshing.current = true;
            void Promise.resolve(offline?.refresh()).finally(() => { refreshing.current = false; });
          }
        } else if (!opened) setOpened(true);
        else if (online && Date.now() - whole.dataUpdatedAt > ITEMS_FRESH_MS) void whole.refetch();
      }}
      // Only the answer to the term in the box: an earlier term's matches are never shown, so never picked.
      // Online, a miss in the held list shows what the server finds for it (none yet: the list says it is loading, never "no match").
      results={latest ? results?.map((p) => withLatestPrices(p, resultsAt, latest)) : results}
      // Waiting only for a term with no answer yet: a background refresh of a cached answer keeps its options in view.
      fetching={local ? false : saved ? false : products.isPending}
      // Offline, an empty search says why (review of #839): the items are only on the phones of people who sell.
      emptyText={missed && online && confirm.isError ? () => 'Could not check the server for this item. Try again when the connection is better.' : saved ? (term) => (offline?.catalogue ? `No item saved on this phone matches "${term}".` : reach('Items are not saved on this phone. Search for items when you are back online.')) : undefined}
      error={local ? undefined : products.isError ? <Problem error={products.error} /> : undefined}
      optionKey={(p) => p.id ?? p.code ?? ''}
      // The time the answer was read from the server (a cached answer keeps its own), for a sale that may be kept on the phone (#769).
      onPick={(p) => onAdd(known(p), (confirmed ? confirm.dataUpdatedAt : local ? readAt : products.dataUpdatedAt) || undefined)}
      fullScreen
      // Only once the server has been asked too, as the offer in the page.
      offerWhenEmpty={nothing ? offerWhenEmpty : undefined}
      beside={scanBeside(scanBar)}
      renderOption={(p, compact) => {
        // The full screen picker (issue #996): a short plain row, the name and code, then the price, the stock and Out or Low.
        if (compact) return <PickerRow product={p} term={search.term} showPrice={showPrice} showStock={showStock} warnStock={warnStock} again={again.has(p.id ?? '')} />;
        return <PickerOption product={p} term={search.term} showPrice={showPrice} showStock={showStock} warnStock={warnStock} again={again.has(p.id ?? '')} verb={addLabel} />;
      }}
    />
    </>
  );
}

/**
 * Issue #650: the quantity of an item with a standard pack on Count stock and Move stock, typed as whole packs and the pieces
 * left, or as pieces alone, with the total in pieces under it before anything is sent. Each box has its own label and is
 * named with the item (`nameId`); the pieces box takes `id`, so a scan, a warning and the cursor find it as before.
 */
export function PacksAndPiecesFields({ id, nameId, unit, pack, packs, pieces, onPacks, onPieces, onBlur, onPiecesKeyDown, totalWord, after, invalid = false }: {
  id: string;
  nameId: string;
  unit: string;
  pack: PackSize & { unit: string };
  /** The packages typed; with every level of a ladder (issue #699), one count per level biggest first, joined by "|". */
  packs: string;
  pieces: string;
  onPacks: (text: string) => void;
  onPieces: (text: string) => void;
  onBlur?: () => void;
  onPiecesKeyDown?: (e: KeyboardEvent<HTMLInputElement>) => void;
  /** "Counted" or "Moving", before the total. */
  totalWord: string;
  /** Shown at the end of the row, such as the 0 button of a count. */
  after?: ReactNode;
  /** The quantity is refused for a reason of its own, such as more than the branch holds: both boxes are marked. */
  invalid?: boolean;
}) {
  const problem = packsAndPiecesProblem(packs, pieces, unit, ladderLevels(pack)?.map((l) => l.unit) ?? pack.unit);
  const total = problem === null ? packsAndPiecesMilli(packs, pieces, pack) : null;
  // Going from one box to the other is not leaving the quantity: a count line moves to Counted items only once both are done.
  const leave = (other: string) => (e: FocusEvent<HTMLInputElement>) => { if (e.relatedTarget?.id !== other) onBlur?.(); };
  // Issue #699 (ADR-107): an item with a ladder is counted with a box for each level, big to small, and the pieces left.
  // JUSTIFICATION-A3: the count of every level is this field's own job, beside its one pack form below.
  const levels = ladderLevels(pack);
  if (levels) {
    const parts = levels.map((_, i) => packs.split('|')[i] ?? '');
    const boxId = (i: number) => (i === 0 ? `${id}-packs` : `${id}-packs-${i}`);
    const others = new Set([id, ...levels.map((_, i) => boxId(i))]);
    const leaveAll = (e: FocusEvent<HTMLInputElement>) => { if (!others.has(e.relatedTarget?.id ?? '')) onBlur?.(); };
    return (
      <>
        <div className="count-entry count-packs count-levels">
          {levels.map((l, i) => (
            <span className="count-part" key={l.unit}>
              <label id={`${boxId(i)}-label`} htmlFor={boxId(i)}>{plural(l.unit)}</label>
              <CountInput id={boxId(i)} inputMode="numeric" value={groupedCount(parts[i] ?? '')} aria-labelledby={`${nameId} ${boxId(i)}-label`}
                aria-invalid={invalid || ((parts[i] ?? '').trim() !== '' && !/^\d+$/.test((parts[i] ?? '').trim()))}
                onChange={(e) => {
                  const input = e.target;
                  const raw = input.value.replace(/\|/g, '');
                  const digits = countDigits(raw, parts[i] ?? '');
                  const next = parts.map((p, j) => (j === i ? digits : p));
                  onPacks(next.every((p) => p.trim() === '') ? '' : next.join('|'));
                  if (digits.includes('.')) return;
                  const at = nextCaretKept(raw, input.selectionStart ?? raw.length, groupDigitRuns(digits));
                  requestAnimationFrame(() => { if (document.activeElement === input) input.setSelectionRange(at, at); });
                }} onBlur={leaveAll}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); document.getElementById(i + 1 < levels.length ? boxId(i + 1) : id)?.focus(); } }} />
            </span>
          ))}
          <span className="count-part">
            <label id={`${id}-label`} htmlFor={id}>{plural(unit)}</label>
            <CountInput id={id} inputMode="decimal" value={groupedCount(pieces)} aria-labelledby={`${nameId} ${id}-label`} aria-describedby={`${id}-total`}
              aria-invalid={invalid || (pieces.trim() !== '' && parseCount(pieces) === null)} onChange={countChangeHandler(pieces, onPieces)} onBlur={leaveAll}
              onKeyDown={onPiecesKeyDown} />
          </span>
          {after}
        </div>
        <p id={`${id}-total`} className="hint count-total" aria-live="polite">
          {total !== null ? `${totalWord} ${packsAndPieces(qtyString(total), unit, pack)}` : 'Type what you counted at every level, big to small. The app adds them up.'}
        </p>
        {problem && <p role="alert" className="rt-flag">{problem}</p>}
      </>
    );
  }
  return (
    <>
      <div className="count-entry count-packs">
        <span className="count-part">
          <label id={`${id}-packs-label`} htmlFor={`${id}-packs`}>{plural(pack.unit)}</label>
          <CountInput id={`${id}-packs`} inputMode="numeric" value={groupedCount(packs)} aria-labelledby={`${nameId} ${id}-packs-label`}
            aria-invalid={invalid || (packs.trim() !== '' && !/^\d+$/.test(packs.trim()))} onChange={countChangeHandler(packs, onPacks)} onBlur={leave(id)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); document.getElementById(id)?.focus(); } }} />
        </span>
        <span className="count-part">
          <label id={`${id}-label`} htmlFor={id}>{plural(unit)}</label>
          <CountInput id={id} inputMode="decimal" value={groupedCount(pieces)} aria-labelledby={`${nameId} ${id}-label`} aria-describedby={`${id}-total`}
            aria-invalid={invalid || (pieces.trim() !== '' && parseCount(pieces) === null)} onChange={countChangeHandler(pieces, onPieces)} onBlur={leave(`${id}-packs`)}
            onKeyDown={onPiecesKeyDown} />
        </span>
        {after}
      </div>
      <p id={`${id}-total`} className="hint count-total" aria-live="polite">
        {total !== null ? `${totalWord} ${packsAndPieces(qtyString(total), unit, pack)}` : `Type the ${unitWords(pack.unit).toLowerCase()} and the ${unitWords(unit).toLowerCase()} left, or all of it in ${unitWords(unit).toLowerCase()}.`}
      </p>
      {problem && <p role="alert" className="rt-flag">{problem}</p>}
    </>
  );
}
