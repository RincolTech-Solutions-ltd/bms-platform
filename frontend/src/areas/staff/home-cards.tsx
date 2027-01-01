import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState, type ReactNode } from 'react';
import { listPendingApprovals, type Me } from '../../api/client';
import { lending } from '../../api/lending';
import { retailAnalytics, type HomeSummary, type HomeTopItem } from '../../api/retail-analytics';
import { ALL_BRANCHES, branchFilter } from '../../auth/branch';
import { icons } from '../../components/icons';
import { useStaff } from './context';
import { money as lendingMoney } from './lending/loan-state';
import { mayDo, showLending, showPerformance } from './lending/permissions';
import { Covers } from './covers';
import { asOf } from './covers-words';
import { HeldFeesCard } from './lending/held-fees-card';
import { LoanWatchCard } from './lending/loan-watch-card';
import { ALL_SELLERS, branchesWhere, canUse, holds, holdsAt, showRetail } from './retail/permissions';
import { HomeToday, answered, plural } from './home-today';
import { useNoItemsYet } from './retail/first-items';
import { RetailAdvisorCard, canUseRetailAdvisor } from './retail/advisor-card';
import { shortDate } from './retail/range-state';
import { money as retailMoney } from './retail/ui';
import { showRange } from '../../app/ui/PeriodPicker';
import { RowChevron } from '../../app/ui/ListRow';
import { KeyFigure, KeyFigureRow } from '../../app/ui/KeyFigure';
import { HelpTip } from '../../app/ui/HelpTip';
import { AskBusiness } from './insights/ask-business';
import { MorningBriefCard } from './insights/morning-brief';
import { canUseAdvisor, showInsights } from './insights/permissions';
import type { HelpTipKey } from '../../app/help-tips';
import { Amounts } from '../../components/Amounts';
import { WORDS } from '../../app/glossary';

// Home for the modules the business uses (issue #471, ADR-072): for a shop, today and what needs somebody (home-today.tsx, issue #1511,
// ADR-236); Lending with the loans due today, those in arrears and the lending requests waiting for approval. A business with
// one module sees only its card. Since issue #485 (ADR-076) the shop has its summary cards: today's takings
// by way of paying, what buyers owe, the top five items today or this week and a line per shop, each linking to its full page.
// Every shop figure comes from one read, the Home summary (GET /retail/reports/home, retail.sale.read), which leaves out what the
// session may not see: the money parts need retail.sale.all_sellers (ADR-055), the stock count retail.stock.read and the open
// orders retail.order.manage. Each figure is drawn only for a session holding what it needs; the lending figures come from the
// loans summary (lending.loans.read) and the approvals inbox (core.approvals.read).

/**
 * The approval actions of the lending module (each action's TYPE in the backend's lending packages, checked by a test), asked of the
 * inbox as its action_type filter so the Lending card counts only its own requests.
 */
export const LENDING_APPROVALS = [
  'collateral_release', 'loan_disbursement', 'repayment_reversal', 'loan_write_off', 'charge_waiver', 'savings_reversal',
  'savings_withdrawal', 'investment_funding', 'investment_early_withdrawal', 'investment_reversal', 'loan_bring_in',
  'loan_bring_in_reversal', 'loan_renewal',
];

/**
 * Which figures each card shows the session in the active branch; a card with none is not drawn. The shop total needs
 * retail.sale.all_sellers in the branch chosen (ADR-055); over every branch the server keeps to the shops the session supervises.
 */
export function homeParts(me: Me, branch: string | null = null) {
  const permissions = me.permissions ?? [];
  const retail = showRetail(me);
  const one = branch && branch !== ALL_BRANCHES ? branch : null;
  // The Home summary is a sales read; a session without one (the orders permission alone) reads the orders board instead.
  const summary = retail && canUse(me, 'salesHistory');
  const sales = summary && (one ? holdsAt(me, ALL_SELLERS, one) : holds(me, ALL_SELLERS));
  const lendingOn = !me.modules || me.modules.includes('lending');
  const money = moneyBranches(me, one);
  return {
    summary,
    sales,
    lowStock: summary && (one ? holdsAt(me, 'retail.stock.read', one) : holds(me, 'retail.stock.read')),
    orders: retail && canUse(me, 'orders'),
    // A line per shop is for a session that sees every seller's sales in more than one branch, over All branches.
    branches: sales && !one && branchesWhere(me, ALL_SELLERS).length > 1,
    // The takings are the cash summary's figures, so they also need its permissions (ADR-076 decision 3): the cash book read in
    // every branch the money covers, as the server checks, over All branches those where every seller's sales are read (#489).
    takings: sales && canUse(me, 'cashSummary') && money.length > 0 && money.every((b) => holdsAt(me, 'retail.cashbook.read', b)),
    loans: showLending(me),
    approvals: lendingOn && permissions.includes('core.approvals.read'),
    performance: showPerformance(me),
  };
}

