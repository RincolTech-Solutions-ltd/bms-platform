import { useMutation, useQueryClient } from '@tanstack/react-query';
import { OnlineOnly } from '../../../offline/keep-entry';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useRouter } from '@tanstack/react-router';
import { hasEarlierStep, useAddressValue } from '../../../app/back';
import { BusyButton } from '../../../app/ui/BusyButton';
import { showDayMonth } from '../../../api/business-day';
import { businessToday, daysBefore, lastDays } from '../../../api/retail';
import { useStaff } from '../context';
import { Hint } from '../../../app/ui/Hint';
import { DateField as DayField } from '../../../app/ui/DateField';
import { useSavePress } from '../../../app/ui/save-press';
import { showDate } from './maths';
import { MIN_DATE_REASON, RECENT_DAYS, allCashGroup, cashGroups, entryDate, recordsWord, rowsIn, savedFor, voidLandsOn, type CashFigures, type CashGroup, type EntryDate } from './cash-state';
import { newIdempotencyKey, useWhenRestored } from './idempotency';
import { ReasonField, reasonGiven, useChangeReasons } from './change-reasons';
import { ListChain, ListGroupBy, timeTitle, useListView, type ListExport, type RowFigures, type TreeKind } from './list-chain';
import { levelsFor, spanOf } from './few-days';
import { CASH_NAMES, CASH_ORDER, CASH_PLURALS, cashLevelsFor, listUser, pathOf, readChainOf, selectIn, withoutShop, type CashLevel, type CashList, type ListSelection, type OpenGroups } from './list-chain-state';
import { ALL_KEY } from './drill-ui';
import { BACKDATE, CASHBOOK_VOID, branchesWhere, holds, holdsAt } from './permissions';
import { Money, Problem, useBranchName, useBranchView } from './ui';
import { FoldedRow } from '../../../app/ui/FoldedRow';
import { Card, RowList } from '../../../app/ui/ListRow';
import { PageDays } from '../../../app/ui/ReportHead';
import { useBusinessToday } from '../../../app/ui/useBusinessToday';
import { useWhileHere } from '../../../app/ui/still-here';
import { useFromTheTop } from '../../../app/ui/kept-place';

// Pieces shared by the cash book screens (ADR-022): a date field that cannot be in the future, the
// date window of a list or report, the success message, the Void action and the records grouped by
// shop, year, month and day (issue #1139).

/**
 * ADR-120 (issue #811): the date of a new entry at a branch, from the person's permission and what they chose. `recent` (an expense
 * or savings, ADR-137, issue #1007) lets anyone choose today or one of the last 7 days; the owner keeps every earlier day.
 */
export function useEntryDate(branchId: string | null | undefined, chosen: string | undefined, reason: string | undefined, recent = false, /** The day of the entry that the form changes: `useOwnDay` of its key (issue #1741). */ ownDay?: string): EntryDate {
  const { me } = useStaff();
  const reasonsRequired = useChangeReasons();
  return entryDate(holdsAt(me, BACKDATE, branchId), chosen, reason, useBusinessToday(), recent, reasonsRequired, ownDay);
}

/**
 * When a form says a box is wrong (issue #1407, ui-rules rule 10): once the person has left the box or pressed Save, never when the
 * form opens. `started`: a draft came back with something typed, so its problem shows at once. The words wait, the mark does not:
 * the form puts `data-needed` on a wrong box from the start, so the first press of Save finds it (focusFirstMissing runs inside that
 * press, before React has drawn `aria-invalid`).
 */
export function useLeftBox(started = false) {
  const [left, setLeft] = useState(started);
  const save = useSavePress(() => setLeft(true));
  return { left, setLeft, box: { onBlur: () => save.leave(() => setLeft(true)) }, form: save.form };
}

/** "today", "yesterday" or the weekday: how far back an entry's day is, for the line that says which day it is for. */
function dayWord(day: string, today: string): string {
  if (day === today) return 'today';
  if (day === daysBefore(today, 1)) return 'yesterday';
  return new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' });
}

/** The day in a form came back from the phone, and nobody knows whether it was chosen (`askDay` of `useDayDraft`). */
export const CheckDay = ({ day, words = 'It will be dated' }: { day: string; words?: string }) => <p role="status" className="rt-flag">{words} {showDayMonth(day)}. Check the date before you save it.</p>;

