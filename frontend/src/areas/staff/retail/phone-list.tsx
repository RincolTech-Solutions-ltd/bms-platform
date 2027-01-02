import { Link, useRouterState } from '@tanstack/react-router';
import { useEffect, useRef, type ReactNode } from 'react';
import { ListChips, ListFilter, ListHeader, type ListChip } from '../../../app/ui/ListHeader';
import { RowChevron } from '../../../app/ui/ListRow';
import { ReportToolsSlot } from '../../../app/ui/PeriodPicker';
import { SearchBox } from '../../../app/ui/SearchBox';
import type { LiveSearch } from '../../../app/ui/useLiveSearch';
import { Loading } from '../../../components/states';
import { waiting } from '../../../offline/outbox';
import { useOnline, useOutbox } from '../../../offline/offline-context';
import { useStaff } from '../context';
import { allOf, placesWord } from '../covers-words';
import { alwaysCovers } from '../page-scope';
import { money } from './ui';
import { Reach } from '../../../offline/not-the-internet';

// What the lists under ListHeader share on a phone (issues #1395 and #1402, ADR-216).

/** The line over the headings while the top bar is away: the shop on screen, and what the bar would say is wrong. */
export function ShopNow({ name }: { name: string }) {
  const online = useOnline();
  const outbox = useOutbox();
  const waits = waiting(outbox.items, outbox.formHeld).length;
  return <>{[name, !online && 'Offline', waits > 0 && `${waits} waiting to sync`].filter(Boolean).join(' · ')}</>;
}

/** A list changed by a filter is read from its top, never from the middle the last one was left at. */
export const toTop = () => window.scrollTo(0, 0);

/** On a phone the search stays in reach far down the list; what it finds is read from the top. */
export function useTopOnSearch(term: string, phone: boolean): void {
  const sought = useRef(term);
  useEffect(() => {
    if (sought.current === term) return;
    sought.current = term;
    if (phone) toTop();
  }, [term, phone]);
}

/** Keeps the last answer while a filter's own comes, but never across shops: the new shop's name would stand over the old one's lines. */
export const keepWithin = (at: number, shop: unknown) => <T,>(last: T | undefined, asked: { queryKey: readonly unknown[] } | undefined): T | undefined => (asked?.queryKey[at] === shop ? last : undefined);

/** A choice of one among a few, each a chip that a second tap takes off (`none`). */
export function chipsFor<T extends string>(options: readonly { value: T; label: string; count?: number }[], chosen: T, none: T, choose: (value: T) => void): ListChip[] {
  return options.map((o) => ({ key: o.value, label: o.label, count: o.count, on: chosen === o.value, onTap: () => { choose(chosen === o.value ? none : o.value); toTop(); } }));
}

/**
 * The header of a list of records on a phone (issue #1402): the search, the chips, Export at their end, and the three headings over
 * RecordLines. `filter` is what more there is to choose than the chips show, in the Filter sheet.
 */
export function RecordHeader({ id, label, nouns: [one, many], search, fetching, count, more, chips, filter, where, heads, tour, holds }: {
  id: string;
  label: string;
  nouns: [one: string, many: string];
  search: LiveSearch;
  fetching: boolean;
  /** How many rows are loaded, undefined until the first answer; `more` when others follow. */
  count: number | undefined;
  more: boolean;
  chips: ListChip[];
  filter?: { children: ReactNode; onClear: () => void };
  /** The chosen shop, for the line that stays while the top bar is away; none when every shop is chosen, or the page always counts them all. */
  where?: string;
  heads: [string, string, string];
  tour?: string;
  holds?: string;
}) {
  useTopOnSearch(search.term, true);
  const { me } = useStaff();
  // A page that never follows the chosen shop says so here in the words of the bar (issue #1401).
  const always = alwaysCovers(me, useRouterState({ select: (state) => state.location.pathname }));
  const known = more || fetching ? undefined : count;
  const words = (n: number) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
  return (
    <ListHeader
      tour={tour}
      search={
        <SearchBox
          id={id} label={label} search={search} fetching={fetching} count={count} more={more} placeholder={known ? `Search ${words(known)}` : `Search ${many}`}
          trailing={filter && (
            <ListFilter tour={holds} on={chips.filter((c) => c.on).length} done={known === undefined ? 'Show the list' : `Show ${words(known)}`} said={known === undefined || search.term !== '' ? undefined : words(known)} onClear={() => { filter.onClear(); toTop(); }}>
              {filter.children}
            </ListFilter>
          )}
        />
      }
      chips={<ListChips chips={chips} found={search.term !== '' && known !== undefined ? `${known} found` : undefined} />}
      tools={<ReportToolsSlot />}
      where={<ShopNow name={always ?? where ?? allOf(placesWord(me))} />}
      heads={(count ?? 0) > 0 && (
        <div className="ps-headings record-columns" aria-hidden="true">
          <span className="ps-first">{heads[0]}</span>
          <span>{heads[1]}</span>
          <span>{heads[2]}, UGX</span>
        </div>
      )}
    />
  );
}

