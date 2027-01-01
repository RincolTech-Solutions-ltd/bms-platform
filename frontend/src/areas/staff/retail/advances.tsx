import { HowPaid, MONEY_WAYS } from '../../../app/ui/HowPaid';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createLazyRoute } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { BusyButton } from '../../../app/ui/BusyButton';
import { CountChips } from '../../../app/ui/CountChips';
import { EmptyState } from '../../../app/ui/EmptyState';
import { Figures } from '../../../app/ui/Figures';
import { FoldedRows } from '../../../app/ui/FoldedRow';
import { KeyFigure } from '../../../app/ui/KeyFigure';
import { Card, ListRow, RowList } from '../../../app/ui/ListRow';
import { shortRange } from '../../../app/ui/ReportHead';
import { useBusinessToday } from '../../../app/ui/useBusinessToday';
import { businessToday, retail, type Advance, type AdvanceReport, type Repayment, type RepaymentListed } from '../../../api/retail';
import { REPAYMENT_BY_SHOP, REPAYMENT_ORDER } from './list-chain-state';
import { useReportsByLevels } from './reports-open';
import { reportPage } from './report-page';
import { BesideTitle } from '../../../app/ui/PeriodPicker';
import { PickMenu } from '../../../app/ui/PickMenu';
import { Covers } from '../covers';
import { asOf } from '../covers-words';
import { useOnTime } from '../../../app/ui/useOnTime';
import { useStaff } from '../context';
import { amountOrNull, dateFields, enteredBy, voidOffered } from './cash-state';
import { cashExport, DateField, ImportedBadge, Saved, VoidRow, useEntryDate, useLeftBox, useLeave, useMayVoid, useReadScope, useSavedFor } from './cash-ui';
import { CashRecords, useCashDays, useCashOnly, useCashScope, usePlace } from './cash-records';
import { DrillTrail, useMissingChoice } from './drill-ui';
import { dayName } from './sales-days-state';
import { keepSent, sentAs } from '../../../api/sent-keys';
import { ClearForm, SaveButton, SentEarlier, UnsureEntry, dayNote } from './clear-form';
import { useDayDraft } from './idempotency';
import { useRecordAddress } from './record-address';
import { PartyPicker, useCashParties } from './party-picker';
import { CASHBOOK_READ, canUse, holds } from './permissions';
import { ContactLinks } from './contact-links';
import { AddButton, BranchLink, ScreenLink, useAddress } from './screen-link';
import { useToast } from './toast';
import { ActionBar, ActionWords } from '../../../app/ui/ActionBar';
import { BranchRequired, Gate, Problem, money, useBranchName, useIsPhone, useSingleBranch, buttonAmount } from './ui';
import { showDate } from './transfers';
import { Hint } from '../../../app/ui/Hint';
import { EmptyChoice, showsEmptyChoice } from '../../../app/ui/EmptyChoice';
import { MoneyAmountInput } from '../../../app/ui/MoneyInput';
import { newTimeWords, useChanging, useWhenLeft, useOwnDay } from '../../../offline/being-changed';
import { KeptOnPhone, NotSaved, OfflineFormNote, SentNotRead, isKept, mayForget, useEntrySave } from '../../../offline/keep-entry';
import { useOffline, useOutbox } from '../../../offline/offline-context';
import { keptWords, type Kept } from '../../../offline/entries';
import { keptEntries, notInRead, sumOf } from '../../../offline/kept-money';
import { FORM_NOT_HERE, PaymentNotSaved, useNotSaved, withoutChanged } from '../../../offline/not-saved';
import { beingChanged, type OutboxItem } from '../../../offline/outbox';
import { DRILL_PARAM, readParam, useAddressRecord, useAddressText, writeParams } from '../../../app/back';
import { Amounts } from '../../../components/Amounts';
import { useFromTheTop } from '../../../app/ui/kept-place';

// Advances to the owner or the company, and their repayments (FR-RET-26). Not the lending module: no
// schedule, interest or collateral. Recording an advance needs retail.advance.create, a repayment
// retail.advance.repay; the list, a single advance and the outstanding report need retail.cashbook.read.

export const ADVANCE_CREATE = 'retail.advance.create';
export const ADVANCE_REPAY = 'retail.advance.repay';
// Issue #1142 (ADR-169, review of #1143): Advances is only the list; a new advance and a repayment each have a page of their own.
export const ADVANCES = '/staff/retail/advances';
export const ADD_ADVANCE = '/staff/retail/advances/new';
export const REPAY_ADVANCE = '/staff/retail/advances/repay';
const ADVANCE_KINDS = ['owner', 'staff', 'related_entity'] as const;

/** "ADV-000001, Test Owner 01, owes UGX 50,000": how an advance reads in a list. */
export const advanceLabel = (a: Advance): string => `${a.advance_no ?? 'Advance'}, ${a.party_name ?? 'unknown'}, owes ${money(a.balance_minor ?? 0)}`;

/**
 * Issue #1055 (ADR-154): the advances kept on this phone that `list` does not hold yet, as a repayment chooses them: under
 * their temporary id, owing what was advanced. A sent one stays until the list holds the advance it became; a discarded one
 * is gone.
 */
export function keptAdvancesOf(items: OutboxItem[], list: Advance[]): Advance[] {
  return items
    // A refused advance is not offered (review of #1059): a repayment of it would wait until it is fixed. Each id once.
    .filter((i) => i.entry?.kind === 'advance' && i.state !== 'discarded' && i.state !== 'failed' && typeof i.entry.body.client_ref === 'string')
    .filter((i, n, all) => all.findIndex((x) => x.entry?.body.client_ref === i.entry?.body.client_ref) === n)
    // A sent one stays until the list holds the advance it became; one sent whose answer named no id is in the list already.
    .filter((i) => i.state !== 'sent' || (i.recorded?.id !== undefined && i.recorded.id !== '' && !list.some((a) => a.id === i.recorded?.id)))
    .map((i) => ({
      id: i.entry?.body.client_ref as string,
      advance_no: 'New advance on this phone',
      party_name: i.entry?.newRecord?.name.replace(/^to /, ''),
      principal_minor: i.totalMinor,
      balance_minor: i.totalMinor,
    }));
}

