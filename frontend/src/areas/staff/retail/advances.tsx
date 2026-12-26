import { HowPaid, MONEY_WAYS } from '../../../app/ui/HowPaid';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createLazyRoute } from '@tanstack/react-router';
import { useEffect, useState, type ReactNode } from 'react';
import { BusyButton } from '../../../app/ui/BusyButton';
import { Segmented } from '../../../app/ui/Segmented';
import { businessToday, retail, type Advance, type AdvanceReport, type Repayment, type RepaymentListed } from '../../../api/retail';
import { REPAYMENT_ORDER } from './list-chain-state';
import { Covers } from '../covers';
import { asOf } from '../covers-words';
import { useStaff } from '../context';
import { amountOrNull, dateFields, enteredBy, voidOffered } from './cash-state';
import { cashExport, DateField, ImportedBadge, RecordsByShop, Saved, VoidAction, WindowFields, useEntryDate, useLeftBox, useLeave, useMayVoid, useReadScope, useSavedFor, useWindow } from './cash-ui';
import { usePersistedDraft } from './idempotency';
import { useRecordAddress } from './record-address';
import { PartyPicker, useCashParties } from './party-picker';
import { CASHBOOK_READ, canUse, holds } from './permissions';
import { ContactLinks } from './contact-links';
import { AddButton, BranchLink, ScreenLink, useAddress } from './screen-link';
import { useToast } from './toast';
import { ActionBar, ActionWords } from '../../../app/ui/ActionBar';
import { BranchRequired, Gate, Money, Problem, money, useBranchName, useIsPhone, useSingleBranch, buttonAmount } from './ui';
import { showDate } from './transfers';
import { Hint } from '../../../app/ui/Hint';
import { EmptyChoice, showsEmptyChoice } from '../../../app/ui/EmptyChoice';
import { MoneyAmountInput } from '../../../app/ui/MoneyInput';
import { KeptOnPhone, OfflineFormNote, SentNotRead, isKept, useEntrySave } from '../../../offline/keep-entry';
import { useOffline, useOutbox } from '../../../offline/offline-context';
import { keptWords, type Kept } from '../../../offline/entries';
import { keptEntries, notInRead, sumOf } from '../../../offline/kept-money';
import type { OutboxItem } from '../../../offline/outbox';
import { useAddressRecord } from '../../../app/back';
import { Amounts } from '../../../components/Amounts';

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
  const { key, draft, setDraft, finish, discard, name } = usePersistedDraft<AdvanceDraft>(`advance:${me.user_id ?? ''}:${branchId}`, { date: businessToday(), partyId: '', takenById: '', principal: '', purpose: '' });
  const parties = useCashParties();
  const minor = amountOrNull(draft.principal);
  const { left, box, form } = useLeftBox(draft.principal.trim() !== '');
  const bad = draft.principal.trim() !== '' && minor === null;
  const wrong = left && bad;
  const entry = useEntryDate(branchId, draft.date, draft.dateReason);
  // Issue #1055 (ADR-152): offline, or when the network drops, the advance is kept on the phone and dated the day it was made.
  const entries = useEntrySave();
  const partyName = (parties.data ?? []).find((p) => p.id === draft.partyId)?.name;
  const body = {
    // Offline the date is hidden and the phone's day is used, so no day left in the draft goes unseen (review of #1057).
    branch_id: branchId, ...(entries.offlineMode ? {} : dateFields(entry)), party_id: draft.partyId, principal_minor: minor ?? 0,
    ...(draft.takenById ? { taken_by_party_id: draft.takenById } : {}), ...(draft.purpose.trim() ? { purpose: draft.purpose.trim() } : {}),
    // Issue #1055 (ADR-154): the advance's temporary id is the form's key, new after each save, so a repayment kept on the
    // phone before the advance is sent names it, and the server resolves it.
    client_ref: draft.clientRef ?? key,
  };
  const ref = draft.clientRef ?? key;
  const offline = useOffline();
  // success-screen: the Saved panel replaces the form
  const save = useMutation({
    meta: { success: (saved: Advance | Kept) => {
      // Kept on the phone (review of #1057): never "saved" as if the server had it.
      if (isKept(saved)) return keptWords(saved.kept);
      const amount = saved?.principal_minor ?? minor;
      return `Advance${amount != null ? ` of ${money(amount)}` : ''}${saved?.party_name ? ` to ${saved.party_name}` : ''} saved`;
    } },
    mutationFn: () => entries.save(
      {
        kind: 'advance', body, key, branchId, detail: partyName, amountMinor: body.principal_minor, fix: { to: ADD_ADVANCE, draftName: name, draft: { ...draft, clientRef: ref } },
        newRecord: { id: ref, name: `to ${partyName ?? 'unknown'}` },
      },
      () => retail.createAdvance(body, key),
    ),
    onSuccess: (saved) => {
      // A refused advance fixed here (ADR-154) stayed in the outbox while it was fixed, so a repayment kept after it kept
      // waiting; the fixed one, under the same temporary id, now takes its place.
      for (const old of offline?.engine.snapshot().items ?? []) {
        if (old.entry?.kind === 'advance' && old.state === 'failed' && old.id !== key && old.entry.body.client_ref === ref) void offline?.engine.takeBack(old.id);
      }
      if (isKept(saved)) {
        discard();
        return;
      }
      finish();
      void queryClient.invalidateQueries({ queryKey: ['retail'] });
      onSaved?.(saved);
    },
  });
  // Offline the date is the phone's (ADR-067 decision 13), so the owner's earlier day and its reason are not asked.
  const blocked = draft.partyId === '' || minor === null || (entry.reasonMissing && !entries.offlineMode) || save.isPending;
  const update = (patch: Partial<AdvanceDraft>) => setDraft((d) => ({ ...d, ...patch }));
  if (entries.kept) return <KeptOnPhone item={entries.kept} onNew={entries.another} onDone={onDone} />;
  return (
    <form {...form} onSubmit={(e) => { e.preventDefault(); if (!blocked) save.mutate(); }}>
      {entries.offlineMode && <OfflineFormNote what="advance" />}
      {!entries.offlineMode && <DateField id="advance-date" label="Date" entry={entry} value={entry.day} reason={draft.dateReason} onChange={(date) => update({ date })} onReason={(dateReason) => update({ dateReason })} />}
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
      <ActionBar>
        <BusyButton busy={save.isPending} type="submit" className="rt-primary" notReady={blocked}>
          <ActionWords amount={buttonAmount(minor)}>Save advance</ActionWords>
        </BusyButton>
      </ActionBar>
    </form>
  );
}

