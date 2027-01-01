import { useQuery } from '@tanstack/react-query';
import { Link, createLazyRoute } from '@tanstack/react-router';
import { useState, type ReactNode } from 'react';
import type { Me } from '../../../api/client';
import { businessToday, daysBefore, lastDays, retail, type CashDailyRow } from '../../../api/retail';
import { showRange } from '../../../app/ui/PeriodPicker';
import { ExportButton } from '../../../app/ui/ExportButton';
import { KeyFigure } from '../../../app/ui/KeyFigure';
import { PageDays, shortRange } from '../../../app/ui/ReportHead';
import { useBusinessToday } from '../../../app/ui/useBusinessToday';
import { Loading } from '../../../components/states';
import { useAddressText, useAddressValue } from '../../../app/back';
import { useStaff } from '../context';
import { Covers } from '../covers';
import type { FiguresCover } from '../covers-words';
import { BELOW_ZERO, CashDay, onTheDay, type DayLink, type DayLinks } from './cash-day';
import { ImportedBadge, startOpen, useReadScope } from './cash-ui';
import { cashGroups, cashPeriodTotals, dayClosing, lastClosing, sendsClosings, dayFlagWords, dayInOut, rowsIn, type CashGroup } from './cash-state';
import { ALL_KEY } from './drill-ui';
import { ListChain, timeTitle, useListView, type ListExport, type RowFigures, type TreeKind } from './list-chain';
import { reportPage } from './report-page';
import { keepSteps, useFirstStep, useOpensOnSteps, useReportShops } from './reports-open';
import { DaysOrSteps } from './shop-rail';
import { ReportTool } from '../../../app/ui/PeriodPicker';
import { CASH_NAMES, CASH_ORDER, CASH_PLURALS, listUser, selectIn, withoutShop, type CashLevel, type ListSelection, type OpenGroups } from './list-chain-state';
import { WhyLink } from './cash-why';
import { CASHBOOK_READ, canUse, type RetailScreen } from './permissions';
import { AddButton } from './screen-link';
import { CLOSE_DAY } from './close-day-state';
import { Gate, Money, Problem, money, useBranchName, useBranchView, useIsPhone } from './ui';
import { showDate } from './transfers';
import { NothingSaved, SavedReportNotice, nothingSaved, shownError, useReportOffline } from '../../../offline/saved-report';
import { Amounts } from '../../../components/Amounts';

// The cash book (FR-RET-27). It opens on today (issue #1511, ADR-236): one day of one shop is drawn by cash-day.tsx, the one answer
// first, and other days are one tap away on the days button beside the title. A period is, since issue #1164 (ADR-168 as amended): the same drill-down as the other reports, shop, year,
// month, day, then the day's lines, one level at a time with the breadcrumb, `?drill=` in the address and Back one level up; the
// shop level is left out when one shop is chosen at the top or the period holds one shop. Every level row carries its totals on
// one row: cash in, cash out, the ledger's other changes (a manual journal) when there are some, the closing cash at the end of
// the period (opening + in - out + other) and the cash expected, all summed in the browser from the
// very day rows of `GET /retail/reports/cash/daily` (at most 366 days per shop), so they match the days exactly. A line is drawn
// only when the server sent it. Without retail.profit.read the server leaves out the cash restock total and every figure net of
// savings (opening, closing, other movements, savings, expected to bank, the running unbanked total), the day's profit and the
// banking flag; nothing here ever works one of them out, so such a reader sees the cash expected and no cash in or out. A day
// with ledger_basis false came from the pilot app and is labelled as imported. A day the server marks with
// `checks` (issue #1146) has one small Why? beside its name.

export type { DayLinks } from './cash-day';

export function Line({ label, minor, strong = false, to }: { label: string; minor: number | undefined; strong?: boolean; to?: DayLink }) {
  if (minor === undefined) return null;
  return (
    <p className="rt-row">
      <span>{to ? <Link className="figure-link" to={to.to as never} search={to.search as never} aria-label={`${label}: see the rows`}>{label}</Link> : label}</span>
      {strong ? <strong><Amounts>{money(minor)}</Amounts></strong> : <span><Amounts>{money(minor)}</Amounts></span>}
    </p>
  );
}