/** The branches the Home money figures cover: the one chosen, else every branch where the session reads every seller's sales. */
function moneyBranches(me: Me, one: string | null): string[] {
  if (one) return [one];
  return branchesWhere(me, 'retail.sale.read').filter((b) => holdsAt(me, ALL_SELLERS, b.id)).map((b) => b.id ?? '');
}

function Figure({ label, query, children, tip, covers }: { label: string; query: { isPending: boolean; isError: boolean }; children: () => ReactNode; tip?: HelpTipKey; /** What this figure covers, where the card's figures differ. */ covers?: ReactNode }) {
  return (
    <div className="home-figure">
      <dt>{label}{tip && <> <HelpTip tip={tip} /></>}{covers}</dt>
      <dd>{query.isError ? <span className="hint">Could not load</span> : query.isPending ? <span className="hint">Loading</span> : children()}</dd>
    </div>
  );
}

// A way of paying the PWA does not name yet reads Other, never its raw key (#489).
const METHODS: Record<string, string> = { cash: 'Cash', mobile_money: 'Mobile money', bank: 'Bank' };

type Parts = ReturnType<typeof homeParts>;
type Summary = ReturnType<typeof useHomeSummary>;

/** The cache key of the Home summary of a branch (undefined for all of them); the phone's My stock badge reads the same entry (#539). */
export const homeSummaryKey = (branchId: string | undefined) => ['retail', 'home', branchId ?? 'all'];

/**
 * The options of the Home summary read, shared by Home and the phone's My stock badge (#539) so both use one cache entry,
 * one gate: a session Home never asks for is never asked for by the badge either. Home keeps no freshness window, so it
 * reads again each time it opens and shows a sale just recorded; only the badge waits a minute between reads.
 */
export function homeSummaryQuery(parts: Parts, branch: string | null) {
  const branchId = branch && branch !== ALL_BRANCHES ? branch : undefined;
  return {
    queryKey: homeSummaryKey(branchId),
    queryFn: ({ signal }: { signal: AbortSignal }) => retailAnalytics.home(branchId, signal),
    enabled: parts.summary && (parts.sales || parts.lowStock || parts.orders) && branch !== null,
  };
}

/** The one read behind every shop figure on Home, under the branch chosen in the header. */
function useHomeSummary(parts: Parts) {
  const { branch } = useStaff();
  return useQuery(homeSummaryQuery(parts, branch));
}

/** A shop summary card: a heading, its body once the summary has answered, and the link to its full page. */
function SummaryCard({ id, title, covers, home, tour, children, link }: { id: string; title: string; /** What its figures cover; without it, the key figure inside says so. */ covers?: ReactNode; home: Summary; tour?: string; children: () => ReactNode; link: ReactNode }) {
  return (
    <article className="card home-card home-summary" aria-labelledby={id} data-tour={tour}>
      <h2 id={id} className="card-title"><span>{title}</span></h2>
      {covers}
      <div className="home-summary-body">
        {home.isError ? <p className="hint">Could not load</p> : home.isPending ? <p className="hint">Loading</p> : children()}
      </div>
      {link}
    </article>
  );
}

function TakingsCard({ home }: { home: Summary }) {
  const takings = home.data?.takings;
  return (
    <SummaryCard
      id="home-takings"
      title="Takings today"
      home={home}
      tour="home-shop-today"
      link={<Link className="link-row" to="/staff/retail/cash-summary">Open the cash book<RowChevron /></Link>}
    >
      {() => (
        <>
          {/* The total as the key figure, the cash, mobile money and bank behind it in rows (issue #526). */}
          <KeyFigure label="Total" covers={<Covers of={home.data?.covers} days={asOf(home.data?.date)} />} value={retailMoney(takings?.total_minor ?? 0)}>
            {(takings?.methods ?? []).map((m) => (
              <KeyFigureRow key={m.method} label={METHODS[m.method ?? ''] ?? 'Other'} value={retailMoney(m.amount_minor ?? 0)} />
            ))}
          </KeyFigure>
          {(takings?.methods ?? []).every((m) => !m.sales_minor && !m.payments_minor && !m.fees_minor && !m.out_minor) && (
            <p className="hint">No money taken yet today.</p>
          )}
        </>
      )}
    </SummaryCard>
  );
}

