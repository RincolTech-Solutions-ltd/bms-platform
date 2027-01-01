import { HowPaid } from '../../../app/ui/HowPaid';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createLazyRoute, useRouter } from '@tanstack/react-router';
import { useMemo, useRef, useState } from 'react';
import { BusyButton } from '../../../app/ui/BusyButton';
import { ChoicePicker } from '../../../app/ui/ChoicePicker';
import { MoneyAmountInput } from '../../../app/ui/MoneyInput';
import { icons } from '../../../components/icons';
import { Segmented } from '../../../app/ui/Segmented';
import { listMyApprovals } from '../../../api/client';
import { businessToday, isWaiting, retail, type ApprovalWaiting, type Expense, type ExpenseCategory, type ExpenseGroup, type ExpenseItem, type PaidFrom } from '../../../api/retail';
import { FoldedRow, FoldedRows } from '../../../app/ui/FoldedRow';
import { KeyFigure } from '../../../app/ui/KeyFigure';
import { Card, ListRow, RowList } from '../../../app/ui/ListRow';
import { showRange } from '../../../app/ui/PeriodPicker';
import { PageDays } from '../../../app/ui/ReportHead';
import { Loading } from '../../../components/states';
import { Covers } from '../covers';
import { type FiguresCover } from '../covers-words';
import { useOnTime } from '../../../app/ui/useOnTime';
import { useStaff } from '../context';
import { CashRecords, useCashDays, useCashOnly, useCashScope } from './cash-records';
import { Hint } from '../../../app/ui/Hint';
import { reportPage } from './report-page';
import { DateField, Saved, useEntryDate, useLeftBox, useLeave, useMayVoid, useReadScope, useSavedFor } from './cash-ui';
import { amountOrNull, recordsWord, voidLandsOn, voidOffered, type CashFigures } from './cash-state';
import type { ReportDays } from './remembered';
import { EXPENSE_LEVELS, EXPENSE_ORDER } from './list-chain-state';
import {
  MIN_EXPLANATION, PAID_FROM_LABELS, PAID_FROM_NEEDS_NETWORK, activeCategories, deleteExpenseReason, draftOfExpense, itemsOf, needsExplanation, paidFromChoices, paidFromWords, planExpense, withItem,
} from './expenses-state';
import { useBusinessToday } from '../../../app/ui/useBusinessToday';
import { keepSent, sentAs } from '../../../api/sent-keys';
import { SaveButton, SentEarlier, UnsureEntry, dayNote } from './clear-form';
import { newIdempotencyKey, useDayDraft, useWhenRestored } from './idempotency';
import { PartyPicker, useCashParties } from './party-picker';
import { CASHBOOK_READ, EXPENSE_RECORD, PROFIT, WITHDRAWAL_RECORD, holds, holdsAt, needsOf, TILL } from './permissions';
import { AddButton, ScreenLink } from './screen-link';
import { useCrumbLabel } from '../../../components/breadcrumbs';
import { hasEarlierStep, readParam, useAddressText, writeParams } from '../../../app/back';
import { lateWords, nowIn, useLateOutcome } from '../../../app/ui/PickerWithAdd';
import { useSayDone, useSayLate, useToast } from './toast';
import { BranchRequired, Gate, Problem, WaitingForApproval, money, useBranchName, useSingleBranch, buttonAmount } from './ui';
import { showDate } from './transfers';
import { ActionBar, ActionWords } from '../../../app/ui/ActionBar';
import { AddByName, EmptyChoice, showsEmptyChoice, type AddInline, type ChoiceAdd } from '../../../app/ui/EmptyChoice';
import { BranchLink, addOn } from './screen-link';
import type { Kept } from '../../../offline/entries';
import { useOwnDay } from '../../../offline/being-changed';
import { EditNeedsInternet, KeptOnPhone, OfflineFormNote, isKept, useEntrySave } from '../../../offline/keep-entry';
import { RECEIPT_KEPT, RECEIPT_KEPT_NOTE, RECEIPT_LATER_NOTE, ReceiptPhoto, ReceiptPhotoChoice, bounded, useFormPhoto, withPhotoNote } from './receipt-photo';
import { Amounts } from '../../../components/Amounts';
import { useFromTheTop } from '../../../app/ui/kept-place';

// Company expenses (FR-RET-24): shop, date, category, then an item of that category, an optional
// beneficiary, the amount, and an explanation when the item needs one. An optional receipt photo (issue #819, ADR-124) is
// sent first and named by the expense's receipt_document_id; offline the expense is kept without it.

interface ExpenseDraft { date: string; dateReason?: string; categoryId: string; itemId: string; partyId: string; amount: string; explanation: string; paidFrom?: PaidFrom }