/** What stops a repayment, in plain words, or null. The server has the last word (it checks the balance itself). */
export function repaymentProblem(advance: Advance | undefined, amountText: string): string | null {
  if (!advance) return 'Choose the advance being repaid.';
  const minor = amountOrNull(amountText);
  if (minor === null) return 'Enter the amount in whole shillings.';
  if (minor > (advance.balance_minor ?? 0)) return `That is more than the ${money(advance.balance_minor ?? 0)} still owed on this advance.`;
  return null;
}

/** `clientRef`: the temporary id of a refused advance being fixed (ADR-154), kept so the repayment kept after it still names it. */
interface AdvanceDraft { date: string; dateReason?: string; partyId: string; takenById: string; principal: string; purpose: string; clientRef?: string }

/** `onDone`: the form is on its own page (issue #1142), so its kept-on-the-phone screen has Done, back to the list. */
export function AdvanceForm({ branchId, onSaved, onDone }: { branchId: string; onSaved?: (saved: Advance) => void; onDone?: () => void }) {
  const queryClient = useQueryClient();
  const { me } = useStaff();
  const { key, draft, setDraft, putBack, finish, discard, sending, name, day, chooseDay, dayNow, forFix, askDay } = useDayDraft<'date', AdvanceDraft>(`advance:${me.user_id ?? ''}:${branchId}`, 'date', { date: '', partyId: '', takenById: '', principal: '', purpose: '' });
  const parties = useCashParties();
  const today = useBusinessToday();
  const minor = amountOrNull(draft.principal);
  const { left, box, form } = useLeftBox(draft.principal.trim() !== '');
  const bad = draft.principal.trim() !== '' && minor === null;
  const wrong = left && bad;
  const entry = useEntryDate(branchId, day, draft.dateReason, false, useOwnDay(key));
  // Issue #1055 (ADR-152): offline, or when the network drops, the advance is kept on the phone and dated the day it was made.
  const entries = useEntrySave();
  useFromTheTop(entries.kept);
  const partyName = (parties.data ?? []).find((p) => p.id === draft.partyId)?.name;
  const built = {
    // Offline the date is hidden and the phone's day is used, so no day left in the draft goes unseen (review of #1057).
    branch_id: branchId, ...(entries.offlineMode ? {} : dateFields(entry)), party_id: draft.partyId, principal_minor: minor ?? 0,
    ...(draft.takenById ? { taken_by_party_id: draft.takenById } : {}), ...(draft.purpose.trim() ? { purpose: draft.purpose.trim() } : {}),
    // Issue #1055 (ADR-154): the advance's temporary id is the form's key, new after each save, so a repayment kept on the
    // phone before the advance is sent names it, and the server resolves it.
    client_ref: draft.clientRef ?? key,
  };
  // Sent again while it may be recorded, it goes as it first went: after midnight the day would be in it too (issue #1576).
  const again = sentAs<typeof built>(key, draft);
  const body = again ?? built;
  const ref = draft.clientRef ?? key;
  const offline = useOffline();
  // A refused advance fixed here (ADR-154) stayed in the outbox while it was fixed, so a repayment kept after it kept
  // waiting; the fixed one, under the same temporary id, now takes its place.
  const fixed = (by: string) => {
    for (const old of offline?.engine.snapshot().items ?? []) {
      if (old.entry?.kind === 'advance' && old.state === 'failed' && old.id !== by && old.entry.body.client_ref === ref) void offline?.engine.takeBack(old.id, 'fixed').catch(() => undefined);
    }
  };
  const what = `The advance to ${partyName ?? 'the person'}`;
  // success-screen: the Saved panel replaces the form
  const save = useOnTime(useMutation({
    meta: { success: (saved: Advance | Kept) => {
      // Kept on the phone (review of #1057): never "saved" as if the server had it.
      if (isKept(saved)) return keptWords(saved.kept);
      const amount = saved?.principal_minor ?? minor;
      return `Advance${amount != null ? ` of ${money(amount)}` : ''}${saved?.party_name ? ` to ${saved.party_name}` : ''} saved`;
    }, what, key },
    onMutate: () => {
      sending();
      keepSent(key, draft, body);
    },
    mutationFn: () => entries.save(
      {
        kind: 'advance', body, key, branchId, detail: partyName, amountMinor: body.principal_minor, fix: { to: ADD_ADVANCE, draftName: name, ...forFix({ ...draft, clientRef: ref }) },
        newRecord: { id: ref, name: `to ${partyName ?? 'unknown'}` },
      },
      () => retail.createAdvance(body, key),
    ),
    onError: (error) => {
      if (!(error instanceof NotSaved) || entries.replaced()) return;
      // Issue #1737: the advance put back by Fix is on the phone, so it has its place; what is typed now is one more, under an id of its own.
      fixed(error.earlier.id);
      putBack((d) => ({ ...d, clientRef: undefined }));
    },
    onSuccess: (saved) => {
      if (entries.replaced()) return void queryClient.invalidateQueries({ queryKey: ['retail'] });
      fixed(key);
      if (isKept(saved)) {
        discard();
        return;
      }
      finish();
      void queryClient.invalidateQueries({ queryKey: ['retail'] });
      onSaved?.(saved);
    },
  }), { blocked: () => blocked, dayNow, what });
  // Offline the date is the phone's (ADR-067 decision 13), so the owner's earlier day and its reason are not asked.
  const blocked: boolean = draft.partyId === '' || minor === null || (entry.reasonMissing && !again && !entries.offlineMode) || save.isPending;
  const update = (patch: Partial<AdvanceDraft>) => setDraft((d) => ({ ...d, ...patch }));
  if (entries.kept) return <KeptOnPhone item={entries.kept} onNew={entries.another} onDone={onDone} />;
  const thisEntry = { save, formKey: key, onClear: () => { discard(); save.reset(); }, children: 'This is a new advance' };
  return (
    <form {...form} onSubmit={(e) => { e.preventDefault(); if (!blocked) save.mutate(); }}>
      <SentEarlier {...thisEntry} />
      {entries.offlineMode && <OfflineFormNote what="advance" />}
      {!entries.offlineMode && <DateField id="advance-date" label="Date" entry={entry} value={entry.day} reason={draft.dateReason} ask={askDay} onChange={chooseDay} onReason={(dateReason) => update({ dateReason })} />}
      <PartyPicker
        id="advance-party" keeps label="Who is the advance for?" parties={parties.data ?? []} loading={parties.data === undefined} load={parties} kinds={[...ADVANCE_KINDS]} listed={[...ADVANCE_KINDS]} value={draft.partyId}
        onChange={(partyId) => update({ partyId })} thing="person or company" things="people or companies" noneLabel="Choose who it is for"
      />
      <PartyPicker
        id="advance-taken-by" keeps label="Who took the money? (optional)" parties={parties.data ?? []} loading={parties.data === undefined} load={parties} kinds={[...ADVANCE_KINDS]} listed={[...ADVANCE_KINDS]} value={draft.takenById}
        onChange={(takenById) => update({ takenById })} thing="person" things="people" noneLabel="Not recorded" optional
      />
      <label htmlFor="advance-principal">Amount advanced</label>
      <MoneyAmountInput id="advance-principal" value={draft.principal} onChange={(v) => update({ principal: v })} {...box} aria-invalid={wrong} data-needed={bad || undefined} />
      {wrong && <p role="alert" className="rt-flag">Enter the amount in whole shillings.</p>}
      <label htmlFor="advance-purpose">What is it for? (optional)</label>
      <input id="advance-purpose" maxLength={300} value={draft.purpose} onChange={(e) => update({ purpose: e.target.value })} />
      <p className="hint">The money is taken out of this shop's till.</p>
      <Problem error={save.error} />
      <UnsureEntry {...thisEntry} note={dayNote(body, day, today, entries.offlineMode)} />
      <ActionBar>
        <SaveButton {...thisEntry} button={
          <BusyButton busy={save.isPending} type="submit" className="rt-primary" notReady={blocked}>
            <ActionWords amount={buttonAmount(minor)}>Save advance</ActionWords>
          </BusyButton>
        } />
      </ActionBar>
    </form>
  );
}