/**
 * The date of a new entry, never after today. The owner chooses any earlier day with a reason (ADR-120); for an expense or savings
 * (`entry.reasonAsked` false, ADR-137) anyone chooses today or one of the last 7 days with no reason. The line under the box says
 * which day the entry is for, and what is refused. The app dates the entry today for every other form.
 */
export function DateField({ id, label, entry, value, reason, onChange, onReason, min, chosen, ask = false }: { id: string; label: string; entry: EntryDate; value: string; reason: string | undefined; onChange: (value: string) => void; onReason: (value: string) => void; min?: string; chosen?: string; /** The day came back from the phone and may not be the right one (`useDayDraft`). */ ask?: boolean }) {
  const today = useBusinessToday();
  if (!entry.mayChoose) return null;
  // Issue #1407: the day is one row, "Today", and the lines about it show once another day is chosen.
  const folded = !entry.earlier && (!chosen || chosen === entry.day);
  const lowest = [min, entry.oldest].filter((m): m is string => m !== undefined).sort().pop();
  return (
    <>
      <DayField id={id} label={label} value={value} min={lowest} max={today} onChange={onChange} />
      <p className={folded ? 'visually-hidden' : 'entry-for'} role="status" aria-live="polite" data-testid={`${id}-for`}>
        <strong>Entry for {showDate(entry.day)}</strong> ({dayWord(entry.day, today)})
      </p>
      {ask && entry.earlier && <CheckDay day={entry.day} />}
      {entry.reasonAsked && entry.earlier && (
        <ReasonField id={`${id}-reason`} label="Why an earlier date" value={reason ?? ''} onChange={onReason} asked={!entry.reasonOptional} invalid={entry.reasonMissing}
          hint={<Hint>Say why in at least {MIN_DATE_REASON} characters. It is kept in the audit log.</Hint>} />
      )}
      {!entry.reasonAsked && chosen && chosen !== entry.day && (
        <p role="alert" className="rt-flag">{showDate(chosen)} is not one of the last {RECENT_DAYS} days (or is after today). Older days are the owner's, so this entry is for {showDate(entry.day)}.</p>
      )}
      {!entry.reasonAsked && !entry.own && !folded && <Hint>You can enter today or any of the last {RECENT_DAYS} days. A day whose cash was banked, or a day before this shop's first day in the app, is refused.</Hint>}
    </>
  );
}

/** The branches a list or report reads: the one chosen in the Branch box, or none listed (every branch in scope) for All branches. */
export function useReadScope(): string[] | undefined {
  const { branchId } = useBranchView();
  return branchId ? [branchId] : undefined;
}

/**
 * The shop a link names (`?branch=`): Savings to its day's expenses (issue #1001), a line of a Cash book day to its list (issue #1870). It
 * stands until the person chooses at the top; it is then taken out of the address, so Back from a record keeps the choice. '' for none.
 */
export function useLinkedShop(): string {
  const chosen = useReadScope()?.[0] ?? '';
  const [linked, setLinked] = useAddressValue('branch', '', (b) => b || null, (raw) => raw, false);
  const [arrived] = useState(chosen);
  const follows = linked === '' || chosen !== arrived;
  useEffect(() => {
    if (follows) setLinked('');
  });
  return follows ? '' : linked;
}

/** The date window of a list or report: the last `days` days, today one of them, in the business zone (issue #1438). */
export function useWindow(days: number = 30, day?: string): { from: string; to: string; setFrom: (v: string) => void; setTo: (v: string) => void; name?: string; query: { from: string; to: string } } {
  // `day` (issue #1001): a link that names one day opens the list on that day alone.
  const [from, setFrom] = useState(() => day ?? lastDays(days).from);
  const [to, setTo] = useState(() => day ?? businessToday());
  // A new day in the address (the link followed while the list is open) moves the window to it.
  useEffect(() => {
    if (day) { setFrom(day); setTo(day); }
  }, [day]);
  return { from, to, setFrom, setTo, name: day ? undefined : `Last ${days} days`, query: { from, to } };
}

/** The days of a list or report: the days button beside the page's title (issue #1507), wherever the list stands. */
export function WindowFields({ window, tools, tour }: { window: ReturnType<typeof useWindow>; tools?: ReactNode; tour?: string }) {
  return (
    <PageDays
      from={window.from}
      to={window.to}
      named={window.name}
      tour={tour}
      tools={tools}
      onChange={(range) => {
        window.setFrom(range.from);
        window.setTo(range.to);
      }}
    />
  );
}

/**
 * Issue #1142 (ADR-169): an entry form has its own page. Done, Cancel or a saved edit goes back to the page the person came from
 * (the list), or to `list` when the form page was opened on its own (a shared link, a reload in a new tab). A saved edit whose answer comes
 * after the form was left goes nowhere (issue #1568).
 */
export function useLeave(list: string): () => void {
  const router = useRouter({ warn: false });
  const whileHere = useWhileHere();
  return () => whileHere(() => {
    if (hasEarlierStep()) window.history.back();
    else void router?.navigate({ to: list as never });
  });
}

/** A day or record moved across from the pilot app: shown apart and labelled, never mixed into the live figures. */
export function ImportedBadge() {
  return <span className="badge badge-info">Imported from the old app</span>;
}

/**
 * The on-screen success message that replaces a form once it is saved (a toast is raised on top of it): the done screen of a form. With `onDone` (a form on its own page, issue #1142) Done, back to the list, is the main button and
 * "Record another" the secondary one under it; without it, "Record another" is the main button as before.
 */
export function Saved({ title, children, notes, again, onAgain, onDone }: { title: string; children?: ReactNode; notes?: ReactNode; again: string; onAgain: () => void; onDone?: () => void }) {
  return (
    <section aria-label={title}>
      <div role="status" className="alert alert-success">
        <div className="stack">
          <strong>{title}</strong>
          {children}
        </div>
      </div>
      {notes}
      {onDone ? (
        <div className="stack">
          <button type="button" className="rt-primary" onClick={onDone}>Done</button>
          <button type="button" onClick={onAgain}>{again}</button>
        </div>
      ) : (
        <button type="button" className="rt-primary" onClick={onAgain}>
          {again}
        </button>
      )}
    </section>
  );
}

/** The warnings of a save in words, each in a note. */
export function Warnings({ words }: { words: string[] }) {
  return (
    <>
      {words.map((w) => (
        <div key={w} role="note" className="alert alert-warning">
          <p>{w}</p>
        </div>
      ))}
    </>
  );
}

/**
 * Voids a record with a reason (FR-RET-28). One Idempotency-Key per attempt: a retry after a lost
 * answer reuses it, and changing the reason starts a fresh one.
 */
export function VoidAction({ what, run, onVoided, day, landsOn, from, onClose }: { what: string; run: (reason: string, key: string) => Promise<unknown>; onVoided?: () => void; day?: string; landsOn?: string; from?: string; /** In a folded row (VoidRow) the question is asked at once, and this folds it again. */ onClose?: () => void }) {
  const queryClient = useQueryClient();
  const [asking, setOpen] = useState(false);
  const open = asking || onClose !== undefined;
  const [reason, setReason] = useState('');
  const asked = useChangeReasons();
  const key = useRef(newIdempotencyKey());
  const id = useId();
  // toast-exempt: said elsewhere: each screen says it through onVoided (Expenses, Banking, Savings, Withdrawals and Advances call show with success)
  const void_ = useMutation({
    meta: { what: `The void of the ${what}${day ? ` of ${showDate(day)}` : ''}`, key: () => key.current },
    mutationFn: () => run(reason.trim(), key.current),
    onSuccess: () => {
      key.current = newIdempotencyKey();
      setOpen(false);
      setReason('');
      onClose?.();
      void queryClient.invalidateQueries({ queryKey: ['retail'] });
      onVoided?.();
    },
  });
  if (!open) {
    return (
      <OnlineOnly what={`Voiding this ${what}`}>
        <button type="button" className="btn-sm" onClick={() => setOpen(true)}>
          Void
        </button>
      </OnlineOnly>
    );
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (reasonGiven(asked, reason.trim() !== '') && !void_.isPending) void_.mutate();
      }}
    >
      {voidLandsOn(landsOn, day, from) && <p className="hint" data-testid="void-lands-on">{voidLandsOn(landsOn, day, from)}</p>}
      <ReasonField id={id} label={`Why is this ${what} being voided?`} value={reason} onChange={(r) => { key.current = newIdempotencyKey(); setReason(r); }} asked={asked} />
      <Problem error={void_.error} />
      <div className="cluster">
        <BusyButton busy={void_.isPending} type="submit" className="btn-sm" disabled={!reasonGiven(asked, reason.trim() !== '')}>
          Confirm void
        </BusyButton>
        <button type="button" className="btn-sm" onClick={() => { setOpen(false); setReason(''); void_.reset(); onClose?.(); }}>
          Keep it
        </button>
      </div>
    </form>
  );
}