export function ExpenseForm({ branchId, onSaved, onWaiting, replaces, onCancel, onDone }: {
  branchId: string;
  onSaved?: (saved: Expense) => void;
  onWaiting?: (amountMinor: number, approvalId: string | undefined) => void;
  /** Edit (issue #830): the form opens filled in with this expense; saving voids it and saves the form as a new one naming it. */
  replaces?: Expense;
  onCancel?: () => void;
  /** The form is on its own page (issue #1142): its kept-on-the-phone screen has Done, back to the list. */
  onDone?: () => void;
}) {
  const sayDone = useSayDone();
  const queryClient = useQueryClient();
  const { me } = useStaff();
  const { key, draft, setDraft, finish, discard, sending, name, day, chooseDay, dayNow, forFix, askDay } = useDayDraft<'date', ExpenseDraft>(replaces ? `expense-edit:${me.user_id ?? ''}:${replaces.id ?? ''}` : `expense:${me.user_id ?? ''}:${branchId}`, 'date', replaces ? draftOfExpense(replaces) : {
    date: '', categoryId: '', itemId: '', partyId: '', amount: '', explanation: '',
  });
  const today = useBusinessToday();
  const categories = useQuery({ queryKey: ['retail', 'expense-categories', true], queryFn: () => retail.listExpenseCategories({ activeOnly: true }) });
  const parties = useCashParties();
  const list = categories.data ?? [];
  const items = itemsOf(list, draft.categoryId);
  const explain = needsExplanation(list, draft.categoryId, draft.itemId);
  // Issue #1007: the category and the item are picked by typing the first letters, as an item is (ChoicePicker).
  const categoryChoices = useMemo(() => activeCategories(list).map((c) => ({ id: c.id ?? '', name: c.name ?? '' })), [list]);
  const itemChoices = useMemo(() => items.map((i) => ({ id: i.id ?? '', name: i.name ?? '' })), [items]);
  // Issue #812: offline, or when the network drops, a new expense is kept on the phone; an edit stays online only.
  const entries = useEntrySave();
  useFromTheTop(entries.kept);
  // ADR-137: anyone may enter today or one of the last 7 days; the owner any earlier day with a reason. Issue #1041: offline
  // too, the date box shows and the day chosen travels with the entry kept on the phone; today is the phone's day.
  const entry = useEntryDate(branchId, day, draft.dateReason, true, useOwnDay(key));
  // Issue #1134 (ADR-167): Paid from, shop cash unless the owner chooses the shop's savings or the bank. A source the person
  // may not choose (an edited expense the owner paid from savings) is kept and shown, never changed to shop cash. Offline a
  // savings or bank expense is not saved: the server checks those balances when it is sent.
  const sources = paidFromChoices({ savings: holdsAt(me, PROFIT, branchId), bank: holdsAt(me, WITHDRAWAL_RECORD, branchId) });
  const paidFrom: PaidFrom = draft.paidFrom ?? 'cash';
  const fixedSource = !sources.includes(paidFrom);
  const needsNetwork = entries.offlineMode && paidFrom !== 'cash';
  const built = planExpense({ branchId, ...draft, paidFrom, editing: replaces !== undefined, entry }, list);
  // Sent again while it may be recorded, it goes as it first went: after midnight the day would be in it too (issue #1576).
  const again = sentAs<typeof built.request>(key, draft);
  const plan = again ? { ...built, problem: null, request: again } : built;
  const detail = [list.find((c) => c.id === draft.categoryId)?.name, items.find((i) => i.id === draft.itemId)?.name, entry.earlier ? `for ${showDate(entry.day)}` : undefined].filter(Boolean).join(', ');
  // Issue #819: the photo is sent once per file chosen, so a retry under the same key names the same document; an edit keeps
  // the photo the expense had unless another is chosen. A photo that fails, or takes longer than RECEIPT_SEND_MS, is left out,
  // the expense is saved without it and the saved message says so. Every save, kept on the phone or sent, clears the photo.
  const { photo: receipt, setPhoto: setReceipt, sending: photoGoes, sent: photoWent } = useFormPhoto(name);
  const sentReceipt = useRef<{ file: File; id?: string } | null>(null);
  const photoNote = useRef<string | null>(null);
  const keptPhoto = useRef(false);
  const withReceipt = async () => {
    photoNote.current = null;
    let id = replaces?.receipt_document_id;
    if (receipt) {
      if (!entries.offlineMode && sentReceipt.current?.file !== receipt) {
        sentReceipt.current = await bounded((signal) => retail.sendExpenseReceiptPhoto(receipt, signal)).then((r) => ({ file: receipt, id: r.photo_id }), () => null);
      }
      if (sentReceipt.current?.file === receipt && sentReceipt.current.id) id = sentReceipt.current.id;
      else photoNote.current = RECEIPT_LATER_NOTE;
    }
    return id ? { ...plan.request, receipt_document_id: id } : plan.request;
  };
  const what = replaces ? 'The change to the expense' : `The expense${detail ? ` for ${detail}` : ''}`;
  // success-screen: the Saved panel replaces the form; one that waits for approval says so on the form instead; an edited one (issue #830) closes its form
  const save = useOnTime(useMutation({
    // Edit (issue #830): one call voids the old expense and saves this one naming it, in one transaction on the server, so any
    // refusal (an amount that would wait for an administrator, an item switched off) leaves the old expense as it was.
    onMutate: () => {
      sending();
      photoGoes();
      keepSent(key, draft, plan.request);
    },
    mutationFn: async (): Promise<Expense | ApprovalWaiting | Kept> => {
      const request = await withReceipt();
      // The lead's decision on the second review of #846: an expense kept on the phone never carries its photo (the server's
      // key covers the expense without it, so the copy sent later is the same expense); the photo is added from the record.
      const { receipt_document_id: photoId, ...kept } = request;
      keptPhoto.current = receipt !== null || photoId != null;
      return replaces?.id ? retail.replaceExpense(replaces.id, request, key) : entries.save(
        { kind: 'expense', body: kept, key, branchId, detail, amountMinor: request.amount_minor, fix: { to: RECORD_EXPENSE, draftName: name, ...forFix(draft) } },
        () => retail.createExpense(request, key),
      );
    },
    meta: { success: (saved: Expense) => (isWaiting(saved) ? null : withPhotoNote(`Expense${saved.amount_minor != null ? ` of ${money(saved.amount_minor)}` : ''} ${replaces ? 'updated' : 'saved'}`, photoNote.current)), what, key },
    onSuccess: (saved) => {
      const replaced = entries.replaced();
      // A photo chosen since for the entry that Fix opened is that entry's (issue #1827).
      photoWent();
      sentReceipt.current = null;
      if (isKept(saved)) {
        // After the kept words of the app's toast: the photo stayed behind and is added from the record.
        if (keptPhoto.current) sayDone(RECEIPT_KEPT);
        if (!replaced) discard();
        return;
      }
      if (!replaced) finish();
      void queryClient.invalidateQueries({ queryKey: ['retail'] });
      if (replaced) {
        // Its panel would cover the form of the entry that came in, so the app says it (issue #1827).
        if (isWaiting(saved)) sayDone(`The expense${saved.amount_minor ? ` of ${money(saved.amount_minor)}` : ''} is sent for approval. It is not in the cash book until an administrator approves it.`, undefined, 'info');
        return;
      }
      // ADR-091: an expense worth the business's amount waits for an administrator and is not in the cash book until then.
      if (isWaiting(saved)) onWaiting?.(saved.amount_minor ?? 0, saved.approval_id);
      else onSaved?.(saved);
    },
  }), { blocked: () => blocked, dayNow, what });
  const update = (patch: Partial<ExpenseDraft>) => setDraft((d) => ({ ...d, ...patch }));
  // ADR-118 (issue #802): whoever records expenses adds a missing item in place, the same way as a new beneficiary.
  // A name the category has already picks that item; the new one goes into the list at once and is chosen.
  const [addingItem, setAddingItem] = useState(false);
  const say = useSayLate();
  const late = useLateOutcome(draft.itemId);
  // The server also asks for retail.till.close on every cash book route (ADR-055), so the screen never offers less.
  const addItem: AddInline<ExpenseItem> | null = draft.categoryId !== '' && holdsAt(me, EXPENSE_RECORD, branchId) && holds(me, TILL) ? {
    label: 'Add a new item', name: 'Name of the new item', send: 'Add to the list', maxLength: 100,
    // Issue #810: the category is the one chosen when the name is sent. Changing the category closes the sheet, and an
    // answer that comes after the sheet was closed only adds the item to the category it was sent for.
    create: async (name) => {
      const categoryId = draft.categoryId;
      const row = await retail.createExpenseItem(categoryId, { name, reuse_existing: true });
      queryClient.setQueryData<ExpenseCategory[]>(['retail', 'expense-categories', true], (old) => withItem(old, categoryId, row));
      void queryClient.invalidateQueries({ queryKey: ['retail', 'expense-categories'] });
      return row;
    },
    onAdded: (row, open) => {
      if (!open) return say(lateWords(late(row.id), nowIn(row.name, 'expense items')));
      setDraft((d) => (d.categoryId === draft.categoryId ? { ...d, itemId: row.id ?? '', explanation: '' } : d));
    },
  } : null;
  const { left, box, form } = useLeftBox(draft.amount.trim() !== '');
  const editOffline = replaces !== undefined && entries.offlineMode;
  const blocked: boolean = plan.problem !== null || save.isPending || editOffline || needsNetwork;
  if (entries.kept) return <KeptOnPhone item={entries.kept} onNew={entries.another} onDone={onDone} note={keptPhoto.current ? RECEIPT_KEPT_NOTE : null} />;
  const thisEntry = { save, formKey: key, onClear: () => { discard(); setReceipt(null); sentReceipt.current = null; save.reset(); }, children: replaces ? 'Start again' : 'This is a new expense' };
  return (
    <form {...form} onSubmit={(e) => { e.preventDefault(); if (!blocked) save.mutate(); }}>
      <SentEarlier {...thisEntry} />
      {editOffline ? <EditNeedsInternet /> : entries.offlineMode && <OfflineFormNote what="expense" />}
      <DateField id="expense-date" label="Date" entry={entry} value={entry.day} chosen={draft.date} reason={draft.dateReason} ask={askDay} onChange={chooseDay} onReason={(dateReason) => update({ dateReason })} />
      {!entries.offlineMode && entry.earlier && <p><ScreenLink screen="cashSummary" to="/staff/retail/cash-summary" search={{ day: entry.day }}>Cash book for {showDate(entry.day)}</ScreenLink></p>}

      {showsEmptyChoice(categories, categories.data && activeCategories(list)) ? (
        <EmptyChoice id="expense-category" label="Category" load={categories} text="No expense categories yet." ask="Ask the owner to add expense categories first."
          add={addOn(me, 'expenseSetup', 'Add an expense category', '/staff/retail/expense-lists')} />
      ) : (
      <>
      <ChoicePicker
        id="expense-category" label="Category" choices={categoryChoices} value={draft.categoryId} prompt="Choose a category" noun={{ one: 'category', many: 'categories' }}
        onChange={(categoryId) => { setAddingItem(false); update({ categoryId, itemId: '', explanation: '' }); }}
      />

      </>
      )}

      {addingItem && addItem ? (
        <AddByName id="expense-item-add" title={addItem.label} add={{ ...addItem, onAdded: (row, open) => { if (open) setAddingItem(false); addItem.onAdded(row, open); } }} onCancel={() => setAddingItem(false)} />
      ) : draft.categoryId !== '' && items.length === 0 ? (
        <EmptyChoice id="expense-item" label="Item" text="This category has no items yet." ask="Ask the owner to add its items first."
          add={addItem ?? (addOn(me, 'expenseSetup', 'Add an item to it', '/staff/retail/expense-lists') as ChoiceAdd<ExpenseItem> | null)} />
      ) : (
      <>
      <ChoicePicker
        id="expense-item" label="Item" choices={itemChoices} value={draft.itemId} prompt="Choose an item" noun={{ one: 'item', many: 'items' }}
        disabled={draft.categoryId === ''} disabledText="Choose a category first" onChange={(itemId) => update({ itemId, explanation: '' })}
      />
      {addItem && <button type="button" className="btn-sm" onClick={() => setAddingItem(true)}>{addItem.label}</button>}
      </>
      )}

      {explain && (
        <>
          <label htmlFor="expense-explanation">Explanation (required, at least {MIN_EXPLANATION} characters)</label>
          <input id="expense-explanation" maxLength={300} value={draft.explanation} onChange={(e) => update({ explanation: e.target.value })} aria-required="true" />
        </>
      )}

      <PartyPicker
        id="expense-party" keeps={replaces === undefined} label="Beneficiary (optional)" parties={parties.data ?? []} loading={parties.data === undefined} load={parties} kinds={['other']} value={draft.partyId}
        onChange={(partyId) => update({ partyId })} thing="beneficiary" noneLabel="No beneficiary" optional
      />

      <label htmlFor="expense-amount">Amount</label>
      <MoneyAmountInput id="expense-amount" value={draft.amount} onChange={(v) => update({ amount: v })} {...box} data-needed={(draft.amount.trim() !== '' && amountOrNull(draft.amount) === null) || undefined} />

      {fixedSource ? (
        <>
          <p className="field-label">Paid from</p>
          <p data-testid="expense-paid-from-kept">{PAID_FROM_LABELS[paidFrom]}</p>
        </>
      ) : sources.length > 1 && (
        <>
          <HowPaid label="Paid from" tour="expense-paid-from" ways={sources.map((value) => ({ value, label: PAID_FROM_LABELS[value] }))} value={paidFrom} onChange={(value) => update({ paidFrom: value })} />
          {paidFrom !== 'cash' && <p className="hint">Leaves the drawer alone and still counts in profit.</p>}
        </>
      )}

      <ReceiptPhotoChoice id="expense-receipt" file={receipt} onChange={setReceipt} />

      {needsNetwork && <p role="alert" className="rt-flag">{PAID_FROM_NEEDS_NETWORK}</p>}
      {left && plan.problem && draft.categoryId !== '' && draft.amount.trim() !== '' && <p role="alert" className="rt-flag">{plan.problem}</p>}
      <Problem error={save.error} />
      <UnsureEntry {...thisEntry} note={dayNote(plan.request, day, today, false)} />
      <ActionBar>
        <SaveButton {...thisEntry} button={
          <BusyButton busy={save.isPending} type="submit" className="rt-primary" notReady={blocked}>
            <ActionWords amount={buttonAmount(plan.request?.amount_minor)}>{replaces ? 'Save changes' : 'Save expense'}</ActionWords>
          </BusyButton>
        } />
        {onCancel && <button type="button" /* busy-exempt: cancel waits for the save */ className="btn-ghost" disabled={save.isPending} onClick={onCancel}>Cancel</button>}
      </ActionBar>
    </form>
  );
}

