import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useAddressRecord, useAddressText, currentDrill, writeParams, DRILL_PARAM } from '../../../app/back';
import { EmptyState } from '../../../app/ui/EmptyState';
import { ExportButton } from '../../../app/ui/ExportButton';
import { Figures, type FigurePair } from '../../../app/ui/Figures';
import { KeyFigure } from '../../../app/ui/KeyFigure';
import { Card, ListRow, RowList } from '../../../app/ui/ListRow';
import { PageColumns } from '../../../app/ui/PageFrame';
import { PageDays, shortRange } from '../../../app/ui/ReportHead';
import { useBusinessToday } from '../../../app/ui/useBusinessToday';
import { useStaff } from '../context';
import { Covers } from '../covers';
import { allCashGroup, cashGroups, clockTime, enteredBy, recordsWord, rowsIn, type CashFigures, type CashGroup } from './cash-state';
import { ImportedBadge, RecordsByShop, type RecordLike } from './cash-ui';
import { DrillTrail, useMissingChoice } from './drill-ui';
import { ListGroupBy, type ListExport } from './list-chain';
import { CASH_NAMES, CASH_ORDER, cashLevelsFor, listUser, readChainOf, writeChainOf, type CashLevel, type CashList } from './list-chain-state';
import { keep, readKept, useAddressReportDays, type ReportDays } from './remembered';
import { dayName, whenWords } from './sales-days-state';
import { Problem, money, useBranchName, useBranchView } from './ui';
import { showDate } from './transfers';

// The cash lists (issue #1513, ADR-228): Banking, Expenses, Shop savings, Cash withdrawals and Advances each open on what the days come to,
// then the newest day as its records and every earlier day as one row. A record is one row; it opens in place, with everything known about
// it and what can be done with it. The levels (shop, year, month, day and the rest) are one choice of Group by. These lists are not paged:
// every record of the days is in hand, so each amount is the sum of the very rows it stands over.

/** The records of the newest day shown before it opens. */
const FIRST_RECORDS = 10;

/** What a list says of one record. */
export interface RecordWords {
  title: string;
  /** The muted line under it, joined with commas. */
  about?: (string | false | undefined)[];
  /** The small line under the amount; `act` while somebody has something to do about it. */
  tag?: string;
  act?: boolean;
  /** The amount in place of the list's own (what an advance still owes). */
  amountMinor?: number;
}

export interface CashRecordsProps<T extends RecordLike> {
  /** The read of the records, voided ones included. */
  query: { data?: T[]; error: unknown; isPending: boolean; isFetching: boolean; refetch: () => unknown };
  /** The days of the list; none for a list that holds every day (what is still owed). */
  days?: ReportDays;
  /** The page draws the days button itself (the report, with its Totals beside it). */
  ownDays?: boolean;
  list: CashList;
  /** One record in words: "expense", "banking record". */
  what: string;
  /** What the amount is, before the days: "Spent" this month. */
  totalWord: string;
  empty: string;
  figures: CashFigures<T>;
  levels?: readonly CashLevel[];
  known?: readonly CashLevel[];
  exporting?: ListExport<CashLevel>;
  words: (row: T) => RecordWords;
  /** The rest of what is known of a record. */
  facts?: (row: T) => (FigurePair | false | undefined)[];
  /** Under the facts: the receipt photo, and what can be done with the record. */
  record?: (row: T) => ReactNode;
  /** A record with a view of its own (an advance) opens there instead. */
  onOpen?: (row: T) => void;
  /** What the days are made of, beside the records on a laptop and under them on a phone. */
  parts?: { title: string; level: CashLevel }[];
  beside?: ReactNode;
  /** Only the levels, from the top: a report. */
  report?: boolean;
  /** One plain list with the largest amount owed first, in place of the days. */
  owing?: boolean;
  tour?: string;
}

/** The days of a cash list, the last 30 to start with, remembered by name (issue #1509). `day`: a link that names one day. */
export function useCashDays(list: string, day?: string): ReportDays {
  const kept = useAddressReportDays(list, 'Last 30 days');
  const [left, setLeft] = useState<string>();
  const linked = day !== undefined && day !== left;
  return {
    ...kept,
    ...(linked ? { from: day, to: day, name: undefined } : {}),
    set: (range, name) => {
      setLeft(day);
      kept.set(range, name);
    },
  };
}

