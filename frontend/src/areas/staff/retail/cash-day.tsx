import type { ReactNode } from 'react';
import type { CashDailyRow } from '../../../api/retail';
import { FoldedRow, FoldedRows } from '../../../app/ui/FoldedRow';
import { Hint } from '../../../app/ui/Hint';
import { KeyFigure } from '../../../app/ui/KeyFigure';
import { Card, ListRow, RowList } from '../../../app/ui/ListRow';
import { PageColumns } from '../../../app/ui/PageFrame';
import { shortRange } from '../../../app/ui/ReportHead';
import { Amounts } from '../../../components/Amounts';
import { useBusinessToday } from '../../../app/ui/useBusinessToday';
import { Covers } from '../covers';
import { ImportedBadge } from './cash-ui';
import { dayClosing, dayFlagWords, dayInOut, looksWrong } from './cash-state';
import { WhyLink } from './cash-why';
import { Money, money } from './ui';

// One day of one shop's cash book (issues #1511 and #1406, ADR-236): the one answer first, the cash that should be in the shop, then
// what the day started with, the money in and the money out, each with its total and only the lines that moved. Every other line of
// the day is one tap away, folded, so nothing the day's card used to say is lost. Each figure is the one the server sent, and a line
// it left out (opening, closing, savings and stock bought with cash come to a profit reader only) is never worked out here.

/** Where a figure of a day can be read row by row; a figure whose screen the session may not open has no link. */
export interface DayLinks { sales?: string; expenses?: string; advances?: string; withdrawals?: string; banked?: string; savings?: string }

/** Where a line goes: its list, opened on the day and shop of the line (issue #1870). */
export interface DayLink { to: string; search: Record<string, string> }

export interface DayLine { label: string; minor: number; to?: DayLink }

/**
 * Issue #1870: each line of a day opens its list on that day, in that shop, so the total there is the amount tapped, and Back returns to
 * the day. `more` narrows it further: cash only for the cash sales, the expenses and the repayments, the repayments among the advances.
 */
export function onTheDay(to: string | undefined, row: CashDailyRow, more: Record<string, string> = {}): DayLink | undefined {
  if (!to || !row.business_date) return undefined;
  return { to, search: { day: row.business_date, ...(row.branch_id ? { branch: row.branch_id } : {}), ...more } };
}

/** A line the server sent. A void is only said on a day that has one. */
function line(label: string, minor: number | undefined, to?: DayLink): DayLine[] {
  return minor === undefined ? [] : [{ label, minor, ...(to ? { to } : {}) }];
}
const voided = (label: string, minor: number | undefined): DayLine[] => (minor ? [{ label, minor }] : []);

/** The lines of a day by the side they move, in the order they are said; the two sums are dayInOut's, over the same lines. */
export function dayLines(row: CashDailyRow, links: DayLinks = {}): { inside: DayLine[]; outside: DayLine[]; other: DayLine[] } {
  const at = (to: string | undefined, more?: Record<string, string>) => onTheDay(to, row, more);
  return {
    inside: [
      // All sales has no filter for the payments on credit sales and the delivery fees taken in cash: cash only is the nearest it has.
      ...line('Cash sales and payments', row.cash_takings_minor, at(links.sales, { paid: 'cash' })),
      // The line counts the repayments in cash only, and the expenses paid from the drawer only: their lists are narrowed the same way.
      ...line('Advance repayments received', row.repayments_in_minor, at(links.advances, { tab: 'repayments', paid: 'cash' })),
      ...line('Withdrawals from the bank', row.withdrawals_in_minor, at(links.withdrawals)),
      ...voided('Expenses voided', row.expense_voids_minor),
      ...voided('Advances voided', row.advance_voids_minor),
      ...voided('Savings voided', row.savings_voids_minor),
      ...voided('Banking voided', row.banking_voids_minor),
    ],
    outside: [
      ...line('Banked', row.banked_minor, at(links.banked)),
      ...line('Expenses', row.expenses_minor, at(links.expenses, { paid: 'cash' })),
      ...line('Savings set aside', row.savings_minor, at(links.savings)),
      ...line('Stock bought with cash, at buying price', row.cash_purchases_minor),
      ...line('Advances paid out', row.advances_out_minor, at(links.advances, { tab: 'all' })),
      ...line('Cash sales voided or refunded', row.cash_sale_voids_minor),
      ...voided('Repayments voided', row.repayment_voids_minor),
      ...voided('Withdrawals voided', row.withdrawal_voids_minor),
    ],
    // What a manual journal did to the cash, up or down.
    other: line('Other changes', row.other_movements_minor),
  };
}

const moved = (l: DayLine) => l.minor !== 0;
const Rows = ({ lines }: { lines: DayLine[] }) => <>{lines.map((l) => <ListRow key={l.label} title={l.label} amount={<Money minor={l.minor} />} to={l.to?.to} search={l.to?.search} />)}</>;

