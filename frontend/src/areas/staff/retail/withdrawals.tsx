import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createLazyRoute } from '@tanstack/react-router';
import { useState } from 'react';
import { retail, type Withdrawal } from '../../../api/retail';
import { useOnTime } from '../../../app/ui/useOnTime';
import { useStaff } from '../context';
import { amountOrNull, dateFields, voidOffered, warningWords } from './cash-state';
import { cashExport, DateField, Saved, VoidRow, Warnings, useEntryDate, useLeftBox, useLeave, useMayVoid, useSavedFor } from './cash-ui';
import { CashRecords, useCashDays, useCashScope } from './cash-records';
import { reportPage } from './report-page';
import { useBusinessToday } from '../../../app/ui/useBusinessToday';
import { keepSent, sentAs } from '../../../api/sent-keys';
import { SaveButton, SentEarlier, UnsureEntry, dayNote } from './clear-form';
import { useDayDraft } from './idempotency';
import { CASHBOOK_READ, holds, needsOf } from './permissions';
import { AddButton, BranchLink, ScreenLink } from './screen-link';
import { useToast } from './toast';
import { BranchRequired, Gate, Problem, money, useSingleBranch, buttonAmount } from './ui';
import { showDate } from './transfers';
import { BusyButton } from '../../../app/ui/BusyButton';
import { FoldedRows } from '../../../app/ui/FoldedRow';
import { ActionBar, ActionWords } from '../../../app/ui/ActionBar';
import { MoneyAmountInput } from '../../../app/ui/MoneyInput';
import { useOwnDay } from '../../../offline/being-changed';
import { KeptOnPhone, OfflineFormNote, isKept, useEntrySave } from '../../../offline/keep-entry';
import { Amounts } from '../../../components/Amounts';
import { useFromTheTop } from '../../../app/ui/kept-place';

// Cash withdrawn from the bank into a shop's till (FR-RET-25). A withdrawal above the bank balance on
// record is saved and comes back with a warning, never a refusal.

interface WithdrawalDraft { date: string; dateReason?: string; amount: string; purpose: string }

/** `onDone`: the form is on its own page (issue #1142), so its kept-on-the-phone screen has Done, back to the list. */
export function WithdrawalForm({ branchId, onSaved, onDone }: { branchId: string; onSaved?: (saved: Withdrawal) => void; onDone?: () => void }) {
  const queryClient = useQueryClient();
  const { me } = useStaff();
  const { key, draft, setDraft, finish, discard, sending, name, day, chooseDay, dayNow, forFix, askDay } = useDayDraft<'date', WithdrawalDraft>(`withdrawal:${me.user_id ?? ''}:${branchId}`, 'date', { date: '', amount: '', purpose: '' });
  const today = useBusinessToday();
  const minor = amountOrNull(draft.amount);
  const { left, box, form } = useLeftBox(draft.amount.trim() !== '');
  const bad = draft.amount.trim() !== '' && minor === null;
  const wrong = left && bad;
  const entry = useEntryDate(branchId, day, draft.dateReason, false, useOwnDay(key));
  // Issue #812: offline, or when the network drops, the withdrawal is kept on the phone.
  const entries = useEntrySave();
  useFromTheTop(entries.kept);
  const built = { branch_id: branchId, ...dateFields(entry), amount_minor: minor ?? 0, ...(draft.purpose.trim() ? { purpose: draft.purpose.trim() } : {}) };
  // Sent again while it may be recorded, it goes as it first went: after midnight the day would be in it too (issue #1576).
  const again = sentAs<typeof built>(key, draft);
  const body = again ?? built;
  const what = `The withdrawal of ${minor != null ? money(minor) : 'the day'}`;
  // success-screen: the Saved panel replaces the form
  const save = useOnTime(useMutation({
    onMutate: () => {
      sending();
      keepSent(key, draft, body);
    },
    mutationFn: () => entries.save(
      { kind: 'withdrawal', body, key, branchId, detail: draft.purpose.trim() || undefined, amountMinor: body.amount_minor, fix: { to: ADD_WITHDRAWAL, draftName: name, ...forFix(draft) } },
      () => retail.createWithdrawal(body, key),
    ),
    meta: { success: (saved: Withdrawal) => {
      const amount = saved?.amount_minor ?? minor;
      return amount != null ? `Withdrawal of ${money(amount)} saved` : 'Withdrawal for the day saved';
    }, what, key },
    onSuccess: (saved) => {
      if (entries.replaced()) return void queryClient.invalidateQueries({ queryKey: ['retail'] });
      if (isKept(saved)) {
        discard();
        return;
      }
      finish();
      void queryClient.invalidateQueries({ queryKey: ['retail'] });
      onSaved?.(saved);
    },
  }), { blocked: () => blocked, dayNow, what });
  // Offline the date is the phone's (issue #812), so the owner's earlier day and its reason are not asked.
  const blocked: boolean = minor === null || (entry.reasonMissing && !again && !entries.offlineMode) || save.isPending;
  if (entries.kept) return <KeptOnPhone item={entries.kept} onNew={entries.another} onDone={onDone} />;
  const thisEntry = { save, formKey: key, onClear: () => { discard(); save.reset(); }, children: 'This is a new withdrawal' };
  return (
    <form {...form} onSubmit={(e) => { e.preventDefault(); if (!blocked) save.mutate(); }}>
      <SentEarlier {...thisEntry} />
      {entries.offlineMode && <OfflineFormNote what="withdrawal" />}
      {!entries.offlineMode && <DateField id="withdrawal-date" label="Date" entry={entry} value={entry.day} reason={draft.dateReason} ask={askDay} onChange={chooseDay} onReason={(dateReason) => setDraft((d) => ({ ...d, dateReason }))} />}
      <label htmlFor="withdrawal-amount">Amount withdrawn</label>
      <MoneyAmountInput id="withdrawal-amount" value={draft.amount} onChange={(v) => setDraft((d) => ({ ...d, amount: v }))} {...box} aria-invalid={wrong} data-needed={bad || undefined} />
      {wrong && <p role="alert" className="rt-flag">Enter the amount in whole shillings.</p>}
      <label htmlFor="withdrawal-purpose">What is it for? (optional)</label>
      <input id="withdrawal-purpose" maxLength={200} value={draft.purpose} onChange={(e) => setDraft((d) => ({ ...d, purpose: e.target.value }))} />
      <p className="hint">The cash goes into this shop's till.</p>
      <Problem error={save.error} />
      <UnsureEntry {...thisEntry} note={dayNote(body, day, today, entries.offlineMode)} />
      <ActionBar>
        <SaveButton {...thisEntry} button={
          <BusyButton type="submit" className="rt-primary" busy={save.isPending} notReady={blocked}>
            <ActionWords amount={buttonAmount(minor)}>Save withdrawal</ActionWords>
          </BusyButton>
        } />
      </ActionBar>

    </form>
  );
}