/** The page of the expense form, Add expense (issue #1142, ADR-169): on its own, never above a report or a list. */
export const RECORD_EXPENSE = '/staff/retail/expenses/new';

/** The address of the form page opened on one expense to edit it: its id, and its shop and day, so the page can find it again. */
export function editExpenseSearch(row: Pick<Expense, 'id' | 'branch_id' | 'business_date'>): Record<string, string> {
  return { edit: row.id ?? '', branch: row.branch_id ?? '', day: row.business_date ?? '' };
}

/**
 * The expense form filled in with `row` (issue #830), on the form page since issue #1142: saving voids the old one and saves the
 * new one naming it, in one call; `onDone` then leaves the page, given the new one. Cancel leaves it too, changing nothing.
 */
export function EditExpense({ row, onDone }: { row: Expense; onDone: (saved?: Expense) => void }) {
  const landsOn = voidLandsOn(row.void_lands_on, row.business_date, row.paid_from);
  return (
    <>
      {landsOn && <p className="hint" data-testid="edit-expense-lands-on">Saving deletes the old expense. {landsOn}</p>}
      <ExpenseForm branchId={row.branch_id ?? ''} replaces={row} onSaved={onDone} onWaiting={() => onDone()} onCancel={() => onDone()} />
    </>
  );
}

