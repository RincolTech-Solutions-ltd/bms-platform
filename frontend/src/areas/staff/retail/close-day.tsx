import { useQuery } from '@tanstack/react-query';
import { createLazyRoute } from '@tanstack/react-router';
import { lastDays, retail } from '../../../api/retail';
import { KeyFigure } from '../../../app/ui/KeyFigure';
import { Card, ListRow, RowList } from '../../../app/ui/ListRow';
import { PageColumns } from '../../../app/ui/PageFrame';
import { shortRange } from '../../../app/ui/ReportHead';
import { useBusinessToday } from '../../../app/ui/useBusinessToday';
import { useOffline, useOutbox } from '../../../offline/offline-context';
import { waiting } from '../../../offline/outbox';
import { NothingSaved, SavedReportNotice, nothingSaved, shownError, useReportOffline } from '../../../offline/saved-report';
import { useStaff } from '../context';
import { Covers } from '../covers';
import { ADD_BANKING } from './banking';
import { CASH_WHY, dayClosing } from './cash-state';
import { CLOSE_DAY, closeSteps, type CloseStep } from './close-day-state';
import { canUse, needsOf, savesAsSalesStaff } from './permissions';
import { ADD_SAVINGS, SALES_STAFF_KEY } from './savings';
import { AddButton } from './screen-link';
import { BranchRequired, Gate, Money, Problem, useSingleBranch } from './ui';

// Close the day (issue #1511, ADR-236): one page that says what is left to do in one shop today, each thing one tap from the form
// that does it, and those forms come back here. It saves nothing itself and works nothing out: savings and the cash to bank are the
// answers the two forms start from, and the cash is the cash book's own day.

/** A step in words, with the way to do it. */
function StepRow({ step, branchId, day }: { step: CloseStep; branchId: string; day: string }) {
  const { me } = useStaff();
  const amount = step.minor === undefined ? undefined : <Money minor={step.minor} />;
  switch (step.id) {
    case 'send':
      return <ListRow title={step.count === 1 ? '1 entry is not sent yet' : `${step.count} entries are not sent yet`} meta="They are on this phone. They send when there is internet, and are not in these figures yet." />;
    case 'savings':
      if (step.state === 'done') return <ListRow title="Savings set aside" amount={amount} to="/staff/retail/savings" />;
      if (step.state === 'none') return <ListRow title="No savings to set aside" />;
      return <ListRow title="Set the savings aside" meta={step.state === 'free' ? 'This shop did not save in the last week' : 'Do this before the banking'} amount={amount} to={ADD_SAVINGS} />;
    case 'banking':
      if (step.state === 'done') return <ListRow title="Cash banked" amount={amount} to="/staff/retail/banking" />;
      if (step.state === 'none') return <ListRow title="No cash to bank" />;
      return <ListRow title="Bank the cash" meta={step.part ? <>Already banked today: <Money minor={step.part} /></> : 'Take it to the bank, then write it here'} amount={amount} to={ADD_BANKING} />;
    case 'check':
      return <ListRow title="The cash looks wrong" meta="See the likely causes and put it right" tag="Check" tone="warning" {...(canUse(me, 'cashWhy') ? { to: CASH_WHY, search: { branch: branchId, day } } : {})} />;
  }
}

