import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, createLazyRoute, getRouteApi } from '@tanstack/react-router';
import { useState } from 'react';
import { agencyApi, type AgencyCount, type AgencyDay } from '../../../api/agency';
import { showDate, showWhen } from '../../../api/business-day';
import { EmptyState, NoAccess } from '../../../app/ui/EmptyState';
import { Figures } from '../../../app/ui/Figures';
import { PageTitle } from '../../../app/ui/PageFrame';
import { useBusinessToday } from '../../../app/ui/useBusinessToday';
import { Amounts } from '../../../components/Amounts';
import { formatMinor } from '../../../components/money';
import { NothingHere } from '../../../offline/nothing-here';
import { useStaff } from '../context';
import { Covers } from '../covers';
import { Problem } from '../retail/ui';
import { Answer, CountForm, MoveMoney } from './today';
import { answerWords, mayCount, maySeeAll, monthOf, purposeWords } from './state';

// The days of agent banking (issue #1878, ADR-260, FR-AGB-06 and FR-AGB-07): a row a day with short or over and who closed, the month's
// short, over and commission on top. The owner sees every person's days; a person who counts sees their own. A day opened and never
// closed says Not closed. Nothing of it is kept on the phone (ADR-260 decision 9): with no internet a page says so (issue #1864, ADR-261).