/**
 * Every line of a day that moves cash in or out, in the order of the daily summary. Issue #1164: the day row of the drill-down
 * opens it, so it has no Show every line of its own. `children` is drawn at the end of the card: the place for what a day may
 * offer next (the Why? of issue #1146).
 */
export function DayCard({ row, shop, links = {}, children }: { row: CashDailyRow; shop: string; links?: DayLinks; children?: ReactNode }) {
  const imported = row.ledger_basis === false || row.historical === true;
  const voided = (label: string, minor: number | undefined) => (minor === undefined || minor === 0 ? null : <Line label={label} minor={minor} />);
  const flag = dayFlagWords(row, money);
  // On a phone the row of the day does not say them (issue #1410), so its card does.
  const phone = useIsPhone();
  const flows = phone ? dayInOut(row) : undefined;
  // Issue #1870: each line opens its list on this day, in this shop.
  const at = (to: string | undefined, more?: Record<string, string>) => onTheDay(to, row, more);
  return (
    <li className="rt-card">
      {/* Issue #1146: one small Why? beside the day's name, only when the server found something wrong with it. */}
      <div className="day-head">
        <strong>{shop}, {showDate(row.business_date)}</strong>
        <WhyLink branchId={row.branch_id} day={row.business_date} checks={row.checks} shop={shop} />
      </div>
      {imported && (
        <p className="hint"><ImportedBadge /> These figures come from the old app, not from the books.</p>
      )}
      <Line label="Opening cash" minor={row.opening_minor} />
      <Line label="Cash sales and payments" minor={row.cash_takings_minor} to={at(links.sales, { paid: 'cash' })} />
      <Line label="Cash sales voided or refunded" minor={row.cash_sale_voids_minor} />
      {voided('Expenses voided', row.expense_voids_minor)}
      {voided('Advances voided', row.advance_voids_minor)}
      {voided('Repayments voided', row.repayment_voids_minor)}
      {voided('Savings voided', row.savings_voids_minor)}
      {voided('Banking voided', row.banking_voids_minor)}
      {voided('Withdrawals voided', row.withdrawal_voids_minor)}
      <Line label="Stock bought with cash, at buying price" minor={row.cash_purchases_minor} />
      <Line label="Savings set aside" minor={row.savings_minor} to={at(links.savings)} />
      <Line label="Expenses" minor={row.expenses_minor} to={at(links.expenses, { paid: 'cash' })} />
      <Line label="Advances paid out" minor={row.advances_out_minor} to={at(links.advances, { tab: 'all' })} />
      <Line label="Advance repayments received" minor={row.repayments_in_minor} to={at(links.advances, { tab: 'repayments', paid: 'cash' })} />
      <Line label="Withdrawals from the bank" minor={row.withdrawals_in_minor} to={at(links.withdrawals)} />
      <Line label="Banked" minor={row.banked_minor} to={at(links.banked)} />
      <Line label="Other changes" minor={row.other_movements_minor} />
      <Line label="Cash in" minor={flows?.inMinor} />
      <Line label="Cash out" minor={flows?.outMinor} />
      <Line label="Closing cash" minor={dayClosing(row)} />
      <Line label="Cash expected" minor={row.cash_expected_minor} strong />
      <Line label="Expected to bank" minor={row.expected_to_bank_minor} strong />
      {flag && <p className="rt-row"><strong><Amounts>{flag}</Amounts></strong></p>}
      <Line label="Unbanked so far" minor={row.unbanked_running_minor} />
      <Line label="Profit for the day" minor={row.daily_profit_minor} />
      {children}
    </li>
  );
}