function CreditCard({ home }: { home: Summary }) {
  const owed = home.data?.credit_owed;
  return (
    <SummaryCard id="home-credit" title={WORDS.customersWhoOwe} covers={<Covers of={home.data?.covers} days={asOf(home.data?.date)} />} home={home} link={<Link className="link-row" to="/staff/retail/credit-control">Open credit control<RowChevron /></Link>}>
      {() =>
        !owed?.owed_minor ? (
          <p className="hint">No customer owes you money.</p>
        ) : (
          <dl className="home-figures">
            <div className="home-figure">
              <dt>Owed by customers</dt>
              <dd><Amounts>{retailMoney(owed.owed_minor)}</Amounts> <span className="hint">{plural(owed.customers ?? 0, 'customer', 'customers')}</span></dd>
            </div>
            {owed.oldest_due_date && (
              <div className="home-figure">
                <dt>Oldest due</dt>
                <dd>{shortDate(owed.oldest_due_date)}</dd>
              </div>
            )}
          </dl>
        )
      }
    </SummaryCard>
  );
}

function TopItemsCard({ home }: { home: Summary }) {
  const [week, setWeek] = useState(false);
  const items: HomeTopItem[] = (week ? home.data?.top_items?.week : home.data?.top_items?.today) ?? [];
  return (
    <SummaryCard id="home-top" title="Top items" covers={<Covers of={home.data?.covers} days={week ? showRange(home.data?.week_from ?? '', home.data?.date ?? '') : asOf(home.data?.date)} />} home={home} link={<Link className="link-row" to="/staff/retail/sales-analysis">Open sales analysis<RowChevron /></Link>}>
      {() => (
        <>
          <div className="cluster" role="group" aria-label="Top items of">
            <button type="button" className="btn-sm" aria-pressed={!week} onClick={() => setWeek(false)}>Today</button>
            <button type="button" className="btn-sm" aria-pressed={week} onClick={() => setWeek(true)}>This week</button>
          </div>
          {items.length === 0 ? (
            <p className="hint">{week ? 'Nothing sold yet this week.' : 'Nothing sold yet today.'}</p>
          ) : (
            <ol className="home-list">
              {items.map((i) => (
                <li key={i.item_id}>
                  <span>{i.label} <span className="hint">{qty(i.qty)} {i.unit}</span></span>
                  <span><Amounts>{retailMoney(i.sales_minor ?? 0)}</Amounts></span>
                </li>
              ))}
            </ol>
          )}
        </>
      )}
    </SummaryCard>
  );
}

function BranchesCard({ home }: { home: Summary }) {
  const lines = home.data?.branches ?? [];
  return (
    <SummaryCard id="home-branches" title="Each shop today" home={home} link={<Link className="link-row" to="/staff/retail">Open Retail<RowChevron /></Link>}>
      {() => (
        <ul className="home-list">
          {lines.map((b) => (
            <li key={b.branch_id}>
              <span>{b.name}</span>
              <span>{b.sale_count ? <><Amounts>{retailMoney(b.sales_minor ?? 0)}</Amounts> <span className="hint">{plural(b.sale_count, 'sale', 'sales')}</span></> : <span className="hint">No sales yet</span>}</span>
            </li>
          ))}
        </ul>
      )}
    </SummaryCard>
  );
}

/** A quantity without its trailing zeros: "2.000" reads 2, "1.500" reads 1.5. */
function qty(value: string | undefined): string {
  return value && value.includes('.') ? value.replace(/\.?0+$/, '') : (value ?? '0');
}

/** The shop's part of Home: today first (home-today.tsx), then a card for each figure the session may see. */
function ShopToday({ parts }: { parts: Parts }) {
  const home = useHomeSummary(parts);
  // The server decides every figure: a part it leaves out (no money permission over the branches covered, a branch outside the
  // session's scope, fewer than two shops for the lines) takes its card away once it has answered, rather than saying "nothing".
  const sent = (part: keyof HomeSummary) => answered(home, part);
  const cards = [
    parts.branches && sent('branches') && <BranchesCard key="branches" home={home} />,
    parts.takings && sent('takings') && <TakingsCard key="takings" home={home} />,
    parts.sales && sent('top_items') && <TopItemsCard key="top" home={home} />,
    parts.sales && sent('credit_owed') && <CreditCard key="credit" home={home} />,
  ].filter((c) => c !== false);
  return <HomeToday parts={parts} home={home} facts={cards.length > 0 ? cards : undefined} />;
}