/** Where the records are from, for the line over their total: the server names no shops for a plain list, so its own rows do. */
export function shopsOf(rows: readonly { branch_id?: string }[], chosen: string | null, nameOf: (id: string | undefined) => string): string | undefined {
  const shops = new Set(rows.map((r) => r.branch_id));
  if (chosen) return nameOf(chosen);
  return shops.size === 0 ? undefined : shops.size === 1 ? nameOf([...shops][0]) : `${shops.size} shops`;
}

export function CashRecords<T extends RecordLike>(props: CashRecordsProps<T>) {
  const { query, days, list, what, totalWord, empty, figures, levels = CASH_ORDER, exporting, words, onOpen, parts = [], beside, ownDays = false, report = false, owing = false, tour } = props;
  const { me } = useStaff();
  const user = listUser(me);
  const today = useBusinessToday();
  const nameOf = useBranchName();
  const { branchId } = useBranchView();
  const known = props.known ?? cashLevelsFor(list, me.is_owner === true, levels);
  const [opening] = useState<'days' | 'levels'>(() => (currentDrill().size > 0 || readKept(user, `${list}.by`) === 'levels' ? 'levels' : 'days'));
  const [by, setBy] = useAddressText<'days' | 'levels'>('by', opening, (raw) => raw === 'days' || raw === 'levels', true, false, 'days');
  const [on, openDay, closeDay] = useAddressRecord('on');
  const [id, openRecord, closeRecord] = useAddressRecord('record');
  const range = days ? { from: days.from, to: days.to } : {};
  const all = query.data ?? [];
  const rows = rowsIn(all, range);
  const record = id === null ? undefined : all.find((r) => r.id === id);
  const settled = query.data !== undefined && !query.isFetching;
  const asked = { settled, fetchNextPage: () => undefined };
  useMissingChoice(id !== null && !record, asked, closeRecord);
  useMissingChoice(on !== null && !rows.some((r) => r.business_date === on), asked, closeDay);
  const place = usePlace(`${id ?? ''}|${on ?? ''}`);

  const daysButton = days && !ownDays && <PageDays from={days.from} to={days.to} named={days.name} tour={tour && `${tour}-days`} onChange={days.set} />;
  if (query.data === undefined) {
    return (
      <>
        {daysButton}
        {query.error ? <><Problem error={query.error} /><button type="button" onClick={() => void query.refetch()}>Try again</button></> : <p className="loading">Loading</p>}
      </>
    );
  }
  const failed = query.error ? <Problem error={query.error} /> : null;

  if (id !== null) {
    if (!record) return <p className="loading">Loading</p>;
    const title = words(record).title;
    const crumbs = [...(on ? [{ key: 'on', label: dayName(on, today) }] : []), { key: 'record', label: title }];
    return (
      <>
        <DrillTrail crumbs={crumbs} onRoot={() => (on ? writeParams({ on: null, record: null }, true) : closeRecord())} onJump={closeRecord} backButton={false} />
        {failed}
        <CashRecordView row={record} {...props} />
      </>
    );
  }

  const shops = !branchId && new Set(rows.map((r) => r.branch_id)).size > 1;
  const open = (row: T) => {
    place.leave();
    if (onOpen) onOpen(row);
    else openRecord(row.id ?? '');
  };
  const rowOf = (row: T, head: 'day' | 'dated' | 'plain' = 'plain') => {
    const w = words(row);
    const day = row.business_date ?? '';
    const about = [head === 'day' && w.title, head === 'dated' && shortRange(day, day, today), ...(w.about ?? []), shops && nameOf(row.branch_id), row.historical && 'from the old app'].filter(Boolean).join(', ');
    const amount = w.amountMinor ?? figures.amount?.(row);
    return (
      <ListRow
        key={row.id} title={head === 'day' ? dayName(day, today) : w.title} meta={about || undefined} amount={amount === undefined ? undefined : money(amount)}
        tag={row.voided ? 'Voided' : w.tag} tone={row.voided || w.act ? 'warning' : undefined} onClick={() => open(row)}
      />
    );
  };

  const chain = readChainOf<CashLevel>(user, list, levels, known);
  const byDays = !report && by === 'days';
  const first = {
    label: owing ? 'Largest first' : 'Day by day', on: byDays,
    onPick: () => {
      setBy('days');
      writeParams({ [DRILL_PARAM]: null }, false);
      keep(user, `${list}.by`, null);
    },
  };
  if (!byDays) {
    return (
      <>
        {daysButton}
        {failed}
        <RecordsByShop
          rows={all} empty={empty} what={what} list={list} levels={levels} known={props.known} figures={figures} totalWord={totalWord} range={range} fromTop={report} exporting={exporting}
          first={report ? undefined : first} renderRow={(row) => rowOf(row, 'dated')}
        />
      </>
    );
  }

  const shown = on ? rowsIn(rows, { from: on, to: on }) : rows;
  const total = allCashGroup(shown, {}, figures);
  const groups = cashGroups(rows, 'day', {}, figures, nameOf);
  const openWhole = (day: string) => {
    place.leave();
    openDay(day);
  };
  /** One day as its records: the one opened whole, otherwise the newest of it and a row for the rest. */
  const dayCard = (g: CashGroup, whole: boolean) => {
    const in_ = rowsIn(rows, { from: g.key, to: g.key });
    const cut = !whole && in_.length > FIRST_RECORDS;
    return (
      <Card title={dayName(g.key, today)} action={!whole && g.totalMinor !== undefined && g.count > 0 && <span className="list-row-amount">{money(g.totalMinor)}</span>}>
        <RowList label={dayName(g.key, today)}>
          {(cut ? in_.slice(0, FIRST_RECORDS) : in_).map((r) => rowOf(r))}
          {cut && <ListRow title={`See all ${recordsWord(in_.length, what)}`} onClick={() => openWhole(g.key)} />}
        </RowList>
      </Card>
    );
  };
  const dayRow = (g: CashGroup) => {
    const in_ = rowsIn(rows, { from: g.key, to: g.key });
    // A day with one record is that record: no step in between.
    if (in_.length === 1) return rowOf(in_[0]!, 'day');
    return (
      <ListRow
        key={g.key} title={dayName(g.key, today)} meta={[g.count > 0 && recordsWord(g.count, what), g.voided > 0 && `${g.voided} voided`].filter(Boolean).join(', ')}
        amount={g.count > 0 && g.totalMinor !== undefined ? money(g.totalMinor) : undefined} onClick={() => openWhole(g.key)}
      />
    );
  };

  let body: ReactNode;
  if (shown.length === 0) body = <EmptyState text={empty} />;
  else if (owing) body = <Card><RowList label={`Each ${what}`}>{[...rows].sort((a, b) => (figures.owed?.(b) ?? 0) - (figures.owed?.(a) ?? 0)).map((r) => rowOf(r, 'dated'))}</RowList></Card>;
  else if (on) body = groups.filter((g) => g.key === on).map((g) => <div key={g.key}>{dayCard(g, true)}</div>);
  else {
    body = (
      <>
        {dayCard(groups[0]!, false)}
        {groups.length > 1 && <Card><RowList label="Earlier days">{groups.slice(1).map(dayRow)}</RowList></Card>}
      </>
    );
  }

  const owed = total.owedMinor ?? 0;
  const amount = owing ? total.owedMinor : total.totalMinor;
  const note = [
    recordsWord(total.count, what), days && !on && shortRange(days.from, days.to, today), !owing && owed > 0 && `${money(owed)} still owed`,
    total.voided > 0 && `${total.voided} voided, not counted`, total.imported > 0 && `${total.imported} from the old app`,
  ].filter(Boolean).join(', ');
  const cards = [...parts, ...(branchId ? [] : [{ title: 'Which shop', level: 'branch' as const }])].map((p) => {
    const made = cashGroups(shown, p.level, {}, figures, nameOf).filter((g) => g.count > 0 && g.totalMinor !== undefined).sort((a, b) => (b.totalMinor ?? 0) - (a.totalMinor ?? 0));
    return made.length > 1 && (
      <Card key={p.level} title={p.title}>
        <RowList label={p.title}>{made.map((g) => <ListRow key={g.key} title={g.label} meta={recordsWord(g.count, what)} amount={money(g.totalMinor ?? 0)} />)}</RowList>
      </Card>
    );
  }).filter(Boolean);
  return (
    <>
      {daysButton}
      {failed}
      {(rows.length > 0 || days === undefined) && (
        <ListGroupBy
          chain={chain} order={known} usual={levels} names={CASH_NAMES} hidden={branchId ? ['branch'] : []} first={first}
          onChange={(next) => {
            writeChainOf(user, list, next);
            keep(user, `${list}.by`, 'levels');
            setBy('levels');
          }}
        />
      )}
      {exporting && rows.length > 0 && <ExportButton exportKey={exporting.key} what={exporting.what} params={exporting.params(on || owing ? undefined : 'day', on ? { from: on, to: on } : range)} />}
      {on && <DrillTrail crumbs={[{ key: on, label: dayName(on, today) }]} onRoot={closeDay} onJump={() => undefined} backButton={false} />}
      <KeyFigure
        tour={tour && `${tour}-total`}
        label={owing || !days ? totalWord : `${totalWord} ${whenWords(days.from, days.to, on ?? '', today)}`}
        covers={<Covers place={shopsOf(rows, branchId, nameOf)} />}
        value={amount === undefined ? recordsWord(total.count, what) : money(amount)}
        note={amount === undefined ? note.split(', ').slice(1).join(', ') || undefined : note}
      />
      <PageColumns label="These records in short" facts={cards.length > 0 || beside ? <>{cards}{beside}</> : undefined}>
        <div className="sales-list">{body}</div>
      </PageColumns>
    </>
  );
}