/** The days' lines, newest first and then by shop: one day of one shop is the cash book's own day view, several (All) a card each. */
export function DaysList({ rows, links }: { rows: CashDailyRow[]; links?: DayLinks }) {
  const shopName = useBranchName();
  if (rows.length === 0) return <p className="empty-state">No cash recorded in this period.</p>;
  if (rows.length === 1 && rows[0]) return <CashDay row={rows[0]} shop={shopName(rows[0].branch_id)} links={links} />;
  const newestFirst = [...rows].sort((a, b) => (b.business_date ?? '').localeCompare(a.business_date ?? '') || shopName(a.branch_id).localeCompare(shopName(b.branch_id)));
  return (
    <ul style={{ listStyle: 'none', padding: 0 }}>
      {newestFirst.map((r) => <DayCard key={`${r.branch_id}-${r.business_date}`} row={r} shop={shopName(r.branch_id)} links={links} />)}
    </ul>
  );
}

const LAST_YEAR = 'Last 12 months';

/** The days of the Cash book: some days, the last 12 months (`year`), or today (null). */
type Picked = { from: string; to: string } | 'year' | null;
const encodePicked = (p: Picked): string => (p === 'year' ? 'year' : p === null ? 'today' : `${p.from}~${p.to}`);
function decodePicked(raw: string): Picked | undefined {
  if (raw === 'today') return null;
  if (raw === 'year') return 'year';
  const [, from, to] = /^(\d{4}-\d{2}-\d{2})~(\d{4}-\d{2}-\d{2})$/.exec(raw) ?? [];
  return from && to && from <= to ? { from, to } : undefined;
}

const daysWord = (n: number) => (n === 1 ? '1 day' : `${n} days`);

/**
 * The totals of a level row (issue #1164), on the one compact row of a drill-down level: the closing cash at the right with its
 * word over it (the cash expected there when the reader is not sent the closing), and under the name the days, cash in, cash
 * out, any other changes the ledger made and the cash expected, each with its word. Days and imported days are both business
 * days, a day of two shops counted once. A single day adds its shortfall or surplus in words, never by colour alone.
 * Issue #1410: on a phone a day is one line, its name and its closing cash, with what needs a look under it (not banked yet, a
 * shortfall); cash in, cash out and the cash expected of the day are in its card, one tap away.
 * Issue #1406: a day has three figures at most, in, out and in the shop, and a day below zero says so in words; the cash expected and
 * the ledger's other changes of a day are in the day itself.
 * `brief`: a day on a phone, only its closing cash, and the All row over days there, its closing cash with the cash in and out on one line
 * under it, so that five days stand on the first screen (issues #1406 and #1837).
 */
export function levelFigures(rows: CashDailyRow[], day: boolean, phone = false, brief = day && phone): RowFigures {
  const t = cashPeriodTotals(rows);
  const only = rows.length === 1 ? rows[0] : undefined;
  const flag = day && only ? dayFlagWords(only, money) : '';
  const closing = t.closingMinor;
  const parts: ReactNode[] = [];
  // Issue #1837: the chosen days stand above the list, so their line says what came in and went out of them, over the whole width.
  if (!day && brief && t.inMinor !== undefined && t.outMinor !== undefined) parts.push(<span key="moved" className="rt-cash-moved rt-cash-wide"><span>In <Money minor={t.inMinor} />,</span> <span>out <Money minor={t.outMinor} /></span></span>);
  else if (!day) parts.push(<span key="days">{daysWord(t.days)}</span>);
  if (!brief && t.inMinor !== undefined) parts.push(<span key="in">In <Money minor={t.inMinor} /></span>);
  if (!brief && t.outMinor !== undefined) parts.push(<span key="out">Out <Money minor={t.outMinor} /></span>);
  // The ledger's other changes (a manual journal), only when there are some, so opening + in - out + other is the closing.
  if (!day && !brief && t.otherMinor !== undefined && t.otherMinor !== 0) parts.push(<span key="other">Other changes <Money minor={t.otherMinor} /></span>);
  if (!day && !brief && closing !== undefined && t.expectedMinor !== undefined) parts.push(<span key="expected">Expected <Money minor={t.expectedMinor} /></span>);
  if (t.imported > 0) parts.push(<span key="imported" className="rt-cash-wide">{day ? 'Imported from the old app' : `${daysWord(t.imported)} imported from the old app`}</span>);
  if (flag) parts.push(<strong key="flag" className={only?.banking_flag === 'not_banked' ? 'rt-cash-flag' : 'rt-cash-flag rt-cash-wide'}><Amounts>{flag}</Amounts></strong>);
  if (closing !== undefined && closing < 0) parts.push(<strong key="below" className="rt-cash-flag rt-cash-wide">{BELOW_ZERO}</strong>);
  const end = closing !== undefined ? { word: 'In the shop', minor: closing } : t.expectedMinor !== undefined ? { word: 'Expected', minor: t.expectedMinor } : undefined;
  return {
    meta: parts.length > 0 ? <span className="rt-cash-figs">{parts.flatMap((p, i) => (i === 0 ? [p] : [' ', p]))}</span> : undefined,
    amount: end ? <span className={brief ? 'rt-cash-end rt-cash-brief' : 'rt-cash-end'}><span className="rt-cash-word">{end.word}</span> <Money minor={end.minor} /></span> : undefined,
  };
}