/**
 * Edit and Delete on an opened expense (issues #830 and #1513), offered where the expense may be voided (retail.cashbook.void, the
 * owner's). Delete asks first and voids it; Edit opens the expense form page filled in (issue #1142), and saving voids the old one and
 * saves the new one naming it (needs retail.expense.record there too). Both keep the old expense, marked Voided.
 */
export function ExpenseActions({ row, onDeleted }: { row: Expense; onDeleted?: () => void }) {
  const { me } = useStaff();
  const queryClient = useQueryClient();
  const router = useRouter({ warn: false });
  return (
    <FoldedRows label="Change this expense">
      {holdsAt(me, EXPENSE_RECORD, row.branch_id ?? '') && (
        <ListRow title="Edit this expense" onClick={() => {
          // The record already in hand opens the form at once; the page looks it up again by its shop and day after a reload.
          queryClient.setQueryData(['retail', 'expense-to-edit', row.id], row);
          void router?.navigate({ to: RECORD_EXPENSE as never, search: editExpenseSearch(row) as never });
        }} />
      )}
      <FoldedRow label="Delete this expense" tour="record-void">{(close) => <DeleteExpense row={row} onDeleted={onDeleted} onClose={close} />}</FoldedRow>
    </FoldedRows>
  );
}

function DeleteExpense({ row, onDeleted, onClose }: { row: Expense; onDeleted?: () => void; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [reason, setReason] = useState('');
  const key = useRef(newIdempotencyKey());
  // toast-exempt: the Expenses screen says it through onDeleted (show with success)
  const remove = useMutation({
    meta: { what: `The deletion of the expense${row.item_name ? ` for ${row.item_name}` : ''}`, key: () => key.current },
    mutationFn: () => retail.voidExpense(row.id ?? '', deleteExpenseReason(reason), key.current),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['retail'] });
      onDeleted?.();
    },
  });
  return (
    <form className="stack" aria-label="Delete this expense" onSubmit={(e) => { e.preventDefault(); if (!remove.isPending) remove.mutate(); }}>
      <p className="alert alert-warning" data-testid="delete-expense-question">
        <strong>Delete this expense?</strong> {row.paid_from === 'savings' || row.paid_from === 'bank' ? 'It stops counting in the reports.' : 'It stops counting in the cash book and the reports.'} It stays in this list marked Voided. {voidLandsOn(row.void_lands_on, row.business_date, row.paid_from)}
      </p>
      <label htmlFor={`delete-expense-${row.id ?? ''}`}>Why? (optional)</label>
      <input id={`delete-expense-${row.id ?? ''}`} maxLength={300} value={reason} onChange={(e) => { key.current = newIdempotencyKey(); setReason(e.target.value); }} />
      <Problem error={remove.error} />
      <p className="cluster">
        <BusyButton busy={remove.isPending} type="submit" className="btn-danger">Yes, delete it</BusyButton>
        <button type="button" /* busy-exempt: keep waits for the delete */ className="btn-ghost" disabled={remove.isPending} onClick={() => { setReason(''); remove.reset(); onClose(); }}>Keep it</button>
      </p>
    </form>
  );
}

