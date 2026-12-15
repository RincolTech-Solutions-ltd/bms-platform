import type { Expense, ExpenseCategory, ExpenseItem, ExpenseRequest, PaidFrom } from '../../../api/retail';
import { amountOrNull, dateFields, type EntryDate } from './cash-state';
import { deleteReasonOf, typedAmount } from './sale-actions-state';

// The expense form's rules (FR-RET-17, FR-RET-24): the items offered depend on the chosen category and only
// active ones are offered, and an item flagged "needs an explanation" makes the explanation field appear and
// be required. The lists are tenant data; none is hard coded.

export const MIN_EXPLANATION = 3;

/** The categories a new expense may use: the active ones. */
export const activeCategories = (categories: ExpenseCategory[]): ExpenseCategory[] => categories.filter((c) => c.active !== false);

/** The items of the chosen category only, active ones only; none until a category is chosen. */
export function itemsOf(categories: ExpenseCategory[], categoryId: string): ExpenseItem[] {
  const category = categories.find((c) => c.id === categoryId);
  return (category?.items ?? []).filter((i) => i.active !== false);
}

/** The list with an item added in place to its category (ADR-118); an item already there is left as it is. */
export function withItem(categories: ExpenseCategory[] | undefined, categoryId: string, item: ExpenseItem): ExpenseCategory[] | undefined {
  return categories?.map((c) => (c.id !== categoryId || (c.items ?? []).some((i) => i.id === item.id) ? c : { ...c, items: [...(c.items ?? []), item] }));
}

/** True when the chosen item is flagged "needs an explanation". */
export function needsExplanation(categories: ExpenseCategory[], categoryId: string, itemId: string): boolean {
  return itemsOf(categories, categoryId).find((i) => i.id === itemId)?.requires_explanation === true;
}

export interface ExpenseInput {
  branchId: string;
  /** ADR-120: the date the form decided; only an owner's earlier day is sent, with its reason. */
  entry: EntryDate;
  categoryId: string;
  itemId: string;
  partyId: string;
  amount: string;
  explanation: string;
  /** Issue #1134: where the money came from; shop cash when not chosen. */
  paidFrom?: PaidFrom;
  /** An edit (issue #830) always names its source, so moving it back to shop cash is sent too. */
  editing?: boolean;
}

export interface ExpensePlan {
  problem: string | null;
  request: ExpenseRequest;
}

/** What to send, and what (if anything) blocks it. The explanation is sent only for an item that needs one. */
export function planExpense(input: ExpenseInput, categories: ExpenseCategory[]): ExpensePlan {
  const minor = amountOrNull(input.amount);
  const explain = needsExplanation(categories, input.categoryId, input.itemId);
  const request: ExpenseRequest = {
    branch_id: input.branchId,
    ...dateFields(input.entry),
    category_id: input.categoryId,
    item_id: input.itemId,
    amount_minor: minor ?? 0,
    ...(input.partyId ? { party_id: input.partyId } : {}),
    ...(explain ? { explanation: input.explanation.trim() } : {}),
    // Shop cash is the server's default, so a new cash expense is sent as it was before issue #1134; an edit always names it.
    ...((input.paidFrom && input.paidFrom !== 'cash') || input.editing ? { paid_from: input.paidFrom ?? 'cash' } : {}),
  };
  if (!input.categoryId) return { problem: 'Choose a category.', request };
  if (!input.itemId || !itemsOf(categories, input.categoryId).some((i) => i.id === input.itemId)) return { problem: 'Choose an item.', request };
  if (minor === null) return { problem: 'Enter the amount in whole shillings.', request };
  if (explain && input.explanation.trim().length < MIN_EXPLANATION) return { problem: `Explain this expense in at least ${MIN_EXPLANATION} characters.`, request };
  if (input.entry.reasonMissing) return { problem: 'Say why the date is earlier than today.', request };
  return { problem: null, request };
}

// Edit and Delete an expense as in the owner's old app (issue #830). Underneath, Delete is the void of FR-RET-28 and Edit is
// POST /retail/expenses/{id}/replace, the void and a new expense in one transaction: the old one is kept, marked Voided, its
// reason saying it was edited; the new one's explanation names it ("Replaces the Fuel entry of 2026-11-02, edited.").

/** The reason kept on a deleted expense when none was typed. */
export const EXPENSE_DELETE_REASON = 'Deleted from the expenses screen';

/** The reason sent with Delete: a full typed reason, else the default with any shorter words kept after it. */
export const deleteExpenseReason = (text: string): string => deleteReasonOf(text, EXPENSE_DELETE_REASON);

/** The form filled in with an expense, to be edited. */
export const draftOfExpense = (e: Expense) => ({
  date: e.business_date ?? '',
  categoryId: e.category_id ?? '',
  itemId: e.item_id ?? '',
  partyId: e.party_id ?? '',
  amount: typedAmount(e.amount_minor ?? 0),
  paidFrom: e.paid_from ?? 'cash',
  // The words the server adds to name the expense it replaced are not the person's own: the next edit adds them afresh.
  explanation: (e.explanation ?? '').replace(/\s*Replaces the .* entry of .*, edited\.$/, ''),
});

// Issue #1134 (ADR-167): an expense is paid from the shop's cash (the drawer, the default), its savings or the bank.

/** The choices of "Paid from", in the order the form shows them. */
export const PAID_FROM_LABELS: Record<PaidFrom, string> = { cash: 'Shop cash', savings: 'Shop savings', bank: 'Bank' };

/** The sources a person may pay from at a shop: shop cash always, savings with profit read, the bank with withdrawals. */
export function paidFromChoices(may: { savings: boolean; bank: boolean }): PaidFrom[] {
  return (['cash', 'savings', 'bank'] as const).filter((p) => p === 'cash' || may[p]);
}

/** Issue #1134 (the lead's decision on the review of #1135): offline the form keeps a non cash source and blocks the save. */
export const PAID_FROM_NEEDS_NETWORK = 'Paying from savings or the bank needs the network.';

/** The words after an expense's amount in a list: "from savings" or "from bank"; nothing for shop cash. */
export function paidFromWords(paidFrom: PaidFrom | undefined): string {
  return paidFrom === 'savings' ? 'from savings' : paidFrom === 'bank' ? 'from bank' : '';
}