/**
 * A row of the Cash book by its levels (issue #1861): the name and one amount, the cash in the shop at the last day that has a closing, each
 * shop's own added together. Cash held is never a sum of days, so days brought in from the old app, which hold none, say Not counted.
 * A reader who is sent no closing at all reads the cash expected of the days on every row instead; the two never stand in one list. A shop
 * whose closings alone are kept from the reader says so.
 */
function heldFigures(rows: CashDailyRow[], closings: boolean): RowFigures {
  const minor = closings ? lastClosing(rows) : cashPeriodTotals(rows).expectedMinor;
  return { amount: minor === undefined ? <span className="rt-cash-word">{sendsClosings(rows) ? 'Not counted' : 'Not shown to you'}</span> : <Money minor={minor} /> };
}

const cashTitle = (level: CashLevel, g: CashGroup, sel: ListSelection) => timeTitle(level, g.key, sel) ?? g.label;

/**
 * The days of the period as the drill-down of the other reports (issue #1164): shop, year, month and day, the shop left out with
 * one shop, opening on the newest month's days as the cash book lists do (issue #1139), a day straight onto its lines.
 */
export function CashDays({ rows, links, range = {}, covers, scope, oneShop, steps: plain = false }: { rows: CashDailyRow[]; links?: DayLinks; range?: { from?: string; to?: string }; /** What the server says the rows cover. */ covers?: FiguresCover; /** The shops they were read from, as sent with the read. */ scope?: string[]; /** Said by the page where the shop chosen at the top does not say it. */ oneShop?: boolean; /** On the steps (issues #1861, #1873): one level a screen. */ steps?: boolean }) {
  const shopName = useBranchName();
  const { branchId } = useBranchView();
  const within: ListSelection = { ...(range.from ? { from: range.from } : {}), ...(range.to ? { to: range.to } : {}) };
  const shown = rowsIn(rows, within);
  if (shown.length === 0) return <p className="empty-state">No cash recorded in this period.</p>;
  // Issue #1511: one day is not a period to walk down. One shop's day is the day itself; of several shops, the shops of that day.
  const oneDay = range.from !== undefined && range.from === range.to;
  if (oneDay && shown.length === 1) {
    return (
      <>
        <ExportButton exportKey={EXPORT.key} what={EXPORT.what} params={{ branch_id: scope, from: range.from, to: range.to }} />
        <DaysList rows={shown} links={links} />
      </>
    );
  }
  const levels: CashLevel[] = oneDay ? ['branch'] : withoutShop(CASH_ORDER, (oneShop ?? branchId !== null) || new Set(shown.map((r) => r.branch_id)).size === 1);
  // Keyed by the newest records' path, as the cash book lists: a period that brings other days opens its newest month again.
  // By the levels (issue #1861) it starts at the first one, and only other days start it again.
  const newest = `${levels.join(',')}|${plain ? `top:${within.from}:${within.to}` : oneDay ? range.from : ([...startOpen(shown, levels, {}, shopName, within).keys()].at(-1) ?? '')}`;
  return <CashTree key={newest} rows={shown} links={links} levels={levels} within={within} oneDay={oneDay} covers={covers} scope={scope} plain={plain} />;
}