export function WithdrawalRecords({ onVoided }: { onVoided?: (message: string) => void }) {
  const { scope, steps } = useCashScope('withdrawals');
  const days = useCashDays('withdrawals');
  const mayVoid = useMayVoid();
  const query = useQuery({
    queryKey: ['retail', 'withdrawals', scope, days.from, days.to],
    queryFn: () => retail.listWithdrawals({ branchIds: scope, from: days.from, to: days.to, includeVoided: true }),
    enabled: !steps,
  });
  return (
    <section aria-label="Withdrawal records" data-tour="withdrawal-records">
      <CashRecords
        query={query}
        read={(at) => retail.listWithdrawals({ branchIds: at.branchIds, from: at.from, to: at.to, includeVoided: true })}
        days={days}
        list="withdrawals"
        scope={scope}
        what="withdrawal"
        totalWord="Withdrawn"
        empty="No cash withdrawn in these days."
        exporting={cashExport('retail.export.withdrawals', 'the withdrawals on screen', scope)}
        figures={{ amount: (r) => r.amount_minor }}
        words={(row) => ({ title: row.purpose || 'Cash withdrawn', about: [row.by_name && `by ${row.by_name}`] })}
        record={(row) => voidOffered(row, mayVoid(row.branch_id)) && (
          <FoldedRows label="Change this withdrawal">
            <VoidRow what="withdrawal" run={(reason, key) => retail.voidWithdrawal(row.id ?? '', reason, key)} onVoided={() => onVoided?.('Withdrawal voided.')} day={row.business_date} landsOn={row.void_lands_on} />
          </FoldedRows>
        )}
      />
    </section>
  );
}

/** The withdrawal form's own page (issue #1142, ADR-169). */
export const ADD_WITHDRAWAL = '/staff/retail/withdrawals/new';

/** Cash withdrawals: the records alone, and the main button (Add withdrawal) that opens the form's page (issue #1142, ADR-169). */
export function WithdrawalsScreen() {
  const { me } = useStaff();
  const { show, toast } = useToast();
  return (
    <Gate screen="withdrawals" title="Cash withdrawals">
      {toast}
      {holds(me, CASHBOOK_READ) && <WithdrawalRecords onVoided={(text) => show(text, 'success')} />}
      <AddButton screen="recordWithdrawal" to={ADD_WITHDRAWAL} label="Add withdrawal" tour="withdrawal-add-link" />
    </Gate>
  );
}

export const Route = createLazyRoute('/staff/retail/withdrawals')({ component: reportPage(WithdrawalsScreen) });

/** Add withdrawal (issue #1142, ADR-169): the form alone, then the done screen with Record another withdrawal and Done. */
export function AddWithdrawalScreen() {
  const { branchId, branchName } = useSingleBranch();
  const [saved, setSaved] = useSavedFor<Withdrawal>(branchId, 'withdrawal');
  const [round, setRound] = useState(0);
  const leave = useLeave('/staff/retail/withdrawals');
  return (
    <Gate screen="recordWithdrawal" title="Add withdrawal">
      <div data-tour="withdrawal-form">
      {branchId === null ? (
        <BranchRequired permissions={needsOf('recordWithdrawal')} />
      ) : saved ? (
        <Saved
          title="Withdrawal recorded" again="Record another withdrawal" onAgain={() => { setSaved(null); setRound((n) => n + 1); }} onDone={leave}
          notes={<><Warnings words={(saved.warnings ?? []).map(warningWords).filter((w): w is string => w !== null)} /></>}
        >
          <p><BranchLink branchId={branchId}>{branchName}</BranchLink>, {showDate(saved.business_date)}: <strong><Amounts>{money(saved.amount_minor ?? 0)}</Amounts></strong> taken out of the bank.</p>
          <p><ScreenLink screen="cashSummary" to="/staff/retail/cash-summary" search={{ day: saved.business_date ?? '' }}>Cash book for {showDate(saved.business_date)}</ScreenLink></p>
        </Saved>
      ) : (
        <WithdrawalForm key={`${branchId}-${round}`} branchId={branchId} onSaved={setSaved} onDone={leave} />
      )}
      </div>
    </Gate>
  );
}

export const AddRoute = createLazyRoute(ADD_WITHDRAWAL)({ component: AddWithdrawalScreen });