const REPAID = 'The advance it is for is not one that still owes.';
interface RepaymentDraft { date: string; dateReason?: string; advanceId: string; method: 'cash' | 'mobile_money' | 'bank'; amount: string }

/**
 * `advanceId`: the advance the address names (Repay on an advance's page), with a draft of its own (ADR-239); `goTo` puts one chosen in the
 * form into the address; `onDone` as on the advance form.
 */
export function RepaymentForm({ branchId, onSaved, onDone, advanceId, goTo }: { branchId: string; onSaved?: (saved: Repayment, advance: Advance) => void; onDone?: () => void; advanceId?: string; goTo?: ((advanceId: string) => void) | null }) {
  const queryClient = useQueryClient();
  const { me } = useStaff();
  const draftOf = (id: string | undefined) => `repayment:${me.user_id ?? ''}:${branchId}${id ? `:${id}` : ''}`;
  const { key, draft, setDraft, finish, discard, sending, handTo, name, day, chooseDay, dayNow, forFix, askDay } = useDayDraft<'date', RepaymentDraft>(draftOf(advanceId), 'date', { date: '', advanceId: advanceId ?? '', method: 'cash', amount: '' });
  const today = useBusinessToday();
  // Issue #1055 (ADR-152): offline, or when the network drops, the repayment is kept on the phone and dated the day it was made.
  const entries = useEntrySave();
  useWhenLeft(name, entries.showKept);
  useFromTheTop(entries.kept);
  const canList = holds(me, CASHBOOK_READ);
  // Only advances that still have a balance can be repaid.
  const open = useQuery({ queryKey: ['retail', 'advances', 'open'], queryFn: () => retail.listAdvances({ openOnly: true }), enabled: canList });
  // Repayments kept on the phone and not sent yet come off what each advance still owes here (fourth review of #1057), as on a
  // sale, so a second repayment kept offline is never more than the balance; so do those sent since the list was read.
  const outbox = withoutChanged(useOutbox());
  // Review of #1059: an advance kept on the phone and since recorded is also named by its temporary id in the repayments
  // kept before it arrived, so those count against the advance it became too.
  const refsOf = (id: string | undefined) => [id ?? '', ...outbox.items.filter((i) => i.entry?.kind === 'advance' && i.recorded?.id !== undefined && i.recorded.id === id).map((i) => String(i.entry?.body.client_ref ?? ''))];
  const off = notInRead(outbox, open);
  const keptOn = (id: string | undefined, of = off) => sumOf(of
    .filter((i) => i.entry?.kind === 'repayment' && refsOf(id).some((ref) => ref !== '' && i.entry?.path === `/api/v1/retail/advances/${ref}/repayments`)));
  // Issue #1055 (ADR-154): an advance kept on this phone and not in the list yet is repaid here too, under its temporary id;
  // the repayment waits for it and is sent after it.
  const kept = keptAdvancesOf(outbox.items, open.data ?? []);
  const owing = [...(open.data ?? []), ...kept].map((a) => (keptOn(a.id) > 0 ? { ...a, balance_minor: Math.max(0, (a.balance_minor ?? 0) - keptOn(a.id)) } : a));
  const advance = owing.find((a) => a.id === draft.advanceId);
  const sent = advance ? keptOn(advance.id) - keptOn(advance.id, keptEntries(outbox)) : 0;
  // The advance a repayment is for, and not one that is repaid in full by now (issue #1829). Without the list nobody can tell, so then it stands.
  const owes = (id: string | undefined) => {
    const now = outbox.items.find((i) => i.entry?.kind === 'advance' && i.recorded?.id !== undefined && i.entry.body.client_ref === id)?.recorded?.id ?? id;
    const left = [...(open.data ?? []), ...kept].find((a) => a.id === now);
    return !open.data || (left !== undefined && (left.balance_minor ?? 0) > keptOn(left.id));
  };
  const isFor = (item: OutboxItem | undefined) => (item?.entry?.fix?.draft as Partial<RepaymentDraft> | undefined)?.advanceId;
  const reading = open.isFetching;
  const notSaved = useNotSaved((of, item) => of === name && !item.fixing?.includes(key) && (beingChanged(item) || !owes(isFor(item))));
  // Sent again to check (issue #1576): the balance may already be less by this very repayment, and an advance repaid in full is no longer in
  // the list, so neither stops the same repayment from going again under its key.
  const checking = draft.advanceId !== '' && !mayForget(null, key);
  const problem = checking && amountOrNull(draft.amount) !== null ? null : repaymentProblem(advance, draft.amount);
  const { left, box, form } = useLeftBox(draft.amount.trim() !== '');
  const bad = draft.amount.trim() !== '' && problem !== null;
  const wrong = left && bad;
  const entry = useEntryDate(branchId, day, draft.dateReason, false, useOwnDay(key));
  const newTime = newTimeWords(useChanging(key), entries.offlineMode ? today : entry.day, today);
  const built = { branch_id: branchId, amount_minor: amountOrNull(draft.amount) ?? 0, method: draft.method, ...(entries.offlineMode ? {} : dateFields(entry, 'paid_on')) };
  const again = sentAs<typeof built>(key, draft);
  const what = `The repayment${advance ? ` on ${advance.advance_no ?? 'the advance'} of ${advance.party_name ?? ''}`.trimEnd() : ''}`;
  // success-screen: the Saved panel replaces the form
  const save = useOnTime(useMutation({
    meta: { success: (saved: Repayment | Kept) => {
      if (isKept(saved)) return keptWords(saved.kept);
      const amount = saved?.amount_minor ?? amountOrNull(draft.amount);
      return `Repayment${amount != null ? ` of ${money(amount)}` : ''}${advance?.party_name ? ` from ${advance.party_name}` : ''} saved`;
    }, what, key },
    mutationFn: () => {
      sending();
      const body = again ?? built;
      keepSent(key, draft, body);
      return entries.save(
        {
          kind: 'repayment', path: `/api/v1/retail/advances/${draft.advanceId}/repayments`, body, key, branchId,
          detail: advance ? advanceLabel(advance) : undefined, amountMinor: body.amount_minor, fix: { to: REPAY_ADVANCE, ...(advanceId ? { search: { advance: advanceId } } : {}), draftName: name, ...forFix(draft) },
        },
        () => retail.createRepayment(draft.advanceId, body, key),
      );
    },
    onSuccess: (saved) => {
      if (entries.replaced()) return void queryClient.invalidateQueries({ queryKey: ['retail'] });
      if (isKept(saved)) {
        discard();
        return;
      }
      finish();
      void queryClient.invalidateQueries({ queryKey: ['retail'] });
      onSaved?.(saved, advance ?? { id: draft.advanceId });
    },
  }), { blocked: () => blocked, dayNow, what });
  const blocked: boolean = problem !== null || (entry.reasonMissing && !again && !entries.offlineMode) || save.isPending;
  const update = (patch: Partial<RepaymentDraft>) => setDraft((d) => ({ ...d, ...patch }));
  // Another advance chosen here is that advance's page: what is typed goes there with its key.
  const choose = (id: string) => {
    if (!goTo) return update({ advanceId: id });
    handTo(draftOf(id), { ...draft, advanceId: id });
    goTo(id);
  };
  if (entries.kept) return <KeptOnPhone item={entries.kept} onNew={entries.another} onDone={onDone} />;
  const thisEntry = { save, formKey: key, onClear: () => { discard(); save.reset(); }, children: 'This is a new repayment' };
  return (
    <form {...form} onSubmit={(e) => { e.preventDefault(); if (!blocked) save.mutate(); }}>
      <SentEarlier {...thisEntry} changeNote={newTime} />
      {entries.offlineMode && <OfflineFormNote what="repayment" />}
      {entries.offlineMode && <p className="hint" data-testid="repay-offline-list">Offline you repay an advance this phone last loaded, or one saved on this phone: that repayment is sent after the advance.</p>}
      <PaymentNotSaved items={notSaved} because={(i) => (owes(isFor(i)) ? FORM_NOT_HERE : REPAID)} />
      {draft.advanceId !== '' && !checking && !reading && !owes(draft.advanceId) && (
        <div className="alert alert-info stack entry-note" data-testid="advance-repaid">
          <p role="status">{REPAID}{draft.amount.trim() !== '' && ' What you typed is not saved. Choose another advance, or clear this form.'}</p>
          <ClearForm save={save} formKey={key} onClear={thisEntry.onClear} />
        </div>
      )}
      {!canList && <p role="note" className="alert alert-info">You need access to the advances list to choose an advance to repay.</p>}
      {kept.length === 0 && !checking && showsEmptyChoice(open) ? (
        <EmptyChoice id="repay-advance" label="Advance being repaid" load={open} text="No advance has a balance to repay." />
      ) : (
      <>
      <label htmlFor="repay-advance">Advance being repaid</label>
      <select id="repay-advance" value={draft.advanceId} disabled={save.isPending} onChange={(e) => choose(e.target.value)}>
        <option value="">Choose an advance</option>
        {checking && !advance && <option value={draft.advanceId}>The advance you chose</option>}
        {owing.map((a) => (
          <option key={a.id} value={a.id}>{advanceLabel(a)}</option>
        ))}
      </select>
      </>
      )}
      <HowPaid id="repay-method" ways={MONEY_WAYS} value={draft.method} onChange={(method) => update({ method })} />
      <label htmlFor="repay-amount">Amount repaid</label>
      <MoneyAmountInput id="repay-amount" value={draft.amount} onChange={(v) => update({ amount: v })} {...box} aria-invalid={wrong} data-needed={bad || undefined} />
      {advance && <p className="hint">Still owed on this advance: <Amounts>{money(advance.balance_minor ?? 0)}</Amounts>.</p>}
      {sent > 0 && <SentNotRead minor={sent} />}
      {wrong && <p role="alert" className="rt-flag"><Amounts>{problem}</Amounts></p>}
      {!entries.offlineMode && <DateField id="repay-date" label="Date" entry={entry} value={entry.day} reason={draft.dateReason} ask={askDay && newTime === undefined} onChange={chooseDay} onReason={(dateReason) => update({ dateReason })} />}
      <p className="hint">The money goes into this shop's till or account.</p>
      <Problem error={save.error} />
      <UnsureEntry {...thisEntry} note={dayNote(again ?? built, day, today, entries.offlineMode, 'paid_on')} />
      <ActionBar>
        <SaveButton {...thisEntry} button={
          <BusyButton busy={save.isPending} type="submit" className="rt-primary" notReady={blocked}>
            <ActionWords amount={buttonAmount(problem === null ? amountOrNull(draft.amount) : 0)}>Save repayment</ActionWords>
          </BusyButton>
        } />
      </ActionBar>
    </form>
  );
}

