import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, createLazyRoute } from '@tanstack/react-router';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { type InsightsDigestSettings,
  insights,
  type InsightsBrief,
  type InsightsFilter,
  type InsightsMembers,
  type InsightsPortfolio,
  type InsightsRevenue,
  type InsightsTable,
} from '../../../api/insights';
import { businessToday } from '../../../api/retail';
import { branchFilter } from '../../../auth/branch';
import { PageTitle } from '../../../app/ui/PageFrame';
import { BusyButton } from '../../../app/ui/BusyButton';
import { showDate } from '../../../app/ui/DateField';
import { ListFilter } from '../../../app/ui/ListHeader';
import { PeriodButton } from '../../../app/ui/ReportHead';
import { useIsPhone } from '../../../components/side-menu';
import { keep, readKept } from '../retail/remembered';
import { chainUser } from '../retail/sales-chain-state';
import { ChangedByOther, ChangedMeanwhile, alreadyIn, inWords, isStale, useEditForm } from '../../../app/ui/edit-form';
import { useOptionalStaff, useStaff } from '../context';
import { Problem } from '../retail/ui';
import { BarList, ColumnChart, LineChart, type BarRow } from './charts';
import { CallButton, daysLate } from '../lending/loan-top';
import { LateLoans, lateLoansOf } from './late-loans';
import { formatValue, presetRange, words } from './format';
import { AskBusiness } from './ask-business';
import { MorningBriefCard } from './morning-brief';
import { showLending } from '../lending/permissions';
import { showMembers } from '../lending/member-permissions';
import { showInvestments } from '../lending/investment-state';
import { canExport, canManageDigest, canUseAdvisor, ownPortfolioOnly, showInsights } from './permissions';
import { InsightsTabs } from './tabs';
import { MetricCard, MetricGrid, drillOf, type DrillTarget } from './ui';
import { HelpTip } from '../../../app/ui/HelpTip';
import { useAddressJson, useAddressText, useAddressValue } from '../../../app/back';
import { Amounts } from '../../../components/Amounts';
import { WideTable } from '../../../app/ui/PhoneRows';
import { RefusedPage, lendingOff } from '../switched-off';

// Insights (#153, expectation 7): the morning brief, the loan portfolio, revenue from the ledger
// and member activity, for the branch chosen in the staff bar and the filters here. Numbers are
// live for today and refresh every 60 seconds (no websockets); every number has its definition
// (the "i" tip) and opens the rows behind it, which can be exported as CSV. Printing gives a
// clean report: the filters, tabs and buttons are hidden and the chart tables are shown.

export const REFRESH_MS = 60_000;

const loans = (n: number | undefined) => (n === 1 ? '1 loan' : `${n ?? 0} loans`);

const TABS = [
  { key: 'brief', label: 'Today' },
  { key: 'portfolio', label: 'Portfolio' },
  { key: 'revenue', label: 'Revenue' },
  { key: 'members', label: 'Members' },
] as const;

const PRESETS = [
  { value: 'month', label: 'This month' },
  { value: 'today', label: 'Today' },
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: 'quarter', label: 'Last 90 days' },
  { value: 'year', label: 'Last 12 months' },
];

export function Insights() {
  const { me } = useStaff();
  if (!showInsights(me)) return <RefusedPage title="Insights" off={lendingOff(me, showInsights)} className="rt ln iv" />;
  return <InsightsPage />;
}

/** The rows opened behind a figure, as the address holds them (a link or a hand-typed one that is not is nothing open). */
function isOpenedRows(value: unknown): value is { target: DrillTarget; filter?: InsightsFilter } {
  const target = (value as { target?: Partial<DrillTarget> } | null)?.target;
  return typeof target?.table === 'string' && typeof target.title === 'string' && typeof target.params === 'object' && target.params !== null;
}