/** Issue #816: each group of the expense records totals what was spent; issue #1142: by category and by item too, from the rows in hand. */
const EXPENSE_FIGURES: CashFigures<Expense> = {
  amount: (r) => r.amount_minor, category: (r) => ({ id: r.category_id, name: r.category_name }), item: (r) => ({ id: r.item_id, name: r.item_name }),
};

/**
 * The expenses of the days chosen (issue #1513): day by day on Expenses, and in the levels of Group by (issue #1142: shop, year, month,
 * category, day, the item on offer too). The Expenses report (`report`) is the levels alone, opened at the top, and keeps its own place.
 */
function ExpenseTree({ days, scope, steps, list, report, onVoided }: { days: ReportDays; scope: string[] | undefined; /** On the steps the server adds up (issue #1868): the records of the last one only. */ steps: boolean; list: 'expenses' | 'expensesReport'; report?: boolean; onVoided?: (message: string) => void }) {
  const { me } = useStaff();
  const mayVoid = useMayVoid();
  const [cashOnly, everyWay] = useCashOnly();
  const query = useQuery({
    queryKey: ['retail', 'expenses', scope, days.from, days.to, ...(cashOnly ? ['cash'] : [])],
    queryFn: () => retail.listExpenses({ branchIds: scope, from: days.from, to: days.to, includeVoided: true, ...(cashOnly ? { cashOnly } : {}) }),
    enabled: !steps,
  });
  return (
    <CashRecords
      query={query}
      read={(at) => retail.listExpenses({ branchIds: at.branchIds, from: at.from, to: at.to, categoryId: at.categoryId, itemId: at.itemId, includeVoided: true, ...(at.cashOnly ? { cashOnly: true } : {}) })}
      cashOnly={cashOnly ? { words: 'Showing only the expenses paid from the cash drawer.', every: 'Show every expense', onEvery: everyWay } : undefined}
      days={days}
      ownDays={report}
      report={report}
      list={list}
      scope={scope}
      what="expense"
      totalWord="Spent"
      empty="No expenses recorded in these days."
      levels={EXPENSE_ORDER}
      known={EXPENSE_LEVELS}
      figures={EXPENSE_FIGURES}
      parts={[{ title: 'What it was for', level: 'category' }]}
      exporting={{
        // Issue #1243 (ADR-196): the level, shop, days, category and item on screen.
        key: 'retail.export.expenses',
        what: 'the expenses on screen',
        params: (level, sel) => ({
          level, branch_id: sel.branchId ? [sel.branchId] : scope, from: sel.from, to: sel.to, category_id: sel.categoryId, item_id: sel.itemId,
          // Issue #1870: a list narrowed to the cash drawer exports only that.
          ...(cashOnly ? { cash_only: 'true' } : {}),
        }),
      }}
      words={(row) => ({
        title: row.item_name ?? row.category_name ?? 'Expense',
        about: [row.item_name && row.category_name, row.party_name && `for ${row.party_name}`],
        tag: paidFromWords(row.paid_from) || undefined,
      })}
      facts={(row) => [
        row.category_name !== undefined && { label: 'Category', value: row.category_name },
        !!row.party_name && { label: 'For', value: row.party_name },
        row.paid_from !== undefined && { label: 'Paid from', value: PAID_FROM_LABELS[row.paid_from] },
        !!row.explanation && { label: 'Explanation', value: row.explanation },
      ]}
      record={(row) => (
        <>
          <ReceiptPhoto kind="expense" recordId={row.id} has={row.receipt_document_id != null} canAdd={!row.voided && holdsAt(me, EXPENSE_RECORD, row.branch_id ?? '')} />
          {voidOffered(row, mayVoid(row.branch_id)) && <ExpenseActions row={row} onDeleted={() => onVoided?.('Expense deleted.')} />}
        </>
      )}
    />
  );
}