/**
 * What the page shows (issue #1513): who owes, person by person, to open with; then every advance with a balance, the advances of the
 * days chosen and the repayments of the days chosen. It is in the address (`?tab=`), so an advance closes back onto the list it was in.
 */
export type AdvanceShow = 'outstanding' | 'owing' | 'all' | 'repayments';
const SHOW: { value: AdvanceShow; label: string }[] = [
  { value: 'outstanding', label: 'Who owes' },
  { value: 'owing', label: 'Still owing' },
  { value: 'all', label: 'All advances' },
  { value: 'repayments', label: 'Repayments' },
];

// JUSTIFICATION-A3: issue #1277 asks for every repayment in one list; no screen listed repayments outside one advance.
/** A listed repayment as the list reads it (issue #1277): dated by the day it was paid. */
type RepaymentRow = RepaymentListed & { business_date?: string };
export const repaymentRows = (rows: readonly RepaymentListed[]): RepaymentRow[] => rows.map((r) => ({ ...r, business_date: r.paid_on }));

const methodWords = (method: string | undefined): string => MONEY_WAYS.find((m) => m.value === method)?.label ?? method ?? '';

/**
 * Repayments (issue #1277, AppSheet parity gap 8): every repayment of the days, day by day, or by the person who repaid, then the year
 * and the month under Group by; voided ones counted apart. Each opens its advance.
 */
