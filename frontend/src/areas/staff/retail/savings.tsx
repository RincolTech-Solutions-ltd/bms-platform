import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { createLazyRoute } from '@tanstack/react-router';
import { useState } from 'react';
import { RETAIL_CURRENCY, businessToday, retail, type Savings } from '../../../api/retail';
import { parseMinor } from '../../../components/money';
import { Figures } from '../../../app/ui/Figures';
import { FoldedRow, FoldedRows } from '../../../app/ui/FoldedRow';
import { Card, ListRow, RowList } from '../../../app/ui/ListRow';
import { showRange } from '../../../app/ui/PeriodPicker';
import { shortRange } from '../../../app/ui/ReportHead';
import { useBusinessToday } from '../../../app/ui/useBusinessToday';
import { Loading } from '../../../components/states';
import { Covers } from '../covers';
import { useOnTime } from '../../../app/ui/useOnTime';
import { useStaff } from '../context';
import { monthLabel, voidOffered } from './cash-state';
import { cashExport, DateField, Saved, VoidRow, useEntryDate, useLeave, useLeftBox, useMayVoid, useReadScope, useSavedFor } from './cash-ui';
import { CashRecords, useCashDays, useCashScope } from './cash-records';
import { reportPage } from './report-page';
import { keepSent, sentAs, sentForms } from '../../../api/sent-keys';
import { ClearForm, SaveButton, SentEarlier, UnsureEntry } from './clear-form';
import { useDayDraft } from './idempotency';
import { CASHBOOK_READ, SALE_CREATE, SAVINGS_OVERWRITE, SAVINGS_RECORD, canSeeProfit, holds, savesAsSalesStaff } from './permissions';
import { SAVINGS_REASONS, afterSavingsConflict, explainSuggestion, nowAboveWords, planSavings, reasonText, seesAmounts, type SavingsPlan } from './savings-state';
import { dayName } from './sales-days-state';
import { AddButton, BranchLink, ScreenLink } from './screen-link';
import { useToast } from './toast';
import { BranchRequired, Gate, Money, Note, Problem, money, useBranchName, useIsPhone, useSingleBranch, buttonAmount } from './ui';
import { showDate } from './transfers';
import { BusyButton } from '../../../app/ui/BusyButton';
import { ChoicePicker } from '../../../app/ui/ChoicePicker';
import { ActionBar, ActionWords } from '../../../app/ui/ActionBar';
import { KeyFigure } from '../../../app/ui/KeyFigure';
import { MoneyAmountInput } from '../../../app/ui/MoneyInput';
import { useChanging, useOwnDay } from '../../../offline/being-changed';
import { KeptOnPhone, OfflineFormNote, isKept, useEntrySave } from '../../../offline/keep-entry';
import { Amounts } from '../../../components/Amounts';
import { useFromTheTop } from '../../../app/ui/kept-place';

// Daily savings (FR-RET-18 to FR-RET-20): per shop per day. The server suggests half the day's profit; a
// caller without retail.profit.read never sees the profit, the suggestion or any amount, and sends none:
// the standard amount is recorded for them. When the owner turns on "Salespeople can see and change the savings amount"
// (issue #768, ADR-115) that caller sees the suggestion, may change the amount, and sees what was saved; never the profit, the
// expenses or the most the day allows (an amount above it is refused in words that do not state it). With that switch on, a seller
// without the till (issue #799) uses the sales staff routes and sees every month's savings by shop, year, month and person with
// the amount saved at each level (issue #827, as the owner's old app did), with no void. Every save echoes the suggestion token the form was shown; if
// sales changed since, the server answers 409 suggestion_changed with the new token and writes nothing.
// The day may save at most its profit less its expenses (ADR-080): the screen shows the three figures and
// says so under the amount before anything is sent. The reason for a changed amount is optional (#538).

interface SavingsDraft {
  date: string; dateReason?: string; amount: string; reason: string; other: string;
  /** In an entry kept on the phone whose amount was left to the suggestion: what that was (issue #1815). */
  suggested?: number;
}

const EMPTY = { amount: '', reason: '', other: '' };

/** The reasons for a changed amount, typed by their first letters like an item (issue #1007); the first is none. */
const REASON_CHOICES = [{ id: '', name: 'No reason' }, ...SAVINGS_REASONS.map((r) => ({ id: r, name: r }))];

