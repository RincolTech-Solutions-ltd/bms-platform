import { businessToday, daysBefore, type SalePayment } from '../../../api/retail';
import { presetRange, showRange } from '../../../app/ui/PeriodPicker';
import { periodName, shortRange } from '../../../app/ui/ReportHead';
import { periodTitle, salesWord } from './sales-grouped-state';

// The words of All sales, day by day (issue #1509).

/** The days All sales opens on: this week, up to whatever day it is. */
export const usualDays = (today: string) => ({ from: presetRange('week', today).from, to: '' });

/** "Today, 24 Dec", "Yesterday, 23 Dec", "Tuesday 22 Dec"; the year only when it is not this one. */
export function dayName(day: string, today: string = businessToday()): string {
  const near = day === today ? 'Today' : day === daysBefore(today, 1) ? 'Yesterday' : null;
  if (near) return `${near}, ${shortRange(day, day, today)}`;
  const weekday = periodTitle('day', day).split(' ')[0] ?? '';
  return `${weekday} ${shortRange(day, day, today)}`;
}

const NAMED: Record<string, string> = {
  Today: 'today', Yesterday: 'yesterday', 'This week': 'this week', 'Last 7 days': 'in the last 7 days', 'This month': 'this month',
  'Last 30 days': 'in the last 30 days', 'Last month': 'last month', 'This year': 'this year', 'Every day': 'so far',
};
const PAID: Record<SalePayment, string> = { cash: 'by cash', mobile_money: 'by mobile money', bank: 'by bank', credit: 'on credit' };

/** The days after a word: "today", "on Tuesday 22 Dec", "this week", "in these days". */
export function whenWords(from: string, to: string, day: string, today: string): string {
  if (day) return day === today ? 'today' : day === daysBefore(today, 1) ? 'yesterday' : `on ${dayName(day, today)}`;
  return NAMED[periodName(from, to, today)] ?? 'in these days';
}

/** What the one big amount is: "Sold this week", "Sold this month by cash", "Profit on Tuesday 22 Dec". */
export function figureLabel({ from, to, day, method, profit }: { from: string; to: string; day: string; method: SalePayment | ''; profit: boolean }): string {
  const today = businessToday();
  return [profit ? 'Profit' : 'Sold', whenWords(from, to, day, today), method && PAID[method]].filter(Boolean).join(' ');
}

/** The line under it: "20 sales, 21 to 24 Dec". */
export function figureNote(count: number, from: string, to: string): string {
  return `${salesWord(count)}, ${from === '' ? showRange('', to === businessToday() ? '' : to).replace(/^E/, 'e') : shortRange(from, to, businessToday())}`;
}