function shiftMonth(month: string, by: number): string {
  const d = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + by, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthWords = (month: string) => `${MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;

export function AgencyDays() {
  const { me, branch } = useStaff();
  const today = useBusinessToday(me.tenant_timezone ?? undefined);
  const [month, setMonth] = useState(monthOf(today));
  const read = useQuery({ queryKey: ['agency', 'days', month, branch], queryFn: () => agencyApi.days(month, branch ?? undefined), enabled: mayCount(me) });
  if (!mayCount(me)) return <NoAccess what="the agent banking days" />;
  const list = read.data;
  const m = (v: number) => (list ? formatMinor(v, list.currency) : '');
  return (
    <main data-tour="agency-days">
      <PageTitle title="Agent banking days" note={maySeeAll(me) ? undefined : 'Your own days'}>
        <button type="button" className="btn-sm" onClick={() => setMonth(shiftMonth(month, -1))} aria-label="Month before">{'<'}</button>
        <span data-tour="agency-month">{monthWords(month)}</span>
        {month < monthOf(today) && <button type="button" className="btn-sm" onClick={() => setMonth(shiftMonth(month, 1))} aria-label="Month after">{'>'}</button>}
      </PageTitle>
      <Problem error={read.error} />
      {!list && read.fetchStatus === 'paused' && <NothingHere keeps={false} />}
      {list && <Covers of={list.covers as Parameters<typeof Covers>[0]['of']} days={monthWords(month)} />}
      {list && (
        <Figures
          label={`${monthWords(month)} in total`}
          rows={[
            { label: 'Short', value: m(list.totals.short_minor) },
            { label: 'Over', value: m(list.totals.over_minor) },
            { label: 'Commission', value: m(list.totals.commission_minor) },
            list.totals.not_closed > 0 && { label: 'Not closed', value: `${list.totals.not_closed} ${list.totals.not_closed === 1 ? 'day' : 'days'}` },
          ]}
        />
      )}
      {list && list.items.length === 0 && <EmptyState text={`No agent banking day in ${monthWords(month)}.`} />}
      {list && list.items.length > 0 && (
        <ul className="row-list" aria-label="Days">
          {list.items.map((d) => {
            const open = d.state === 'open';
            const words = open ? (d.business_date < today ? 'Not closed' : 'Open') : (answerWords({ put_in_minor: 0, taken_out_minor: 0, difference_minor: d.difference_minor }, list.currency) ?? '');
            return (
              <li key={d.day_id}>
                <Link className="list-row" to="/staff/agency/days/$dayId" params={{ dayId: d.day_id }}>
                  <span>{showDate(d.business_date)}{branch ? '' : `, ${d.branch_name}`}{d.closed_by_name ? `, closed by ${d.closed_by_name}` : ''}</span>
                  <span className="list-row-amount"><Amounts>{words}</Amounts></span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </main>
  );
}

function CountBlock({ title, count, currency }: { title: string; count: AgencyCount; currency: string }) {
  const m = (v: number) => formatMinor(v, currency);
  return (
    <section className="stack" aria-label={title}>
      <h2>{title}</h2>
      <p className="hint">{`${count.counted_by_name ?? 'Someone'}, ${showWhen(count.counted_at)}`}</p>
      <Figures rows={[{ label: 'Cash', value: m(count.cash_minor) }, ...count.floats.map((f) => ({ label: f.name ?? 'Float', value: m(f.amount_minor) })), { label: 'Total', value: m(count.total_minor), strong: true }]} />
      {count.earlier.map((e) => (
        <p key={e.revision} className="hint"><Amounts>{`Before it was put right: ${m(e.total_minor)}, by ${e.counted_by_name ?? 'someone'}, ${showWhen(e.counted_at)}`}</Amounts></p>
      ))}
    </section>
  );
}

/** One quiet link under a count, for whoever the server lets put it right (FR-AGB-05). */
function FixLink({ kind, show, onFix }: { kind: 'morning' | 'evening'; show: boolean; onFix: (k: 'morning' | 'evening') => void }) {
  if (!show) return null;
  return <button type="button" className="btn-link" data-tour="agency-day-fix" onClick={() => onFix(kind)}>{`Put the ${kind} count right`}</button>;
}

function DayDetail({ day, owner }: { day: AgencyDay; owner: boolean }) {
  const queryClient = useQueryClient();
  const [fixing, setFixing] = useState<'morning' | 'evening' | null>(null);
  const m = (v: number) => formatMinor(v, day.currency);
  const fixed = fixing && day[fixing];
  const done = (d: AgencyDay) => {
    queryClient.setQueryData(['agency', 'day-page', day.day_id], d);
    void queryClient.invalidateQueries({ queryKey: ['agency'] });
    setFixing(null);
  };
  if (fixing && fixed) return <CountForm day={day} kind={fixing} revision={fixed.revision} onDone={done} />;
  return (
    <div className="stack">
      {day.evening ? <Answer day={day} /> : <p className="alert alert-info" role="status">Not closed: the evening was never counted.</p>}
      {day.morning && <CountBlock title="Morning" count={day.morning} currency={day.currency} />}
      <FixLink kind="morning" show={!!day.morning && day.may_correct_morning} onFix={setFixing} />
      {day.movements.length > 0 && (
        <section className="stack" aria-label="Money put in or taken out">
          <h2>Money put in or taken out</h2>
          <ul className="row-list">
            {day.movements.map((x) => (
              <li key={x.id} className="list-row">
                <span>{`${x.direction === 'in' ? 'Put in' : 'Taken out'}: ${purposeWords(x.purpose)}${x.note ? `, ${x.note}` : ''}. ${x.made_by_name ?? ''}, ${showWhen(x.made_at)}`}</span>
                <span className="list-row-amount"><Amounts>{`${x.direction === 'in' ? '' : '-'}${m(x.amount_minor)}`}</Amounts></span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {owner && <MoveMoney day={day} onDone={done} tour="agency-day-move" />}
      {day.evening && <CountBlock title="Evening" count={day.evening} currency={day.currency} />}
      <FixLink kind="evening" show={!!day.evening && day.may_correct_evening} onFix={setFixing} />
    </div>
  );
}

export function AgencyDayPage({ dayId }: { dayId: string }) {
  const { me } = useStaff();
  const read = useQuery({ queryKey: ['agency', 'day-page', dayId], queryFn: () => agencyApi.day(dayId), enabled: mayCount(me) });
  if (!mayCount(me)) return <NoAccess what="this day" />;
  return (
    <main data-tour="agency-day">
      <PageTitle title={read.data ? showDate(read.data.business_date) : 'Agent banking day'} />
      <Problem error={read.error} />
      {!read.data && read.fetchStatus === 'paused' && <NothingHere keeps={false} />}
      {read.data && <DayDetail day={read.data} owner={maySeeAll(me)} />}
    </main>
  );
}

export const Route = createLazyRoute('/staff/agency/days')({ component: AgencyDays });
const dayRoute = getRouteApi('/staff/agency/days/$dayId');

function AgencyDayRoutePage() {
  const { dayId } = dayRoute.useParams();
  return <AgencyDayPage key={dayId} dayId={dayId} />;
}

export const DayRoute = createLazyRoute('/staff/agency/days/$dayId')({ component: AgencyDayRoutePage });