/** One side of the day: its total beside its name, where every part of it was sent, and the lines that moved. */
function Side({ title, total, lines, none }: { title: string; total: number | undefined; lines: DayLine[]; none: string }) {
  const some = lines.filter(moved);
  return (
    <Card title={title} action={total === undefined ? undefined : <strong className="list-row-amount"><Money minor={total} /></strong>}>
      <RowList label={title}>{some.length > 0 ? <Rows lines={some} /> : <ListRow title={<span className="muted">{none}</span>} />}</RowList>
    </Card>
  );
}

/** The amount said first: the closing cash of the books, or the cash expected for a reader who is not sent the closing. */
export function dayAnswer(row: CashDailyRow, today: boolean): { label: string; minor: number } | undefined {
  const closing = dayClosing(row);
  if (closing !== undefined) return { label: today ? 'Cash that should be in the shop' : 'Cash in the shop at the end of the day', minor: closing };
  if (row.cash_expected_minor === undefined) return undefined;
  return { label: today ? 'Cash expected today' : 'Cash expected that day', minor: row.cash_expected_minor };
}

export const BELOW_ZERO = 'Below zero: something was entered wrongly.';

/** What does not add up, in words, with the way to the likely causes; and on a day that adds up, the quiet way to how it was worked out. */
function WhyThisAmount({ row, shop, closing }: { row: CashDailyRow; shop: string; closing: number | undefined }) {
  const below = closing !== undefined && closing < 0;
  const flag = dayFlagWords(row, money);
  const link = closing !== undefined && <WhyLink branchId={row.branch_id} day={row.business_date} checks={row.checks} shop={shop} words="Why this amount?" />;
  if (!below && !looksWrong(row.checks)) return link || null;
  return (
    <div role="note" className="alert alert-warning">
      <div className="stack">
        <p>{below ? 'The cash cannot be below zero, so something was entered wrongly.' : flag && row.checks?.includes('banked_differs') ? <Amounts>{`The banking does not match. ${flag}.`}</Amounts> : 'Something does not add up on this day.'} See the likely causes and put it right.</p>
        {link}
      </div>
    </div>
  );
}

export function CashDay({ row, shop, links = {}, children }: { row: CashDailyRow; shop: string; links?: DayLinks; children?: ReactNode }) {
  const now = useBusinessToday();
  const today = row.business_date === now;
  const day = shortRange(row.business_date ?? now, row.business_date ?? now, now);
  const imported = row.ledger_basis === false || row.historical === true;
  const answer = dayAnswer(row, today);
  const flows = dayInOut(row);
  const lines = dayLines(row, links);
  const none = [...lines.inside, ...lines.outside, ...lines.other].filter((l) => !moved(l));
  const other = lines.other.filter(moved);
  const flag = dayFlagWords(row, money);
  // For a reader who is sent the closing, the figures of the banking and the day's profit are the second thing to read.
  const bank = dayClosing(row) === undefined ? [] : [
    ...line('Cash expected', row.cash_expected_minor), ...line('Expected to bank', row.expected_to_bank_minor),
    ...line('Unbanked so far', row.unbanked_running_minor), ...line('Profit for the day', row.daily_profit_minor),
  ];
  const facts = (none.length > 0 || bank.length > 0) && (
    <FoldedRows label="More about the day">
      {bank.length > 0 && (
        <FoldedRow label="Banking and profit" value={flag || undefined} testId="cash-day-bank">
          <RowList label="Banking and profit"><Rows lines={bank} /></RowList>
        </FoldedRow>
      )}
      {none.length > 0 && (
        <FoldedRow label={`Nothing ${today ? 'today' : 'that day'} for ${none.length} ${none.length === 1 ? 'other' : 'others'}`} testId="cash-day-none">
          <RowList label="Nothing on this day"><Rows lines={none} /></RowList>
        </FoldedRow>
      )}
    </FoldedRows>
  );
  return (
    <article className="cash-day" aria-label={`${shop}, ${day}`} data-tour="cash-day">
      {answer && <KeyFigure label={answer.label} covers={<Covers place={shop} days={day} />} value={money(answer.minor)} tour="cash-day-answer" />}
      {imported && <Hint full><ImportedBadge /> These figures come from the old app, not from the books.</Hint>}
      <WhyThisAmount row={row} shop={shop} closing={dayClosing(row)} />
      <PageColumns label="More about the day" facts={facts || undefined}>
        {row.opening_minor !== undefined && <Card><RowList><ListRow title="Started the day with" amount={<Money minor={row.opening_minor} />} /></RowList></Card>}
        <Side title="Money in" total={flows?.inMinor} lines={lines.inside} none={today ? 'Nothing yet today' : 'Nothing that day'} />
        <Side title="Money out" total={flows?.outMinor} lines={lines.outside} none={today ? 'Nothing yet today' : 'Nothing that day'} />
        {other.length > 0 && <Card><RowList><ListRow title="Other changes" meta="Made in the books" amount={<Money minor={other[0]?.minor ?? 0} />} /></RowList></Card>}
        {children}
      </PageColumns>
    </article>
  );
}