/** The answer of a day over several shops: what the shops with something recorded that day hold together. */
function ShopsAnswer({ rows, day, covers }: { rows: CashDailyRow[]; day: string; covers?: FiguresCover }) {
  const now = useBusinessToday();
  const t = cashPeriodTotals(rows);
  const today = day === now;
  const answer = t.closingMinor !== undefined ? { label: today ? 'Cash that should be in the shops' : 'Cash in the shops at the end of the day', minor: t.closingMinor }
    : t.expectedMinor !== undefined ? { label: today ? 'Cash expected today' : 'Cash expected that day', minor: t.expectedMinor } : undefined;
  if (!answer) return null;
  return <KeyFigure label={answer.label} covers={<Covers of={covers} days={shortRange(day, day, now)} />} value={money(answer.minor)} note={`${rows.length} shops with something recorded ${today ? 'today' : 'that day'}`} tour="cash-day-answer" />;
}

// Issue #1243 (ADR-196): Export takes the level and the shop and days on screen; the shops at the top when none is opened.
const EXPORT = { key: 'retail.export.cash_summary', what: 'the cash book on screen' };

function CashTree({ rows, links, levels, within, oneDay, covers, scope, plain }: { scope?: string[]; rows: CashDailyRow[]; links?: DayLinks; levels: CashLevel[]; within: ListSelection; oneDay: boolean; covers?: FiguresCover; plain: boolean }) {
  const { me } = useStaff();
  const phone = useIsPhone();
  const shopName = useBranchName();
  // A path in the address (a reload, Back from a sale opened from a line) opens again only while it still names groups of these days.
  const holds = (open: OpenGroups) => {
    let sel: ListSelection = within;
    for (const key of open.keys()) {
      const part = key.slice(key.lastIndexOf('/') + 1);
      const level = levels.find((l) => l === part.slice(0, part.indexOf(':')));
      const at = part.slice(part.indexOf(':') + 1);
      // A level these days are not drawn by (a hand-edited `?drill=`) never opens.
      if (level === undefined) return false;
      if (at === ALL_KEY) continue;
      const group = cashGroups(rows, level, sel, {}, shopName).find((g) => g.key === at);
      if (!group) return false;
      sel = selectIn(sel, level, group);
    }
    return true;
  };
  const view = useListView<CashLevel>(listUser(me), 'cashSummary', CASH_ORDER, CASH_ORDER, plain ? undefined : () => (oneDay ? new Map<string, string>() : startOpen(rows, levels, {}, shopName, within)), holds, levels, plain);
  const closings = sendsClosings(rows);
  const kind: TreeKind<CashLevel, CashGroup> = {
    name: 'cash-summary',
    plurals: CASH_PLURALS,
    fetch: () => Promise.resolve({ items: [] }),
    local: (level, sel) => cashGroups(rows, level, sel, {}, shopName),
    title: cashTitle,
    figures: (level, g, sel) => {
      const under = rowsIn(rows, selectIn(sel, level, g));
      return plain ? heldFigures(under, closings) : levelFigures(under, oneDay || level === 'day', phone);
    },
    nothing: 'No cash recorded in this period.',
    // Every day of the period is in hand (one request), so the All row's totals are always complete.
    // The shops of one day are added up nowhere else, so their All row says in, out, other changes and expected at every size.
    allFigures: (items, sel) => (plain ? heldFigures(rowsIn(rows, sel), closings) : levelFigures(rowsIn(rows, sel), false, phone, phone && /^\d{4}-\d{2}-\d{2}$/.test(items[0]?.key ?? ''))),
    amountWords: closings ? 'cash in the shop' : 'cash expected',
    oneEach: true,
  };
  const exporting: ListExport<CashLevel> = {
    ...EXPORT,
    params: (level, sel) => ({ level, branch_id: sel.branchId ? [sel.branchId] : scope, from: sel.from, to: sel.to }),
  };
  return (
    <>
      {oneDay && view.open.size === 0 && <ShopsAnswer rows={rows} day={within.to ?? ''} covers={covers} />}
      <ListChain<CashLevel, CashGroup>
        exporting={exporting}
        kind={kind} filterKey="cash-summary" chain={levels} enabled view={view} rootLabel="All" range={within}
        renderRows={(sel) => <DaysList rows={rowsIn(rows, sel)} links={links} />}
      />
    </>
  );
}

