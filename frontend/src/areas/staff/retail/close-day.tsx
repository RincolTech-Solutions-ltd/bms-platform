import { hashKey, useQuery, type QueryKey, type UseQueryResult } from '@tanstack/react-query';
import { createLazyRoute } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { daysBefore, lastDays, retail } from '../../../api/retail';
import { KeyFigure } from '../../../app/ui/KeyFigure';
import { Card, ListRow, RowList } from '../../../app/ui/ListRow';
import { PageColumns } from '../../../app/ui/PageFrame';
import { shortRange } from '../../../app/ui/ReportHead';
import { useBusinessToday } from '../../../app/ui/useBusinessToday';
import { useOffline, useOutbox } from '../../../offline/offline-context';
import { waiting } from '../../../offline/outbox';
import { isSavedCopy } from '../../../offline/read-cache';
import { NothingSaved, SavedReportNotice, nothingSaved, shownError, useReportOffline } from '../../../offline/saved-report';
import { openWaiting } from '../../../offline/sync-status';
import { useStaff } from '../context';
import { Covers } from '../covers';
import { ADD_BANKING } from './banking';
import { CASH_WHY, dayClosing } from './cash-state';
import { CLOSE_DAY, LOOK_AGAIN_MS, closeSteps, justRead, type CloseStep, type NotChecked } from './close-day-state';
import { canUse, needsOf, savesAsSalesStaff } from './permissions';
import { ADD_SAVINGS, SALES_STAFF_KEY } from './savings';
import { AddButton } from './screen-link';
import { BranchRequired, Gate, Money, Problem, useSingleBranch } from './ui';
import { useReachWords } from '../../../offline/not-the-internet';

// Close the day (issue #1511, ADR-236): one page that says what is left to do in one shop today, each thing one tap from the form
// that does it, and those forms come back here. It saves nothing itself and works nothing out: savings and the cash to bank are the
// answers the two forms start from, and the cash is the cash book's own day. It says that nothing is left only when it knows: every read
// just answered by the server, and what this person may not see named as not checked.

const CASH_BOOK = '/staff/retail/cash-summary';

const EVERY_SHOP = 'Entries of every shop on this phone are counted.';

const earlierTitle = (step: CloseStep, today: string) => (step.day ? `Cash up to ${shortRange(step.day, step.day, today)} is not all banked` : 'Cash of earlier days is not all banked');

const bankedMeta = (step: CloseStep) => (step.part ? <>Already banked today: <Money minor={step.part} /></> : 'Take it to the bank, then write it here');
/** Add banking starts from the earlier days' cash, which it reads again itself. */
const earlierSearch = (step: CloseStep, today: string) => ({ earlier: step.day ?? today });

/** A step in words, with the way to do it. */
function StepRow({ step, branchId, day }: { step: CloseStep; branchId: string; day: string }) {
  const { me } = useStaff();
  const reach = useReachWords();
  const amount = step.minor === undefined ? undefined : <Money minor={step.minor} />;
  switch (step.id) {
    case 'send':
      return <ListRow title={step.count === 1 ? '1 entry is not sent yet' : `${step.count} entries are not sent yet`} onClick={openWaiting}
        meta={`${step.part ? `${step.part} of them did not go through. See what to do.` : reach('Sent when there is internet.')} ${EVERY_SHOP}`} />;
    case 'others':
      return <ListRow title={step.count === 1 ? '1 entry of another person is not sent yet' : `${step.count} entries of other people are not sent yet`} onClick={openWaiting}
        meta={`Sent when that person signs in on this phone again. ${EVERY_SHOP}`} />;
    case 'earlier':
      // To the form for whoever may add the banking; the day itself, or the report, for a person who may only look.
      return canUse(me, 'recordBanking')
        ? <ListRow title={earlierTitle(step, day)} meta={bankedMeta(step)} amount={amount} to={ADD_BANKING} search={earlierSearch(step, day)} />
        : <ListRow title={earlierTitle(step, day)}
        meta={step.day ? 'Open that day to see what is not finished' : 'See the days in the banking report'} amount={amount}
        {...(step.day ? { to: CASH_BOOK, search: { day: step.day } } : canUse(me, 'bankingReport') ? { to: '/staff/retail/banking-report' } : {})} />;
    case 'savings':
      if (step.state === 'done') return <ListRow title="Savings set aside" amount={amount} to="/staff/retail/savings" />;
      if (step.state === 'none') return <ListRow title="No savings to set aside" />;
      return <ListRow title="Set the savings aside" meta={step.state === 'free' ? 'This shop did not save in the last week' : 'Do this before the banking'} amount={amount} to={ADD_SAVINGS} />;
    case 'banking':
      if (step.state === 'done') return <ListRow title="Cash banked" amount={amount} to="/staff/retail/banking" />;
      if (step.state === 'none') return <ListRow title="No cash to bank" />;
      return <ListRow title="Bank the cash" meta={bankedMeta(step)} amount={amount} to={ADD_BANKING} />;
    case 'check':
      return <ListRow title="The cash looks wrong" meta="See the likely causes and put it right" tag="Check" tone="warning" {...(canUse(me, 'cashWhy') ? { to: CASH_WHY, search: { branch: branchId, day } } : {})} />;
  }
}