export function ExpenseRecords({ onVoided }: { onVoided?: (message: string) => void }) {
  // Issue #1868: on the steps every shop the person may read. Issue #1001: Savings links here with ?day=YYYY-MM-DD&branch=<shop> to show
  // that shop's expenses for that day (useLinkedShop, in useCashScope).
  const cash = useCashScope('expenses');
  const days = useCashDays('expenses');
  return (
    <section aria-label="Expense records" data-tour="expense-records">
      <ExpenseTree days={days} scope={cash.scope} steps={cash.steps} list="expenses" onVoided={onVoided} />
    </section>
  );
}

/** The person's own expenses of the shop in use that wait for approval (issue #1850): they are in no record below until then. */
function ExpensesWaiting() {
  const { me } = useStaff();
  const scope = useReadScope();
  const mine = useQuery({ queryKey: ['approvals', 'mine'], queryFn: listMyApprovals, enabled: me.asks_approval === true });
  const waiting = (mine.data?.items ?? []).filter((i) => i.action_type === 'retail_expense' && (!scope || scope.includes(i.branch_id ?? '')));
  if (waiting.length === 0) return null;
  const one = waiting.length === 1;
  const sum = money(waiting.reduce((n, i) => n + (i.amount_minor ?? 0), 0));
  return (
    <WaitingForApproval
      title={one ? 'An expense of yours waits for approval.' : `${waiting.length} expenses of yours wait for approval.`}
      what={one ? `${sum} is not in the cash book yet.` : `${sum} together is not in the cash book yet.`}
      who={null} see={one ? waiting[0]?.id : true}
    />
  );
}

/**
 * Expenses (issue #1142, ADR-169): the records, with no form on it. The main button (Add expense) opens the form on its own page, so
 * the records are never under a form the owner has to scroll past; Expenses report and Expense lists are rows under the list.
 */
export function ExpensesScreen() {
  const { me } = useStaff();
  const { show, toast } = useToast();
  return (
    <Gate screen="expenses" title="Expenses">
      {toast}
      <ExpensesWaiting />
      {holds(me, CASHBOOK_READ) && <ExpenseRecords onVoided={(text) => show(text, 'success')} />}
      {/* The related pages under the list, so the page starts with the period and the records (issue #1142). */}
      <ScreenLink screen="expensesReport" to="/staff/retail/expenses-report" tour="expenses-report-link">Expenses report</ScreenLink>
      <ScreenLink screen="expenseSetup" to="/staff/retail/expense-lists" tour="expenses-lists-link">Expense lists</ScreenLink>
      <AddButton screen="recordExpense" to={RECORD_EXPENSE} label="Add expense" tour="expense-add-link" />
    </Gate>
  );
}