/**
 * A day with nothing recorded (issue #1511). Early in the morning that is today: the cash is still what the last day left, so that is
 * said, from the cash book's own days, with the day it is from; then the ways to other days.
 */
function QuietDay({ day, onDays }: { day: string; onDays: (range: { from: string; to: string }) => void }) {
  const now = useBusinessToday();
  const scope = useReadScope();
  const today = day === now;
  const week = lastDays(7, now);
  const before = useQuery({
    queryKey: ['retail', 'cash-daily', scope, week.from, week.to],
    queryFn: () => retail.cashDaily({ branchIds: scope, ...week }),
    enabled: today,
  });
  const rows = before.data?.items ?? [];
  const closing = cashPeriodTotals(rows).closingMinor;
  const last = [...new Set(rows.map((r) => r.business_date ?? ''))].sort().at(-1) ?? '';
  const shops = new Set(rows.map((r) => r.branch_id)).size;
  const yesterday = daysBefore(now, 1);
  return (
    <div className="stack">
      {today && closing !== undefined && (
        <KeyFigure
          label={shops > 1 ? 'Cash that should be in the shops' : 'Cash that should be in the shop'} value={money(closing)} tour="cash-day-answer"
          covers={<Covers of={before.data?.covers} days={shops > 1 ? "each shop's last day" : `the end of ${shortRange(last, last, now)}`} />}
        />
      )}
      <p className="empty-state">{today ? 'Nothing in the cash book yet today.' : 'Nothing in the cash book on this day.'}</p>
      <div className="cluster">
        {day !== yesterday && <button type="button" onClick={() => onDays({ from: yesterday, to: yesterday })}>Yesterday</button>}
        <button type="button" onClick={() => onDays(week)}>Last 7 days</button>
      </div>
    </div>
  );
}

/** Where each line of a day goes, for the screens this person may open. */
export function cashDayLinks(me: Me): DayLinks {
  const reach = (screen: RetailScreen, to: string) => (canUse(me, screen) ? to : undefined);
  return {
    sales: reach('salesHistory', '/staff/retail/sales'),
    expenses: reach('expensesReport', '/staff/retail/expenses-report'),
    advances: reach('advances', '/staff/retail/advances'),
    withdrawals: reach('withdrawals', '/staff/retail/withdrawals'),
    // Issue #1870: the banking records, whose total for a day is what was banked; a person who may not record the banking (the Banking
    // screen is the till's) keeps the Banking report, which says the same day's banking.
    banked: reach('banking', '/staff/retail/banking') ?? reach('bankingReport', '/staff/retail/banking-report'),
    savings: reach('savings', '/staff/retail/savings'),
  };
}

