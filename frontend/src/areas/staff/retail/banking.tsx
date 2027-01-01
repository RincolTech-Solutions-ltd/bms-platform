import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createLazyRoute } from '@tanstack/react-router';
import { useState } from 'react';
import { BusyButton } from '../../../app/ui/BusyButton';
import { businessToday, lastDays, retail, type Banking, type BankingDay, type BankingExpected } from '../../../api/retail';
import { Figures } from '../../../app/ui/Figures';
import { FoldedRow, FoldedRows } from '../../../app/ui/FoldedRow';
import { KeyFigure } from '../../../app/ui/KeyFigure';
import { shortRange } from '../../../app/ui/ReportHead';
import { useBusinessToday } from '../../../app/ui/useBusinessToday';
import { useOnTime } from '../../../app/ui/useOnTime';
import { Loading } from '../../../components/states';
import { useStaff } from '../context';
import { Covers } from '../covers';
import { asOf } from '../covers-words';
import { alreadyBankedLabel, bankingPrefill } from './banking-state';
import { amountOrNull, clockTime, dateFields, flagWords, groupByShopMonth, voidOffered, warningWords, type BankingFlag } from './cash-state';
import { cashExport, DateField, ImportedBadge, Saved, VoidRow, Warnings, WindowFields, useEntryDate, useLeave, useLeftBox, useLinkedShop, useMayVoid, useReadScope, useSavedFor, useWindow } from './cash-ui';
import { CashRecords, ONE_DAY, useCashDays, useCashScope } from './cash-records';
import { useAddressValue } from '../../../app/back';
import { reportPage } from './report-page';
import { keepSent, sentAs } from '../../../api/sent-keys';
import { SaveButton, SentEarlier, UnsureEntry, dayNote } from './clear-form';
import { earlierCash } from './close-day-state';
import { useDayDraft } from './idempotency';
import { CASHBOOK_READ, branchesWhere, holds, needsOf, sellingBranches } from './permissions';
import { AddButton, BranchLink, ScreenLink } from './screen-link';
import { useToast } from './toast';
import { WhyLink } from './cash-why';
import { BranchRequired, Gate, Problem, money, useBranchName, useIsPhone, useSingleBranch, buttonAmount } from './ui';
import { showDate } from './transfers';
import { ActionBar, ActionWords } from '../../../app/ui/ActionBar';
import { Hint } from '../../../app/ui/Hint';
import { MoneyAmountInput } from '../../../app/ui/MoneyInput';
import { useOwnDay, withoutOwn } from '../../../offline/being-changed';
import { KeptOnPhone, OfflineFormNote, isKept, mayForget, useEntrySave } from '../../../offline/keep-entry';
import { notInRead } from '../../../offline/kept-money';
import { useOthersWaiting, useOutbox } from '../../../offline/offline-context';
import type { OutboxItem } from '../../../offline/outbox';
import { openWaiting } from '../../../offline/sync-status';
import { Amounts } from '../../../components/Amounts';
import { useFromTheTop } from '../../../app/ui/kept-place';

// Cash banked (FR-RET-21 to FR-RET-23). The server works out what to expect: every caller sees "Cash
// expected" (takings less what was paid out of the till). Only a caller with retail.profit.read also gets
// the cash restock cost, the savings and the net amount to bank, and only then the flag, the difference and
// the warning after a save. While the owner's savings switch is on, the server also sends anyone else the
// savings set aside and the cash expected less them (issue #814), never the cash restock cost. Several deposits
// on one day are allowed.

interface BankingDraft { date: string; dateReason?: string; amount: string | null; reference: string }