const NOT_CHECKED: Record<NotChecked, string> = { savings: 'the savings', banking: 'the banking', earlier: 'cash left from earlier days' };

/** "Not checked: the savings and the banking. ...", or nothing when this person sees every step. */
function notCheckedWords(parts: NotChecked[]): string {
  const names = parts.map((p) => NOT_CHECKED[p]);
  if (names.length === 0) return '';
  return `Not checked here: ${names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`}. Ask the person who sees them.`;
}

/** Looked at every half minute, so an answer that could not be read again grows old on the page. */
function useClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

/** Asked again each time the page opens and every few minutes while it stays open: another phone may have recorded something. */
const LIVE = { refetchOnMount: 'always', refetchInterval: LOOK_AGAIN_MS } as const;

function CloseDayOf({ branchId, branchName }: { branchId: string; branchName: string }) {
  const reach = useReachWords();
  const { me } = useStaff();
  const today = useBusinessToday();
  const offline = useReportOffline();
  const saves = canUse(me, 'recordSavings');
  const banks = canUse(me, 'recordBanking');
  const salesStaff = savesAsSalesStaff(me);
  // The keys are the forms' own (savings.tsx, banking.tsx), so what one saves the other shows, and the copies kept for offline are shared.
  const savingsKey: QueryKey = ['retail', 'savings-suggestion', branchId, today, ...(salesStaff ? [SALES_STAFF_KEY] : [])];
  const savings = useQuery({ ...LIVE, queryKey: savingsKey, queryFn: () => retail.savingsSuggestion({ branchId, date: today, salesStaff }), enabled: saves });
  const bankingKey: QueryKey = ['retail', 'banking-expected', branchId, today];
  const banking = useQuery({ ...LIVE, queryKey: bankingKey, queryFn: () => retail.bankingExpected({ branchId, date: today }), enabled: banks });
  const { from } = lastDays(7, today);
  const bookKey: QueryKey = ['retail', 'cash-daily', [branchId], from, today];
  const book = useQuery({ ...LIVE, queryKey: bookKey, queryFn: () => retail.cashDaily({ branchIds: [branchId], from, to: today }) });
  const outbox = useOutbox();
  const others = useOffline()?.othersWaiting ?? 0;
  const mine = waiting(outbox.items, outbox.formHeld);
  const stuck = mine.filter((i) => i.state === 'failed' || i.state === 'held').length;
  const now = useClock();

  const { steps, known, notChecked } = closeSteps({ unsent: mine.length, stuck, others, savings: saves ? savings.data : null, banking: banks ? banking.data : null, days: book.data?.items, today });
  const asked: [UseQueryResult, QueryKey][] = [[book, bookKey], ...(saves ? [[savings, savingsKey] as [UseQueryResult, QueryKey]] : []), ...(banks ? [[banking, bankingKey] as [UseQueryResult, QueryKey]] : [])];
  const reads = asked.map(([q]) => q);
  // Offline the phone cannot know what another phone recorded; nor from an old copy, a read on its way or one that failed.
  const sure = known && !offline && asked.every(([q, key]) => justRead(q, isSavedCopy({ queryHash: hashKey(key), state: q }), Math.max(now, q.dataUpdatedAt), today));
  const failed = reads.some((q) => q.isError);
  const left = steps.filter((s) => s.state === 'left');
  // What was recorded stays recorded; that there is nothing to record is said only when it is sure.
  const over = steps.filter((s) => s.state === 'done' || (s.state === 'none' && sure));
  const free = steps.filter((s) => s.state === 'free');
  const row = book.data?.items?.find((d) => d.business_date === today);
  const closing = row && dayClosing(row);
  const covers = <Covers place={branchName} days={shortRange(today, today, today)} />;
  const next = left.find((s) => s.id === 'savings') ?? left.find((s) => s.id === 'banking') ?? (banks ? left.find((s) => s.id === 'earlier') : undefined);
  const yesterday = daysBefore(today, 1);
  const limits = notCheckedWords(notChecked);
  const why = offline ? reach('You are offline. There may be more: it is checked again when there is internet.') : failed ? 'Not everything could be checked. There may be more.' : 'Checking the latest. There may be more.';
  const all = notChecked.includes('savings') || notChecked.includes('banking') ? 'You have nothing left to do for today.' : `Everything ${free.length > 0 ? 'that must be done ' : ''}for today is done. A new sale or expense can change this.`;
  const missing = reads.find((q) => nothingSaved(q, offline));
  const rowsOf = (list: CloseStep[]) => list.map((s) => <StepRow key={s.id} step={s} branchId={branchId} day={today} />);
  const facts = (
    <>
      {over.length > 0 && <Card title="Done"><RowList label="Done">{rowsOf(over)}</RowList></Card>}
      <Card title="Before you lock up">
        <RowList label="Before you lock up">
          {closing !== undefined && <ListRow title="Count the cash" meta="This much should be in the shop" amount={<Money minor={closing} />} to={CASH_BOOK} />}
          {canUse(me, 'recordExpense') && <ListRow title="Is every expense written down?" meta={row?.expenses_minor === undefined ? undefined : 'Written down today'} amount={row?.expenses_minor === undefined ? undefined : <Money minor={row.expenses_minor} />} to="/staff/retail/expenses" />}
          {canUse(me, 'eveningReport') && <ListRow title="Evening report" meta="The whole day of every shop, to read or send" to="/staff/retail/evening-report" />}
          <ListRow title={`Closing late? See yesterday, ${shortRange(yesterday, yesterday, today)}`} meta="After midnight this page is about the new day" to={CASH_BOOK} search={{ day: yesterday }} />
          {closing === undefined && <ListRow title="Cash book" meta="Every line of the day" to={CASH_BOOK} />}
        </RowList>
      </Card>
    </>
  );
  return (
    <>
      <SavedReportNotice report="cash" />
      {missing && <NothingSaved />}
      {reads.map((q, i) => (q.isError && !nothingSaved(q, offline) ? <Problem key={i} error={shownError(q)} /> : null))}
      <div data-tour="close-day-left">
        {left.length > 0 ? (
          <KeyFigure label="Left to do today" covers={covers} value={left.length === 1 ? '1 thing' : `${left.length} things`} note={sure ? limits || undefined : why} />
        ) : sure ? (
          <KeyFigure label="Left to do today" covers={covers} value={notChecked.includes('savings') || notChecked.includes('banking') ? 'Nothing for you' : 'Nothing'} note={[all, limits].filter(Boolean).join(' ')} />
        ) : !missing && <KeyFigure label="Left to do today" covers={covers} value={offline || failed ? 'Not sure' : 'Checking'} note={why} />}
      </div>
      <PageColumns label="More about the day" facts={facts}>
        {left.length > 0 && <Card title="To do"><RowList label="To do">{rowsOf(left)}</RowList></Card>}
        {free.length > 0 && <Card title="If you want"><RowList label="If you want">{rowsOf(free)}</RowList></Card>}
      </PageColumns>
      {next && (next.id === 'savings'
        ? <AddButton screen="recordSavings" to={ADD_SAVINGS} label="Add savings" tour="close-day-next" />
        : <AddButton screen="recordBanking" to={ADD_BANKING} search={next.id === 'earlier' ? earlierSearch(next, today) : undefined} label="Add banking" tour="close-day-next" />)}
    </>
  );
}

export function CloseDayScreen() {
  const { branchId, branchName } = useSingleBranch();
  return (
    <Gate screen="closeDay" title="Close the day">
      {branchId === null ? <BranchRequired permissions={needsOf('closeDay')} /> : <CloseDayOf key={branchId} branchId={branchId} branchName={branchName} />}
    </Gate>
  );
}

export const Route = createLazyRoute(CLOSE_DAY)({ component: CloseDayScreen });