function InsightsPage() {
  const { me, branch } = useStaff();
  const phone = useIsPhone();
  const user = chainUser(me);
  // Issue #1410: the range this person last took opens the page; days picked by hand are not kept.
  const [usual] = useState(() => PRESETS.find((p) => p.value === readKept(user, 'insights.range'))?.value ?? 'month');
  // Issue #1075 (review of b292d9a): the tab and the rows opened behind a figure are in the address, each a history step.
  const [tab, setTab] = useAddressText<string>('tab', 'brief');
  // Issue #1075 (review of 3b52dde): the range, Group by, product and officer are in the address, each change a history step,
  // so Back undoes a filter and a reload keeps it. A preset is kept by its name, and its days follow today on a reload; only
  // chosen days are kept as days (`custom~<from>~<to>`). The range the page opens on leaves the address clean.
  const [range, setRange] = useAddressValue<{ preset: string; from: string; to: string }>('range', { preset: usual, ...presetRange(usual, businessToday()) },
    (r) => (r.preset === 'custom' ? `custom~${r.from}~${r.to}` : r.preset === usual ? null : r.preset),
    (raw) => {
      const [name, a, b] = raw.split('~');
      if (name === 'custom') return a && b && /^\d{4}-\d{2}-\d{2}$/.test(a) && /^\d{4}-\d{2}-\d{2}$/.test(b) ? { preset: 'custom', from: a, to: b } : undefined;
      return PRESETS.some((p) => p.value === name) ? { preset: raw, ...presetRange(raw, businessToday()) } : undefined;
    });
  const { preset, from, to } = range;
  const [grain, setGrain] = useAddressText<string>('grain', '', (raw) => ['day', 'week', 'month', 'year'].includes(raw));
  const [productId, setProductId] = useAddressText<string>('product', '');
  const [officerId, setOfficerId] = useAddressText<string>('officer', '');
  const [opened, openRows, closeRows] = useAddressJson<{ target: DrillTarget; filter?: InsightsFilter }>('rows', isOpenedRows);
  const drill = opened?.target ?? null;
  const drillFilter = opened?.filter ?? null;
  const own = ownPortfolioOnly(me);

  const filter: InsightsFilter = {
    from,
    to,
    grain: grain || undefined,
    branchIds: branchFilter(branch),
    productId: productId || undefined,
    officerId: own ? undefined : officerId || undefined,
  };
  const enabled = branch !== null;
  const common = { enabled, refetchInterval: REFRESH_MS, refetchIntervalInBackground: false } as const;
  const brief = useQuery({ queryKey: ['insights', 'brief', filter], queryFn: () => insights.brief(filter), ...common });
  const portfolio = useQuery({
    queryKey: ['insights', 'portfolio', filter],
    queryFn: () => insights.portfolio(filter),
    ...common,
  });
  const revenue = useQuery({
    queryKey: ['insights', 'revenue', filter],
    queryFn: () => insights.revenue(filter),
    ...common,
    enabled: enabled && tab === 'revenue',
  });
  const members = useQuery({
    queryKey: ['insights', 'members', filter],
    queryFn: () => insights.members(filter),
    ...common,
    enabled: enabled && tab === 'members',
  });
  const panels = useQuery({ queryKey: ['insights', 'panels', filter], queryFn: () => insights.panels(filter), ...common });

  /** A choice this page keeps by its name follows today and opens the page next time; any other days are kept as days. */
  function chooseDays(days: { from: string; to: string }, name?: string) {
    const known = PRESETS.find((p) => p.label === name)?.value;
    if (known) keep(user, 'insights.range', known);
    setRange({ preset: known ?? 'custom', ...days });
  }

  // Any other card opens its rows for the page's own range.
  function openDrill(target: DrillTarget) {
    openRows({ target });
  }

  const products = portfolio.data?.breakdowns?.find((b) => b.dimension === 'product')?.rows ?? [];
  const officers = portfolio.data?.breakdowns?.find((b) => b.dimension === 'officer')?.rows ?? [];
  const updated = brief.dataUpdatedAt ? new Date(brief.dataUpdatedAt) : null;
  const tabs = [
    ...TABS,
    ...(panels.data?.panels ?? []).map((p) => ({ key: `panel:${p.key}`, label: p.title ?? p.key ?? '' })),
    ...(canManageDigest(me) ? [{ key: 'digest', label: 'Daily digest' }] : []),
  ];

  const refreshed = (
    <p className="ln-muted" aria-live="polite">
      {updated ? `Updated ${updated.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}, refreshes every minute` : 'Loading' /* business-day-ok: the time this phone last refreshed, on its own clock */}
    </p>
  );
  const print = (
    <button type="button" className="btn-ghost btn-sm iv-noprint" onClick={() => window.print()}>
      Print
    </button>
  );
  const today = businessToday();
  const daysButton = (
    <PeriodButton
      from={from} to={to} tour="insights-range"
      named={PRESETS.find((p) => p.value === preset)?.label}
      extra={PRESETS.filter((p) => p.value === 'quarter' || p.value === 'year').map((p) => ({ label: p.label, ...presetRange(p.value, today) }))}
      onChange={chooseDays}
    />
  );
  const others = (
    <>
      <label>
        Group by
        <select value={grain} onChange={(e) => setGrain(e.target.value)}>
          <option value="">Automatic</option>
          <option value="day">Day</option>
          <option value="week">Week</option>
          <option value="month">Month</option>
          <option value="year">Year</option>
        </select>
      </label>
      <label>
        Product
        {/* empty: a filter; All products is always there. */}
        <select value={productId} onChange={(e) => setProductId(e.target.value)}>
          <option value="">All products</option>
          {products.map((p) => (
            <option key={p.key} value={p.key}>{p.label}</option>
          ))}
        </select>
      </label>
      {!own && (
        <label>
          Officer
          {/* empty: a filter; All officers is always there. */}
          <select value={officerId} onChange={(e) => setOfficerId(e.target.value)}>
            <option value="">All officers</option>
            {officers.map((o) => (
              <option key={o.key} value={o.key}>{o.label}</option>
            ))}
          </select>
        </label>
      )}
    </>
  );
  const links = (
    <p className="iv-noprint iv-links" data-tour="insights-links">
      {showLending(me) && <Link to="/staff/lending">Open the loan list</Link>}
      {showLending(me) && showInvestments(me) && ' '}
      {showInvestments(me) && <Link to="/staff/lending/investments/maturities">See what matures soon</Link>}
    </p>
  );
  const advisorCard = canUseAdvisor(me) && (
    <>
      <MorningBriefCard branchIds={branchFilter(branch)} ready={branch !== null} onRows={openRows} />
      <AskBusiness />
    </>
  );
  const ownNote = own && <p className="alert alert-info">These figures cover only the loans you are the responsible officer for.</p>;

  return (
    <main className={phone ? 'rt ln iv iv-phone' : 'rt ln iv'}>
      <PageTitle title="Insights">
        {phone ? (
          <>
            {daysButton}
            <ListFilter
              tour="insights-filters" on={Number(grain !== '') + Number(productId !== '') + Number(!own && officerId !== '')} done="Show the figures"
              onClear={() => { setGrain(''); setProductId(''); setOfficerId(''); }}
            >
              <div className="iv-filters">{others}</div>
            </ListFilter>
          </>
        ) : <>{refreshed}{print}{daysButton}</>}
      </PageTitle>
      {!phone && (
        <>
          {ownNote}
          <form className="iv-filters iv-noprint" onSubmit={(e: FormEvent) => e.preventDefault()} aria-label="Filters" data-tour="insights-filters">
            {others}
            <p className="ln-muted iv-filters-note">Branch: the one chosen at the top.</p>
          </form>

          {links}
        </>
      )}
      <InsightsTabs tabs={tabs} tab={tab} onTab={setTab} />

      {tab === 'brief' && (
        <section aria-label="Morning brief" data-tour="insights-brief">
          {!phone && advisorCard}
          <Problem error={brief.error} />
          {brief.data && (
            <>
              <h2>Morning brief, {showDate(brief.data.as_of)}</h2>
              <BriefCards brief={brief.data} onDrill={openDrill} />
            </>
          )}
          {phone && advisorCard}
          {portfolio.data && (
            <>
              <h2>Portfolio at a glance</h2>
              <MetricGrid
                metrics={portfolio.data.metrics ?? []}
                onDrill={openDrill}
                keys={['portfolio.principal_outstanding', 'portfolio.par30', 'portfolio.collection_rate', 'portfolio.forecast_7']}
              />
            </>
          )}
        </section>
      )}
      {tab === 'portfolio' && <PortfolioView query={portfolio} onDrill={openDrill} />}
      {tab === 'revenue' && <RevenueView query={revenue} onDrill={openDrill} />}
      {tab === 'members' && <MembersView query={members} onDrill={openDrill} />}
      {tab.startsWith('panel:') &&
        (panels.data?.panels ?? [])
          .filter((p) => `panel:${p.key}` === tab)
          .map((p) => (
            <section key={p.key} aria-label={p.title}>
              <h2>{p.title}</h2>
              <MetricGrid metrics={p.metrics ?? []} />
            </section>
          ))}
      {tab === 'digest' && <DigestSettings />}
      {/* Issue #1410: on a phone the figures come first, then what stands beside them. */}
      {phone && <>{ownNote}{links}<div className="iv-foot">{refreshed}{print}</div></>}

      {drill && <DrillPanel target={drill} filter={drillFilter ?? filter} exportable={canExport(me)} onClose={closeRows} />}
    </main>
  );
}