export function ExpectedFigures({ expected, date }: { expected: BankingExpected; date?: string }) {
  return (
    <div className="rt-card" aria-label="What to expect">
      <p className="rt-row">
        <span>Cash expected</span>
        <strong><Amounts>{money(expected.cash_expected_minor ?? 0)}</Amounts></strong>
      </p>
      <Hint>Takings less what was paid out of the till for expenses and advances, plus advance repayments received.</Hint>
      {expected.cash_purchases_minor !== undefined && <p className="rt-row"><span>Stock bought with cash, at buying price</span><strong><Amounts>{money(expected.cash_purchases_minor)}</Amounts></strong></p>}
      {expected.savings_minor !== undefined && <p className="rt-row"><span>Savings set aside</span><strong><Amounts>{money(expected.savings_minor)}</Amounts></strong></p>}
      {expected.expected_minor !== undefined && <p className="rt-row"><span>Expected to bank</span><strong><Amounts>{money(expected.expected_minor)}</Amounts></strong></p>}
      {expected.expected_minor === undefined && expected.expected_after_savings_minor !== undefined && (
        // Issue #847: never a negative amount; 0, as the amount banked is filled, and the reason in plain words.
        <>
          <p className="rt-row"><span>Expected to bank</span><strong><Amounts>{money(Math.max(0, expected.expected_after_savings_minor))}</Amounts></strong></p>
          <Hint>{expected.expected_after_savings_minor < 0 ? 'Savings are more than the cash in the till today.' : 'Cash expected less the savings set aside.'}</Hint>
        </>
      )}
      <p className="rt-row"><span>{alreadyBankedLabel(date ?? expected.business_date, businessToday())}</span><strong><Amounts>{money(expected.banked_so_far_minor ?? 0)}</Amounts></strong></p>
    </div>
  );
}

/** What became of a banking the figures do not hold yet. */
const waitsWords = (item: OutboxItem): string =>
  item.state === 'sent' ? 'is sent. The figures are being loaded again.' : item.state === 'failed' ? 'is on this phone and did not go through.' : 'is on this phone and not sent yet.';

/**
 * The bankings of this shop that the figures of the form do not hold yet (issue #1575), each with its amount and day, and why no amount is
 * filled in. Of someone else's only that it waits: what they entered is theirs to see.
 */
function BankingsNotCounted({ items, others }: { items: readonly OutboxItem[]; others: number }) {
  return (
    <div role="status" className="alert alert-warning" data-testid="banking-waits">
      <div className="stack">
        {items.map((i) => (
          <p key={i.id}>A banking of <strong><Amounts>{money(i.totalMinor)}</Amounts></strong> for {showDate(String(i.entry?.body.business_date ?? businessToday(new Date(i.occurredAt))))} {waitsWords(i)}</p>
        ))}
        {others > 0 && <p>Someone else&apos;s banking of this shop waits on this phone until they sign in here.</p>}
        <p>It is not in the figures here, so no amount is filled in. Type one only for other cash you banked.</p>
        {items.some((i) => i.state === 'failed') && <p><button type="button" className="btn-sm" onClick={openWaiting}>See what to do</button></p>}
      </div>
    </div>
  );
}

/**
 * When an unsure banking of the shop was last cleared in this tab (issue #1575). Figures read before that may not have it in them, and a copy
 * kept on the phone for reading offline can bring those back after the app is loaded again.
 */
const CLEARED = 'banking-cleared:';
function clearedAt(shop: string, now?: number): number {
  try {
    if (now !== undefined) sessionStorage.setItem(CLEARED + shop, String(now));
    return now ?? Number(sessionStorage.getItem(CLEARED + shop) ?? 0);
  } catch {
    return now ?? 0;
  }
}

