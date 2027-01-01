import { useQuery } from '@tanstack/react-query';
import { ExportButton } from '../../../app/ui/ExportButton';
import { Link, createLazyRoute } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { retailAnalytics, type CreditControl } from '../../../api/retail-analytics';
import { SkeletonList } from '../../../components/states';
import { Covers, useSaysCovers } from '../covers';
import { asOf } from '../covers-words';
import { useStaff } from '../context';
import { Bars, Choice, Empty, MAX_RANGE_DAYS, Section, ToSales, rangeProblem } from './analytics-ui';
import { canOpenAccount, canUse } from './permissions';
import { RowChevron } from '../../../app/ui/ListRow';
import { Gate, Problem, money, useBranchName, useBranchView, useIsPhone } from './ui';
import { showDate } from './maths';
import { KeyFigure, KeyFigureRow } from '../../../app/ui/KeyFigure';
import { ReportToolsSlot, showRange } from '../../../app/ui/PeriodPicker';
import { Hint } from '../../../app/ui/Hint';
import { ListFilter } from '../../../app/ui/ListHeader';
import { NothingIn, usePeriodButton } from '../../../app/ui/ReportHead';
import { useRemembered, useReportDays } from './remembered';
import { SaleLink } from './screen-link';
import { Amounts } from '../../../components/Amounts';
import { WideTable } from '../../../app/ui/PhoneRows';
import { AccountLink, BUCKETS, ageParts, lateState } from './ageing-rows';
import { salesWord } from './sales-grouped-state';
import { LATE_STEPS, OWE_VIEWS, StepRows, ViewPick } from './page-views';
import { WORDS } from '../../../app/glossary';

// Credit control (issue #149, step 4): what credit buyers owe, how late it is, and what was paid in a
// range. The owing and overdue tests are those of the credit sales list (a completed credit sale whose
// total is above what was paid; overdue when the due date is before today). No cost or profit appears.

const TOPS = [10, 20, 50, 100].map((n) => ({ value: n, label: `Top ${n}` }));
const SORTS = [{ value: 'amount', label: 'Biggest first' }, { value: 'age', label: 'Oldest first' }] as const;

const paymentsWord = (n: number | undefined) => `${n ?? 0} ${n === 1 ? 'payment' : 'payments'}`;

const METHODS: Record<string, string> = { cash: 'Cash', mobile_money: 'Mobile money', bank: 'Bank' };
const methodName = (m?: string) => METHODS[m ?? ''] ?? m ?? '';

/**
 * `accounts` is true while customer accounts are on (ADR-033, issue #196): a buyer with a record then links to their account and,
 * with a limit, shows it, and says so when the server says what they owe is above it (`over_limit`, sent only for a report
 * over every branch: the limit is measured across all of them, so a branch's share is never compared with it). Off, the table is what it was.
 */
