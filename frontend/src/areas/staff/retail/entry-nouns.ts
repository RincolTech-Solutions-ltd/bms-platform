import { businessToday, showDayMonth } from '../../../api/business-day';
import { RETAIL_CURRENCY } from '../../../api/retail';
import { formatMinor } from '../../../components/money';
import { DAY_FIELDS } from '../../../offline/entries';
import type { EntryKind, OutboxItem } from '../../../offline/outbox';

// Issue #1734: what an entry is, for the note that says how it stands. With a noun a person knows what to look for in the lists.

/** By the first word of the name its form keeps its draft under. `kept-draft-guard.test.ts` asks a word for every form. */
export const FORM_NOUNS: Record<string, string> = {
  'account-payment': 'A payment', 'add-many': 'A list of items', advance: 'An advance', banking: 'A banking', expense: 'An expense', 'expense-edit': 'A change of an expense',
  'goods-received': 'A delivery', 'invest-early': 'An early withdrawal', 'invest-fund': 'A funding', 'invest-pay_return': 'A payment', 'invest-payout': 'A payment', 'invest-reverse': 'A reversal',
  'invest-rollover': 'A rollover', 'landed-cost': 'A landed cost', 'lending-collect': 'A payment link', 'lending-disburse': 'A disbursement', 'lending-fee-back': 'A fee paid back',
  'lending-renew': 'A renewal', 'lending-repay': 'A repayment', 'lending-reverse': 'A reversal', 'lending-waive': 'A waiver', 'lending-write-off': 'A write-off', order: 'An order',
  'platform-payment': 'A payment', 'purchase-order': 'A purchase order', quotation: 'A quotation', repayment: 'A repayment', restock: 'A purchase', 'restock-again': 'A purchase',
  'restock-edit': 'A change of a purchase', 'restock-void': 'A correction of a purchase', sale: 'A sale', 'sale-edit': 'A change of a sale', 'sale-pay': 'A payment', 'sale-return': 'A return',
  'sale-write-off': 'A write-off', savings: 'A savings record', 'savings-close': 'A closure', 'savings-collect': 'A payment link', 'savings-deposit': 'A deposit', 'savings-reverse': 'A reversal',
  'savings-withdraw': 'A withdrawal', 'supplier-bill': 'A supplier invoice', 'supplier-credit': 'A credit note', 'supplier-payment': 'A payment', transfer: 'A stock move',
  usage: 'A usage or damage record', withdrawal: 'A withdrawal',
};
const KIND_NOUNS: Partial<Record<EntryKind, string>> = {
  expense: 'An expense', savings: 'A savings record', banking: 'A banking', withdrawal: 'A withdrawal', purchase: 'A purchase', transfer: 'A stock move', usage: 'A usage or damage record',
  items: 'A list of items', price: 'A price change', stocktake: 'A stock count', 'sale-payment': 'A payment', 'account-payment': 'A payment', advance: 'An advance', repayment: 'A repayment',
};

/** "An expense was sent on 22 Dec. Check whether it was recorded before you enter it again." The day is all that is still known. */
export function sentEarlierWords(form: string | undefined, sentAt: number | null): string {
  return `${FORM_NOUNS[form?.split(':')[0] ?? ''] ?? 'This'} was sent ${sentAt === null ? 'earlier' : `on ${showDayMonth(businessToday(new Date(sentAt)))}`}. Check whether it was recorded before you enter it again.`;
}

/** "A sale of UGX 45,000 from 22 Dec": the day only when it is another one than today. */
export function whatItIs(item: OutboxItem): string {
  const day = DAY_FIELDS.map((f) => item.entry?.body[f]).find((d): d is string => typeof d === 'string') ?? businessToday(new Date(item.occurredAt));
  return `${item.entry ? KIND_NOUNS[item.entry.kind] ?? 'An entry' : 'A sale'}${item.totalMinor > 0 ? ` of ${formatMinor(item.totalMinor, RETAIL_CURRENCY)}` : ''}${day === businessToday() ? '' : ` from ${showDayMonth(day)}`}`;
}