/** Void as a folded row at the end of the record it takes back (issue #1513): never a button on a list. */
export function VoidRow({ label, value, ...props }: Omit<Parameters<typeof VoidAction>[0], 'onClose'> & { /** When a record has several (the repayments of an advance): which one. */ label?: string; value?: string }) {
  return (
    <FoldedRow label={label ?? `Void this ${props.what}`} value={value} tour="record-void">
      {(close) => <OnlineOnly what={`Voiding this ${props.what}`}><VoidAction {...props} onClose={close} /></OnlineOnly>}
    </FoldedRow>
  );
}

/**
 * The panel a screen shows after a save, kept with the shop it was saved for: when the selected shop changes the
 * panel is gone, so the person never sees the last shop's figures under another shop's name. It is gone too when Fix puts a draft back for the form
 * (`form`: how the names of its drafts begin), which is what the person asked for.
 */
export function useSavedFor<T>(branchId: string | null, form: string): [T | null, (value: T | null) => void] {
  const [state, setState] = useState<{ branchId: string | null; value: T } | null>(null);
  useWhenRestored((name) => name.startsWith(`${form}:`), () => setState(null));
  useFromTheTop(state);
  return [savedFor(state, branchId), (value) => setState(value === null ? null : { branchId, value })];
}

/** Whether the session may void a record of `branchId`: it holds retail.cashbook.void there. */
export function useMayVoid(): (branchId: string | undefined) => boolean {
  const { me } = useStaff();
  return (branchId) => holds(me, CASHBOOK_VOID) && branchesWhere(me, CASHBOOK_VOID).some((b) => b.id === branchId);
}