/** One record: what it came to, everything known about it, then what can be done with it, each a folded row. */
function CashRecordView<T extends RecordLike>({ row, what, totalWord, figures, words, facts, record }: CashRecordsProps<T> & { row: T }) {
  const nameOf = useBranchName();
  const today = useBusinessToday();
  const top = useRef<HTMLElement>(null);
  // The row that opened it is gone from the page: the keyboard and a screen reader go on from the record.
  useEffect(() => top.current?.focus({ preventScroll: true }), []);
  const w = words(row);
  const amount = figures.amount?.(row);
  const day = row.business_date ?? '';
  return (
    <section ref={top} tabIndex={-1} aria-label={what.charAt(0).toUpperCase() + what.slice(1)} className="sale-detail" data-testid="cash-record">
      <KeyFigure
        label={totalWord} covers="one record" value={amount === undefined ? 'Recorded' : money(amount)}
        note={[w.title, day && shortRange(day, day, today)].filter(Boolean).join(', ')}
      />
      {(row.voided || row.historical) && (
        <p className="hint">
          {row.historical && <ImportedBadge />} {row.voided && <><span className="badge badge-warning">Voided</span>{row.void_reason ? ` because: ${row.void_reason}` : ''}</>}
        </p>
      )}
      <Figures
        label="Details"
        rows={[
          { label: 'Date', value: showDate(day) },
          row.branch_id !== undefined && { label: 'Shop', value: nameOf(row.branch_id) },
          ...(facts?.(row) ?? []),
          (row.by_name !== undefined || clockTime(row.at) !== '') && { label: 'Entered', value: enteredBy(row.by_name, row.at) },
        ]}
      />
      {record?.(row)}
    </section>
  );
}

/** A record opens at its top, and the list comes back where it was left. */
function usePlace(now: string): { leave: () => void } {
  const left = useRef(new Map<string, number>());
  const was = useRef(now);
  useLayoutEffect(() => {
    if (was.current === now) return;
    was.current = now;
    document.documentElement.scrollTop = left.current.get(now) ?? 0;
    left.current.delete(now);
  }, [now]);
  return { leave: () => void left.current.set(now, document.documentElement.scrollTop) };
}
