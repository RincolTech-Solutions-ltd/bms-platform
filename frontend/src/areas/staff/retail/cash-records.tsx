import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useAddressRecord, useAddressText, useAddressValue, currentDrill, stepKey, writeParams, DRILL_PARAM } from '../../../app/back';
import { EmptyState } from '../../../app/ui/EmptyState';
import { ExportButton } from '../../../app/ui/ExportButton';
import { Figures, type FigurePair } from '../../../app/ui/Figures';
import { KeyFigure } from '../../../app/ui/KeyFigure';
import { Card, ListRow, RowList } from '../../../app/ui/ListRow';
import { PageColumns } from '../../../app/ui/PageFrame';
import { PageDays, reportChoices, shortRange } from '../../../app/ui/ReportHead';
import { ReportTool } from '../../../app/ui/PeriodPicker';
import { useBusinessToday } from '../../../app/ui/useBusinessToday';
import { Loading } from '../../../components/states';
import { useStaff } from '../context';
import { Covers } from '../covers';
import { allPlaces } from '../page-scope';
import { allCashGroup, cashGroups, clockTime, enteredBy, recordsWord, rowsIn, type CashFigures, type CashGroup } from './cash-state';
import { ImportedBadge, RecordsByShop, useLinkedShop, useReadScope, type RecordLike } from './cash-ui';
import { CashSteps, type StepRead } from './cash-steps';
import { DrillTrail, useMissingChoice } from './drill-ui';
import { ListGroupBy, type ListExport } from './list-chain';
import { CASH_NAMES, CASH_ORDER, cashLevelsFor, listUser, readChainOf, writeChainOf, type CashLevel, type CashList } from './list-chain-state';
import { useFirstStep, useReportShops, useVisitOrder } from './reports-open';
import { keep, opensOnLevels, useAddressReportDays, type ReportDays } from './remembered';
import { DaysOrSteps } from './shop-rail';
import { dayName, whenWords } from './sales-days-state';
import { CASHBOOK_READ } from './permissions';
import { Problem, money, useBranchName } from './ui';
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
  /** The shops the records were read from, as sent with the read; none listed is every shop the person may read. */
  scope: string[] | undefined;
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
  /**
   * Issue #1868: the records of one step, read as the list itself reads them. On the steps of a business that opens its reports by the
   * levels, the list's own read (`query`) waits (useCashScope) and only the last step's records are read, with this.
   */
  read?: (at: StepRead, signal?: AbortSignal) => Promise<T[]>;
  /** Only the cash of the drawer (useCashOnly): said at the top, with the way to every record; the steps are asked for it too. */
  cashOnly?: { words: string; every: string; onEvery: () => void };
}

/**
 * Issue #1870: a line of a Cash book day counts only the expenses paid from the drawer and the repayments in cash, so it opens their list
 * with `?paid=cash` and the list comes to the amount tapped. One tap takes it away.
 */
export function useCashOnly(): [boolean, () => void] {
  const [cash, setCash] = useAddressValue('paid', false, (on) => (on ? 'cash' : null), (raw) => (raw === 'cash' ? true : undefined));
  return [cash, () => setCash(false)];
}