export interface RecordLike { id?: string; branch_id?: string; business_date?: string; void_lands_on?: string; voided?: boolean; void_reason?: string; historical?: boolean; by_name?: string; at?: string }

/** A group's name: the period in words for a year, month or day, the shop, category or item name otherwise. */
export const cashTitle = (level: CashLevel, g: CashGroup, sel: ListSelection) => timeTitle(level, g.key, sel) ?? g.label;

/**
 * The newest records open on arrival: the first group at every level down to the newest month (issue #1139), so the list starts
 * on that month's days, as All sales does, and never picks one day out of several for the person. Below the month a level opens
 * on its own only when it holds a single group (the month had one day): nothing is hidden, and no one-row screen is left to tap.
 * Issue #1142: a category or item level (the owner may put one above the month) is the same: it opens on its own only when it
 * holds a single group, so the list never picks one category out of several for the person.
 * Issue #1837: few days stop at the list of the days, also when one of them has records: the person chose seven days, and one row says that
 * the other six have none. One day chosen has no step for it, so it opens on its records.
 */
export function startOpen<T extends RecordLike>(rows: T[], chain: CashLevel[], figures: CashFigures<T>, shopName: (id: string | undefined) => string, range: ListSelection = {}): Map<string, string> {
  const open = new Map<string, string>();
  let sel: ListSelection = range;
  let parent = '';
  const month = chain.indexOf('month');
  const span = spanOf(range);
  for (const level of levelsFor(chain, span)) {
    if (span === 'few' && level === 'day') break;
    const groups = cashGroups(rows, level, sel, figures, shopName);
    const g = groups[0];
    // Issue #1277: a person level is the same, so the list never picks one person out of several for the owner.
    const opensOnlyIfOne = (month >= 0 && chain.indexOf(level) > month) || level === 'category' || level === 'item' || level === 'person';
    if (!g || (opensOnlyIfOne && groups.length > 1)) break;
    const path = pathOf(parent, level, g.key);
    open.set(path, cashTitle(level, g, sel));
    sel = selectIn(sel, level, g);
    parent = path;
  }
  return open;
}

/** A group row's figures (ListRow, issue #1062): the total of the records counted, and under the name how many there are
 * and what was left out. */