export function RepaymentList({ onOpen }: { onOpen: (id: string) => void }) {
  const { scope, steps } = useCashScope('repayments');
  const byLevels = useReportsByLevels();
  const days = useCashDays('repayments');
  const [cashOnly, everyWay] = useCashOnly();
  const query = useQuery({
    queryKey: ['retail', 'repayments', scope, days.from, days.to, ...(cashOnly ? ['cash'] : [])],
    queryFn: () => retail.listRepayments({ branchIds: scope, from: days.from, to: days.to, ...(cashOnly ? { cashOnly } : {}) }),
    select: repaymentRows,
    enabled: !steps,
  });
  return (
    <CashRecords
      query={query}
      read={(at) => retail.listRepayments({ branchIds: at.branchIds, from: at.from, to: at.to, partyId: at.personId, ...(at.cashOnly ? { cashOnly: true } : {}) }).then(repaymentRows)}
      cashOnly={cashOnly ? { words: 'Showing only the repayments paid in cash.', every: 'Show every repayment', onEvery: everyWay } : undefined}
      days={days}
      list="repayments"
      scope={scope}
      what="repayment"
      totalWord="Repaid"
      empty="Nothing repaid in these days."
      // Issue #1868: by the levels the shops come first here too, then the days, as on every other list.
      levels={byLevels ? REPAYMENT_BY_SHOP : REPAYMENT_ORDER}
      // Issue #1317 (ADR-196): the repayments of the shop, days and person on screen.
      exporting={cashExport('retail.export.repayments', 'the repayments on screen', scope, cashOnly ? { cash_only: 'true' } : {})}
      figures={{ amount: (r) => r.amount_minor, person: (r) => ({ id: r.party_id, name: r.party_name }) }}
      words={(r) => ({ title: r.party_name ?? 'Repayment', about: [r.advance_no], tag: methodWords(r.method) })}
      onOpen={(r) => onOpen(r.advance_id ?? '')}
    />
  );
}

/** The advances that still owe but are dated outside the period (issue #1139), voided ones left out. */
export function owingOutside(owing: readonly Advance[], range: { from: string; to: string }): Advance[] {
  return owing.filter((a) => !a.voided && (a.balance_minor ?? 0) > 0 && ((a.business_date ?? '') < range.from || (a.business_date ?? '') > range.to));
}

/** Every advance with a balance, whatever its day, so a debt is never hidden by the days (issue #1139). */
function useOwing(scope: string[] | undefined, enabled = true) {
  return useQuery({ queryKey: ['retail', 'advances', scope, true, undefined, undefined], queryFn: () => retail.listAdvances({ branchIds: scope, openOnly: true }), enabled });
}

const advanceFigures = { amount: (a: Advance) => a.principal_minor, owed: (a: Advance) => a.balance_minor };

function StillOwing({ onOpen }: { onOpen: (id: string) => void }) {
  const scope = useReadScope();
  return (
    <CashRecords
      query={useOwing(scope)}
      list="advances"
      scope={scope}
      what="advance"
      totalWord="Still owed to you"
      empty="No advance has a balance."
      owing
      exporting={cashExport('retail.export.advances', 'the advances on screen', scope, { open_only: 'true' })}
      figures={advanceFigures}
      words={(a) => ({ title: a.party_name ?? 'Advance', about: [a.advance_no, a.purpose], amountMinor: a.balance_minor ?? 0, tag: (a.repaid_minor ?? 0) > 0 ? `of ${money(a.principal_minor ?? 0)}` : undefined })}
      onOpen={(a) => onOpen(a.id ?? '')}
    />
  );
}

export function AllAdvances({ onOpen, onOwing }: { onOpen: (id: string) => void; onOwing: () => void }) {
  const { scope, steps } = useCashScope('advances');
  const days = useCashDays('advances');
  const query = useQuery({
    queryKey: ['retail', 'advances', scope, false, days.from, days.to],
    queryFn: () => retail.listAdvances({ branchIds: scope, openOnly: false, from: days.from, to: days.to }),
    enabled: !steps,
  });
  // Every day holds every advance: there is nothing to check outside it (issue #1868).
  const every = days.from === '' && days.to >= businessToday();
  // The advances outside the days that still owe are said in one row, so the money owed is never quietly left out of what the list
  // shows (the same request as Still owing, so switching to it is instant). The row never just goes missing: it says it is checking,
  // or that it could not.
  const owing = useOwing(scope, !every);
  const outside = every ? [] : owingOutside(owing.data ?? [], days);
  return (
    <>
      <CashRecords
        query={query}
        read={(at) => retail.listAdvances({ branchIds: at.branchIds, openOnly: false, from: at.from, to: at.to })}
        days={days}
        list="advances"
        scope={scope}
        what="advance"
        totalWord="Advanced"
        empty="No advances recorded in these days."
        exporting={cashExport('retail.export.advances', 'the advances on screen', scope)}
        figures={advanceFigures}
        words={(a) => ({ title: a.party_name ?? 'Advance', about: [a.advance_no, a.purpose], tag: (a.balance_minor ?? 0) > 0 ? `owes ${money(a.balance_minor ?? 0)}` : 'fully repaid' })}
        onOpen={(a) => onOpen(a.id ?? '')}
      />
      {owing.isPending && !every && <p className="hint" data-testid="advances-owing-checking">Checking older advances…</p>}
      {owing.isError && !every && (
        <div data-testid="advances-owing-failed"><Card><RowList label="Other days"><ListRow title="Could not check older advances" meta="See Still owing" onClick={onOwing} /></RowList></Card></div>
      )}
      {outside.length > 0 && (
        <div data-testid="advances-owing-outside">
          <Card>
            <RowList label="Other days">
              <ListRow
                title={outside.length === 1 ? '1 advance from other days still owes' : `${outside.length} advances from other days still owe`} meta="See Still owing"
                amount={money(outside.reduce((n, a) => n + (a.balance_minor ?? 0), 0))} onClick={onOwing}
              />
            </RowList>
          </Card>
        </div>
      )}
    </>
  );
}

