import { onlineManager } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { PageTitle } from '../../../app/ui/PageFrame';
import { ListChips, ListFilter, ListHeader, type ListChip } from '../../../app/ui/ListHeader';
import { ReportToolsPlace, ReportToolsSlot } from '../../../app/ui/PeriodPicker';
import { SearchBox } from '../../../app/ui/SearchBox';
import type { LiveSearch } from '../../../app/ui/useLiveSearch';
import { ALL_BRANCHES, branchLabel } from '../../../auth/branch';
import { useIsPhone } from '../../../components/side-menu';
import { NOT_HERE } from '../../../offline/saved-report';
import { useStaff } from '../context';
import { allOf, placesWord } from '../covers-words';
import { AddLink } from '../retail/screen-link';
import { money } from './loan-state';
import { Reach } from '../../../offline/not-the-internet';

// The lender's lists (issue #1404): Loans, Members, Savings, Investments and Collateral drawn alike. On a phone the shared list
// header (ListHeader, ADR-216) holds one search with its Filter button, one row of chips and the column headings, so the rows
// start high; the page's related screens stand under the list and its one action is the round button. On a laptop the search, the
// filters and the links stand over the list as before. A row is the person's name first, then figures in columns under headings,
// with the loan or account number small; the same lines as My stock (.ps-line).

/** The branch chosen at the top, in words, for the header. What a total covers is its own answer's to say (Covers, ui-rules rule 54). */
function useWhere(): string {
  const { me, branch } = useStaff();
  if (branch === ALL_BRANCHES) return allOf(placesWord(me));
  const at = (me.branches ?? []).find((b) => b.id === branch);
  return at ? branchLabel(at) : '';
}

/**
 * What a list may show while its next answer loads: the last answer, but only of the same branch (`at` is the branch's place in the
 * query's key). Another branch never shows the last one's rows or total under its own name, as on My stock. With no internet the next
 * answer does not come, so nothing is kept and the list says so (ListLoading, issue #1731).
 */
export const sameBranch = (branch: string | null, at: number) =>
  <T,>(last: T | undefined, asked: { queryKey: readonly unknown[] } | undefined): T | undefined => (asked?.queryKey[at] === branch && onlineManager.isOnline() ? last : undefined);

/**
 * The rows of every page read so far, each once. A record that moved while someone was paging (a loan just paid) comes again on a
 * later page; that row is the newer, so it stands and the earlier goes.
 */
export function joined<T extends { id?: string }>(pages: readonly { items?: T[] }[] | undefined): T[] {
  const all = (pages ?? []).flatMap((p) => p.items ?? []);
  const last = new Map(all.map((row, i) => [row.id, i]));
  return all.filter((row, i) => row.id === undefined || last.get(row.id) === i);
}

/** While a list has no answer of its own to show: loading, or, with no connection, that it is not on this phone. */
export function ListLoading({ read, what }: { read: { isPending: boolean; fetchStatus: string }; what: string }) {
  if (!read.isPending) return null;
  return read.fetchStatus === 'paused'
    ? <p className="empty-state" role="status"><Reach>{NOT_HERE}</Reach></p>
    : <p className="loading">Loading {what}</p>;
}

/** Read a changed list from its top. */
const toTop = () => window.scrollTo?.(0, 0);