export const Route = createLazyRoute('/staff/retail/expenses')({ component: reportPage(ExpensesScreen) });

/**
 * Add expense, the form on its own page (issue #1142, ADR-169): the form alone, as it always was (the draft, Paid from, the day,
 * offline keeping), then the done screen with Record another expense and Done, back to the list. With `?edit=<id>` it is the form filled in with that
 * expense (Edit on a record card), which goes back to where the person came from once saved or cancelled.
 */
export function RecordExpenseScreen() {
  const address = useRouter({ warn: false })?.state.location.search as { edit?: string; day?: string; branch?: string } | undefined;
  const edit = address?.edit;
  // The trail names the page for what it does (review of #1143): changing an expense, not adding one.
  useCrumbLabel(edit ? 'Change an expense' : undefined);
  return (
    <Gate screen="recordExpense" title={edit ? 'Change an expense' : 'Add expense'}>
      {edit ? <EditFromAddress key={edit} id={edit} day={address?.day} branch={address?.branch} /> : <NewExpense />}
    </Gate>
  );
}

/**
 * A saved edit goes back one step, to the old expense it was opened from, which the server has just voided: the new one opens in its
 * place there, so the person sees what was saved.
 */
function openInPlaceOf(old: Expense, saved: Expense): void {
  if (!hasEarlierStep()) return;
  window.addEventListener('popstate', () => {
    if (readParam('record') === old.id) writeParams({ record: saved.id ?? null, ...(saved.business_date === old.business_date ? {} : { on: null }) }, false);
  }, { once: true });
}

/** The expense named in the address: the record Edit handed over, else looked up again among its shop's expenses of its day. */
export function EditFromAddress({ id, day, branch, onDone }: { id: string; day?: string; branch?: string; onDone?: (saved?: Expense) => void }) {
  const leave = useLeave('/staff/retail/expenses');
  const found = useQuery({
    queryKey: ['retail', 'expense-to-edit', id],
    queryFn: async () => {
      const rows = await retail.listExpenses({ branchIds: branch ? [branch] : undefined, from: day ?? '', to: day ?? '', includeVoided: true });
      const row = rows.find((r) => r.id === id);
      if (!row) throw new Error('This expense is not on its day any more. Open it again from the expense records.');
      return row;
    },
    enabled: !!day,
    staleTime: Infinity,
  });
  // The expense as first found: saving voids it and refreshes every retail query, and the page is left before that answer matters.
  const first = useRef<Expense | undefined>(undefined);
  if (first.current === undefined && found.data) first.current = found.data;
  const row = first.current;
  if (row?.voided) return <p className="empty-state">This expense was deleted, so it cannot be changed.</p>;
  if (row) {
    return (
      <EditExpense row={row} onDone={onDone ?? ((saved) => {
        if (saved?.id) openInPlaceOf(row, saved);
        leave();
      })} />
    );
  }
  if (!day || found.isError) return <Problem error={found.error ?? new Error('Open the expense again from the expense records, then tap Edit.')} />;
  return <Loading />;
}

/** A new expense: the form, then the done screen (or the line that it waits for an administrator). */
function NewExpense() {
  const { branchId, branchName } = useSingleBranch();
  const [saved, setSaved] = useSavedFor<Expense>(branchId, 'expense');
  const [round, setRound] = useState(0);
  const [waiting, setWaiting] = useState<{ amount: number; id?: string } | null>(null);
  const { show, toast } = useToast();
  useWhenRestored((name) => name.startsWith('expense:'), () => setWaiting(null));
  const leave = useLeave('/staff/retail/expenses');
  return (
    <div data-tour="expense-form">
      {branchId === null ? (
        <BranchRequired permissions={needsOf('recordExpense')} />
      ) : waiting !== null ? (
        <section aria-label="Expense sent for approval" className="stack">
          <WaitingForApproval what={`The expense of ${money(waiting.amount)} is not in the cash book yet.`} see={waiting.id ?? true} />
          <button type="button" className="rt-primary" onClick={leave}>Done</button>
          <button type="button" onClick={() => { setWaiting(null); setRound((n) => n + 1); }}>Record another expense</button>
        </section>
      ) : saved ? (
        <Saved
          title="Expense recorded" again="Record another expense" onAgain={() => { setSaved(null); setRound((n) => n + 1); }} onDone={leave}
          notes={<p><ScreenLink screen="expensesReport" to="/staff/retail/expenses-report">Expenses report</ScreenLink></p>}
        >
          <p>
            <BranchLink branchId={branchId}>{branchName}</BranchLink>, {showDate(saved.business_date)}: {saved.category_name} / {saved.item_name}, <strong><Amounts>{money(saved.amount_minor ?? 0)}</Amounts></strong>{paidFromWords(saved.paid_from) && ` ${paidFromWords(saved.paid_from)}`}
            {saved.party_name ? `, for ${saved.party_name}` : ''}.
          </p>
          <p><ScreenLink screen="cashSummary" to="/staff/retail/cash-summary" search={{ day: saved.business_date ?? '' }}>Cash book for {showDate(saved.business_date)}</ScreenLink></p>
        </Saved>
      ) : (
        <ExpenseForm key={`${branchId}-${round}`} branchId={branchId} onSaved={setSaved} onDone={leave} onWaiting={(amount, id) => { setWaiting({ amount, id }); show('Sent for approval.', 'info'); }} />
      )}
      {toast}
    </div>
  );
}