/** `onDone`: the form is on its own page (issue #1142), so its kept-on-the-phone screen has Done, back to the list. */
export function BankingForm({ branchId, earlier, onSaved, onDone }: { branchId: string; /** From Close the day: the last day whose cash is not all banked. */ earlier?: string; onSaved?: (saved: Banking) => void; onDone?: () => void }) {
  const queryClient = useQueryClient();
  const { me } = useStaff();
  const { key, draft, setDraft, finish, discard, sending, putBack, name, day, dayNow, forFix, askDay } = useDayDraft<'date', BankingDraft>(`banking:${me.user_id ?? ''}:${branchId}`, 'date', { date: '', amount: null, reference: '' });
  const entry = useEntryDate(branchId, day, draft.dateReason, false, useOwnDay(key));
  const today = useBusinessToday();
  const expected = useQuery({ queryKey: ['retail', 'banking-expected', branchId, entry.day], queryFn: () => retail.bankingExpected({ branchId, date: entry.day }) });
  // Issue #1511: opened for the cash of earlier days, the form starts from that cash. It is read again here, never taken from the
  // address, so it is what the cash book has now. The book counts a banking to today's own cash first (close-day-state.ts), so with
  // cash of today too some of the earlier amount can still stand after it: the total left is right.
  const { from } = lastDays(7, today);
  const book = useQuery({ queryKey: ['retail', 'cash-daily', [branchId], from, today], queryFn: () => retail.cashDaily({ branchIds: [branchId], from, to: today }), enabled: earlier !== undefined, refetchOnMount: 'always' });
  const ofEarlier = earlier !== undefined && entry.day === today;
  // Cleared after an unsure save: the figures were thrown away with it, so what is there now was read since.
  const [cleared, setCleared] = useState(false);
  const reading = ofEarlier && (cleared ? book.isPending : !book.isFetchedAfterMount);
  const waits = ofEarlier && !reading && !book.isError ? earlierCash(book.data?.items ?? [], today) : undefined;
  const ofBefore = waits !== undefined && waits.minor > 0 ? waits : undefined;
  // Issue #1575: a banking of this shop that the server does not have, or that these figures were read without, is still in the cash to bank
  // here. Filled in again it would be saved under a new key and recorded twice.
  const outbox = withoutOwn(useOutbox(), key);
  const notCounted = [...new Set([...notInRead(outbox, expected), ...notInRead(outbox, book), ...outbox.items.filter((i) => i.state === 'failed')])]
    .filter((i) => i.entry?.kind === 'banking' && i.branchId === branchId);
  const others = useOthersWaiting('banking', branchId);
  const shown = draft.amount ?? (notCounted.length > 0 || others !== 0 || expected.dataUpdatedAt < clearedAt(branchId) || reading || (ofEarlier && book.isError) ? '' : ofBefore ? String(ofBefore.minor) : bankingPrefill(expected.data));
  const minor = amountOrNull(shown);
  const phone = useIsPhone();
  const { left, box, form } = useLeftBox(!!draft.amount?.trim());
  const bad = shown.trim() !== '' && minor === null;
  const wrong = left && bad;
  // Issue #812: offline, or when the network drops, the banking is kept on the phone; the figures wait for the network.
  const entries = useEntrySave();
  useFromTheTop(entries.kept);
  // Sent again while it may be recorded, it goes as it first went: after midnight the day would be in it too (issue #1576).
  const filled = { ...draft, amount: shown };
  const built = { branch_id: branchId, ...dateFields(entry), amount_minor: minor ?? 0, ...(draft.reference.trim() ? { reference: draft.reference.trim() } : {}) };
  const again = sentAs<typeof built>(key, filled);
  const body = again ?? built;
  const what = `The banking of ${minor != null ? money(minor) : 'the day'}`;
  // success-screen: the Saved panel replaces the form
  const save = useOnTime(useMutation({
    // The amount the form filled in by itself is kept as it was sent: the figures may be others by the next try, and one key is one entry.
    onMutate: () => {
      sending();
      keepSent(key, filled, body);
      setDraft((d) => ({ ...d, amount: shown }));
      return { typed: draft.amount };
    },
    onError: (error, _sent, before) => {
      if (before && !entries.replaced() && mayForget(error, key)) putBack((d) => ({ ...d, amount: before.typed }));
    },
    mutationFn: () => entries.save(
      { kind: 'banking', body, key, branchId, detail: draft.reference.trim() || undefined, amountMinor: body.amount_minor,
        // With the amount that the form filled in: the cash to bank may be another one when it is put right.
        fix: { to: ADD_BANKING, draftName: name, ...forFix(filled) } },
      () => retail.createBanking(body, key),
    ),
    meta: { success: (saved: Banking) => {
      const amount = saved?.amount_minor ?? minor;
      return amount != null ? `Banking of ${money(amount)} saved` : 'Banking for the day saved';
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
  }), { blocked: () => blocked, dayNow, what, seen: shown });
  // Issue #1575: what was sent may be recorded, and the figures here may be from before it. Filled in from those the same cash would be banked
  // twice, so they are thrown away, any read under way with them, and nothing is filled in until a read that starts now is in.
  const startNew = () => {
    setCleared(true);
    clearedAt(branchId, Date.now());
    discard();
    save.reset();
    void queryClient.resetQueries({ queryKey: ['retail', 'banking-expected', branchId] });
    void queryClient.resetQueries({ queryKey: ['retail', 'cash-daily', [branchId]] });
  };
  // Offline the figures wait for the network (issue #812), and an earlier day asks for its reason as it does online (issue #1864).
  const blocked: boolean = minor === null || (!again && (entry.reasonMissing || (!entries.offlineMode && (expected.isPending || (reading && draft.amount === null))))) || save.isPending;
  if (entries.kept) return <KeptOnPhone item={entries.kept} onNew={entries.another} onDone={onDone} />;
  const figures = (
    <>
      {expected.isError && <Problem error={expected.error} />}
      {(expected.isPending || reading) && !entries.offlineMode && <Loading />}
      {ofEarlier && book.isError && <Problem error={book.error} />}
      {ofBefore && (
        <div className="rt-card" aria-label="Cash of earlier days">
          <p className="rt-row"><span>{ofBefore.day ? `Not banked, up to ${shortRange(ofBefore.day, ofBefore.day, today)}` : 'Not banked from earlier days'}</span><strong><Amounts>{money(ofBefore.minor)}</Amounts></strong></p>
        </div>
      )}
      {expected.data && <ExpectedFigures expected={expected.data} date={entry.day} />}
    </>
  );
  const thisEntry = { save, formKey: key, onClear: startNew, children: 'This is a new banking' };
  return (
    <form {...form} onSubmit={(e) => { e.preventDefault(); if (!blocked) save.mutate(); }}>
      <SentEarlier {...thisEntry} />
      {entries.offlineMode && <OfflineFormNote what="banking" />}
      <DateField id="banking-date" label="Date" entry={entry} value={entry.day} reason={draft.dateReason} ask={askDay} onChange={(date) => setDraft((d) => ({ ...d, date, amount: null }))} onReason={(dateReason) => setDraft((d) => ({ ...d, dateReason }))} />
      {(notCounted.length > 0 || !!others) && <BankingsNotCounted items={notCounted} others={others ?? 0} />}
      {!phone && figures}
      <label htmlFor="banking-amount">Amount banked</label>
      <MoneyAmountInput id="banking-amount" value={shown} onChange={(v) => setDraft((d) => ({ ...d, amount: v }))} {...box} aria-invalid={wrong} data-needed={bad || undefined} />
      {wrong && <p role="alert" className="rt-flag">Enter the amount in whole shillings.</p>}
      {/* Issue #1407: on a phone the amount is on the first screen, and what was expected stands right under it. */}
      {phone && figures}
      <label htmlFor="banking-reference">Bank reference (optional)</label>
      <input id="banking-reference" maxLength={100} value={draft.reference} onChange={(e) => setDraft((d) => ({ ...d, reference: e.target.value }))} />
      <Problem error={save.error} />
      <UnsureEntry {...thisEntry} note={dayNote(body, day, today, entries.offlineMode)} />
      <ActionBar>
        <SaveButton {...thisEntry} button={
          <BusyButton busy={save.isPending} type="submit" className="rt-primary" notReady={blocked}>
            <ActionWords amount={buttonAmount(minor)}>Save banking</ActionWords>
          </BusyButton>
        } />
      </ActionBar>
    </form>
  );
}

/**
 * What a save came to: the flag, the difference and the warnings are shown only when the server sent them. At close, a banking short
 * of what was expected has the one small Why? of issue #1146, opening the day's likely causes. A surplus has none here: banking
 * earlier days' cash is no surplus to the server's rules (ADR-172), so the Cash summary's day shows Why? only when it is one.
 */
export function BankingResult({ saved, shop = '' }: { saved: Banking; shop?: string }) {
  const flag = flagWords(saved.flag as BankingFlag | undefined, saved.difference_minor, money);
  const short = saved.flag === 'shortfall';
  return (
    <>
      <p>Banked <strong><Amounts>{money(saved.amount_minor ?? 0)}</Amounts></strong> on {showDate(saved.business_date)}.</p>
      {saved.expected_minor !== undefined && <p>Expected to bank: <Amounts>{money(saved.expected_minor)}</Amounts>.</p>}
      {flag && (
        <div className="day-head">
          <p className={saved.flag === 'ok' ? '' : 'rt-flag'}><Amounts>{flag}</Amounts></p>
          <WhyLink branchId={saved.branch_id} day={saved.business_date} checks={short ? ['banked_differs'] : []} shop={shop} />
        </div>
      )}
    </>
  );
}

/** The warnings of a banking save in words (none unless the server sent some). */
export const bankingWarnings = (saved: Banking): string[] => (saved.warnings ?? []).map(warningWords).filter((w): w is string => w !== null);

export function BankingRecords({ onVoided }: { onVoided?: (message: string) => void }) {
  const { scope, steps } = useCashScope('bankings');
  const days = useCashDays('bankings');
  const mayVoid = useMayVoid();
  const query = useQuery({
    queryKey: ['retail', 'bankings', scope, days.from, days.to],
    queryFn: () => retail.listBankings({ branchIds: scope, from: days.from, to: days.to, includeVoided: true }),
    enabled: !steps,
  });
  return (
    <section aria-label="Banking records" data-tour="banking-records">
      <CashRecords
        query={query}
        read={(at) => retail.listBankings({ branchIds: at.branchIds, from: at.from, to: at.to, includeVoided: true })}
        days={days}
        list="bankings"
        scope={scope}
        what="banking record"
        totalWord="Banked"
        empty="Nothing banked in these days."
        exporting={cashExport('retail.export.banking', 'the bankings on screen', scope)}
        figures={{ amount: (r) => r.amount_minor }}
        words={(row) => ({
          title: row.reference ? `Reference ${row.reference}` : 'Cash banked', about: [clockTime(row.banked_at)],
          tag: { shortfall: 'Less than expected', surplus: 'More than expected', ok: 'As expected', not_banked: undefined }[row.flag as BankingFlag], act: row.flag === 'shortfall' || row.flag === 'surplus',
        })}
        facts={(row) => [
          { label: 'Time', value: clockTime(row.banked_at) },
          row.reference !== undefined && row.reference !== '' && { label: 'Bank reference', value: row.reference },
          row.expected_minor !== undefined && { label: 'Expected to bank', value: money(row.expected_minor) },
          !!row.flag && { label: 'Compared', value: flagWords(row.flag as BankingFlag, row.difference_minor, money) },
        ]}
        record={(row) => voidOffered(row, mayVoid(row.branch_id)) && (
          <FoldedRows label="Change this banking record">
            <VoidRow what="banking record" run={(reason, key) => retail.voidBanking(row.id ?? '', reason, key)} onVoided={() => onVoided?.('Banking record voided.')} day={row.business_date} landsOn={row.void_lands_on} />
          </FoldedRows>
        )}
      />
    </section>
  );
}

/** The banking form's own page (issue #1142, ADR-169). */
export const ADD_BANKING = '/staff/retail/banking/new';

/** Banking: the records, the report's row under them, and the main button (Add banking) that opens the form's page (issue #1142, ADR-169). */
export function BankingScreen() {
  const { me } = useStaff();
  const { show, toast } = useToast();
  return (
    <Gate screen="banking" title="Banking">
      {toast}
      {holds(me, CASHBOOK_READ) && <BankingRecords onVoided={(text) => show(text, 'success')} />}
      <ScreenLink screen="bankingReport" to="/staff/retail/banking-report" tour="banking-report-link">Banking report</ScreenLink>
      <AddButton screen="recordBanking" to={ADD_BANKING} label="Add banking" tour="banking-add-link" />
    </Gate>
  );
}

export const Route = createLazyRoute('/staff/retail/banking')({ component: reportPage(BankingScreen) });

/** Add banking (issue #1142, ADR-169): the form alone, then the done screen with Record another deposit and Done. */
export function AddBankingScreen() {
  const { branchId, branchName } = useSingleBranch();
  const [saved, setSaved] = useSavedFor<Banking>(branchId, 'banking');
  const [round, setRound] = useState(0);
  const leave = useLeave('/staff/retail/banking');
  const asked = new URLSearchParams(globalThis.location?.search ?? '').get('earlier') ?? '';
  const earlier = /^\d{4}-\d{2}-\d{2}$/.test(asked) ? asked : undefined;
  return (
    <Gate screen="recordBanking" title="Add banking">
      <div data-tour="banking-form">
      {branchId === null ? (
        <BranchRequired permissions={needsOf('recordBanking')} />
      ) : saved ? (
        <Saved
          title="Banking recorded" again="Record another deposit" onAgain={() => { setSaved(null); setRound((n) => n + 1); }} onDone={leave}
          notes={<Warnings words={bankingWarnings(saved)} />}
        >
          <p><BranchLink branchId={branchId}>{branchName}</BranchLink></p>
          <BankingResult saved={saved} shop={branchName} />
        </Saved>
      ) : (
        <BankingForm key={`${branchId}-${round}`} branchId={branchId} earlier={earlier} onSaved={setSaved} onDone={leave} />
      )}
      </div>
    </Gate>
  );
}

export const AddRoute = createLazyRoute(ADD_BANKING)({ component: AddBankingScreen });

// The banking report (FR-RET-23): per shop per day what was expected and what was banked. Expected,
// difference, flag and the running unbanked total are all net of savings, so they are present only for a
// caller with retail.profit.read; everyone else sees the cash expected and the cash banked. Days imported
// from the pilot app are listed apart and are not part of the running total.

/**
 * The words of a day (issue #1406): to bank and banked under its name, with a shortfall in words, and at the right what was not banked.
 * The running total is the one at the end of that day, so only the shop's last day (`now`) says what is still to bank; an earlier day
 * says what was unbanked by then, which may have been banked since.
 */
export function BankingDayRow({ day, now = true }: { day: BankingDay; now?: boolean }) {
  const today = useBusinessToday();
  const date = day.business_date ?? '';
  const toBank = day.expected_minor;
  const waits = day.unbanked_running_minor;
  const banked = money(day.banked_minor ?? 0);
  // Nothing was banked: the difference is only the amount to bank again, so it is said as that, never as an amount below zero.
  const none = (day.banked_minor ?? 0) === 0;
  const short = day.flag === 'shortfall' && !none ? `. ${flagWords('shortfall', day.difference_minor, money)}` : '';
  return (
    <FoldedRow
      label={shortRange(date, date, today)}
      meta={toBank === undefined ? `Cash expected ${money(day.cash_expected_minor ?? 0)}` : toBank > 0 && day.banked_minor === toBank ? `Banked ${banked}, as expected` : `To bank ${money(toBank)}, banked ${banked}${short}`}
      value={waits === undefined ? `Banked ${banked}` : waits > 0 ? `${now ? 'Still to bank' : 'Unbanked by then'} ${money(waits)}` : now ? 'All banked' : 'All banked by then'}
    >
      <Figures
        label={`Banking of ${showDate(date)}`}
        rows={[
          { label: 'Cash expected', value: money(day.cash_expected_minor ?? 0) },
          toBank !== undefined && { label: 'Expected to bank', value: money(toBank) },
          { label: 'Banked', value: banked },
          day.difference_minor !== undefined && !none && { label: 'Difference', value: money(day.difference_minor) },
          waits !== undefined && { label: 'Unbanked so far', value: money(waits) },
        ]}
      />
      {day.flag && <p className={day.flag === 'ok' ? '' : 'rt-flag'}><Amounts>{flagWords(day.flag as BankingFlag, day.difference_minor, money)}</Amounts></p>}
      {(day.entries ?? []).length > 0 && (
        <ul className="banking-entries">
          {(day.entries ?? []).map((e) => (
            <li key={e.id} className="hint">
              <Amounts>{money(e.amount_minor ?? 0)}</Amounts> at {clockTime(e.banked_at)}{e.by_name ? ` by ${e.by_name}` : ''}{e.voided ? ' (voided)' : ''}
            </li>
          ))}
        </ul>
      )}
    </FoldedRow>
  );
}

/** Each shop's last day among `days`: the one whose running total stands now. */
function lastDaysOf(days: BankingDay[]): Map<string, BankingDay> {
  const last = new Map<string, BankingDay>();
  for (const d of days) if ((d.business_date ?? '') > (last.get(d.branch_id ?? '')?.business_date ?? '')) last.set(d.branch_id ?? '', d);
  return last;
}

/**
 * What waits to be banked (issue #1511): each shop's own running total on its last day, added across the shops. A shop that banked more
 * than was expected counts as nothing, so it never hides the cash that waits in another.
 */
export function stillToBank(days: BankingDay[]): number | undefined {
  const sums = [...lastDaysOf(days).values()].map((d) => d.unbanked_running_minor);
  return sums.length > 0 && sums.every((v) => v !== undefined) ? sums.reduce<number>((s, v) => s + Math.max(0, v ?? 0), 0) : undefined;
}

/** `current`: the days run up to today, so each shop's last one says what is still to bank. */
export function BankingDays({ days, current = true }: { days: BankingDay[]; current?: boolean }) {
  const shopName = useBranchName();
  const last = lastDaysOf(days);
  const groups = groupByShopMonth(days, shopName);
  return (
    <>
      {groups.map((shop) => (
        <section key={shop.branchId} aria-label={shop.shop}>
          <h2>{shop.shop}</h2>
          <FoldedRows label={`Days of ${shop.shop}`}>
            {shop.months.flatMap((m) => m.rows).map((day) => <BankingDayRow key={`${day.branch_id}-${day.business_date}`} day={day} now={current && last.get(day.branch_id ?? '') === day} />)}
          </FoldedRows>
        </section>
      ))}
    </>
  );
}

export function BankingReportView({ days, current = true }: { days: BankingDay[]; current?: boolean }) {
  const live = days.filter((d) => !d.historical);
  const imported = days.filter((d) => d.historical);
  return (
    <>
      {days.length === 0 && <p className="empty-state">No cash to bank or banked in this period.</p>}
      {live.length > 0 && <BankingDays days={live} current={current} />}
      {imported.length > 0 && (
        <section aria-label="Imported days">
          <h2>Days imported from the old app <ImportedBadge /></h2>
          <Hint full>These days are shown for reference. They are not part of the unbanked total above.</Hint>
          <BankingDays days={imported} />
        </section>
      )}
    </>
  );
}

export function BankingReportScreen() {
  const { me } = useStaff();
  const today = useBusinessToday();
  // A line of a Cash book day (issue #1870) names its day and shop: the report reads them, until the person chooses days or a shop.
  const [day, setDay] = useAddressValue('day', '', (d) => d || null, (raw) => (ONE_DAY.test(raw) ? raw : undefined), false);
  const linked = useLinkedShop();
  const chosen = useReadScope();
  const scope = linked ? [linked] : chosen;
  const days = useWindow(30, day || undefined);
  const window = { ...days, setFrom: (v: string) => { setDay(''); days.setFrom(v); }, setTo: (v: string) => { setDay(''); days.setTo(v); } };
  const report = useQuery({
    queryKey: ['retail', 'banking-report', scope, window.from, window.to],
    queryFn: () => retail.bankingReport({ branchIds: scope, ...window.query }),
  });
  const live = (report.data?.items ?? []).filter((d) => !d.historical);
  const waits = stillToBank(live);
  const shopName = useBranchName();
  // The answer does not say its shops, so the line says the ones its days are of.
  const shops = [...new Set(live.map((d) => d.branch_id))];
  // A shop with no record in these days may still have cash waiting, so it is named as not counted, never passed over.
  // An office or a store that never sells has no cash of its own, so it is left out.
  const selling = sellingBranches(branchesWhere(me, CASHBOOK_READ), undefined).flatMap((b) => (b.id ? [b.id] : []));
  const out = selling.filter((id) => (scope?.includes(id) ?? true) && !shops.includes(id));
  const current = window.to >= today;
  return (
    <Gate screen="bankingReport" title="Banking report">
      <WindowFields window={window} tour="banking-report-window" />
      {report.isError && <Problem error={report.error} />}
      {report.isPending && <Loading />}
      {waits !== undefined && (
        <KeyFigure
          label={current ? 'Still to bank' : 'Unbanked by then'} covers={<Covers place={shops.map((id) => shopName(id)).join(', ')} days={asOf(window.to)} />} value={money(waits)}
          note={out.length > 0 ? `Not counted, no records in these days: ${out.map((id) => shopName(id)).join(', ')}` : undefined}
        />
      )}
      <div data-tour="banking-report-days">
        {report.data && <BankingReportView days={report.data.items ?? []} current={current} />}
      </div>
      <AddButton screen="recordBanking" to={ADD_BANKING} label="Add banking" tour="banking-report-add" />
    </Gate>
  );
}

export const ReportRoute = createLazyRoute('/staff/retail/banking-report')({ component: BankingReportScreen });