export function LenderList({ id, title, label, placeholder, search, fetching, shown, more, chips, filters, onClear, heads, tour, filterTour, nav, add, exporter, summary, children }: {
  /** The search field's id. */
  id: string;
  title: string;
  label: string;
  placeholder: string;
  search: LiveSearch;
  fetching: boolean;
  shown: number | undefined;
  more: boolean;
  /** Every filter that is on, then the ones used most. */
  chips: ListChip[];
  /** The filters themselves: in the sheet on a phone, over the list on a laptop. */
  filters: ReactNode;
  onClear: () => void;
  heads: string[];
  tour: string;
  /** The tour's name for the filter: the Filter button answers for it on a phone, where the filter itself is in the sheet. */
  filterTour?: string;
  /** The related screens (Collateral, Products): over the list on a laptop, under it on a phone. */
  nav?: ReactNode;
  /** The page's one action. */
  add?: { to: string; label: string; tour?: string };
  exporter?: ReactNode;
  /** A total over the rows, with the branch it covers. */
  summary?: ReactNode;
  children: ReactNode;
}) {
  const phone = useIsPhone();
  const where = useWhere();
  const box = (rest: { placeholder?: string; trailing?: ReactNode }) => (
    <SearchBox id={id} label={label} search={search} fetching={fetching} count={shown} more={more} {...rest} />
  );
  if (!phone) {
    return (
      <main className="rt ln">
        <PageTitle title={title} />
        {nav}
        <form role="search" className="ln-search" data-tour={tour} onSubmit={(e) => { e.preventDefault(); search.flush(); }}>
          {box({})}
          {filters}
        </form>
        {exporter}
        {summary}
        {shown !== 0 && <Heads names={heads} />}
        {children}
        {add && <AddLink to={add.to} label={add.label} tour={add.tour} />}
      </main>
    );
  }
  const tapped = chips.map((c) => ({ ...c, onTap: () => { c.onTap(); toTop(); } }));
  return (
    <main className="rt ln ll">
      <PageTitle title={title} />
      <ReportToolsPlace>
        <ListHeader
          tour={tour}
          search={(
            <form role="search" onSubmit={(e) => { e.preventDefault(); search.flush(); }}>
              {box({
                placeholder,
                trailing: (
                  <ListFilter tour={filterTour} on={chips.filter((c) => c.on).length} done="Show the list" said={shown === undefined ? undefined : `${shown}${more ? ' or more' : ''} shown`} onClear={() => { onClear(); toTop(); }}>
                    <div className="ll-filters" onChange={toTop}>{filters}</div>
                  </ListFilter>
                ),
              })}
            </form>
          )}
          chips={<ListChips chips={tapped} />}
          tools={<ReportToolsSlot />}
          where={where}
          heads={shown !== 0 && <Heads names={heads} />}
        />
        {exporter}
        {summary}
        {children}
      </ReportToolsPlace>
      {nav && <div className="ll-nav">{nav}</div>}
      {add && <AddLink to={add.to} label={add.label} tour={add.tour} />}
    </main>
  );
}

/** The headings of the figures; each row says them again for a screen reader. */
export function Heads({ names }: { names: string[] }) {
  return <div className="ps-headings" data-columns={names.length} aria-hidden="true">{names.map((n) => <span key={n}>{n}</span>)}</div>;
}

/** An amount on one line, its currency small. */
export function Amount({ minor, currency }: { minor: number | undefined; currency: string | undefined }) {
  const text = money(minor, currency);
  const at = text.indexOf(' ');
  return <span className="num ll-amount">{at < 0 ? text : <><small>{text.slice(0, at + 1)}</small>{text.slice(at + 1)}</>}</span>;
}

export interface LenderRow {
  name: ReactNode;
  /** The loan, account or member number, small beside the name. */
  no?: ReactNode;
  /** One figure per heading, in their order; or `words`, one line where the headings do not apply. */
  figures?: ReactNode[];
  words?: ReactNode;
  /** A quiet line under the figures. */
  note?: ReactNode;
}

/** The inside of a row; the caller's link is the whole row (`ps-line ln-item`). */
export function RowBody({ row, heads }: { row: LenderRow; heads: string[] }) {
  return (
    <>
      <span className="ps-name"><span className="ps-title"><strong className="ll-name">{row.name} </strong>{row.no && <span className="ll-no">{row.no} </span>}</span></span>
      {row.figures ? (
        <span className="ps-figures">
          {row.figures.map((f, i) => (
            <span key={heads[i]} className="ps-figure"><span className="ps-figure-name">{heads[i]} </span><span>{f} </span></span>
          ))}
        </span>
      ) : row.words && <span className="ll-words">{row.words}</span>}
      {row.note && <span className="ps-note">{row.note}</span>}
    </>
  );
}

/** The rows of a list, a figure under each of `heads`. `headed` draws the headings here, on a page with no list header of its own. */
export function Rows({ heads, label, tour, headed = false, children }: { heads: string[]; label: string; tour?: string; headed?: boolean; children: ReactNode }) {
  return (
    <>
      {headed && <Heads names={heads} />}
      <ul className="ps-list ll-list" data-columns={heads.length} aria-label={label} data-tour={tour}>{children}</ul>
    </>
  );
}