export const RecordRoute = createLazyRoute(RECORD_EXPENSE)({ component: RecordExpenseScreen });

// The expenses report (FR-RET-29): the period's expenses by year, month and day down to each day's records (issue #1139),
// and as a second view the totals by category, item, shop or month, voided rows left out.

export type ReportGroup = 'category' | 'item' | 'branch' | 'month';
const GROUPS: { value: ReportGroup; label: string }[] = [
  { value: 'category', label: 'By category' },
  { value: 'item', label: 'By item' },
  { value: 'branch', label: 'By shop' },
  { value: 'month', label: 'By month' },
];

export function ExpenseGroups({ groups, total, count, by, days, covers }: { groups: ExpenseGroup[]; total: number; count: number; by: ReportGroup; /** The days added up, in words. */ days?: string; covers?: FiguresCover }) {
  const shopName = useBranchName();
  if (groups.length === 0) return <p className="empty-state">No expenses in this period.</p>;
  return (
    <>
      <KeyFigure label="Spent in these days" covers={<Covers of={covers} days={days} />} value={money(total)} note={recordsWord(count, 'expense')} />
      <Card>
        <RowList label="Expenses by group">
          {groups.map((g) => <ListRow key={g.key} title={by === 'branch' ? shopName(g.branch_id ?? g.key) : (g.label ?? '')} meta={recordsWord(g.count ?? 0, 'expense')} amount={money(g.total_minor ?? 0)} />)}
        </RowList>
      </Card>
    </>
  );
}

/** Issue #1139: the report opens as a drill-down (issue #1142: in the owner's Group by order); the totals by category, item, shop or month are the second view. */
export type ReportView = 'days' | 'totals';
const VIEWS: readonly ReportView[] = ['days', 'totals'];

export function ExpensesReportScreen() {
  const chosen = useReadScope();
  const cash = useCashScope('expensesReport');
  const days = useCashDays('expensesReport');
  // The view is in the address (issue #1075, ADR-159), so Back from a record, or a reload, keeps it.
  const [view, setView] = useAddressText<ReportView>('view', 'days', (raw) => VIEWS.includes(raw as ReportView));
  // Issue #1868: the steps start at the shops; the totals are of the shop chosen at the top, as before.
  const scope = view === 'days' ? cash.scope : chosen;
  const [by, setBy] = useState<ReportGroup>('category');
  const [cashOnly] = useCashOnly();
  const { show, toast } = useToast();
  const report = useQuery({
    queryKey: ['retail', 'expenses-report', scope, days.from, days.to, by],
    queryFn: () => retail.expensesReport({ branchIds: scope, from: days.from, to: days.to, groupBy: by }),
    enabled: view === 'totals',
  });
  return (
    <Gate screen="expensesReport" title="Expenses report">
      {/* Issue #1142 (ADR-169): only the report, the period first. The form is on its own page behind Add expense. Issue #1159:
          Totals, the rarely used second view, is one small icon button beside the days, with Group by. */}
      <PageDays
        bare={view === 'days' && cash.steps && days.from === '' && days.to === businessToday()}
        from={days.from} to={days.to} named={days.name} openStart tour="expenses-report-window" onChange={days.set}
        tools={(
          <button type="button" className="btn-ghost report-tool" data-tour="expenses-report-view" aria-label="Totals" title="Totals" aria-pressed={view === 'totals'} onClick={() => setView(view === 'days' ? 'totals' : 'days')}>
            {icons.totals}
          </button>
        )}
      />
      <div data-tour="expenses-report-rows">
        {view === 'days' ? (
          <ExpenseTree days={days} scope={scope} steps={cash.steps} list="expensesReport" report onVoided={(text) => show(text, 'success')} />
        ) : (
          <>
            <Segmented label="Group the expenses" tour="expenses-report-group" options={GROUPS} value={by} onChange={setBy} />
            {/* Issue #1870: the totals are not narrowed to the cash drawer, so they say so; the list keeps the narrowing. */}
            {cashOnly && <Hint full>The totals count every expense, whatever it was paid from.</Hint>}
            {report.isError && <Problem error={report.error} />}
            {report.isPending && <Loading />}
            {report.data && <ExpenseGroups groups={report.data.items ?? []} total={report.data.total_minor ?? 0} count={report.data.count ?? 0} by={by} days={showRange(report.data.from ?? '', report.data.to ?? '')} covers={report.data.covers} />}
          </>
        )}
      </div>
      {toast}
      <AddButton screen="recordExpense" to={RECORD_EXPENSE} label="Add expense" tour="expenses-report-add" />
    </Gate>
  );
}

export const ReportRoute = createLazyRoute('/staff/retail/expenses-report')({ component: reportPage(ExpensesReportScreen) });