export function CreditControlView({ data, nameOf, sort, accounts = false, days }: { data: CreditControl; nameOf: (id: string | undefined) => string; sort: 'amount' | 'age'; accounts?: boolean; /** The button of the days, beside the payments they are for. */ days?: ReactNode }) {
  const phone = useIsPhone();
  // The names of the session are of open shops; a closed one still owed money is named by the answer (issue #1401).
  const closed = new Map((data.closed_shops ?? []).map((c) => [c.branch_id, `${c.name} (closed)`]));
  const shopOf = (id: string | undefined) => nameOf(id) || (closed.get(id) ?? '');
  const totals = data.totals ?? { owed_minor: 0 };
  const buyers = data.buyers ?? [];
  const overdue = data.overdue ?? [];
  const payments = data.payments ?? [];
  // On a phone a part with nothing in it is a name in one line at the end, never a heading and an empty box (issue #1410).
  const shown = (rows: readonly unknown[]) => !phone || rows.length > 0;
  return (
    <>
      <KeyFigure label="Owed by customers" covers={<Covers of={data.covers} days={asOf(data.as_of)} />} value={money(totals.owed_minor ?? 0)}>
        {/* Issue #1401: a closed shop is in no picker, so its part of the sum is named here. */}
        {(data.closed_shops ?? []).map((c) => <KeyFigureRow key={c.branch_id} label={`Of it, at ${c.name} (closed)`} value={money(c.owed_minor ?? 0)} />)}
      </KeyFigure>
      <p><ToSales credit>See the credit sales</ToSales></p>
      <p className="hint">{data.buyer_count ?? 0} {data.buyer_count === 1 ? 'buyer owes' : 'buyers owe'} this, as of {showDate(data.as_of)}. Days are counted from the due date; a sale with no due date counts as not yet due.</p>
      {(!phone || (totals.owed_minor ?? 0) !== 0) && <Section title="Ageing">
        <Bars label="Owed by age" rows={BUCKETS.map((b) => ({ key: b.key, name: b.label, value: totals[b.key] ?? 0, text: money(totals[b.key] ?? 0) }))} />
      </Section>}

      {shown(buyers) && <Section title="Who owes" hint="The buyers owing the most first.">
        {buyers.length === 0 ? <Empty>Nobody owes anything.</Empty> : (
          <>
            <WideTable label="Who owes" heads={['Buyer', 'Owes']} rows={buyers.map((b) => ({
              key: b.customer_id ?? b.name ?? '',
              title: b.name,
              note: salesWord(b.sale_count ?? 0),
              amount: money(b.ageing?.owed_minor ?? 0),
              state: lateState(b.oldest_overdue_days),
              parts: ageParts(b.ageing, accounts ? b.credit_limit_minor : undefined),
              action: accounts && b.customer_id ? <AccountLink customerId={b.customer_id} name={b.name} button /> : undefined,
              below: accounts && b.over_limit === true ? <span className="rt-flag">Above the credit limit</span> : undefined,
            }))}><table>
              <thead>
                <tr>
                  <th>Buyer</th>
                  <th className="num">Owes</th>
                  {accounts && <th className="num">Limit</th>}
                  {BUCKETS.map((b) => <th key={b.key} className="num">{b.label}</th>)}
                </tr>
              </thead>
              <tbody>
                {buyers.map((b) => (
                  <tr key={b.customer_id ?? b.name}>
                    <td>
                      {accounts && b.customer_id ? <AccountLink customerId={b.customer_id} name={b.name} /> : b.name}
                      <br /><span className="hint">{salesWord(b.sale_count ?? 0)}</span>
                      {accounts && b.over_limit === true && <><br /><span className="rt-flag">Above the credit limit</span></>}
                    </td>
                    <td className="num">{money(b.ageing?.owed_minor ?? 0)}</td>
                    {accounts && <td className="num">{b.credit_limit_minor !== undefined ? money(b.credit_limit_minor) : ''}</td>}
                    {BUCKETS.map((x) => <td key={x.key} className="num">{b.ageing?.[x.key] ? money(b.ageing[x.key] ?? 0) : ''}</td>)}
                  </tr>
                ))}
              </tbody>
            </table></WideTable>
            {(data.buyer_count ?? 0) > buyers.length && <p className="hint">Showing {buyers.length} of {data.buyer_count}. Raise the Top number to see more.</p>}
          </>
        )}
      </Section>}

      {shown(overdue) && <Section title="Overdue sales" hint={sort === 'age' ? 'Oldest first.' : 'Biggest amount first.'}>
        {overdue.length === 0 ? <Empty>Nothing is overdue.</Empty> : (
          <>
            <WideTable label="Overdue sales" heads={['Buyer', 'Owes']} rows={overdue.map((o) => ({
              key: o.sale_id ?? '',
              title: accounts && o.customer_id ? <AccountLink customerId={o.customer_id} name={o.buyer_name} /> : o.buyer_name,
              note: <><SaleLink saleId={o.sale_id} credit>{o.sale_no}</SaleLink>, {shopOf(o.branch_id)}, due {showDate(o.due_date)}</>,
              amount: money(o.outstanding_minor ?? 0),
              state: `${o.days_overdue} days late`,
            }))}><table>
              <thead><tr><th>Sale</th><th>Due</th><th className="num">Late</th><th className="num">Owes</th></tr></thead>
              <tbody>
                {overdue.map((o) => (
                  <tr key={o.sale_id}>
                    <td>{accounts && o.customer_id ? <AccountLink customerId={o.customer_id} name={o.buyer_name} /> : o.buyer_name}<br /><span className="hint"><SaleLink saleId={o.sale_id} credit>{o.sale_no}</SaleLink>, {shopOf(o.branch_id)}</span></td>
                    <td>{showDate(o.due_date)}</td>
                    <td className="num">{o.days_overdue} days</td>
                    <td className="num">{money(o.outstanding_minor ?? 0)}</td>
                  </tr>
                ))}
              </tbody>
            </table></WideTable>
            {(data.overdue_count ?? 0) > overdue.length && <p className="hint">Showing {overdue.length} of {data.overdue_count}. Raise the Top number to see more.</p>}
          </>
        )}
      </Section>}

      <Section title="Payments received" hint={`Payments on credit sales from ${showDate(data.from)} to ${showDate(data.to)}. A payment that was reversed stays on the day it was received; the reversal is a minus row on the day it was undone.`}>
        {days}
        {payments.length === 0 ? <Empty>No payment was received in this range.</Empty> : (
          <>
            <p className="rt-total"><Covers of={data.covers} days={showRange(data.from ?? '', data.to ?? '')} />Received <Amounts>{money(data.payments_minor ?? 0)}</Amounts></p>
            <WideTable label="Payments by method" rows={(data.payments_by_method ?? []).map((m) => ({ key: m.method ?? '', title: methodName(m.method), note: paymentsWord(m.count), amount: money(m.amount_minor ?? 0) }))}><table>
              <thead><tr><th>Method</th><th className="num">Payments</th><th className="num">Amount</th></tr></thead>
              <tbody>
                {(data.payments_by_method ?? []).map((m) => (
                  <tr key={m.method}><td>{methodName(m.method)}</td><td className="num">{m.count}</td><td className="num">{money(m.amount_minor ?? 0)}</td></tr>
                ))}
              </tbody>
            </table></WideTable>
            <h3>By day</h3>
            <WideTable label="Payments by day" rows={payments.map((p) => ({ key: `${p.date}-${p.method}`, title: showDate(p.date), note: `${methodName(p.method)}, ${paymentsWord(p.count)}`, amount: money(p.amount_minor ?? 0) }))}><table>
              <thead><tr><th>Day</th><th>Method</th><th className="num">Payments</th><th className="num">Amount</th></tr></thead>
              <tbody>
                {payments.map((p) => (
                  <tr key={`${p.date}-${p.method}`}><td>{showDate(p.date)}</td><td>{methodName(p.method)}</td><td className="num">{p.count}</td><td className="num">{money(p.amount_minor ?? 0)}</td></tr>
                ))}
              </tbody>
            </table></WideTable>
          </>
        )}
      </Section>
      <NothingIn parts={[!shown(buyers) && 'who owes', !shown(overdue) && 'overdue sales']} />
    </>
  );
}