function CloseDayOf({ branchId, branchName }: { branchId: string; branchName: string }) {
  const { me } = useStaff();
  const today = useBusinessToday();
  const offline = useReportOffline();
  const saves = canUse(me, 'recordSavings');
  const banks = canUse(me, 'recordBanking');
  const salesStaff = savesAsSalesStaff(me);
  // The keys are the forms' own (savings.tsx, banking.tsx), so what one saves the other shows, and the copies kept for offline are shared.
  const savings = useQuery({ queryKey: ['retail', 'savings-suggestion', branchId, today, ...(salesStaff ? [SALES_STAFF_KEY] : [])], queryFn: () => retail.savingsSuggestion({ branchId, date: today, salesStaff }), enabled: saves });
  const banking = useQuery({ queryKey: ['retail', 'banking-expected', branchId, today], queryFn: () => retail.bankingExpected({ branchId, date: today }), enabled: banks });
  const { from } = lastDays(7, today);
  const book = useQuery({ queryKey: ['retail', 'cash-daily', [branchId], from, today], queryFn: () => retail.cashDaily({ branchIds: [branchId], from, to: today }) });
  const outbox = useOutbox();
  const others = useOffline()?.othersWaiting ?? 0;
  const unsent = waiting(outbox.items, outbox.formHeld).length + others;

  const { steps, known } = closeSteps({ unsent, savings: saves ? savings.data : null, banking: banks ? banking.data : null, days: book.data?.items, today });
  const reads = [book, ...(saves ? [savings] : []), ...(banks ? [banking] : [])];
  const left = steps.filter((s) => s.state === 'left');
  const over = steps.filter((s) => s.state === 'done' || s.state === 'none');
  const free = steps.filter((s) => s.state === 'free');
  // Offline the phone cannot know what another phone recorded, so nothing is called done.
  const sure = known && !offline && !reads.some((q) => q.isError);
  const row = book.data?.items?.find((d) => d.business_date === today);
  const closing = row && dayClosing(row);
  const covers = <Covers place={branchName} days={shortRange(today, today, today)} />;
  const next = left.find((s) => s.id === 'savings') ?? left.find((s) => s.id === 'banking');
  const missing = reads.find((q) => nothingSaved(q, offline));
  const rowsOf = (list: CloseStep[]) => list.map((s) => <StepRow key={s.id} step={s} branchId={branchId} day={today} />);
  const facts = (
    <>
      {over.length > 0 && <Card title="Done"><RowList label="Done">{rowsOf(over)}</RowList></Card>}
      <Card title="Before you lock up">
        <RowList label="Before you lock up">
          {closing !== undefined && <ListRow title="Count the cash" meta="This much should be in the shop" amount={<Money minor={closing} />} to="/staff/retail/cash-summary" />}
          {canUse(me, 'recordExpense') && <ListRow title="Is every expense written down?" meta={row?.expenses_minor === undefined ? undefined : 'Written down today'} amount={row?.expenses_minor === undefined ? undefined : <Money minor={row.expenses_minor} />} to="/staff/retail/expenses" />}
          {canUse(me, 'eveningReport') && <ListRow title="Evening report" meta="The whole day of every shop, to read or send" to="/staff/retail/evening-report" />}
          {closing === undefined && <ListRow title="Cash book" meta="Every line of the day" to="/staff/retail/cash-summary" />}
        </RowList>
      </Card>
    </>
  );
  return (
    <>
      <SavedReportNotice report="cash" />
      {missing && <NothingSaved />}
      {reads.map((q, i) => (q.isError && !nothingSaved(q, offline) ? <Problem key={i} error={shownError(q)} /> : null))}
      {!known && !missing && reads.some((q) => q.isPending) && <p className="loading">Loading</p>}
      <div data-tour="close-day-left">
        {left.length > 0 ? (
          <KeyFigure label="Left to do today" covers={covers} value={left.length === 1 ? '1 thing' : `${left.length} things`} note={known ? undefined : 'There may be more: not everything could be checked.'} />
        ) : sure ? (
          <KeyFigure label="Left to do today" covers={covers} value="Nothing" note="Everything for today is done. A new sale or expense can change this." />
        ) : known && offline && <KeyFigure label="Left to do today" covers={covers} value="Not sure" note="You are offline. It is checked again when there is internet." />}
      </div>
      <PageColumns label="More about the day" facts={facts}>
        {left.length > 0 && <Card title="To do"><RowList label="To do">{rowsOf(left)}</RowList></Card>}
        {free.length > 0 && <Card title="If you want"><RowList label="If you want">{rowsOf(free)}</RowList></Card>}
      </PageColumns>
      {next && (next.id === 'savings'
        ? <AddButton screen="recordSavings" to={ADD_SAVINGS} label="Add savings" tour="close-day-next" />
        : <AddButton screen="recordBanking" to={ADD_BANKING} label="Add banking" tour="close-day-next" />)}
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