export function cashFigures(g: CashGroup, what: string, totalWord?: string): RowFigures {
  const total = g.count > 0 ? g.totalMinor : undefined;
  return {
    amount: total !== undefined ? <Money minor={total} /> : undefined,
    meta: (
      <>
        {g.count === 0 ? 'Nothing counted' : <>{total !== undefined && totalWord ? `${totalWord} in ` : ''}{recordsWord(g.count, what)}</>}
        {g.owedMinor !== undefined && g.owedMinor > 0 && <>, <Money minor={g.owedMinor} /> still owed</>}
        {g.imported > 0 && <>, {g.imported} imported from the old app</>}
        {g.voided > 0 && <>, {g.voided} voided (not counted)</>}
      </>
    ),
  };
}

/**
 * Issue #1243 slice 2 (ADR-196): the Export of a cash book record list, fed the level, shop, days and person on screen; the shops
 * the list reads (`scope`) when none is opened. `extra` is the list's own filter (Still owing on Advances).
 */
export function cashExport(key: string, what: string, scope: string[] | undefined, extra: Record<string, unknown> = {}): ListExport<CashLevel> {
  return {
    key,
    what,
    params: (level, sel) => ({ level, branch_id: sel.branchId ? [sel.branchId] : scope, from: sel.from, to: sel.to, person_id: sel.personId, ...extra }),
  };
}

/**
 * Records grouped by shop, year, month and day (FR-RET-31; the day of issue #1139, so every list opens as All sales does, the
 * shop left out when one is chosen at the top), with a total at every level (issue #816, as the owner's old app did), in the group tree of the
 * sales, stock and restocks lists. `range` is the period chosen above the list (issue #1139): only the years, months and days in
 * it are drawn, and every count and total is for it alone, even for a row the list was handed from outside it. The totals are
 * summed from the very rows the list holds (the cash book lists are not paged); voided records are counted apart. Each record is
 * one row, drawn by `renderRow`, that opens it (CashRecords, issue #1513).
 */
export function RecordsByShop<T extends RecordLike>({ rows, empty, what, renderRow, list, levels = CASH_ORDER, known, figures = {}, totalWord, range, fromTop = false, exporting, first }: {
  rows: T[];
  empty: string;
  what: string;
  renderRow: (row: T) => ReactNode;
  /** Which list this is, so each keeps what was open apart. */
  list: CashList;
  /** The usual order, the one a new person starts with (and "Use the usual order" goes back to). */
  levels?: readonly CashLevel[];
  /** Every level the list's Group by offers (issue #1142), the usual order when absent; the expense lists add the item. */
  known?: readonly CashLevel[];
  /** What is summed: the amount the reader is shown on each row; no amount on a row, no total over it. */
  figures?: CashFigures<T>;
  /** What the total is, after the amount: "spent", "banked". */
  totalWord?: string;
  /** The period chosen above the list (issue #1139): the drill-down shows only the days in it. */
  range?: { from?: string; to?: string };
  /**
   * A report (issue #1139, the Expenses report): open at the top, the years, and remember the place left as All sales does,
   * instead of opening the newest records.
   */
  fromTop?: boolean;
  /** Issue #1243 (ADR-196): the list's Export, fed the level and selection on screen. */
  exporting?: ListExport<CashLevel>;
  /** The list's own way of listing, the first choice of Group by (Day by day, issue #1513). */
  first?: { label: string; on: boolean; onPick: () => void };
}) {
  const shopName = useBranchName();
  const { me } = useStaff();
  // Issue #1277: the owner's bankings, withdrawals and savings also offer the person who entered each record.
  const offered = known ?? cashLevelsFor(list, me.is_owner === true, levels);
  // Issue #1142 (ADR-169): the owner's own order from Group by, remembered per user and list; the usual order until he changes it.
  const [chain, setChain] = useState<CashLevel[]>(() => readChainOf(listUser(me), list, levels, offered));
  // With one shop chosen at the top of the page the shop level would be a single row: it is left out (as All sales does).
  const { branchId } = useBranchView();
  const shown = withoutShop(chain, branchId !== null);
  const within: ListSelection = { ...(range?.from ? { from: range.from } : {}), ...(range?.to ? { to: range.to } : {}) };
  if (rowsIn(rows, within).length === 0) return <p className="empty-state">{empty}</p>;
  // Its own component keyed by the newest records' path, so a list that first gets records, gets a newer month or a new period
  // opens its newest groups again instead of keeping the paths of rows no longer there. A report opened from the top keeps
  // its place across new records (the address and the remembered place hold it), and starts again with a new period.
  const newest = `${shown.join(',')}|${fromTop ? `top:${within.from ?? ''}:${within.to ?? ''}` : [...startOpen(rows, shown, figures, shopName, within).keys()].at(-1)}`;
  return <RecordsTree key={newest} rows={rows} empty={empty} what={what} renderRow={renderRow} list={list} chain={chain} levels={shown} usual={levels} offered={offered} onChain={setChain} figures={figures} totalWord={totalWord} within={within} fromTop={fromTop} exporting={exporting} first={first} />;
}