interface RepaymentDraft { date: string; dateReason?: string; advanceId: string; method: 'cash' | 'mobile_money' | 'bank'; amount: string }

/**
 * `advanceId`: the advance the address names (Repay on an advance's page), with a draft of its own (ADR-239); `goTo` puts one chosen in the
 * form into the address; `onDone` as on the advance form.
 */
export function RepaymentForm({ branchId, onSaved, onDone, advanceId, goTo }: { branchId: string; onSaved?: (saved: Repayment, advance: Advance) => void; onDone?: () => void; advanceId?: string; goTo?: ((advanceId: string) => void) | null }) {
  const queryClient = useQueryClient();
  const { me } = useStaff();
  const draftOf = (id: string | undefined) => `repayment:${me.user_id ?? ''}:${branchId}${id ? `:${id}` : ''}`;
  const { key, draft, setDraft, finish, discard, sending, handTo, name } = usePersistedDraft<RepaymentDraft>(draftOf(advanceId), { date: businessToday(), advanceId: advanceId ?? '', method: 'cash', amount: '' });
  // Issue #1055 (ADR-152): offline, or when the network drops, the repayment is kept on the phone and dated the day it was made.
  const entries = useEntrySave();
  const canList = holds(me, CASHBOOK_READ);
  // Only advances that still have a balance can be repaid.
  const open = useQuery({ queryKey: ['retail', 'advances', 'open'], queryFn: () => retail.listAdvances({ openOnly: true }), enabled: canList });
  // Repayments kept on the phone and not sent yet come off what each advance still owes here (fourth review of #1057), as on a
  // sale, so a second repayment kept offline is never more than the balance; so do those sent since the list was read.
  const outbox = useOutbox();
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
  const problem = repaymentProblem(advance, draft.amount);
  const { left, box, form } = useLeftBox(draft.amount.trim() !== '');
  const bad = draft.amount.trim() !== '' && problem !== null;
  const wrong = left && bad;
  const entry = useEntryDate(branchId, draft.date, draft.dateReason);
  // success-screen: the Saved panel replaces the form
  const save = useMutation({
    meta: { success: (saved: Repayment | Kept) => {
      if (isKept(saved)) return keptWords(saved.kept);
      const amount = saved?.amount_minor ?? amountOrNull(draft.amount);
      return `Repayment${amount != null ? ` of ${money(amount)}` : ''}${advance?.party_name ? ` from ${advance.party_name}` : ''} saved`;
    } },
    mutationFn: () => {
      sending();
      const body = { branch_id: branchId, amount_minor: amountOrNull(draft.amount) ?? 0, method: draft.method, ...(entries.offlineMode ? {} : dateFields(entry, 'paid_on')) };
      return entries.save(
        {
          kind: 'repayment', path: `/api/v1/retail/advances/${draft.advanceId}/repayments`, body, key, branchId,
          detail: advance ? advanceLabel(advance) : undefined, amountMinor: body.amount_minor, fix: { to: REPAY_ADVANCE, ...(advanceId ? { search: { advance: advanceId } } : {}), draftName: name, draft },
        },
        () => retail.createRepayment(draft.advanceId, body, key),
      );
    },
    onSuccess: (saved) => {
      if (isKept(saved)) {
        discard();
        return;
      }
      finish();
      void queryClient.invalidateQueries({ queryKey: ['retail'] });
      if (advance) onSaved?.(saved, advance);
    },
  });
  const blocked = problem !== null || (entry.reasonMissing && !entries.offlineMode) || save.isPending;
  const update = (patch: Partial<RepaymentDraft>) => setDraft((d) => ({ ...d, ...patch }));
  // Another advance chosen here is that advance's page: what is typed goes there with its key.
  const choose = (id: string) => {
    if (!goTo) return update({ advanceId: id });
    handTo(draftOf(id), { ...draft, advanceId: id });
    goTo(id);
  };
  if (entries.kept) return <KeptOnPhone item={entries.kept} onNew={entries.another} onDone={onDone} />;
  return (
    <form {...form} onSubmit={(e) => { e.preventDefault(); if (!blocked) save.mutate(); }}>
      {entries.offlineMode && <OfflineFormNote what="repayment" />}
      {entries.offlineMode && <p className="hint" data-testid="repay-offline-list">Offline you repay an advance this phone last loaded, or one saved on this phone: that repayment is sent after the advance.</p>}
      {!canList && <p role="note" className="alert alert-info">You need access to the advances list to choose an advance to repay.</p>}
      {kept.length === 0 && showsEmptyChoice(open) ? (
        <EmptyChoice id="repay-advance" label="Advance being repaid" load={open} text="No advance has a balance to repay." />
      ) : (
      <>
      <label htmlFor="repay-advance">Advance being repaid</label>
      <select id="repay-advance" value={draft.advanceId} disabled={save.isPending} onChange={(e) => choose(e.target.value)}>
        <option value="">Choose an advance</option>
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
      {!entries.offlineMode && <DateField id="repay-date" label="Date" entry={entry} value={entry.day} reason={draft.dateReason} onChange={(date) => update({ date })} onReason={(dateReason) => update({ dateReason })} />}
      <p className="hint">The money goes into this shop's till or account.</p>
      <Problem error={save.error} />
      <ActionBar>
        <BusyButton busy={save.isPending} type="submit" className="rt-primary" notReady={blocked}>
          <ActionWords amount={buttonAmount(problem === null ? amountOrNull(draft.amount) : 0)}>Save repayment</ActionWords>
        </BusyButton>
      </ActionBar>
    </form>
  );
}

/**
 * Show, the one small control of the list (issue #1142): every advance of the period, those still owing, or who owes, by person;
 * issue #1277 adds every repayment of the period in one list, by person, year and month.
 */
export type AdvanceShow = 'all' | 'owing' | 'outstanding' | 'repayments';
// Four choices on one line of a 412px phone, so the first row of figures stays near the top (#1159): All, Owing and Repaid are
// short forms, said in full to a screen reader.
const SHOW = [
  { value: 'all', label: 'All', ariaLabel: 'All advances' },
  { value: 'owing', label: 'Owing', ariaLabel: 'Still owing' },
  { value: 'outstanding', label: 'Who owes' },
  { value: 'repayments', label: 'Repaid', ariaLabel: 'Repayments' },
] as const;

// JUSTIFICATION-A3: issue #1277 asks for every repayment in one list; no screen listed repayments outside one advance.
/** A listed repayment as the grouped list reads it (issue #1277): dated by the day it was paid. */
type RepaymentRow = RepaymentListed & { business_date?: string };
export const repaymentRows = (rows: readonly RepaymentListed[]): RepaymentRow[] => rows.map((r) => ({ ...r, business_date: r.paid_on }));

/**
 * Repayments (issue #1277, AppSheet parity gap 8): every repayment of the period in one list, grouped by the person who repaid,
 * then the year and the month, with the total repaid at every level; voided ones counted apart. Each opens its advance.
 */
export function RepaymentList({ onOpen, window, show }: { onOpen: (id: string) => void; window: ReturnType<typeof useWindow>; show: ReactNode }) {
  const scope = useReadScope();
  const rows = useQuery({ queryKey: ['retail', 'repayments', scope, window.from, window.to], queryFn: () => retail.listRepayments({ branchIds: scope, ...window.query }) });
  return (
    <section aria-label="Repayments">
      <WindowFields window={window} />
      {show}
      {rows.isError && <Problem error={rows.error} />}
      {rows.isPending && <p className="loading">Loading</p>}
      {rows.data && (
        <RecordsByShop
          rows={repaymentRows(rows.data)}
          empty="Nothing repaid in this period."
          what="repayment"
          list="repayments"
          levels={REPAYMENT_ORDER}
          // Issue #1317 (ADR-196): the repayments of the shop, days and person on screen.
          exporting={cashExport('retail.export.repayments', 'the repayments on screen', scope)}
          range={window.query}
          figures={{ amount: (r) => r.amount_minor, person: (r) => ({ id: r.party_id, name: r.party_name }) }}
          totalWord="Repaid"
          renderRow={(r) => (
            <>
              <strong>{showDate(r.paid_on)}</strong> <span className="muted"><Amounts>{money(r.amount_minor ?? 0)}</Amounts> by {MONEY_WAYS.find((m) => m.value === r.method)?.label ?? r.method}</span>
              <br />
              {r.party_name}, {r.advance_no}
              <br />
              <button type="button" className="btn-sm" onClick={() => onOpen(r.advance_id ?? '')} aria-label={`Open ${r.advance_no ?? 'the advance'}`}>Open the advance</button>
            </>
          )}
        />
      )}
    </section>
  );
}

/** The advances that still owe but are dated outside the period (issue #1139), voided ones left out. */
export function owingOutside(owing: readonly Advance[], range: { from: string; to: string }): Advance[] {
  return owing.filter((a) => !a.voided && (a.balance_minor ?? 0) > 0 && ((a.business_date ?? '') < range.from || (a.business_date ?? '') > range.to));
}

export function AdvanceList({ onOpen, start = 'all' }: { onOpen: (id: string) => void; start?: AdvanceShow }) {
  const scope = useReadScope();
  const [showing, setShowing] = useState<AdvanceShow>(start);
  const openOnly = showing === 'owing';
  const setOpenOnly = (owing: boolean) => setShowing(owing ? 'owing' : 'all');
  // Issue #1139: the days at the top, above Show, as on the other cash book lists. Still owing is every advance with a balance,
  // whatever its day, so a debt is never hidden by the period; the period then gives way to a line that says so.
  const window = useWindow();
  const range: { from?: string; to?: string } = openOnly ? {} : window.query;
  const rows = useQuery({ queryKey: ['retail', 'advances', scope, openOnly, range.from, range.to], queryFn: () => retail.listAdvances({ branchIds: scope, openOnly, ...range }) });
  // Under All advances, the advances outside the period that still owe are said in one line, so the money owed is never
  // quietly left out of what the list shows (the same request as Still owing, so switching to it is instant).
  const owing = useQuery({ queryKey: ['retail', 'advances', scope, true, undefined, undefined], queryFn: () => retail.listAdvances({ branchIds: scope, openOnly: true }), enabled: showing === 'all' });
  const outside = showing === 'all' ? owingOutside(owing.data ?? [], window.query) : [];
  // Repayments (issue #1277): every repayment of the period, by person, year and month.
  if (showing === 'repayments') {
    return <RepaymentList onOpen={onOpen} window={window} show={<Segmented label="Show" tour="advance-show" options={SHOW} value={showing} onChange={setShowing} />} />;
  }
  // Who owes (issue #1142): a view of the list, the balances by person, whatever the day, so it has no period either.
  if (showing === 'outstanding') {
    return (
      <section aria-label="Advances">
        <p className="hint" data-testid="advances-any-day">Every advance with a balance, whatever its day.</p>
        <Segmented label="Show" tour="advance-show" options={SHOW} value={showing} onChange={setShowing} />
        <Outstanding />
      </section>
    );
  }
  return (
    <section aria-label="Advances">
      {openOnly ? <p className="hint" data-testid="advances-any-day">Every advance with a balance, whatever its day.</p> : <WindowFields window={window} />}
      <Segmented label="Show" tour="advance-show" options={SHOW} value={showing} onChange={setShowing} />
      {/* The line about older advances never just goes missing: it says it is checking, or that it could not. */}
      {!openOnly && owing.isPending && <p className="hint" data-testid="advances-owing-checking">Checking older advances…</p>}
      {!openOnly && owing.isError && (
        <div className="cluster" data-testid="advances-owing-failed">
          <p className="hint">Could not check older advances.</p>
          <button type="button" className="btn-sm" onClick={() => setOpenOnly(true)}>Show Still owing</button>
        </div>
      )}
      {outside.length > 0 && (
        <div className="cluster" data-testid="advances-owing-outside">
          <p className="hint">
            {outside.length === 1 ? '1 advance from other days still owes' : `${outside.length} advances from other days still owe`}{' '}
            <Money minor={outside.reduce((n, a) => n + (a.balance_minor ?? 0), 0)} />.
          </p>
          <button type="button" className="btn-sm" onClick={() => setOpenOnly(true)}>Show Still owing</button>
        </div>
      )}
      {rows.isError && <Problem error={rows.error} />}
      {rows.isPending && <p className="loading">Loading</p>}
      {rows.data && (
        <RecordsByShop
          rows={rows.data}
          empty={openOnly ? 'No advance has a balance.' : 'No advances recorded in this period.'}
          what="advance"
          list="advances"
          exporting={cashExport('retail.export.advances', 'the advances on screen', scope, openOnly ? { open_only: 'true' } : {})}
          range={range}
          figures={{ amount: (a) => a.principal_minor, owed: (a) => a.balance_minor }}
          totalWord="Advanced"
          renderRow={(a) => (
            <>
              <strong>{a.advance_no}</strong> <span className="muted">{showDate(a.business_date)}</span>
              <br />
              {a.party_name}{a.purpose ? `, ${a.purpose}` : ''}
              <br />
              Advanced <Amounts>{money(a.principal_minor ?? 0)}</Amounts>, repaid <Amounts>{money(a.repaid_minor ?? 0)}</Amounts>, <strong><Amounts>{(a.balance_minor ?? 0) > 0 ? `owes ${money(a.balance_minor ?? 0)}` : 'fully repaid'}</Amounts></strong>
              <br />
              <button type="button" className="btn-sm" onClick={() => onOpen(a.id ?? '')} aria-label={`Open ${a.advance_no}`}>Open</button>
            </>
          )}
        />
      )}
    </section>
  );
}

/** The phone or other contact saved on a party, by its id, for the Call, Text and WhatsApp links (issue #817). */
function usePartyContact(): (partyId: string | undefined) => string | undefined {
  const parties = useCashParties();
  return (partyId) => (parties.data ?? []).find((p) => p.id === partyId)?.contact;
}

export function AdvanceDetailView({ advance, contact, onVoided }: { advance: Advance; contact?: string; onVoided?: (message: string) => void }) {
  const { me } = useStaff();
  const { go } = useAddress();
  const repays = !advance.voided && (advance.balance_minor ?? 0) > 0 && canUse(me, 'repayAdvance');
  const mayVoid = useMayVoid()(advance.branch_id);
  const shopName = useBranchName();
  const repayments = advance.repayments ?? [];
  return (
    <section aria-label="Advance">
      <h2>
        {advance.advance_no} {advance.voided && <span className="badge badge-warning">Voided</span>} {advance.historical && <ImportedBadge />}
      </h2>
      <div className="table-wrap facts-table"><table>
        <tbody>
          <tr><td>For</td><td className="num">{advance.party_name}</td></tr>
          {contact && <tr><td>Contact</td><td className="num">{contact}</td></tr>}
          {advance.taken_by_name && <tr><td>Taken by</td><td className="num">{advance.taken_by_name}</td></tr>}
          <tr><td>Date</td><td className="num">{showDate(advance.business_date)}</td></tr>
          <tr><td>Shop</td><td className="num">{shopName(advance.branch_id)}</td></tr>
          {advance.purpose && <tr><td>Purpose</td><td className="num">{advance.purpose}</td></tr>}
          <tr><td>Advanced</td><td className="num">{money(advance.principal_minor ?? 0)}</td></tr>
          <tr><td>Repaid</td><td className="num">{money(advance.repaid_minor ?? 0)}</td></tr>
          <tr><td>Still owed</td><td className="num"><strong><Amounts>{money(advance.balance_minor ?? 0)}</Amounts></strong></td></tr>
        </tbody>
      </table></div>
      <ContactLinks contact={contact} name={advance.party_name} />
      {/* Repay opens its own page on this advance (issue #1142): the list and this page hold no form. */}
      {repays && <p><button type="button" data-tour="advance-repay-link" onClick={() => go(REPAY_ADVANCE, { advance: advance.id ?? '' })}>Repay</button></p>}
      <p className="hint">{enteredBy(advance.by_name, advance.at)}{advance.voided && advance.void_reason ? `. Voided because: ${advance.void_reason}` : ''}</p>
      {voidOffered(advance, mayVoid) && (
        <>
          {repayments.some((r) => !r.voided) && <Hint full>This advance has repayments. Void them first, then the advance.</Hint>}
          <VoidAction what="advance" run={(reason, key) => retail.voidAdvance(advance.id ?? '', reason, key)} onVoided={() => onVoided?.('Advance voided.')} day={advance.business_date} landsOn={advance.void_lands_on} />
        </>
      )}
      <h3>Repayments</h3>
      {repayments.length === 0 && <p className="empty-state">Nothing repaid yet.</p>}
      <ul style={{ listStyle: 'none', padding: 0 }}>
        {repayments.map((r) => (
          <li key={r.id} className="rt-card">
            <strong>{showDate(r.paid_on)}</strong> <span className="muted"><Amounts>{money(r.amount_minor ?? 0)}</Amounts> by {MONEY_WAYS.find((m) => m.value === r.method)?.label ?? r.method}</span>
            <p className="hint">
              {enteredBy(r.by_name, r.at)}
              {r.historical && <> <ImportedBadge /></>}
              {r.voided && <> <span className="badge badge-warning">Voided</span>{r.void_reason ? ` because: ${r.void_reason}` : ''}</>}
            </p>
            {voidOffered(r, mayVoid) && <VoidAction what="repayment" run={(reason, key) => retail.voidRepayment(advance.id ?? '', r.id ?? '', reason, key)} onVoided={() => onVoided?.('Repayment voided.')} day={r.paid_on} landsOn={r.void_lands_on} from={r.method} />}
          </li>
        ))}
      </ul>
    </section>
  );
}

function AdvanceDetail({ id, onClose, onVoided }: { id: string; onClose: () => void; onVoided: (message: string) => void }) {
  const advance = useQuery({ queryKey: ['retail', 'advance', id], queryFn: () => retail.getAdvance(id) });
  const contactOf = usePartyContact();
  return (
    <>
      <button type="button" onClick={onClose}>Back to the list</button>
      {advance.isError && <Problem error={advance.error} />}
      {advance.isPending && <p className="loading">Loading</p>}
      {advance.data && <AdvanceDetailView advance={advance.data} contact={contactOf(advance.data.party_id)} onVoided={onVoided} />}
    </>
  );
}

export function OutstandingView({ report, contactOf }: { report: AdvanceReport; contactOf?: (partyId: string | undefined) => string | undefined }) {
  const parties = report.items ?? [];
  if (parties.length === 0) return <p className="empty-state">No advance has a balance.</p>;
  return (
    <>
      <ul style={{ listStyle: 'none', padding: 0 }}>
        {parties.map((p) => ({ p, contact: contactOf?.(p.party_id) })).map(({ p, contact }) => (
          <li key={p.party_id} className="rt-card">
            <strong>{p.party_name}</strong>
            {contact && <p className="hint">{contact}</p>}
            <p className="rt-row"><span>Advanced</span><span><Amounts>{money(p.principal_minor ?? 0)}</Amounts></span></p>
            <p className="rt-row"><span>Repaid</span><span><Amounts>{money(p.repaid_minor ?? 0)}</Amounts></span></p>
            <p className="rt-row"><span>Owes</span><strong><Amounts>{money(p.balance_minor ?? 0)}</Amounts></strong></p>
            <p className="hint">{p.count} {p.count === 1 ? 'advance' : 'advances'}, the oldest from {showDate(p.oldest_advance_date)}</p>
            <ContactLinks contact={contact} name={p.party_name} />
          </li>
        ))}
      </ul>
      <p className="rt-total"><Covers of={report.covers} days={asOf(report.as_of)} />Total owed <Amounts>{money(report.balance_minor ?? 0)}</Amounts></p>
    </>
  );
}

function Outstanding() {
  const scope = useReadScope();
  const report = useQuery({ queryKey: ['retail', 'advances-report', scope], queryFn: () => retail.advancesReport({ branchIds: scope }) });
  const contactOf = usePartyContact();
  return (
    <section aria-label="Outstanding advances">
      {report.isError && <Problem error={report.error} />}
      {report.isPending && <p className="loading">Loading</p>}
      {report.data && <OutstandingView report={report.data} contactOf={contactOf} />}
    </section>
  );
}

/**
 * Advances (issue #1142, ADR-169, review of #1143): only the list. The period first, then Show (All advances, Still owing, Who
 * owes) as its one small control, then the advances; an advance opens with its repayments and Repay. A new advance is the round
 * + ; a person who may only take repayments has Repay an advance as one link row under the list. Who opens it is unchanged: a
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
  const { show, toast } = useToast();
  return (
    <Gate screen="advances" title="Advances">
      <div data-tour="advance-body">
        {canRead
          ? (open ? <AdvanceDetail key={open} id={open} onClose={closeAdvance} onVoided={(text) => show(text, 'success')} /> : <AdvanceList onOpen={openAdvance} start={oldTab === 'outstanding' ? 'outstanding' : 'all'} />)
          : <p className="empty-state">The list of advances needs access to the cash book. You can still record here.</p>}
      </div>
      {/* Repay is on an advance's page; whoever cannot get there that way (no list without the cash book, ADR-154's offline
          repayment, or no + to start from) has it as one link row under the list. */}
      {!open && canUse(me, 'repayAdvance') && (!canRead || !holds(me, ADVANCE_CREATE)) && <ScreenLink screen="repayAdvance" to={REPAY_ADVANCE} tour="advance-repay-row">Repay an advance</ScreenLink>}
      {!open && <ScreenLink screen="cashSummary" to="/staff/retail/cash-summary">Cash book</ScreenLink>}
      {toast}
      <AddButton screen="recordAdvance" to={ADD_ADVANCE} label="New advance" tour="advance-add-link" />
    </Gate>
  );
}