/** Issue #1151 (ADR-179): Collect credit has no menu row; it is a step of Credit control, a link row for the owner. */
export function ToCreditCollector() {
  const { me } = useStaff();
  if (!canUse(me, 'creditCollector')) return null;
  return (
    <Link className="link-row" to="/staff/retail/credit-collector" data-tour="credit-collector-link">
      Collect credit: remind buyers and track promises<RowChevron />
    </Link>
  );
}

export function CreditControlPage() {
  const { me } = useStaff();
  const view = useBranchView();
  // Issue #1401: with one open shop there is nothing to choose, so the page reads every shop the person may, closed ones too, as Collect
  // credit does; the two give one sum.
  const all = view.all || (me.branches ?? []).length === 1;
  const branchId = view.branchId;
  const nameOf = useBranchName();
  const phone = useIsPhone();
  const days = useReportDays('credit', 'Last 30 days');
  const { from, to } = days;
  const [top, setTop] = useRemembered('credit.top', 20, TOPS);
  const [sort, setSort] = useRemembered<'amount' | 'age'>('credit.sort', 'amount', SORTS);
  const problem = rangeProblem(from, to);
  const report = useQuery({
    queryKey: ['retail', 'credit-control', all ? 'all' : branchId, from, to, top, sort],
    queryFn: () => retailAnalytics.creditControl({ branchId: all ? undefined : (branchId ?? ''), from, to, top, sort }),
    enabled: !problem && (all || branchId !== null),
  });
  useSaysCovers(report.data?.covers);
  const choices = (
    <>
      <Choice id="cc-sort" label="Overdue list" value={sort} options={[...SORTS]} onChange={setSort} />
      <Choice id="cc-top" label="Rows to show" value={top} options={TOPS} onChange={setTop} />
    </>
  );
  // What is owed is always as of today: the days choose only the payments, so their button stands beside them.
  // The button moves there when the report arrives; its sheet is drawn once, below, so it stays open with the days typed.
  const daysButton = usePeriodButton({ from, to, onChange: days.set, named: days.name, maxDays: MAX_RANGE_DAYS, tour: 'credit-range' });
  const head = !phone ? <ReportToolsSlot /> : <ListFilter tour="credit-sort" on={Number(sort !== 'amount') + Number(top !== 20)} done="Show who owes" onClear={() => { setSort('amount'); setTop(20); }}>{choices}</ListFilter>;
  return (
    // Issue #1889: the By how late view of Customers who owe.
    <Gate screen="creditControl" title={WORDS.customersWhoOwe} head={<><ViewPick views={OWE_VIEWS} now="late" />{head}</>}>
      {!phone && (
        <>
          <Hint>The dates choose which payments are listed. What is owed is always as of today.</Hint>
          <div className="rt-row" data-tour="credit-sort">{choices}</div>
        </>
      )}
      {/* Issue #1243 slice 2 (ADR-196): Export takes the shop and payment days on screen, every buyer and overdue sale. */}
      <ExportButton exportKey="retail.export.credit_control" what="credit control on screen" params={{ branch_id: !all && branchId ? [branchId] : undefined, from, to, sort }} />
      <div data-tour="credit-results">
      {report.isPending && !problem && <SkeletonList label="Loading credit control" />}
      {/* The days stand by the part they are for; with no report they stand here, so other days can still be chosen. */}
      {!report.data && <div className="rh-row">{daysButton.button}</div>}
      <Problem error={report.error} />
      {report.data && <CreditControlView data={report.data} nameOf={nameOf} sort={sort} accounts={canOpenAccount(me)} days={daysButton.button} />}
      </div>
      {daysButton.sheets}
      <ToCreditCollector />
      <StepRows steps={LATE_STEPS} />
    </Gate>
  );
}

export const Route = createLazyRoute('/staff/retail/credit-sales/late')({ component: CreditControlPage });