export function BriefCards({ brief, onDrill }: { brief: InsightsBrief; onDrill: (t: DrillTarget) => void }) {
  const metrics = brief.metrics ?? [];
  const sentences = brief.sentences ?? [];
  const card = (key: string, sentence: number) => {
    const m = metrics.find((x) => x.key === key);
    if (!m) return null;
    return <MetricCard key={key} metric={m} onDrill={onDrill} emphasis note={sentences[sentence]} />;
  };
  return (
    <div className="iv-grid iv-grid-brief">
      {card('brief.disbursed_today', 0)}
      {card('brief.collected_today', 1)}
      {card('brief.expected_today', 2)}
      {card('brief.new_arrears', 3)}
      {card('brief.going_bad', 4)}
    </div>
  );
}

type Query<T> = { data?: T; error: unknown; isPending: boolean };

export function PortfolioView({ query, onDrill }: { query: Query<InsightsPortfolio>; onDrill: (t: DrillTarget) => void }) {
  const p = query.data;
  if (!p) return <>{query.error ? <Problem error={query.error} /> : <p className="loading">Loading the portfolio</p>}</>;
  const cur = p.currency ?? 'UGX';
  const series = p.series ?? [];
  const metrics = p.metrics ?? [];
  const stock =
    p.stock_source === 'live'
      ? 'Outstanding, PAR and ageing are live, as at today.'
      : p.stock_source === 'snapshot'
        ? `Outstanding, PAR and ageing are as at ${showDate(p.stock_as_of)}. A payment recorded or reversed later can change them.`
        : `There is no nightly snapshot for ${showDate(p.stock_as_of)} yet, so outstanding and PAR are not shown for that date.`;
  const ageing: BarRow[] = (p.ageing ?? []).map((b) => ({
    key: b.key ?? '',
    label: b.label ?? '',
    value: b.principal_minor ?? 0,
    note: `${loans(b.loans)}${b.share_bp !== null && b.share_bp !== undefined ? `, ${formatValue(b.share_bp, 'basis_points')} of principal` : ''}`,
    action: <DrillButton onClick={() => onDrill({ table: 'active_loans', params: { group: 'bucket', key: b.key ?? '' }, title: `Loans ${b.label}` })} />,
  }));
  return (
    <section aria-label="Loan portfolio">
      <p className="ln-muted">{stock}</p>
      <MetricGrid metrics={metrics} onDrill={onDrill} />
      <h2>Money out and in</h2>
      <LineChart
        title={`Disbursed and collected by ${p.grain}`}
        series={[{ key: 'd', label: 'Disbursed' }, { key: 'c', label: 'Collected' }]}
        points={series.map((s) => ({ label: s.label ?? '', values: [s.disbursed_minor ?? 0, s.collected_minor ?? 0] }))}
        kind="money"
        currency={cur}
      />
      <ColumnChart
        title={`Collection rate by ${p.grain} (collected on due over expected)`}
        label="Collection rate"
        points={series.map((s) => ({ label: s.label ?? '', values: [s.collection_rate_bp ?? null] }))}
        kind="basis_points"
        currency={cur}
      />
      <div className="help-tip-heading"><h2>Portfolio at risk</h2> <HelpTip tip="portfolioAtRisk" /></div>
      <BarList title="Ageing of principal outstanding" rows={ageing} kind="money" currency={cur} tone="c2" />
      {(p.breakdowns ?? []).map((b) => (
        <BarList
          key={b.dimension}
          title={b.title ?? ''}
          kind="money"
          currency={cur}
          rows={(b.rows ?? []).map((r) => ({
            key: r.key ?? '',
            label: r.label ?? '',
            value: r.principal_outstanding_minor ?? 0,
            note:
              b.dimension === 'status'
                ? loans(r.loans)
                : `${loans(r.loans)}, PAR 30 ${formatValue(r.par30_bp ?? null, 'basis_points')}`,
            action: (
              <DrillButton
                onClick={() =>
                  onDrill(
                    b.dimension === 'status'
                      ? { table: 'loans_by_status', params: { status: r.key ?? '' }, title: `${words(r.key ?? '')} loans` }
                      : { table: 'active_loans', params: { group: b.dimension ?? '', key: r.key ?? '' }, title: `Active loans: ${r.label}` },
                  )
                }
              />
            ),
          }))}
        />
      ))}
      <h2>Largest arrears</h2>
      {(p.top_arrears ?? []).length === 0 ? (
        <p className="ln-muted">No loan is in arrears.</p>
      ) : (
        <WideTable named label="Largest arrears" heads={['Borrower', 'Arrears']} rows={(p.top_arrears ?? []).map((a) => ({
          key: a.loan_id ?? '',
          title: <Link className="figure-link" to="/staff/lending/loans/$loanId" params={{ loanId: a.loan_id ?? '' }}>{a.member_name}</Link>,
          note: <>{[a.loan_no, a.member_no, a.officer_name].filter(Boolean).join(', ')}<span className="rt-line">Principal <Amounts>{formatValue(a.principal_outstanding_minor, 'money', cur)}</Amounts></span></>,
          amount: formatValue(a.arrears_minor, 'money', cur),
          state: <span className="rt-flag">{daysLate(a.days_past_due ?? 0)}</span>,
        }))}>
          <table>
            <thead>
              <tr>
                <th scope="col">Loan</th>
                <th scope="col">Borrower</th>
                <th scope="col" className="num">Days late</th>
                <th scope="col" className="num">Arrears</th>
                <th scope="col" className="num">Principal</th>
                <th scope="col">Officer</th>
              </tr>
            </thead>
            <tbody>
              {(p.top_arrears ?? []).map((a) => (
                <tr key={a.loan_id}>
                  <td>
                    <Link to="/staff/lending/loans/$loanId" params={{ loanId: a.loan_id ?? '' }}>{a.loan_no}</Link>
                  </td>
                  <td>{a.member_name} ({a.member_no})</td>
                  <td className="num">{a.days_past_due}</td>
                  <td className="num">{formatValue(a.arrears_minor, 'money', cur)}</td>
                  <td className="num">{formatValue(a.principal_outstanding_minor, 'money', cur)}</td>
                  <td>{a.officer_name}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </WideTable>
      )}
      <h2>Expected collections, next 30 days (estimate)</h2>
      <ColumnChart
        title="Unpaid instalments falling due each day; assumes every borrower pays on time"
        label="Expected"
        points={(p.forecast ?? []).map((d) => ({ label: showDate(d.date), values: [d.amount_minor ?? 0] }))}
        kind="money"
        currency={cur}
      />
      <h2>Twelve-month trend</h2>
      <LineChart
        title="Principal outstanding at each month end"
        series={[{ key: 'po', label: 'Principal outstanding' }]}
        points={(p.trend ?? []).map((t) => ({ label: t.label ?? '', values: [t.principal_outstanding_minor ?? null] }))}
        kind="money"
        currency={cur}
      />
      <ColumnChart
        title="PAR 30 at each month end"
        label="PAR 30"
        points={(p.trend ?? []).map((t) => ({ label: t.label ?? '', values: [t.par30_bp ?? null] }))}
        kind="basis_points"
        currency={cur}
      />
    </section>
  );
}

function DrillButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="iv-drill-btn iv-noprint" onClick={onClick}>
      Rows
    </button>
  );
}

export function RevenueView({ query, onDrill }: { query: Query<InsightsRevenue>; onDrill: (t: DrillTarget) => void }) {
  const r = query.data;
  if (!r) return <>{query.error ? <Problem error={query.error} /> : <p className="loading">Loading revenue</p>}</>;
  const cur = r.currency ?? 'UGX';
  const rows = (list: InsightsRevenue['by_product']) => (
    <WideTable named label="Revenue" heads={['Name', 'Contribution']} rows={(list ?? []).map((x) => ({
      key: x.key ?? '',
      title: x.label,
      amount: formatValue(x.contribution_minor, 'money', cur),
      state: `Yield ${formatValue(x.effective_yield_bp ?? null, 'basis_points')}`,
      parts: [
        ['Interest', formatValue(x.interest_minor, 'money', cur)],
        ['Fees', formatValue(x.fees_minor, 'money', cur)],
        ['Penalties', formatValue(x.penalties_minor, 'money', cur)],
        ['Recovered', formatValue(x.recovered_minor, 'money', cur)],
        ['Write-offs', formatValue(x.write_off_expense_minor, 'money', cur)],
      ],
    }))}>
      <table>
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col" className="num">Interest</th>
            <th scope="col" className="num">Fees</th>
            <th scope="col" className="num">Penalties</th>
            <th scope="col" className="num">Recovered</th>
            <th scope="col" className="num">Write-offs</th>
            <th scope="col" className="num">Contribution</th>
            <th scope="col" className="num">Yield</th>
          </tr>
        </thead>
        <tbody>
          {(list ?? []).map((x) => (
            <tr key={x.key}>
              <th scope="row">{x.label}</th>
              <td className="num">{formatValue(x.interest_minor, 'money', cur)}</td>
              <td className="num">{formatValue(x.fees_minor, 'money', cur)}</td>
              <td className="num">{formatValue(x.penalties_minor, 'money', cur)}</td>
              <td className="num">{formatValue(x.recovered_minor, 'money', cur)}</td>
              <td className="num">{formatValue(x.write_off_expense_minor, 'money', cur)}</td>
              <td className="num">{formatValue(x.contribution_minor, 'money', cur)}</td>
              <td className="num">{formatValue(x.effective_yield_bp ?? null, 'basis_points')}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </WideTable>
  );
  return (
    <section aria-label="Revenue">
      <div className="help-tip-heading"><p className="ln-muted">From posted journal lines only: nothing here is estimated from schedules.</p> <HelpTip tip="postedLinesOnly" /></div>
      <MetricGrid metrics={r.metrics ?? []} onDrill={onDrill} />
      <h2>Last 12 months</h2>
      <LineChart
        title="Interest, fees and profit contribution by month"
        series={[
          { key: 'i', label: 'Interest' },
          { key: 'f', label: 'Fees' },
          { key: 'c', label: 'Contribution' },
        ]}
        points={(r.months ?? []).map((m) => ({
          label: m.label ?? '',
          values: [m.interest_minor ?? 0, m.fees_minor ?? 0, m.contribution_minor ?? 0],
        }))}
        kind="money"
        currency={cur}
      />
      <h2>By product</h2>
      {rows(r.by_product)}
      <h2>By branch</h2>
      {rows(r.by_branch)}
    </section>
  );
}

export function MembersView({ query, onDrill }: { query: Query<InsightsMembers>; onDrill: (t: DrillTarget) => void }) {
  const m = query.data;
  if (!m) return <>{query.error ? <Problem error={query.error} /> : <p className="loading">Loading member activity</p>}</>;
  const funnel: BarRow[] = (m.funnel ?? []).map((s) => {
    const target = drillOf({ label: s.label, drill: s.drill });
    return {
      key: s.key ?? '',
      label: s.label ?? '',
      value: s.count ?? 0,
      note: s.conversion_bp !== null && s.conversion_bp !== undefined ? `${formatValue(s.conversion_bp, 'basis_points')} of the stage before` : undefined,
      action: target ? <DrillButton onClick={() => onDrill(target)} /> : undefined,
    };
  });
  return (
    <section aria-label="Member activity">
      <MetricGrid metrics={m.metrics ?? []} onDrill={onDrill} />
      <ColumnChart
        title={`New members by ${m.grain}`}
        label="New members"
        points={(m.new_members ?? []).map((p) => ({ label: p.label ?? '', values: [p.count ?? 0] }))}
        kind="count"
        currency="UGX"
      />
      <BarList title="Applications funnel" rows={funnel} kind="count" currency="UGX" />
      <BarList
        title="KYC status of active members"
        rows={(m.kyc ?? []).map((k) => ({ key: k.key ?? '', label: k.label ?? '', value: k.count ?? 0 }))}
        kind="count"
        currency="UGX"
        tone="c3"
      />
      <BarList
        title="Credit score bands of applications (latest appraisal)"
        rows={(m.score_bands ?? []).map((k) => ({ key: k.key ?? '', label: k.label ?? '', value: k.count ?? 0 }))}
        kind="count"
        currency="UGX"
        tone="c2"
      />
      <h2>Staff activity</h2>
      <WideTable named label="Staff activity" heads={['Staff', 'Members']} rows={(m.staff ?? []).map((s) => ({
        key: s.user_id ?? '',
        title: s.name,
        amount: s.members_registered,
        parts: [['Submitted', s.applications_submitted], ['Appraisals', s.appraisals], ['Disbursements', s.disbursements], ['Repayments', s.repayments_recorded]],
      }))}>
        <table>
          <thead>
            <tr>
              <th scope="col">Staff</th>
              <th scope="col" className="num">Members</th>
              <th scope="col" className="num">Submitted</th>
              <th scope="col" className="num">Appraisals</th>
              <th scope="col" className="num">Disbursements</th>
              <th scope="col" className="num">Repayments</th>
            </tr>
          </thead>
          <tbody>
            {(m.staff ?? []).map((s) => (
              <tr key={s.user_id}>
                <th scope="row">{s.name}</th>
                <td className="num">{s.members_registered}</td>
                <td className="num">{s.applications_submitted}</td>
                <td className="num">{s.appraisals}</td>
                <td className="num">{s.disbursements}</td>
                <td className="num">{s.repayments_recorded}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </WideTable>
    </section>
  );
}

/** The rows behind a number, with a CSV export for those who may export. */
export function DrillTable({ table }: { table: InsightsTable }) {
  const me = useOptionalStaff()?.me;
  const all = table.columns ?? [];
  // Issue #863: columns of kind id carry the record ids; they are not drawn, they make the loan and member numbers links, each
  // only for a person who may open that screen (the loan page's own key and the member page's own key), plain text otherwise.
  const at = (key: string) => all.findIndex((c) => c.key === key && c.kind === 'id');
  const loanAt = me && showLending(me) ? at('loan_id') : -1;
  const memberAt = me && showMembers(me) ? at('member_id') : -1;
  const drawn = all.map((c, j) => ({ c, j })).filter(({ c }) => c.kind !== 'id');
  const columns = drawn.map(({ c }) => c);
  const cur = table.currency ?? 'UGX';
  const nameAt = all.findIndex((c) => c.key === 'member_name');
  const kind = (key: string | undefined) => all.find((c) => c.key === key)?.kind;
  const linked = (row: string[], key: string | undefined, cell: string) => {
    const loanId = loanAt >= 0 ? row[loanAt] : '';
    const memberId = memberAt >= 0 ? row[memberAt] : '';
    if (key === 'loan_no' && loanId) return <Link className="figure-link" to="/staff/lending/loans/$loanId" params={{ loanId }}>{cell}</Link>;
    if (key === 'member_no' && memberId) return <Link className="figure-link" to="/staff/lending/members/$memberId" params={{ memberId }}>{cell}</Link>;
    if (kind(key) === 'phone') return <CallButton phone={cell} name={row[nameAt] || 'the borrower'} />;
    return kind(key) === 'date' ? showDate(cell) : cell;
  };
  const late = lateLoansOf(table);
  const isFigure = (k: string | undefined) => ['money', 'count', 'days', 'basis_points'].includes(k ?? 'text');
  const shown = (row: string[], { c, j }: (typeof drawn)[number]) => {
    const cell = row[j] ?? '';
    return isFigure(c.kind) && cell !== '' ? formatValue(Number(cell), c.kind ?? 'text', cur) : linked(row, c.key, cell);
  };
  // A row on a phone (issue #1810): whose it is, or else the first column, and the first amount; the other columns open under it.
  const who = drawn.find(({ c }) => c.key === 'member_name') ?? drawn[0];
  const main = drawn.find((d) => d.c.kind === 'money' && d !== who) ?? drawn.find((d) => isFigure(d.c.kind) && d !== who);
  return (
    <WideTable
      named
      label={table.title ?? ''}
      heads={[who?.c.label ?? '', main?.c.label ?? '']}
      rows={(table.rows ?? []).map((row, i) => ({
        key: i,
        // A first column of dates reads as the table shows it, never as the raw day (issue #1877).
        title: who ? (who.c.kind === 'date' ? showDate(row[who.j] ?? '') : row[who.j]) : '',
        amount: main ? shown(row, main) : undefined,
        // The name is the line that opens the row, so where it is a link the way there stands among the parts.
        parts: drawn.filter((d) => d !== main && (d !== who || typeof shown(row, d) !== 'string')).map((d): [string, ReactNode] => [d.c.label ?? '', shown(row, d)]),
      }))}
      drawn={late && <LateLoans rows={late} currency={cur} opens={loanAt >= 0} />}
    >
      <table>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} scope="col" className={isFigure(c.kind) ? 'num' : undefined}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {(table.rows ?? []).map((row, i) => (
            <tr key={i}>
              {drawn.map((d) => <td key={d.j} className={isFigure(d.c.kind) ? 'num' : undefined}><Amounts>{shown(row, d)}</Amounts></td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </WideTable>
  );
}

function DrillPanel({ target, filter, exportable, onClose }: {
  target: DrillTarget;
  filter: InsightsFilter;
  exportable: boolean;
  onClose: () => void;
}) {
  const rows = useQuery({
    queryKey: ['insights', 'table', target, filter],
    queryFn: () => insights.table(target.table, filter, target.params),
    refetchInterval: REFRESH_MS,
  });
  // toast-exempt: saves nothing: the browser downloads the CSV file itself, nothing is saved
  const download = useMutation({ mutationFn: () => insights.exportCsv(target.table, filter, target.params) });
  const ref = useRef<HTMLElement>(null);
  // The panel opens below the page: bring it into view and give it focus for keyboard users, again once its rows are there (a
  // link of the morning brief opens the page and the panel together, and the figures above it load meanwhile).
  useEffect(() => {
    ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    ref.current?.focus({ preventScroll: true });
  }, [target, rows.isPending]);
  return (
    <section ref={ref} tabIndex={-1} className="iv-drill rt-card" aria-label={`Rows behind ${target.title}`}>
      <div className="iv-drill-head">
        <h2>{target.title}: the rows</h2>
        <div className="rt-row iv-noprint">
          {exportable && (
            <BusyButton type="button" className="btn-sm" busy={download.isPending} onClick={() => download.mutate()}>
              Export CSV
            </BusyButton>
          )}
          <button type="button" className="btn-ghost btn-sm" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
      <Problem error={rows.error ?? download.error} />
      {rows.isPending && <p className="loading">Loading rows</p>}
      {rows.data && (
        <>
          {(rows.data.rows ?? []).length === 0 ? <p className="ln-muted">No rows.</p> : <DrillTable table={rows.data} />}
          {rows.data.truncated && <p className="ln-muted">Showing the first 200 rows. Export the CSV for all of them.</p>}
        </>
      )}
    </section>
  );
}

interface DigestDraft { enabled: boolean; emails: string; chat: string; hour: number }
const digestDraftOf = (s: InsightsDigestSettings): DigestDraft => ({ enabled: s.enabled ?? false, emails: (s.email_recipients ?? []).join(', '), chat: s.telegram_chat_id ?? '', hour: s.send_hour ?? 7 });
/** What a digest setting means: the addresses as a set, however they are written. */
const addresses = (text: string) => [...new Set(text.split(/[,\s]+/).filter(Boolean))].sort();
const digestValue = (key: string, d: DigestDraft): unknown => (key === 'emails' ? addresses(d.emails) : key === 'chat' ? d.chat.trim() : key === 'hour' ? d.hour : d.enabled);
const hourWords = (h: number) => `${String(h).padStart(2, '0')}:00`;

/** The owner's daily digest (off by default): recipients, hour, and a preview of today's text. */
export function DigestSettings() {
  const queryClient = useQueryClient();
  const settings = useQuery({ queryKey: ['insights', 'digest'], queryFn: insights.digestSettings });
  const preview = useQuery({ queryKey: ['insights', 'digest', 'preview'], queryFn: insights.digestPreview, enabled: false });
  const [draft, setTyped] = useState<DigestDraft | null>(null);
  // The settings as they were at the first edit (issue #1436): the server takes them all together, so an untouched one goes as it was
  // then, with that version, and an address someone else added meanwhile is never dropped.
  const edit = useEditForm<InsightsDigestSettings>();
  const [unchanged, setUnchanged] = useState(false);
  const setDraft = (next: DigestDraft) => {
    setUnchanged(false);
    if (!edit.from && settings.data) edit.open(settings.data);
    setTyped(next);
  };
  const save = useMutation({
    mutationFn: async () => {
      const from = edit.from ?? settings.data;
      if (!from) throw new Error('The settings are not loaded yet.');
      const was = digestDraftOf(from);
      const now = draft ?? was;
      return edit.save({
        send: (version) => insights.updateDigest(
          { enabled: now.enabled, email_recipients: now.emails.split(/[,\s]+/).map((e) => e.trim()).filter(Boolean), telegram_chat_id: now.chat.trim() || undefined, send_hour: now.hour },
          version,
        ),
        read: insights.digestSettings,
        fields: digestDraftOf,
        already: (s) => alreadyIn(was, now, digestDraftOf(s), digestValue),
      }, inWords(
        now.enabled !== was.enabled && (now.enabled ? 'sent every day' : 'not sent'),
        addresses(now.emails).join() !== addresses(was.emails).join() && (now.emails.trim() ? `email addresses ${now.emails.trim()}` : 'no email address'),
        now.chat !== was.chat && (now.chat.trim() ? `Telegram chat id ${now.chat.trim()}` : 'no Telegram chat id'),
        now.hour !== was.hour && `sent at or after ${hourWords(now.hour)}`,
      ));
    },
    onSuccess: (data) => {
      queryClient.setQueryData(['insights', 'digest'], data);
      edit.close();
      setTyped(null);
    },
    onError: (error) => {
      if (!(error instanceof ChangedByOther)) return;
      if (error.now) setTyped(null);
      void queryClient.invalidateQueries({ queryKey: ['insights', 'digest'], exact: true });
    },
    meta: { success: 'Digest settings saved', what: 'The change to the settings of the figures' },
  });
  const s = settings.data;
  if (!s) return <>{settings.error ? <Problem error={settings.error} /> : <p className="loading">Loading</p>}</>;
  const d = draft ?? digestDraftOf(edit.from ?? s);
  return (
    <section aria-label="Daily digest" className="rt-card">
      <h2>Daily digest</h2>
      <p className="ln-muted">
        A short plain-text summary of the day for the whole business, sent once a day by email and Telegram. Off until
        you switch it on. {s.last_sent_on ? `Last sent ${showDate(s.last_sent_on)}.` : 'Not sent yet.'}
      </p>
      <form
        className="iv-digest"
        onSubmit={(e) => {
          e.preventDefault();
          // Nothing put in, or not put in again after a refused save: nothing is sent, and it never says that it was saved.
          const was = digestDraftOf(edit.from ?? s);
          const changed = (Object.keys(was) as (keyof DigestDraft)[]).some((key) => JSON.stringify(digestValue(key, d)) !== JSON.stringify(digestValue(key, was)));
          setUnchanged(!changed && !edit.nothingToSave());
          if (changed) save.mutate();
        }}
      >
        <ChangedMeanwhile name="the daily digest" refused={edit.refused} />
        <label className="iv-check">
          <input type="checkbox" checked={d.enabled} onChange={(e) => setDraft({ ...d, enabled: e.target.checked })} />
          Send the daily digest
        </label>
        <label>
          Email addresses (up to five, separated by commas)
          <input type="text" inputMode="email" autoComplete="off" value={d.emails} onChange={(e) => setDraft({ ...d, emails: e.target.value })} />
        </label>
        <label>
          Telegram chat id (numbers only; the chat must have started the BMS bot)
          <input type="text" inputMode="numeric" value={d.chat} onChange={(e) => setDraft({ ...d, chat: e.target.value })} />
        </label>
        <label>
          Send at or after
          <select value={d.hour} onChange={(e) => setDraft({ ...d, hour: Number(e.target.value) })}>
            {Array.from({ length: 24 }, (_, h) => (
              <option key={h} value={h}>{hourWords(h)}</option>
            ))}
          </select>
        </label>
        <Problem error={isStale(save.error) ? null : save.error} />
        {unchanged && <p role="status">Nothing to save.</p>}
        <div className="rt-row">
          <BusyButton type="submit" busy={save.isPending}>Save</BusyButton>
          <button type="button" className="btn-ghost" onClick={() => void preview.refetch()}>Preview today&apos;s text</button>
        </div>
      </form>
      <Problem error={preview.error} />
      {preview.data && (
        <>
          <h3>{preview.data.subject}</h3>
          <pre className="iv-digest-preview">{preview.data.text}</pre>
        </>
      )}
    </section>
  );
}

export const Route = createLazyRoute('/staff/insights')({ component: Insights });