export const Route = createLazyRoute(ADVANCES)({ component: AdvancesScreen });

/** New advance (issue #1142): the form alone, then the done screen with Done, back to the list, and Record another advance. */
export function AddAdvanceScreen() {
  const { branchId, branchName } = useSingleBranch();
  const [saved, setSaved] = useSavedFor<Advance>(branchId);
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
  const [saved, setSaved] = useSavedFor<{ repayment: Repayment; advance: Advance }>(branchId);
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
            <Amounts>{money(saved.repayment.amount_minor ?? 0)}</Amounts> repaid on {saved.advance.advance_no} ({saved.advance.party_name}).
            {saved.repayment.balance_minor !== undefined && <> Still owed: <strong><Amounts>{money(saved.repayment.balance_minor)}</Amounts></strong>.</>}
          </p>
        </Saved>
      ) : (
        <>
          {!phone && receiving}
          {/* The address changes before the page does: the form of one advance is never drawn for the next (review of #1567). */}
          <RepaymentForm key={`${branchId}-${round}-${advanceId ?? ''}`} branchId={branchId} advanceId={round === 0 ? advanceId : undefined} goTo={goTo} onSaved={(repayment, advance) => setSaved({ repayment, advance })} onDone={leave} />
          {phone && receiving}
        </>
      )}
      </div>
    </Gate>
  );
}

export const RepayRoute = createLazyRoute(REPAY_ADVANCE)({ component: RepayAdvanceScreen });