export interface RecordLine {
  id: string;
  /** Who it is with: the supplier, the customer. */
  name: ReactNode;
  /** Its number, always whole. */
  note: string;
  /** What else tells it apart (a reference, the shop): cut where the line has no room, since the record's page has it. */
  more?: string;
  /** The same in pieces, each of them whole or left out, where a cut one would say nothing ("2 it..."): the most telling first. */
  parts?: string[];
  first: ReactNode;
  /** An amount in the first column in place of `first`, never cut; its heading says UGX. */
  firstMinor?: number;
  second: string;
  amount?: number;
  /** What needs a look, in a word or two beside the number; a name left with no room beside both has the line to itself (issue #1835). */
  warning?: string;
}

const amount = (minor: number) => money(minor).split(' ')[1];

/** Shuts a record's sheet once the list no longer holds it (cancelled from the sheet, another chip), so it never opens again by itself. */
export function useShutWhenGone(opened: string, held: boolean, settled: boolean, shut: () => void): void {
  const gone = opened !== '' && settled && !held;
  useEffect(() => {
    if (gone) shut();
  }, [gone]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** Records on a phone, each the line of Prices and stock: who, then a word, a day and an amount, on two lines whatever they hold: a long name gives way to the number, and UGX is said once in the
 * headings. The whole line opens the record. */
export function RecordLines({ label, heads, lines, to, onOpen }: {
  label: string;
  heads: [string, string, string];
  lines: RecordLine[];
  /** The record's own page, or `onOpen` where it opens in a sheet. */
  to?: (id: string) => { to: string; params: Record<string, string> };
  onOpen?: (id: string) => void;
}) {
  if (lines.length === 0) return null;
  const figure = (name: string, value: ReactNode, first = false) => <span className={first ? 'ps-figure ps-first' : 'ps-figure'}><span className="ps-figure-name">{name} </span>{value}</span>;
  return (
    <div className="ps">
      <ul className="ps-list" aria-label={label}>
        {lines.map((l) => {
          const page = to?.(l.id);
          const body = (
            <>
              <span className="ps-name">
                <span className={l.warning ? 'ps-title record-title record-look' : 'ps-title record-title'}>
                  <span className="record-name">{l.name} </span>
                  <span className="ps-note record-note">
                    {l.more && <span className="record-more">{l.more} </span>}
                    {l.parts && <span className="record-parts">{l.parts.map((p, i) => <span key={p}>{i > 0 && ', '}{p}</span>)}</span>}
                    <span>{l.note} </span>
                    {l.warning && <span className="record-flag">{l.warning} </span>}
                  </span>
                </span>
                <RowChevron />
              </span>
              <span className="ps-figures record-columns">
                {figure(heads[0], l.firstMinor === undefined ? <span className="ps-category">{l.first}</span> : <span className="num record-amount">{amount(l.firstMinor)}</span>, true)}
                {figure(heads[1], <span className="ps-word">{l.second}</span>)}
                {figure(`${heads[2]}, UGX`, l.amount === undefined ? <span /> : <span className="num">{amount(l.amount)}</span>)}
              </span>
            </>
          );
          return (
            <li key={l.id}>
              {page ? <Link className="ps-line" to={page.to as never} params={page.params as never}>{body}</Link> : <button type="button" className="ps-line" onClick={() => onOpen?.(l.id)}>{body}</button>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** What a list says and links to besides its rows, after them on a phone: help in a sentence or two, and the pages beside it. */
export function ListFoot({ children }: { children: ReactNode }) {
  return <div className="list-foot">{children}</div>;
}

const NOT_ON_PHONE = 'This list is not on this phone yet. It shows when you are online.';
/** More items than a phone keeps (issue #1391, ADR-262). */
export const STOCK_TOO_LONG = 'Your list of items is too long to keep on this phone. It shows when you are online.';

/**
 * A list whose first answer has not come: loading, or offline (`paused`) with nothing kept, which never ends by itself. A read that dropped
 * as the phone went offline, or that waits for another one, is not paused and will not end either (issues #1391 and #1597).
 */
export function ListPending({ paused, instead, children = <Loading /> }: { paused: boolean; /** Said with no internet in place of the usual line. */ instead?: ReactNode; children?: ReactNode }) {
  const online = useOnline();
  return paused || !online ? <p className="empty-state" role="status">{instead ?? <Reach>{NOT_ON_PHONE}</Reach>}</p> : <>{children}</>;
}