export function AdvanceList({ onOpen }: { onOpen: (id: string) => void }) {
  // Issue #1868: a business that opens its reports by the levels starts on every advance, on its steps, and so does an address that names
  // no list (the menu's link); a link to one person still opens who owes.
  const byLevels = useReportsByLevels();
  const start: AdvanceShow = byLevels ? 'all' : 'outstanding';
  const [usual] = useState<AdvanceShow>(() => (readParam('who') === null ? start : 'outstanding'));
  const [showing, setShowing] = useAddressText<AdvanceShow>('tab', usual, (raw) => SHOW.some((s) => s.value === raw), true, false, start);
  const pick = (next: AdvanceShow) => {
    setShowing(next);
    // Each list opens at its own start: a day or a person opened in the last one is not in this one, nor the day, shop and cash of the
    // Cash book's line that opened the last one (issue #1870).
    writeParams({ on: null, by: null, who: null, day: null, branch: null, paid: null, [DRILL_PARAM]: null, ...(byLevels ? { order: null, days: null } : {}) }, false);
  };
  return (
    <section aria-label={showing === 'repayments' ? 'Repayments' : 'Advances'}>
      {/* Over the steps no row of choices stands above the first one: the same choice is beside the title. */}
      {byLevels
        ? <BesideTitle><PickMenu title="Show" tour="advance-show" picks={SHOW} value={showing} onPick={pick} /></BesideTitle>
        : <CountChips label="Show" tour="advance-show" chips={SHOW} value={showing} onChange={pick} />}
      {showing === 'outstanding' && <Outstanding key="who" onOpen={onOpen} />}
      {showing === 'owing' && <StillOwing key="owing" onOpen={onOpen} />}
      {showing === 'all' && <AllAdvances key="all" onOpen={onOpen} onOwing={() => pick('owing')} />}
      {showing === 'repayments' && <RepaymentList key="repayments" onOpen={onOpen} />}
    </section>
  );
}

/** The phone or other contact saved on a party, by its id, for the Call, Text and WhatsApp links (issue #817). */
function usePartyContact(): (partyId: string | undefined) => string | undefined {
  const parties = useCashParties();
  return (partyId) => (parties.data ?? []).find((p) => p.id === partyId)?.contact;
}

/** One advance: what is still owed, how to reach the person, Repay in the bar, its repayments, and Void as rows at its end. */
export function AdvanceDetailView({ advance, contact, onVoided }: { advance: Advance; contact?: string; onVoided?: (message: string) => void }) {
  const { me } = useStaff();
  const { go } = useAddress();
  const today = useBusinessToday();
  const repays = !advance.voided && (advance.balance_minor ?? 0) > 0 && canUse(me, 'repayAdvance');
  const mayVoid = useMayVoid()(advance.branch_id);
  const shopName = useBranchName();
  const repayments = advance.repayments ?? [];
  const voidable = repayments.filter((r) => voidOffered(r, mayVoid));
  return (
    <section aria-label="Advance" className="sale-detail">
      <KeyFigure
        // The server sends a balance for a voided advance too, but nobody owes it.
        label={advance.voided ? 'Advanced, then voided' : (advance.balance_minor ?? 0) > 0 ? `${advance.party_name ?? 'This person'} still owes` : 'Fully repaid'}
        covers="one record" value={money((advance.voided ? advance.principal_minor : advance.balance_minor) ?? 0)}
        note={advance.voided ? 'Nothing is owed on it' : `${money(advance.repaid_minor ?? 0)} repaid of ${money(advance.principal_minor ?? 0)}`}
      />
      {(advance.voided || advance.historical) && (
        <p className="hint">
          {advance.historical && <ImportedBadge />} {advance.voided && <><span className="badge badge-warning">Voided</span>{advance.void_reason ? ` because: ${advance.void_reason}` : ''}</>}
        </p>
      )}
      <ContactLinks contact={contact} name={advance.party_name} />
      <Card title="Repayments">
        {repayments.length === 0 ? <p className="empty-state">Nothing repaid yet.</p> : (
          <RowList label="Repayments">
            {repayments.map((r) => (
              <ListRow
                key={r.id} title={dayName(r.paid_on ?? '', today)} amount={money(r.amount_minor ?? 0)}
                meta={[methodWords(r.method), enteredBy(r.by_name, r.at), r.historical && 'from the old app', r.voided && r.void_reason && `voided because: ${r.void_reason}`].filter(Boolean).join(', ')}
                tag={r.voided ? 'Voided' : undefined} tone={r.voided ? 'warning' : undefined}
              />
            ))}
          </RowList>
        )}
      </Card>
      <Figures
        label="Details"
        rows={[
          { label: 'Advance', value: advance.advance_no },
          { label: 'For', value: advance.party_name },
          !!contact && { label: 'Contact', value: contact },
          !!advance.taken_by_name && { label: 'Taken by', value: advance.taken_by_name },
          { label: 'Date', value: showDate(advance.business_date) },
          { label: 'Shop', value: shopName(advance.branch_id) },
          !!advance.purpose && { label: 'Purpose', value: advance.purpose },
          { label: 'Entered', value: enteredBy(advance.by_name, advance.at) },
        ]}
      />
      {(voidable.length > 0 || voidOffered(advance, mayVoid)) && (
        <>
          <FoldedRows label="Change this advance">
            {voidable.map((r) => (
              <VoidRow
                key={r.id} what="repayment" label={`Void the repayment of ${dayName(r.paid_on ?? '', today)}`} value={money(r.amount_minor ?? 0)}
                run={(reason, key) => retail.voidRepayment(advance.id ?? '', r.id ?? '', reason, key)} onVoided={() => onVoided?.('Repayment voided.')} day={r.paid_on} landsOn={r.void_lands_on} from={r.method}
              />
            ))}
            {voidOffered(advance, mayVoid) && (
              <VoidRow what="advance" run={(reason, key) => retail.voidAdvance(advance.id ?? '', reason, key)} onVoided={() => onVoided?.('Advance voided.')} day={advance.business_date} landsOn={advance.void_lands_on} />
            )}
          </FoldedRows>
          {voidOffered(advance, mayVoid) && repayments.some((r) => !r.voided) && <Hint full>This advance has repayments. Void them first, then the advance.</Hint>}
        </>
      )}
      {/* Repay opens its own page on this advance (issue #1142): the list and this page hold no form. */}
      {repays && <ActionBar><button type="button" className="rt-primary" data-tour="advance-repay-link" onClick={() => go(REPAY_ADVANCE, { advance: advance.id ?? '' })}>Repay</button></ActionBar>}
    </section>
  );
}