function LendingCard({ parts }: { parts: Parts }) {
  const { branch } = useStaff();
  const branchIds = branchFilter(branch);
  const summary = useQuery({
    queryKey: ['lending', 'home-summary', branch],
    queryFn: () => lending.homeSummary(branchIds),
    enabled: parts.loans && branch !== null,
  });
  const approvals = useQuery({
    queryKey: ['approvals', branch, 'lending'],
    queryFn: () => listPendingApprovals(branchIds, LENDING_APPROVALS),
    enabled: parts.approvals && branch !== null,
  });
  const s = summary.data;
  const waiting = approvals.data?.items?.length ?? 0;
  return (
    <article className="card home-card" aria-labelledby="home-lending">
      <h2 id="home-lending" className="card-title">{icons.lending}<span>Lending</span></h2>
      <Covers of={s?.covers} days={asOf(s?.date)} records="loans" />
      <dl className="home-figures">
        {parts.loans && (
          <Figure label="Due today" query={summary}>
            {() => <><Amounts>{lendingMoney(s?.due_today_minor ?? 0, s?.currency)}</Amounts> <span className="hint">{plural(s?.due_today_count ?? 0, 'loan', 'loans')}</span></>}
          </Figure>
        )}
        {parts.loans && (
          <Figure label="In arrears" tip="inArrears" query={summary}>
            {() => <><Amounts>{lendingMoney(s?.in_arrears_minor ?? 0, s?.currency)}</Amounts> <span className="hint">{plural(s?.in_arrears_count ?? 0, 'loan', 'loans')}, penalties counted</span></>}
          </Figure>
        )}
        {parts.approvals && (
          <Figure label="Waiting for approval" query={approvals} covers={<span className="covers">Requests you made or may decide</span>}>
            {() => <Link to="/staff/approvals">{waiting}{approvals.data?.next_cursor ? '+' : ''}</Link>}
          </Figure>
        )}
      </dl>
      {parts.loans && <Link className="link-row" to="/staff/lending">Open the loans<RowChevron /></Link>}
      {/* Issue #1256: what the lending has made and how the book stands, for the owner and the readers of the lending reports. */}
      {parts.performance && <Link className="link-row" to="/staff/lending/performance">How my lending is doing<RowChevron /></Link>}
    </article>
  );
}

/**
 * What Home shows for the modules the business uses: for a shop, today first (issue #1511), then the assistant's cards and Lending as in
 * the side menu; for a lender, the few things to do today before the figures (issue #1377).
 */
export function HomeCards() {
  const { me, branch } = useStaff();
  const parts = homeParts(me, branch);
  // Everything about today is nothing while the shop has no item: its one next step stands alone (first-items.tsx, ADR-180).
  const noItems = useNoItemsYet();
  // Whoever works in the shop has it, a storekeeper or till staff too: their own buttons, Close the day and Open Retail (ADR-236; Open the shop until issue #1876).
  const shop = showRetail(me) && !noItems;
  const lendingCard = parts.loans || parts.approvals || parts.performance;
  // The shop's AI assistant card (issue #422): absent when the assistant is off for the business (the server answers 204).
  const brief = canUseRetailAdvisor(me);
  // Loans to watch (issue #1154): the owner's and the lending report readers', here until the lending performance page holds it.
  const watch = parts.loans && (me.permissions ?? []).includes('lending.reports.portfolio') && branch !== null;
  // A lender's morning brief comes first (issue #1377): the few things to do today, before the figures. It reads the Insights figures.
  const asks = canUseAdvisor(me);
  const morning = asks && showInsights(me);
  const more = lendingCard || brief || watch || asks;
  if (!shop && !more) return null;
  return (
    <>
      {shop && <ShopToday parts={parts} />}
      {more && (
        <section className="home-cards" aria-label="Your business today">
          {/* Issue #1393: one line on top, what the owner wants to know now. Nothing is drawn where it is not offered. This and Insights are its homes; Help links it (issue #1412). */}
          {asks && <AskBusiness place="home" />}
          {morning && <div className="home-advisor"><MorningBriefCard branchIds={branchFilter(branch)} ready={branch !== null} /></div>}
          {brief && <RetailAdvisorCard />}
          {lendingCard && <LendingCard parts={parts} />}
          {parts.loans && mayDo(me, 'repay') && branch !== null && <HeldFeesCard branchIds={branchFilter(branch)} />}
          {watch && <LoanWatchCard branchIds={branchFilter(branch)} />}
        </section>
      )}
    </>
  );
}
