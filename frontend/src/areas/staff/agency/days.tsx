import { useQuery } from '@tanstack/react-query';
import { Link, createLazyRoute, useParams } from '@tanstack/react-router';
import { useState } from 'react';
import { agencyApi, type AgencyCount, type AgencyDay } from '../../../api/agency';
import { showDate, showWhen } from '../../../api/business-day';
import { EmptyState, NoAccess } from '../../../app/ui/EmptyState';
import { Figures } from '../../../app/ui/Figures';
import { PageTitle } from '../../../app/ui/PageFrame';
import { useBusinessToday } from '../../../app/ui/useBusinessToday';
import { Amounts } from '../../../components/Amounts';
import { formatMinor } from '../../../components/money';
import { useStaff } from '../context';
import { Covers } from '../covers';
import { Problem } from '../retail/ui';
import { Answer } from './today';
import { answerWords, mayCount, maySeeAll, monthOf, purposeWords } from './state';

// The days of agent banking (issue #1878, ADR-260, FR-AGB-06 and FR-AGB-07): a row a day with short or over and who closed, the month's
// short, over and commission on top. The owner sees every person's days; a person who counts sees their own. A day opened and never
// closed says Not closed.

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
    <main>
      <PageTitle title="Agent banking days" note={maySeeAll(me) ? undefined : 'Your own days'}>
        <button type="button" className="btn-sm" onClick={() => setMonth(shiftMonth(month, -1))} aria-label="Month before">{'<'}</button>
        <span>{monthWords(month)}</span>
        {month < monthOf(today) && <button type="button" className="btn-sm" onClick={() => setMonth(shiftMonth(month, 1))} aria-label="Month after">{'>'}</button>}
      </PageTitle>
      <Problem error={read.error} />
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
      {list && list.items.length === 0 && <EmptyState text={`No day was counted in ${monthWords(month)}.`} />}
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

function DayDetail({ day }: { day: AgencyDay }) {
  const m = (v: number) => formatMinor(v, day.currency);
  return (
    <div className="stack">
      {day.evening ? <Answer day={day} /> : <p className="alert alert-info" role="status">Not closed: the evening was never counted.</p>}
      {day.morning && <CountBlock title="Morning" count={day.morning} currency={day.currency} />}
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
      {day.evening && <CountBlock title="Evening" count={day.evening} currency={day.currency} />}
    </div>
  );
}

export function AgencyDayPage() {
  const { me } = useStaff();
  const { dayId } = useParams({ strict: false }) as { dayId?: string };
  const read = useQuery({ queryKey: ['agency', 'day-page', dayId], queryFn: () => agencyApi.day(dayId ?? ''), enabled: !!dayId && mayCount(me) });
  if (!mayCount(me)) return <NoAccess what="this day" />;
  return (
    <main>
      <PageTitle title={read.data ? showDate(read.data.business_date) : 'Agent banking day'} />
      <Problem error={read.error} />
      {read.data && <DayDetail day={read.data} />}
    </main>
  );
}

export const Route = createLazyRoute('/staff/agency/days')({ component: AgencyDays });
export const DayRoute = createLazyRoute('/staff/agency/days/$dayId')({ component: AgencyDayPage });