function AdvanceDetail({ id, onClose, onVoided }: { id: string; onClose: () => void; onVoided: (message: string) => void }) {
  const advance = useQuery({ queryKey: ['retail', 'advance', id], queryFn: () => retail.getAdvance(id) });
  const contactOf = usePartyContact();
  // All goes to the list itself, past the person or the day the advance was opened from; the arrow in the header goes back one step.
  const toList = () => {
    const at = new URLSearchParams(window.location.search);
    if (at.has('who') || at.has('on')) writeParams({ who: null, on: null, advance: null }, true);
    else onClose();
  };
  return (
    <>
      <DrillTrail crumbs={[{ key: id, label: advance.data?.advance_no ?? 'Advance' }]} onRoot={toList} onJump={() => undefined} backButton={false} />
      {advance.isError && <Problem error={advance.error} />}
      {advance.isPending && <p className="loading">Loading</p>}
      {advance.data && <AdvanceDetailView advance={advance.data} contact={contactOf(advance.data.party_id)} onVoided={onVoided} />}
    </>
  );
}

type PersonOwing = NonNullable<AdvanceReport['items']>[number];
const advancesWord = (count: number | undefined) => `${count ?? 0} ${count === 1 ? 'advance' : 'advances'}`;

/** What every person owes, the largest first: the total, then a row for each. */
export function OutstandingView({ report, onWho }: { report: AdvanceReport; onWho?: (partyId: string) => void }) {
  const today = useBusinessToday();
  const people = [...(report.items ?? [])].sort((a, b) => (b.balance_minor ?? 0) - (a.balance_minor ?? 0));
  if (people.length === 0) return <EmptyState text="No advance has a balance." />;
  return (
    <>
      <KeyFigure
        label={`Still owed to you by ${people.length} ${people.length === 1 ? 'person or company' : 'people or companies'}`}
        covers={<Covers of={report.covers} days={asOf(report.as_of)} />} value={money(report.balance_minor ?? 0)}
      />
      <Card>
        <RowList label="Who owes">
          {people.map((p) => (
            <ListRow
              key={p.party_id} title={p.party_name} amount={money(p.balance_minor ?? 0)}
              meta={advancesWord(p.count)} tag={p.oldest_advance_date && `since ${shortRange(p.oldest_advance_date, p.oldest_advance_date, today)}`}
              onClick={onWho && (() => onWho(p.party_id ?? ''))}
            />
          ))}
        </RowList>
      </Card>
    </>
  );
}

/** One person: what they owe, how to reach them, and each of their advances that still owes. */
export function PersonOwes({ person, contact, advances, onOpen }: { person: PersonOwing; contact?: string; advances: ReturnType<typeof useOwing>; onOpen: (id: string) => void }) {
  const today = useBusinessToday();
  const theirs = (advances.data ?? []).filter((a) => a.party_id === person.party_id && !a.voided).sort((a, b) => (a.business_date ?? '').localeCompare(b.business_date ?? ''));
  return (
    <>
      <KeyFigure label={`${person.party_name ?? 'This person'} owes`} covers="one record" value={money(person.balance_minor ?? 0)} note={`${money(person.repaid_minor ?? 0)} repaid of ${money(person.principal_minor ?? 0)}`} />
      {contact && <p className="hint">{contact}</p>}
      <ContactLinks contact={contact} name={person.party_name} />
      {advances.isError && !advances.data && <Problem error={advances.error} />}
      {advances.isPending && <p className="loading">Loading</p>}
      {theirs.length > 0 && (
        <Card title="Advances still owing">
          <RowList label="Advances still owing">
            {theirs.map((a) => (
              <ListRow key={a.id} title={dayName(a.business_date ?? '', today)} meta={[a.advance_no, a.purpose].filter(Boolean).join(', ')} amount={money(a.balance_minor ?? 0)} tag={(a.repaid_minor ?? 0) > 0 ? `of ${money(a.principal_minor ?? 0)}` : undefined} onClick={() => onOpen(a.id ?? '')} />
            ))}
          </RowList>
        </Card>
      )}
    </>
  );
}

function Outstanding({ onOpen }: { onOpen: (id: string) => void }) {
  const scope = useReadScope();
  const report = useQuery({ queryKey: ['retail', 'advances-report', scope], queryFn: () => retail.advancesReport({ branchIds: scope }) });
  const [who, openWho, closeWho] = useAddressRecord('who');
  const place = usePlace(who ?? '');
  const advances = useOwing(scope, who !== null);
  const contactOf = usePartyContact();
  const person = who === null ? undefined : report.data?.items?.find((p) => p.party_id === who);
  useMissingChoice(who !== null && !person, { settled: report.data !== undefined && !report.isFetching, fetchNextPage: () => undefined }, closeWho);
  return (
    <section className="advance-owed" aria-label="Outstanding advances">
      {who !== null && <DrillTrail crumbs={[{ key: who, label: person?.party_name ?? 'Person' }]} onRoot={closeWho} onJump={() => undefined} backButton={false} />}
      {report.isError && <Problem error={report.error} />}
      {(report.isPending || (who !== null && report.data && !person)) && <p className="loading">Loading</p>}
      {report.data && who === null && <OutstandingView report={report.data} onWho={(id) => { place.leave(); openWho(id); }} />}
      {person && <PersonOwes person={person} contact={contactOf(person.party_id)} advances={advances} onOpen={onOpen} />}
    </section>
  );
}

/**
 * Advances (issue #1142, ADR-169, issue #1513): only the list. Show first (Who owes, Still owing, All advances, Repayments), then its
 * total and its rows; an advance opens on what it still owes, with Repay in the bar. New advance is in the bar of the list; a person who may only take repayments has Repay an advance as one link row under the list. Who opens it is unchanged: a
 * recorder of advances or of repayments; the list itself needs the cash book.
 */