/** The last part of a query key read through the sales staff routes (issue #799). */
export const SALES_STAFF_KEY = 'sales-staff';

/**
 * Put a new record at the top of the savings lists already loaded that would show it: their key is
 * ['retail', 'savings', scope, from, to] (SavingsRecords), the scope lists branch ids or is empty for all, and the
 * window holds the day. Anything else under the prefix is left alone; the refetch that follows settles every list.
 */
export function showInRecords(client: QueryClient, saved: Savings) {
  const day = saved.business_date ?? '';
  // Only the records list itself: five parts, the branch ids (undefined for all) and a from and to date. A seller's grouped
  // view (issue #827, key ['retail', 'savings-groups', ...]) is refetched by the save's invalidation of the ['retail'] prefix.
  const holds = (key: readonly unknown[]): boolean => {
    if (key.length !== 5) return false;
    const [, , scope, from, to] = key;
    if ((scope !== undefined && !Array.isArray(scope)) || typeof from !== 'string' || typeof to !== 'string') return false;
    const inScope = scope === undefined || scope.length === 0 || scope.includes(saved.branch_id);
    return inScope && (from === '' || day >= from) && (to === '' || day <= to);
  };
  for (const [key, rows] of client.getQueriesData<unknown>({ queryKey: ['retail', 'savings'] })) {
    if (!Array.isArray(rows) || !holds(key) || rows.some((r: Savings) => r.id === saved.id)) continue;
    client.setQueryData(key, [saved, ...(rows as Savings[])]);
  }
}