export const ONE_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A link names one day (`?day=`, Savings to that day's expenses): the list opens on it, day by day, like a drill-down place opens the levels. */
const linkedDay = (): boolean => typeof window !== 'undefined' && ONE_DAY.test(new URLSearchParams(window.location.search).get('day') ?? '');

/**
 * The days of a cash list, the last 30 to start with, remembered by name (issue #1509). A link may name one day (`?day=`); days chosen
 * afterwards take its place in the address too, so they stand when the person comes back from a record or a form. Issue #1614: a person
 * who saved their own order of levels and never chose the view opens on the levels, so on every day; a link that names a day never
 * does, and Still owing (`owing`) keeps its own rule, as in CashRecords. Issue #1868: so does everyone of a business that opens its
 * reports by the levels, and a choice of days is then for this visit only.
 */
export function useCashDays(list: CashList, owing = false): ReportDays {
  // Back from the days to the steps, whose address names no days, is every day again, never the 30 days the days took (issue #1868).
  const [by] = useCashBy(list, owing);
  // The steps open on every day; the days on the person's last choice of days, as they always did.
  const [wide] = useState(() => !owing && by === 'levels');
  const kept = useAddressReportDays(list, 'Last 30 days', wide, !owing && by === 'levels', !owing && by === 'levels');
  const [day, setDay] = useAddressValue('day', '', (d) => d || null, (raw) => (ONE_DAY.test(raw) ? raw : undefined), false);
  return {
    ...kept,
    ...(day ? { from: day, to: day, name: undefined } : {}),
    set: (range, name, options) => {
      kept.set(range, name, options);
      setDay('');
    },
  };
}

/**
 * The days or the steps, in the address: what the list opens on, and the change of it. Issue #1873: the view this person last tapped on
 * this phone (`<list>.by`), the days until then; Still owing (`owing`) keeps its own rule, Largest first unless the levels were chosen
 * (ADR-237). A link that names a day opens on that day, whatever was chosen. An address that says neither (the menu's link) is the view
 * the page opened on.
 */
function useCashBy(list: CashList, owing: boolean) {
  const user = listUser(useStaff().me);
  const [opening] = useState<'days' | 'levels'>(() => (currentDrill().size > 0 || (!linkedDay() && opensOnLevels(user, list, false)) ? 'levels' : 'days'));
  return useAddressText<'days' | 'levels'>('by', opening, (raw) => raw === 'days' || raw === 'levels', true, false, owing ? 'days' : opening);
}

/**
 * The shops a cash list is read from, and whether it stands on the steps that the server adds up (issue #1868): there, in a business that
 * opens its reports by the levels, every shop the person may read, whichever is chosen at the top, and the list's own read of every
 * record waits (`steps`). Day by day, and in any other business, the shop chosen at the top as before.
 */
export function useCashScope(list: CashList, owing = false): { scope: string[] | undefined; steps: boolean } {
  const chosen = useReadScope();
  // A link that names a shop (a line of a Cash book day, issue #1870) reads that shop, until the person chooses at the top.
  const linked = useLinkedShop();
  const [by] = useCashBy(list, owing);
  const steps = !owing && by === 'levels';
  const every = useReportShops(CASHBOOK_READ, steps).every;
  return { scope: linked ? [linked] : every ? undefined : chosen, steps };
}

export function CashRecords<T extends RecordLike>(props: CashRecordsProps<T>) {
  const { query, days, list, what, totalWord, empty, figures, levels = CASH_ORDER, exporting, words, onOpen, parts = [], beside, ownDays = false, report = false, owing = false, tour } = props;
  const { me } = useStaff();
  const user = listUser(me);
  const today = useBusinessToday();
  const nameOf = useBranchName();
  // The one shop that was read, never the one chosen at the top: a link may name another (Savings to its day's expenses).
  const branchId = props.scope?.length === 1 ? props.scope[0]! : null;
  const known = props.known ?? cashLevelsFor(list, me.is_owner === true, levels);
  const [by, setBy] = useCashBy(list, owing);
  // Issues #1868 and #1873: the levels are steps added up on the server, and what is chosen on them is for this visit only.
  const byLevels = !owing;
  const steps = byLevels && by === 'levels' && props.read !== undefined;
  const { passed } = useReportShops(CASHBOOK_READ, steps);
  const [visitOrder, setVisitOrder] = useVisitOrder(known, levels);
  // The words name the step the tap opens on: the order in the address (else the usual one), the shops left out where a link names one
  // (useCashScope: the steps read that shop alone).
  const linkedShop = useLinkedShop();
  const firstStep = useFirstStep(CASHBOOK_READ, linkedShop ? visitOrder.filter((l) => l !== 'branch') : visitOrder, CASH_NAMES);
  const [on, openDay, closeDay] = useAddressRecord('on');
  const [id, openRecord, closeRecord] = useAddressRecord('record');
  const range = days ? { from: days.from, to: days.to } : {};
  const all = query.data ?? [];
  const rows = rowsIn(all, range);
  const record = id === null ? undefined : all.find((r) => r.id === id);
  const settled = query.data !== undefined && !query.isFetching;
  const asked = { settled, fetchNextPage: () => undefined };
  useMissingChoice(!steps && id !== null && !record, asked, closeRecord);
  useMissingChoice(!steps && on !== null && !rows.some((r) => r.business_date === on), asked, closeDay);
  const place = usePlace(`${id ?? ''}|${on ?? ''}`);

  // Every day on the steps: the years and the months are the choice of days, so no button stands over them (issue #1861).
  const bare = steps && days?.from === '' && days.to === today;
  const only = props.cashOnly && (
    <div role="status" className="alert alert-info" data-testid="cash-only">
      <p>{props.cashOnly.words}</p>
      <button type="button" className="btn-sm" onClick={props.cashOnly.onEvery}>{props.cashOnly.every}</button>
    </div>
  );
  const daysButton = <>{days && !ownDays && <PageDays bare={bare} from={days.from} to={days.to} named={days.name} openStart tour={tour && `${tour}-days`} onChange={days.set} />}{only}</>;
  if (query.data === undefined && !steps) {
    return (
      <>
        {daysButton}
        {query.error ? <Problem error={query.error} retry={() => void query.refetch()} /> : <Loading />}
      </>
    );
  }
  const failed = query.error ? <Problem error={query.error} /> : null;

  if (id !== null && !steps) {
    if (!record) return <Loading />;
    const title = words(record).title;
    const crumbs = [...(on ? [{ key: 'on', label: dayName(on, today) }] : []), { key: 'record', label: title }];
    return (
      <>
        <DrillTrail crumbs={crumbs} onRoot={() => (on ? writeParams({ on: null, record: null }, true) : closeRecord())} onJump={closeRecord} backButton={false} />
        {failed}
        <CashRecordView key={id} row={record} {...props} />
      </>
    );
  }

  const shops = !branchId && new Set(rows.map((r) => r.branch_id)).size > 1;
  const open = (row: T) => {
    place.leave();
    if (onOpen) onOpen(row);
    else openRecord(row.id ?? '');
  };
  // `several`: the rows stand for more than one shop, so each says its own (the last step says so of the records it read, issue #1868).
  const rowOf = (row: T, head: 'day' | 'dated' | 'plain' = 'plain', several = shops) => {
    const w = words(row);
    const day = row.business_date ?? '';
    // A day's row says the day and what it was; the rest is in the record, so the row stays low.
    const about = [head === 'day' && w.title, head === 'dated' && shortRange(day, day, today), ...(head === 'day' ? [] : w.about ?? []), several && nameOf(row.branch_id), row.historical && 'from the old app'].filter(Boolean).join(', ');
    const amount = w.amountMinor ?? figures.amount?.(row);
    return (
      <ListRow
        key={row.id} title={head === 'day' ? dayName(day, today) : w.title} meta={about || undefined} amount={amount === undefined ? undefined : money(amount)}
        tag={row.voided ? 'Voided' : w.tag} tone={row.voided || w.act ? 'warning' : undefined} onClick={() => open(row)}
      />
    );
  };

  const chain = byLevels ? visitOrder : readChainOf<CashLevel>(user, list, levels, known);
  // The Expenses report opens on its own levels, as it always did: it has no days to leave (issue #1873).
  const byDays = !report && by === 'days';
  const first = {
    label: owing ? 'Largest first' : 'Day by day', on: byDays,
    onPick: () => {
      setBy('days');
      writeParams({ [DRILL_PARAM]: null, ...(byLevels ? { order: null } : {}) }, false);
      // Kept as the person's choice for the next visit (issue #1873). Still owing keeps its old rule (no choice stored).
      keep(user, `${list}.by`, owing ? null : 'days');
      // Every day was the levels' start, not a choice: the days go back to the usual 30, so the unpaged list never sums all of history.
      if (days && days.from === '' && (days.name === undefined || byLevels)) {
        const usual = reportChoices(today).find((c) => c.label === 'Last 30 days');
        if (usual) days.set({ from: usual.from, to: usual.to }, usual.label, byLevels ? { push: false } : undefined);
      }
    },
  };
  const toSteps = (next: CashLevel[]) => {
    keep(user, `${list}.by`, 'levels');
    if (byLevels) {
      // Issue #1868: for this visit only, on the steps, over every day unless the person took other days than the usual ones. One step for
      // the tap: leaving the days is the step, the order and the days go into it.
      setBy('levels');
      setVisitOrder(next, { push: false });
      if (days?.name === 'Last 30 days') days.set({ from: '', to: today }, undefined, { push: false });
      return;
    }
    writeChainOf(user, list, next);
    setBy('levels');
  };
  if (steps && props.read) {
    return (
      <>
        {daysButton}
        <CashSteps<T>
          list={list} scope={props.scope} cashOnly={props.cashOnly !== undefined} oneShop={branchId !== null || passed} levels={levels} known={known} what={what} totalWord={totalWord} empty={empty} figures={figures}
          range={{ ...(range.from ? { from: range.from } : {}), ...(range.to ? { to: range.to } : {}) }} exporting={exporting} first={first} report={report} read={props.read} row={(row, several) => rowOf(row, 'dated', several)} record={(row) => <CashRecordView key={row.id} row={row} {...props} />}
        />
      </>
    );
  }
  if (!byDays) {
    return (
      <>
        {daysButton}
        {failed}
        <RecordsByShop
          rows={all} empty={empty} what={what} list={list} levels={levels} known={props.known} figures={owing ? { ...figures, amount: figures.owed, owed: undefined } : figures} totalWord={totalWord} range={range} fromTop={report} exporting={exporting}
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
    // A newest day of one record is a row like the others, not a card of its own.
    const single = rowsIn(rows, { from: groups[0]!.key, to: groups[0]!.key }).length === 1;
    body = (
      <>
        {single ? null : dayCard(groups[0]!, false)}
        {(single || groups.length > 1) && <Card><RowList label={single ? 'Days' : 'Earlier days'}>{(single ? groups : groups.slice(1)).map(dayRow)}</RowList></Card>}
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
      {byLevels && byDays ? (
        // Issue #1873: where Group by and its Day by day stood, one button that opens the steps; their order is chosen on them. Also on days
        // with no record here: the steps count every shop the person may see, and other days.
        <ReportTool><DaysOrSteps days first={firstStep} onChange={() => toSteps(chain)} /></ReportTool>
      ) : (rows.length > 0 || days === undefined) && (
        <ListGroupBy chain={chain} order={known} usual={levels} names={CASH_NAMES} hidden={branchId ? ['branch'] : []} first={first} onChange={toSteps} />
      )}
      {exporting && rows.length > 0 && <ExportButton exportKey={exporting.key} what={exporting.what} params={exporting.params(on || owing ? undefined : 'day', on ? { from: on, to: on } : range)} />}
      {on && <DrillTrail crumbs={[{ key: on, label: dayName(on, today) }]} onRoot={closeDay} onJump={() => undefined} backButton={false} />}
      <KeyFigure
        tour={tour && `${tour}-total`}
        label={owing || !days ? totalWord : `${totalWord} ${whenWords(days.from, days.to, on ?? '', today, days.name)}`}
        covers={<Covers place={branchId ? nameOf(branchId) : allPlaces(me, CASHBOOK_READ)} />}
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
        label={row.voided ? `${totalWord}, then voided` : totalWord} covers="one record" value={amount === undefined ? 'Recorded' : money(amount)}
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

/** How far down each list was left, by its step of the history: kept while the list is off the page (an advance opened from it). */
const left = new Map<string, number>();
const step = () => stepKey(window.history.state) ?? '';

/** What `now` names opens at its top, and going back finds the list where it was left. */
export function usePlace(now: string): { leave: () => void } {
  const was = useRef(now);
  useLayoutEffect(() => {
    if (was.current === now) return;
    was.current = now;
    document.documentElement.scrollTop = left.get(step()) ?? 0;
    left.delete(step());
  }, [now]);
  return { leave: () => void left.set(step(), document.documentElement.scrollTop) };
}