function RecordsTree<T extends RecordLike>({ rows, empty, what, renderRow, list, chain, levels, usual, offered, onChain, figures, totalWord, within, fromTop, exporting, first }: Parameters<typeof RecordsByShop<T>>[0] & {
  chain: CashLevel[]; levels: readonly CashLevel[]; usual: readonly CashLevel[]; offered: readonly CashLevel[]; onChain: (next: CashLevel[]) => void; figures: CashFigures<T>; within: ListSelection;
}) {
  const { me } = useStaff();
  const shopName = useBranchName();
  // One shop chosen at the top: the shop level is neither drawn nor listed in Group by (it stays in the stored order).
  const oneShop = useBranchView().branchId !== null;
  // Issue #1075: a path in the address (a reload, Back from a record) opens again only while it still names groups of these rows.
  const namesRows = (open: OpenGroups) => {
    let sel: ListSelection = within;
    for (const key of open.keys()) {
      const part = key.slice(key.lastIndexOf('/') + 1);
      const level = part.slice(0, part.indexOf(':')) as CashLevel;
      const at = part.slice(part.indexOf(':') + 1);
      if (at === ALL_KEY) continue;
      const group = cashGroups(rows, level, sel, figures, shopName).find((g) => g.key === at);
      if (!group) return false;
      sel = selectIn(sel, level, group);
    }
    return true;
  };
  // `chain` is the person's whole order (the shop kept), stored by RecordsByShop and shown by Group by; `levels` is what is drawn,
  // so a remembered or addressed place is checked against `levels` (review of #1143: with one shop chosen the shop level is not
  // drawn, and a place checked against the whole chain was always thrown away). This tree is keyed by the order, so a new order
  // is a fresh tree that opens at its own start.
  const view = useListView<CashLevel>(listUser(me), list, chain, chain, fromTop ? undefined : () => startOpen(rows, [...levels], figures, shopName, within), namesRows, levels);
  const kind: TreeKind<CashLevel, CashGroup> = {
    name: `cash-${list}`,
    plurals: CASH_PLURALS,
    fetch: () => Promise.resolve({ items: [] }),
    local: (level, sel) => cashGroups(rows, level, sel, figures, shopName),
    title: cashTitle,
    figures: (_level, g) => cashFigures(g, what, totalWord),
    nothing: empty,
    // The cash book lists are not paged (issue #816): every row is already in hand, so the All row's total is always complete.
    allFigures: (_items, sel) => cashFigures(allCashGroup(rows, sel, figures), what, totalWord),
    // A record has one category, one item and one person, so All under one of them is exactly that share (issues #1142, #1277).
    oneEach: true,
  };
  return (
    <>
    {/* Group by on the period's days line (issue #1142; issue #1159: a small icon opening a sheet): a new order is stored and closes everything (useListView), and the parent's new
        key draws a fresh tree that opens at the start of that order. */}
    <ListGroupBy chain={chain} order={offered} usual={usual} names={CASH_NAMES} hidden={oneShop ? ['branch'] : []} first={first} onChange={(next) => { view.setChain(next); onChain(next); }} />
    <ListChain<CashLevel, CashGroup>
      exporting={exporting}
      kind={kind} filterKey={list} chain={[...levels]} enabled view={view} rootLabel="All records" range={within}
      renderRows={(sel) => <Card><RowList label="Records">{rowsIn(rows, sel, figures).map(renderRow)}</RowList></Card>}
    />
    </>
  );
}