export function CashSummary() {
  const { me } = useStaff();
  const chosen = useReadScope();
  const today = useBusinessToday();
  // `?day=` opens the summary on one day (Savings and Expenses link here for the day an entry is for, issue #1007); read from the
  // address so the screen also draws with no router (the saved reports offline). Without it the book is open on today and stays on
  // today when the day changes (issue #1511), until the person takes other days.
  // Issue #1873: today, as always, until this person taps By shop on this phone; then the steps over the last 12 months, the most the
  // server gives at once, until they tap By day again. A link that names a day opens that day.
  const opensOnSteps = useOpensOnSteps('cashSummary');
  const asked = new URLSearchParams(globalThis.location?.search ?? '').get('day') ?? '';
  const [opening] = useState<'days' | 'levels'>(() => (opensOnSteps && !/^\d{4}-\d{2}-\d{2}$/.test(asked) ? 'levels' : 'days'));
  const [by, setBy] = useAddressText<'days' | 'levels'>('by', opening, (raw) => raw === 'days' || raw === 'levels', true, false, opening);
  const byLevels = by === 'levels';
  const year = { from: daysBefore(today, 365), to: today };
  const [arrival] = useState<Picked>(() => {
    const now = businessToday();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(asked) || asked > now) return byLevels ? 'year' : null;
    // A link to today opens today, and stays on it as the days go by.
    return asked === now ? null : { from: asked, to: asked };
  });
  // Issues #1868 and #1870: the days taken are a step of their own in the address, so Back goes back to the days the book opened on, and
  // Back from a list a line of a day opened finds that day again. The days it opens on (today, or the last 12 months on the levels) are no
  // parameter at all.
  const usual: Picked = byLevels ? 'year' : null;
  const [picked, setPicked] = useAddressValue<Picked>('days', arrival, (p) => (p === usual ? null : encodePicked(p)), decodePicked, true, false, usual);
  const days = picked === 'year' ? year : picked ?? { from: today, to: today };
  const setDays = (next: { from: string; to: string }) => setPicked(next.from === today && next.to === today ? null : { from: next.from, to: next.to });
  const oneDay = days.from === days.to;
  // Issue #1861: over more than a day the shops are the first step, with every one of them.
  const shops = useReportShops(CASHBOOK_READ, byLevels && !oneDay);
  const firstStep = useFirstStep(CASHBOOK_READ, CASH_ORDER, CASH_NAMES);
  const choose = (steps: boolean) => {
    setBy(steps ? 'levels' : 'days');
    // One step for the tap: the days go into it.
    setPicked(steps ? 'year' : null, { push: false });
    keepSteps(me, 'cashSummary', steps);
  };
  const scope = shops.every ? undefined : chosen;
  const report = useQuery({
    queryKey: ['retail', 'cash-daily', scope, days.from, days.to],
    queryFn: () => retail.cashDaily({ branchIds: scope, ...days }),
  });
  const offline = useReportOffline();
  const rows = report.data?.items ?? [];
  const links = cashDayLinks(me);
  return (
    <Gate screen="cashSummary" title="Cash book">
      <PageDays from={days.from} to={days.to} named={picked === 'year' ? LAST_YEAR : undefined} tour="cash-window" extra={byLevels ? [{ label: LAST_YEAR, ...year }] : undefined} onChange={setDays} />
      {/* Issue #1873: By shop (By year with one shop) on the days, By day on the steps, beside the days. */}
      <ReportTool><DaysOrSteps days={!byLevels} first={firstStep} onChange={choose} /></ReportTool>
      <SavedReportNotice report="cash" />
      {nothingSaved(report, offline) ? <NothingSaved /> : (
        <>
          {report.isError && <Problem error={shownError(report)} />}
          {report.isPending && <Loading />}
        </>
      )}
      <div data-tour="cash-days">
        {/* A day says what it covers beside its own amount. */}
        {report.data && !oneDay && !byLevels && <Covers of={report.data.covers} days={showRange(report.data.from ?? '', report.data.to ?? '')} />}
        {report.data && (oneDay && rows.length === 0
          ? <QuietDay day={days.from} onDays={setDays} />
          : <CashDays rows={rows} links={links} range={days} covers={report.data.covers} scope={scope} oneShop={shops.every ? false : undefined} steps={byLevels} />)}
      </div>
      {days.to === today && <AddButton screen="closeDay" to={CLOSE_DAY} label="Close the day" tour="cash-close-day" />}
    </Gate>
  );
}

export const Route = createLazyRoute('/staff/retail/cash-summary')({ component: reportPage(CashSummary) });