export function AdvancesScreen() {
  const { me } = useStaff();
  const canRead = holds(me, CASHBOOK_READ);
  // Issue #1055: Fix of a refused advance or repayment kept before issue #1142 asked for its form with `?show=new` or
  // `?show=repay`; it now goes to that form's own page, in place of this step (Back then leaves, as before).
  const { search: asked, go } = useAddress();
  // An old link to a tab (`?tab=new`, `?tab=repay`) goes to that form's page too; `?tab=outstanding` opens Who owes (below).
  const oldTab = typeof asked.tab === 'string' ? asked.tab : '';
  const askedFor = asked.show === 'new' || oldTab === 'new' ? ADD_ADVANCE : asked.show === 'repay' || oldTab === 'repay' ? REPAY_ADVANCE : null;
  useEffect(() => {
    if (askedFor) go(askedFor, {}, true);
  }, [askedFor, go]);
  const [open, openAdvance, closeAdvance] = useAddressRecord('advance');
  // Kept here: the list is off the page while an advance is open.
  const place = usePlace(open ?? '');
  const { show, toast } = useToast();
  return (
    <Gate screen="advances" title="Advances">
      <div data-tour="advance-body">
        {canRead
          ? (open ? <AdvanceDetail key={open} id={open} onClose={closeAdvance} onVoided={(text) => show(text, 'success')} /> : <AdvanceList onOpen={(id) => { place.leave(); openAdvance(id); }} />)
          : <p className="empty-state">The list of advances needs access to the cash book. You can still record here.</p>}
      </div>
      {/* Repay is on an advance's page; whoever cannot get there that way (no list without the cash book, ADR-154's offline
          repayment, or no + to start from) has it as one link row under the list. */}
      {!open && canUse(me, 'repayAdvance') && (!canRead || !holds(me, ADVANCE_CREATE)) && <ScreenLink screen="repayAdvance" to={REPAY_ADVANCE} tour="advance-repay-row">Repay an advance</ScreenLink>}
      {!open && <ScreenLink screen="cashSummary" to="/staff/retail/cash-summary">Cash book</ScreenLink>}
      {toast}
      {!open && <AddButton screen="recordAdvance" to={ADD_ADVANCE} label="New advance" tour="advance-add-link" />}
    </Gate>
  );
}

export const Route = createLazyRoute(ADVANCES)({ component: reportPage(AdvancesScreen) });

/** New advance (issue #1142): the form alone, then the done screen with Done, back to the list, and Record another advance. */
export function AddAdvanceScreen() {
  const { branchId, branchName } = useSingleBranch();
  const [saved, setSaved] = useSavedFor<Advance>(branchId, 'advance');
  const [round, setRound] = useState(0);
  const leave = useLeave(ADVANCES);
  return (
    <Gate screen="recordAdvance" title="New advance">
      <div data-tour="advance-form">
      {branchId === null ? <BranchRequired permissions={[ADVANCE_CREATE]} /> : saved ? (
        <Saved title="Advance recorded" again="Record another advance" onAgain={() => { setSaved(null); setRound((n) => n + 1); }} onDone={leave}>
          <p>{saved.advance_no}: <strong><Amounts>{money(saved.principal_minor ?? 0)}</Amounts></strong> for {saved.party_name}, from <BranchLink branchId={branchId}>{branchName}</BranchLink>'s till.</p>
        </Saved>
      ) : (
        <AdvanceForm key={`${branchId}-${round}`} branchId={branchId} onSaved={setSaved} onDone={leave} />
      )}
      </div>
    </Gate>
  );
}

export const AddRoute = createLazyRoute(ADD_ADVANCE)({ component: AddAdvanceScreen });

/** Repay an advance (issue #1142): `?advance=<id>` starts on that advance (Repay on its page); then the done screen. */
export function RepayAdvanceScreen() {
  const { branchId, branchName } = useSingleBranch();
  const [saved, setSaved] = useSavedFor<{ repayment: Repayment; advance: Advance }>(branchId, 'repayment');
  const [round, setRound] = useState(0);
  const leave = useLeave(ADVANCES);
  const { search } = useAddress();
  const advanceId = typeof search.advance === 'string' && search.advance !== '' ? search.advance : undefined;
  const goTo = useRecordAddress(REPAY_ADVANCE, 'advance', 'repay-advance');
  // The next repayment is of any advance: the address no longer names the one just repaid.
  const another = () => {
    setSaved(null);
    if (advanceId && goTo) goTo('');
    else setRound((n) => n + 1);
  };
  // Issue #1407: on a phone the bar above names the branch, so this line, with its link, stands after the form.
  const phone = useIsPhone();
  const receiving = branchId !== null && <p className="branch-line">Receiving branch: <strong><BranchLink branchId={branchId}>{branchName}</BranchLink></strong></p>;
  return (
    <Gate screen="repayAdvance" title="Repay an advance">
      <div data-tour="repay-form">
      {branchId === null ? <BranchRequired permissions={[ADVANCE_REPAY]} /> : saved ? (
        <Saved title="Repayment recorded" again="Record another repayment" onAgain={another} onDone={leave}>
          <p>
            <Amounts>{money(saved.repayment.amount_minor ?? 0)}</Amounts> repaid on {saved.advance.advance_no ?? 'the advance'}{saved.advance.party_name ? ` (${saved.advance.party_name})` : ''}.
            {saved.repayment.balance_minor !== undefined && <> Still owed: <strong><Amounts>{money(saved.repayment.balance_minor)}</Amounts></strong>.</>}
          </p>
        </Saved>
      ) : (
        <>
          {!phone && receiving}
          {/* The address changes before the page does: the form of one advance is never drawn for the next (review of #1567). It alone names the
              advance, also after Record another repayment: one chosen then, or opened by Fix, is that advance's form (issue #1829). */}
          <RepaymentForm key={`${branchId}-${round}-${advanceId ?? ''}`} branchId={branchId} advanceId={advanceId} goTo={goTo} onSaved={(repayment, advance) => setSaved({ repayment, advance })} onDone={leave} />
          {phone && receiving}
        </>
      )}
      </div>
    </Gate>
  );
}

export const RepayRoute = createLazyRoute(REPAY_ADVANCE)({ component: RepayAdvanceScreen });