/** `onDone`: the form is on its own page (issue #1142), so its kept-on-the-phone screen has Done, back to the list. */
export function SavingsForm({ branchId, onSaved, onDone }: { branchId: string; onSaved?: (saved: Savings) => void; onDone?: () => void }) {
  const queryClient = useQueryClient();
  const { me } = useStaff();
  const shopName = useBranchName();
  const phone = useIsPhone();
  const { key, draft, setDraft, finish, discard, sending, name, day: shownDay, dayNow, forFix, askDay } = useDayDraft<'date', SavingsDraft>(`savings:${me.user_id ?? ''}:${branchId}`, 'date', { date: '', ...EMPTY });
  // A draft restored with an amount shows its problem at once; a fresh form waits for blur (rule 10).
  const { left: touched, setLeft: setTouched, box, form } = useLeftBox(draft.amount.trim() !== '');
  const [reasonOpen, setReasonOpen] = useState(false);
  // ADR-137: today or one of the last 7 days for anyone, any earlier day for the owner (ADR-120), with the figures of the chosen day.
  const entry = useEntryDate(branchId, shownDay, draft.dateReason, true, useOwnDay(key));
  // Issue #799: a seller without the till goes through the sales staff routes while the owner's switch is on.
  const salesStaff = savesAsSalesStaff(me);
  // The sales staff route has its own cache entry, so a till answer (or a 403) cached under one is never served for the other.
  // Issue #812: offline, or when the network drops, the savings are kept on the phone with the suggestion's token. Issue #1041:
  // offline too they are for the day chosen in the date box, with that day's figures and token as kept on the phone, and the
  // chosen day travels with them.
  const entries = useEntrySave();
  useFromTheTop(entries.kept);
  const day = entry.day;
  const suggestionKey = ['retail', 'savings-suggestion', branchId, day, ...(salesStaff ? [SALES_STAFF_KEY] : [])];
  const suggestion = useQuery({ queryKey: suggestionKey, queryFn: () => retail.savingsSuggestion({ branchId, date: day, salesStaff }) });
  const s = suggestion.data;
  const profitView = seesAmounts(s);
  // ADR-115: the server says whether this caller may change the amount (the owner's setting before the day is saved, or the
  // overwrite permission); an older server without the flag leaves it to the permission.
  const canOverwrite = s?.may_change_amount ?? holds(me, SAVINGS_OVERWRITE);
  // The suggestion of the day may be another one by now, and the server takes no older one, so the form says both (issue #1815).
  const changing = useChanging(key);
  const first = (changing?.entry?.fix?.draft as Partial<SavingsDraft> | undefined)?.suggested;
  const suggestedNow = s?.suggested_minor ?? 0;
  const suggestionMoved = first !== undefined && draft.amount.trim() === '' && first !== suggestedNow;
  const reason = reasonText(draft.reason, draft.other ?? '');
  const explained = s ? explainSuggestion(s, day, businessToday()) : null;
  const plan = s ? planSavings({ branchId, date: day, sent: entry.sent, suggestion: s, amount: draft.amount, reason, canOverwrite, today: businessToday() }) : null;

  // Sent again while it may be recorded, it goes as it first went (issue #1737): the token of today's figures holds the minute they were read,
  // so after a reload it is another one for the same savings. An amount left for the suggestion is that suggestion: another one is other savings.
  const went = { ...draft, date: day, ...(draft.amount.trim() === '' ? { suggested: s?.suggested_minor } : {}) };
  const again = sentAs<SavingsPlan['request']>(key, went);
  const body = again ?? plan?.request;

  /** How often the figures changed under Save savings: the new amount is read before the same button saves it. */
  const [looks, setLooks] = useState(0);
  const what = 'The savings for the day';
  // success-screen: the Saved panel replaces the form
  const save = useOnTime(useMutation({
    mutationFn: () => {
      if (!body) throw new Error('The suggestion has not loaded');
      sending();
      keepSent(key, went, body);
      return entries.save(
        {
          kind: 'savings', path: salesStaff ? '/api/v1/retail/savings/sales-staff' : undefined, body, key, branchId,
          ...(entry.earlier ? { detail: `for ${showDate(entry.day)}` } : {}),
          amountMinor: body.amount_minor, fix: { to: ADD_SAVINGS, draftName: name, ...forFix({ ...draft, suggested: draft.amount.trim() === '' && profitView ? s?.suggested_minor : undefined }) },
        },
        () => retail.createSavings(body, key, { salesStaff }),
      );
    },
    meta: { success: (saved: Savings) => (saved?.amount_minor != null ? `Savings of ${money(saved.amount_minor)} saved` : 'Savings for the day saved'), what, key },
    onSuccess: (saved) => {
      const replaced = entries.replaced();
      if (isKept(saved)) {
        if (!replaced) discard();
        return;
      }
      if (!replaced) finish();
      showInRecords(queryClient, saved);
      // The day is saved: its suggestion goes and only the saved amount stays (issue #799), before the refetch says the same.
      queryClient.setQueryData(suggestionKey, (old: typeof s) =>
        (old ? { ...old, existing_id: saved.id, existing_amount_minor: saved.amount_minor, suggested_minor: undefined, may_change_amount: false } : old));
      void queryClient.invalidateQueries({ queryKey: ['retail'] });
      if (!replaced) onSaved?.(saved);
    },
    onError: (error) => {
      // A 409 means nothing was written: take what the server says now (a new token, or the record that won)
      // and, when the figures changed, start a fresh key and ask the person to look again before saving.
      if (afterSavingsConflict(queryClient, suggestionKey, error) === 'look_again' && !entries.replaced()) {
        discard();
        setLooks((n) => n + 1);
        setDraft({ date: draft.date, dateReason: draft.dateReason, ...EMPTY });
      }
    },
  }), { blocked: () => blocked, dayNow, what, seen: body?.amount_minor ?? s?.suggested_minor });


  // Issue #1576: the days sent under this key that may be recorded. A day takes one savings only, so once the day it went for is recorded
  // nothing is unsure; a record of another day says nothing of it.
  // A form that went out before this version of the app kept the day alone.
  const sentFor = [...new Set((sentForms(key) as (string | { date: string })[]).map((f) => (typeof f === 'string' ? f : f.date)))];
  const settled = s?.existing_id != null && sentFor.length > 0 && sentFor.every((d) => d === day);
  const elsewhere = sentFor.filter((d) => d !== day);
  const blocked: boolean = !s || !plan || plan.problem !== null || s.existing_id != null || (entry.reasonMissing && !again) || save.isPending;
  const update = (patch: Partial<SavingsDraft>) => setDraft((d) => ({ ...d, ...patch }));
  // Validation shows on blur (docs/ui-rules.md rule 10) or when Save is pressed; the cap never waits for the server.
  const bad = plan?.problem != null && draft.amount.trim() !== '' && !(plan.overwrite && !canOverwrite);
  const showProblem = touched && bad;

  const sold = s && (
    <p>
      Sold on {showDate(s.business_date ?? entry.day)}: <strong><Amounts>{money(s.total_sold_minor ?? 0)}</Amounts></strong>
    </p>
  );
  // Issue #1407: on a phone the suggestion and the amount are on the first screen, and the day they come from stands under them.
  const figuresLast = phone && s !== undefined && s.existing_id == null && profitView;
  const figures = !s || s.daily_profit_minor === undefined ? null : s.available_minor !== undefined ? (
    <dl className="rt-figures" aria-label="The day's figures">
      <div><dt>Profit for the day</dt><dd><Amounts>{money(s.daily_profit_minor ?? 0)}</Amounts></dd></div>
      <div><dt>Expenses for the day</dt><dd><Amounts>{money(s.day_expenses_minor ?? 0)}</Amounts></dd></div>
      <div><dt>Available to save</dt><dd><strong><Amounts>{money(s.available_minor)}</Amounts></strong></dd></div>
    </dl>
  ) : (
    <p>Profit for the day: <strong><Amounts>{money(s.daily_profit_minor)}</Amounts></strong></p>
  );

  if (entries.kept) return <KeptOnPhone item={entries.kept} onNew={entries.another} onDone={onDone} />;
  const thisEntry = { save, formKey: key, onClear: () => { discard(); save.reset(); } };
  // What is in the form of a day that has savings already: one that Fix opened, or one typed before the other was saved (issue #1827). Its box is not shown then.
  const typed = draft.amount.trim() !== '' ? parseMinor(draft.amount, RETAIL_CURRENCY) : draft.suggested;
  const cannot = s?.existing_id != null && sentFor.length === 0 && typed != null;
  return (
    <form {...form} onSubmit={(e) => { e.preventDefault(); if (!blocked) save.mutate(); }}>
      <SentEarlier {...thisEntry} />
      {entries.offlineMode && <OfflineFormNote what="savings record" />}
      {entries.offlineMode && !s && <Note>The day's figures are not saved on this phone. Open Savings once while online to save them.</Note>}
      {/* Issue #799: sales staff open days of this month only; the server refuses an earlier one too. */}
      <DateField id="savings-date" label="Date" entry={entry} value={entry.day} chosen={draft.date} reason={draft.dateReason} min={salesStaff ? `${businessToday().slice(0, 8)}01` : undefined} ask={askDay} onChange={(date) => {
        // What was sent is settled: another day is a new entry, under a new key.
        if (settled) { discard(); save.reset(); }
        update({ date, dateReason: draft.dateReason, ...EMPTY });
        setTouched(false);
      }} onReason={(dateReason) => update({ dateReason })} />
      {!entries.offlineMode && entry.earlier && <p><ScreenLink screen="cashSummary" to="/staff/retail/cash-summary" search={{ day: entry.day }}>Cash book for {showDate(entry.day)}</ScreenLink></p>}
      {suggestion.isError && <Problem error={suggestion.error} />}
      {suggestion.isPending && !entries.offlineMode && <Loading />}
      {s && (
        <>
          {!figuresLast && sold}
          {/* Issue #799 (the owner's request): a saved day shows only what was saved, never its suggestion. */}
          {s.existing_id != null ? (
            <>
              <Note>
                Savings are already recorded for this shop on this day. If that record is wrong,{' '}
                {salesStaff ? 'ask an administrator to void it.' : 'void it in the records below, then save again.'}
              </Note>
              {s.existing_amount_minor !== undefined && <KeyFigure label="Saved" covers={<Covers place={shopName(branchId)} days={showDate(entry.day)} />} value={money(s.existing_amount_minor)} />}
              {cannot && (
                <div className="alert alert-info stack entry-note" data-testid="savings-cannot">
                  <p role="status"><Amounts>{`The savings of ${money(typed)} in this form cannot be saved, because this day has savings already.`}</Amounts></p>
                  {!changing && <ClearForm {...thisEntry} />}
                </div>
              )}
              {nowAboveWords(s) && <Note><Amounts>{nowAboveWords(s)}</Amounts></Note>}
            </>
          ) : profitView ? (
            <>
              {!figuresLast && figures}
              <div aria-live="polite"><KeyFigure label="Suggested savings" covers={<Covers place={shopName(branchId)} days={showDate(entry.day)} />} value={money(s.suggested_minor ?? 0)} /></div>
              {explained && (
                <div className="rt-suggestion-why" data-testid="suggestion-why">
                  <p>{explained.words}</p>
                  {explained.kind === 'nothing' && (
                    <p><ScreenLink screen="expenses" to="/staff/retail/expenses" search={{ day, branch: branchId }}>{day === businessToday() ? "See today's expenses" : `See the expenses of ${showDate(day)}`}</ScreenLink></p>
                  )}
                  {(explained.kind === 'nothing' || explained.kind === 'no_profit') && canOverwrite && <p className="hint">{explained.hint}</p>}
                </div>
              )}
              <label htmlFor="savings-amount">Amount to save (optional, leave blank to save the suggestion)</label>
              <MoneyAmountInput
                id="savings-amount"
                value={draft.amount}
                onChange={(v) => update({ amount: v })}
                {...box}
                aria-invalid={showProblem}
                data-needed={bad || undefined}
                aria-describedby={showProblem ? 'savings-amount-problem' : undefined}
              />
              {suggestionMoved && (
                <p className="hint" data-testid="first-suggestion">
                  <Amounts>{`The suggestion was ${money(first)} when you first saved this. It is ${money(suggestedNow)} now, and that is saved if you leave the amount blank.`}</Amounts>
                </p>
              )}
              {showProblem && <p id="savings-amount-problem" role="alert" className="rt-flag">{plan?.problem}</p>}
              {plan?.overwrite && canOverwrite && (
                reasonOpen || draft.reason !== '' ? (
                  <>
                    <ChoicePicker
                      id="savings-reason" label="Reason (optional)" choices={REASON_CHOICES} value={draft.reason} prompt="No reason" noun={{ one: 'reason', many: 'reasons' }}
                      onChange={(reason) => update({ reason })}
                    />
                    {draft.reason === 'Other' && (
                      <>
                        <label htmlFor="savings-reason-other">Say it in a few words (optional)</label>
                        <input id="savings-reason-other" maxLength={300} value={draft.other ?? ''} onChange={(e) => update({ other: e.target.value })} />
                      </>
                    )}
                  </>
                ) : (
                  <p><button type="button" className="btn-ghost" onClick={() => setReasonOpen(true)}>Add a reason (optional)</button></p>
                )
              )}
              {plan?.overwrite && !canOverwrite && <Note>Only an administrator can change the amount. Clear the amount to save the suggested one.</Note>}
              {figuresLast && <div className="savings-day">{sold}{figures}</div>}
            </>
          ) : (
            <Note>Savings will be recorded using the standard amount.</Note>
          )}
        </>
      )}
      <Problem error={save.error} />
      {!settled && <UnsureEntry {...thisEntry} note={elsewhere.length > 0 ? `It was sent for ${elsewhere.map((d) => showDate(d)).join(' and ')}.` : undefined} />}
      {/* With no amount typed the suggested one is saved, so that is the amount on the button. */}
      <ActionBar step={String(looks)}>
        <SaveButton {...thisEntry} button={
          <BusyButton type="submit" className="rt-primary" busy={save.isPending} notReady={blocked}>
            <ActionWords amount={buttonAmount(blocked ? 0 : plan?.request.amount_minor ?? (profitView ? s?.suggested_minor : undefined))}>Save savings</ActionWords>
          </BusyButton>
        } />
      </ActionBar>

    </form>
  );
}

/**
 * Issue #1134 (ADR-167): the expenses paid from the shop's savings in the period, and what the savings hold at its end, for
 * whoever reads profit (the savings figures are the owner's). Nothing shows when nothing was spent from savings.
 */
export function SavingsSpending({ scope, from, to }: { scope: string[] | undefined; from: string; to: string }) {
  const shopName = useBranchName();
  const today = useBusinessToday();
  const report = useQuery({ queryKey: ['retail', 'savings-report', scope, from, to], queryFn: () => retail.savingsReport({ branchIds: scope, from, to }) });
  const r = report.data;
  // An extra beside the records: while it cannot load, the records still stand, so it shows nothing rather than a second alert.
  if (!r || (r.spending ?? []).length === 0) return null;
  return (
    <section aria-label="Spent from savings">
      <Card title="Spent from savings" action={r.spent_minor !== undefined && <span className="list-row-amount">{money(r.spent_minor)}</span>}>
        <Covers of={r.covers} days={showRange(r.from ?? from, r.to ?? to)} />
        <RowList label="Spent from savings">
          {r.spending?.map((e) => (
            <ListRow key={e.expense_id} title={e.item_name ?? e.category_name ?? 'Expense'} meta={[shortRange(e.business_date ?? '', e.business_date ?? '', today), e.item_name && e.category_name, shopName(e.branch_id)].filter(Boolean).join(', ')} amount={money(e.amount_minor ?? 0)} />
          ))}
          {/* The savings reserve at the end of the days the records show (the report's to date). */}
          {r.balance_minor !== undefined && <ListRow title="Left in savings" meta={showDate(to)} amount={money(r.balance_minor)} />}
        </RowList>
      </Card>
    </section>
  );
}

export function SavingsRecords({ onVoided }: { onVoided?: (message: string) => void }) {
  const { me } = useStaff();
  const { scope, steps } = useCashScope('savings');
  const days = useCashDays('savings');
  const { from, to } = days;
  const mayVoid = useMayVoid();
  const query = useQuery({
    queryKey: ['retail', 'savings', scope, from, to],
    queryFn: () => retail.listSavings({ branchIds: scope, from, to, includeVoided: true }),
    enabled: !steps,
  });
  return (
    <section aria-label="Savings records" data-tour="savings-records">
      <CashRecords
        query={query}
        read={(at) => retail.listSavings({ branchIds: at.branchIds, from: at.from, to: at.to, includeVoided: true })}
        days={days}
        list="savings"
        scope={scope}
        what="savings record"
        totalWord="Saved"
        empty="No savings recorded in these days."
        exporting={cashExport('retail.export.savings', 'the savings on screen', scope)}
        figures={{ amount: (r) => r.amount_minor }}
        words={(row) => ({
          title: 'Savings set aside', about: [`sold ${money(row.total_sold_minor ?? 0)}`],
          tag: row.overwritten === true ? 'Amount changed' : undefined,
        })}
        facts={(row) => [
          { label: 'Sold that day', value: money(row.total_sold_minor ?? 0) },
          row.overwritten === true && { label: 'Amount', value: 'Changed from the suggestion' },
        ]}
        record={(row) => voidOffered(row, mayVoid(row.branch_id)) && (
          <FoldedRows label="Change this savings record">
            <VoidRow what="savings record" run={(reason, key) => retail.voidSavings(row.id ?? '', reason, key)} onVoided={() => onVoided?.('Savings record voided.')} day={row.business_date} landsOn={row.void_lands_on} />
          </FoldedRows>
        )}
        beside={canSeeProfit(me) && <SavingsSpending scope={scope} from={from} to={to} />}
      />
    </section>
  );
}

/**
 * Issue #827, as the owner's old app did: a seller's savings of every month, by shop, year, month and the person who saved,
 * with the amount saved at each level. Amounts saved only, never the profit or a suggestion. A month is one row that opens.
 */
export function SavingsByShop() {
  const scope = useReadScope();
  const shopName = useBranchName();
  const today = useBusinessToday();
  const groups = useQuery({ queryKey: ['retail', 'savings-groups', scope, SALES_STAFF_KEY], queryFn: () => retail.savingsGroups({ branchIds: scope }) });
  const g = groups.data;
  return (
    <section aria-label="Savings records" data-tour="savings-records">
      {groups.isError && <Problem error={groups.error} />}
      {groups.isPending && <Loading />}
      {g && (g.shops?.length ?? 0) === 0 && <p className="empty-state">No savings recorded yet.</p>}
      {g && (g.shops?.length ?? 0) > 0 && (
        <>
          {/* The server counted these shops: the one chosen at the top, or every one the person sells in (issue #1401). */}
          <KeyFigure label="Saved so far" covers={<Covers of={g.covers} />} value={money(g.total_minor ?? 0)} />
          {g.shops?.map((shop) => (
            <section key={shop.branch_id} aria-label={shopName(shop.branch_id)} className="savings-shop">
              {(g.shops?.length ?? 0) > 1 && <h2 className="savings-total"><span>{shopName(shop.branch_id)}</span> <Money minor={shop.total_minor ?? 0} /></h2>}
              {shop.years?.map((year) => (
                <section key={year.year} aria-label={String(year.year)}>
                  <h3 className="savings-total"><span>{year.year}</span> <Money minor={year.total_minor ?? 0} /></h3>
                  <FoldedRows label={`Months of ${year.year}`}>
                    {year.months?.map((month) => (
                      <FoldedRow key={month.month} label={monthLabel(`${year.year}-${String(month.month).padStart(2, '0')}`)} value={money(month.total_minor ?? 0)}>
                        {month.people?.map((person) => (
                          <div key={person.user_id ?? 'none'}>
                            <h4 className="savings-total"><span>{person.name ?? 'Not recorded'}</span> <Money minor={person.total_minor ?? 0} /></h4>
                            <Figures label={`Savings by ${person.name ?? 'a person not recorded'}`} rows={(person.records ?? []).map((r) => ({ label: dayName(r.business_date ?? '', today), value: money(r.amount_minor ?? 0) }))} />
                          </div>
                        ))}
                      </FoldedRow>
                    ))}
                  </FoldedRows>
                </section>
              ))}
            </section>
          ))}
        </>
      )}
    </section>
  );
}

/** The savings form's own page (issue #1142, ADR-169). */
export const ADD_SAVINGS = '/staff/retail/savings/new';

/** Savings: the records alone, and the main button (Add savings) that opens the form's page (issue #1142, ADR-169). */
export function SavingsScreen() {
  const { me } = useStaff();
  const salesStaff = savesAsSalesStaff(me);
  const { show, toast } = useToast();
  return (
    <Gate screen="savings" title="Shop savings">
      {toast}
      {salesStaff ? <SavingsByShop /> : holds(me, CASHBOOK_READ) && <SavingsRecords onVoided={(text) => show(text, 'success')} />}
      <AddButton screen="recordSavings" to={ADD_SAVINGS} label="Add savings" tour="savings-add-link" />
    </Gate>
  );
}

export const Route = createLazyRoute('/staff/retail/savings')({ component: reportPage(SavingsScreen) });

/** Add savings (issue #1142, ADR-169): the form alone, then the done screen with Record another day and Done. */
export function AddSavingsScreen() {
  const { me } = useStaff();
  const { branchId, branchName } = useSingleBranch();
  const [saved, setSaved] = useSavedFor<Savings>(branchId, 'savings');
  const salesStaff = savesAsSalesStaff(me);
  const [round, setRound] = useState(0);
  const leave = useLeave('/staff/retail/savings');
  return (
    <Gate screen="recordSavings" title="Add savings">
      <div data-tour="savings-form">
      {branchId === null ? (
        <BranchRequired permissions={[salesStaff ? SALE_CREATE : SAVINGS_RECORD]} />
      ) : saved ? (
        <Saved title="Savings recorded" again="Record another day" onAgain={() => { setSaved(null); setRound((n) => n + 1); }} onDone={leave}>
          <p>
            <BranchLink branchId={branchId}>{branchName}</BranchLink>, {showDate(saved.business_date)}. Sold that day: <Amounts>{money(saved.total_sold_minor ?? 0)}</Amounts>.
          </p>
          <p><ScreenLink screen="cashSummary" to="/staff/retail/cash-summary" search={{ day: saved.business_date ?? '' }}>Cash book for {showDate(saved.business_date)}</ScreenLink></p>
          {saved.amount_minor !== undefined ? <p>Amount saved: <strong><Amounts>{money(saved.amount_minor)}</Amounts></strong></p> : <p>The savings were recorded using the standard amount.</p>}
        </Saved>
      ) : (
        <>
          <SavingsForm key={`${branchId}-${round}`} branchId={branchId} onSaved={setSaved} onDone={leave} />
        </>
      )}
      </div>
    </Gate>
  );
}

export const AddRoute = createLazyRoute(ADD_SAVINGS)({ component: AddSavingsScreen });
