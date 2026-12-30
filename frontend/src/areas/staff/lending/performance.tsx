import { useQuery } from '@tanstack/react-query';
import { createLazyRoute, useRouter } from '@tanstack/react-router';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  lendingPerformance,
  performanceKeys,
  type IncomePeriod,
  type LendingStatement,
  type PortfolioCard,
} from '../../../api/lending-performance';
import { PageTitle } from '../../../app/ui/PageFrame';
import { ExportButton } from '../../../app/ui/ExportButton';
import { HelpTip } from '../../../app/ui/HelpTip';
import { ListRow, RowList } from '../../../app/ui/ListRow';
import { Segmented } from '../../../app/ui/Segmented';
import { HELP_TIPS, type HelpTipKey } from '../../../app/help-tips';
import { SkeletonList } from '../../../components/states';
import { ReadWaiting } from '../../../offline/saved-report';
import { Covers, useSaysCovers } from '../covers';
import { allOf, asOf, placesWord } from '../covers-words';
import type { Me } from '../../../api/client';
import { useStaff } from '../context';
import { ColumnChart } from '../insights/charts';
import { useUnderTheBars } from '../retail/under-the-bars';
import { DrillTrail, useDrillOpen, type DrillOpen } from '../retail/drill-ui';
import { ExplainLending } from './explain-lending';
import { money as lendingMoney } from './loan-state';
import { showPerformance } from './permissions';
import {
  CHAIN,
  barLabel,
  bestAndLowest,
  incomeOf,
  keyOf,
  pickWords,
  rangeOf,
  rowsLevel,
  shortRange,
  titleOf,
  type Basis,
  type Level,
} from './performance-state';
import { Amounts } from '../../../components/Amounts';
import { RefusedPage, lendingOff } from '../switched-off';

// How my lending is doing (issue #1256, ADR-199, FR-INS-12 to FR-INS-15): the lending counterpart of the shop's Business
// evaluation (#1248). At the top one card per branch and the branches together (Your branch for a person of one branch), each
// with its principal out on loan, what is still to collect, the interest expected, PAR30, the borrowers and what came in this
// month. Under them "Made so far": the shared drill-down (drill-ui.tsx, ADR-159), All, then a year, a month, a week and a day,
// one level at a time, the path in the address so Back goes up one level; at each level a bar chart of the level's periods (the
// insights ColumnChart: tap a bar to go down, the best and the lowest said in words) and the same periods as rows with their
// interest, fees and income, Gross or Net. Under the rows the statement of the period open (All, a year, a month, a week or a
// day): interest, fees, penalties, less write-offs and expenses, net income; arrears now and the money lent out as context, a
// "?" on each line and the folded What these mean; then Explain this. Every figure is the server's (lending.reports.portfolio,
// narrowed to the person's branches); the screen sums nothing.

const STATEMENT_TIPS: HelpTipKey[] = [
  'lendingInterestCollected',
  'lendingFeesCollected',
  'lendingPenaltiesCollected',
  'lendingGrossIncome',
  'lendingRecovered',
  'lendingWrittenOff',
  'lendingExpenses',
  'lendingNetIncome',
  'lendingArrearsNow',
  'lendingDisbursed',
];

const BASES = [
  { value: 'gross' as const, label: 'Gross' },
  { value: 'net' as const, label: 'Net' },
];

const loans = (n: number) => (n === 1 ? '1 loan' : `${n} loans`);
const borrowers = (n: number) => (n === 1 ? '1 borrower' : `${n} borrowers`);

/** The basis points of PAR30 as a percent with one decimal: "4.2%". */
export function percent(bp: number | null): string {
  return bp === null ? 'none outstanding' : `${(bp / 100).toFixed(1)}%`;
}

/** The levels a path names in order, each with its key, or undefined when a part is not a period of its level. */
function pathParts(open: DrillOpen): { level: Level; key: string }[] | undefined {
  const last = [...open.keys()].at(-1);
  if (!last) return [];
  const out: { level: Level; key: string }[] = [];
  const parts = last.split('/').slice(1);
  for (const [i, part] of parts.entries()) {
    const at = part.indexOf(':');
    const level = part.slice(0, at) as Level;
    const key = part.slice(at + 1);
    if (CHAIN[i] !== level || !rangeOf(level, key)) return undefined;
    out.push({ level, key });
  }
  return out;
}

function Figure({ label, tip, children }: { label: string; tip?: HelpTipKey; children: ReactNode }) {
  return (
    <div className="key-figure-row">
      <dt>{label}{tip && <> <HelpTip tip={tip} /></>}</dt>
      <dd className="num">{children}</dd>
    </div>
  );
}

/** One portfolio card: the principal out on loan as the key figure, then the rest in rows. Tapping its name shows it below. */
export function PortfolioCardView({ card, title, day, currency, chosen, onChoose }: { card: PortfolioCard; title: string; /** The day the figures stand at. */ day?: string; currency: string; chosen: boolean; onChoose: () => void }) {
  const money = (minor: number) => lendingMoney(minor, currency);
  return (
    <article className="card lp-card" aria-label={title}>
      <h3 className="lp-card-title">
        <button type="button" className="btn-link" aria-pressed={chosen} onClick={onChoose}>{title}</button>
      </h3>
      <div className="key-figure">
        <div className="key-figure-head">
          <div>
            <span className="key-figure-label">Principal out on loan</span>
            <Covers days={asOf(day)} />
          </div>
          <HelpTip tip="lendingPrincipalOut" />
        </div>
        <strong className="key-figure-value num"><Amounts>{money(card.principal_outstanding_minor)}</Amounts></strong>
        <dl className="key-figure-rows">
          <Figure label="Still to collect" tip="lendingToCollect"><Amounts>{money(card.to_collect_minor)}</Amounts></Figure>
          <Figure label="Interest expected" tip="lendingInterestExpected"><Amounts>{money(card.interest_expected_minor)}</Amounts></Figure>
          <Figure label="PAR30" tip="lendingPar30"><Amounts>{money(card.par30_minor)}</Amounts> <span className="hint">({percent(card.par30_bp)})</span></Figure>
          <Figure label="Active borrowers">{borrowers(card.active_borrowers)} <span className="hint">{loans(card.active_loans)}</span></Figure>
          <Figure label="Collected this month"><Amounts>{money(card.collected_this_month_minor)}</Amounts></Figure>
        </dl>
      </div>
    </article>
  );
}

function Cards({ me, focus, onFocus }: { me: Me; focus: string | null; onFocus: (branch: string | null) => void }) {
  const cards = useQuery({ queryKey: performanceKeys.cards(undefined), queryFn: ({ signal }) => lendingPerformance.cards(undefined, signal) });
  const c = cards.data;
  useSaysCovers(c?.covers);
  return (
    <section className="lp-cards" aria-labelledby="lp-cards-title" data-tour="lending-perf-cards">
      <h2 id="lp-cards-title">Your loan book today</h2>
      {cards.isPending && <SkeletonList label="Loading the loan book" />}
      {cards.isError && <p role="alert" className="alert alert-danger">{(cards.error as Error).message}</p>}
      {c && (
        <div className="lp-card-grid">
          {c.branches.map((b) => (
            <PortfolioCardView key={b.branch_id} card={b} title={b.name ?? 'Branch'} day={c.as_of} currency={c.currency} chosen={focus === b.branch_id} onChoose={() => onFocus(focus === b.branch_id ? null : b.branch_id)} />
          ))}
          <PortfolioCardView
            card={c.together}
            title={c.together_label === 'yours' ? 'Your branch' : `${allOf(placesWord(me))} together`}
            day={c.as_of}
            currency={c.currency}
            chosen={focus === null}
            onChoose={() => onFocus(null)}
          />
        </div>
      )}
    </section>
  );
}

/** A statement line: its words with a "?" and the amount; `less` writes it as taken off. */
function Line({ tip, minor, money, less = false, strong = false, extra }: { tip: HelpTipKey; minor: number; money: (m: number) => string; less?: boolean; strong?: boolean; extra?: ReactNode }) {
  const amount = <span className="nowrap"><Amounts>{less ? `less ${money(minor)}` : money(minor)}</Amounts></span>;
  return (
    <div className={`lp-line${strong ? ' lp-line-total' : ''}`}>
      <dt>{HELP_TIPS[tip].label} <HelpTip tip={tip} /></dt>
      <dd className="num">{strong ? <strong>{amount}</strong> : amount}{extra}</dd>
    </div>
  );
}

/** The statement of one period: income, then what is taken off, then net income; arrears now and lending as context. */
export function StatementView({ statement, title }: { statement: LendingStatement; title: string }) {
  const money = (minor: number) => lendingMoney(minor, statement.currency);
  const f = statement.figures;
  const net = f.net_minor < 0 ? `a loss of ${money(-f.net_minor)}` : money(f.net_minor);
  return (
    <div className="lp-statement">
      <h3>{title}</h3>
      <Covers of={statement.covers} />
      <dl className="lp-lines">
        <Line tip="lendingInterestCollected" minor={f.interest_minor} money={money} />
        <Line tip="lendingFeesCollected" minor={f.fees_minor} money={money} />
        {f.penalties_minor !== 0 && <Line tip="lendingPenaltiesCollected" minor={f.penalties_minor} money={money} />}
        <Line tip="lendingGrossIncome" minor={f.gross_minor} money={money} strong />
        {f.recovered_minor !== 0 && <Line tip="lendingRecovered" minor={f.recovered_minor} money={money} />}
        <Line tip="lendingWrittenOff" minor={f.written_off_minor} money={money} less />
        <Line
          tip="lendingExpenses"
          minor={f.expenses_minor}
          money={money}
          less
          extra={statement.expense_kinds.length > 0 && (
            <ul className="lp-kinds">
              {statement.expense_kinds.map((k) => <li key={k.name}>{k.name}: <Amounts>{money(k.amount_minor)}</Amounts></li>)}
            </ul>
          )}
        />
        <div className="lp-line lp-line-total">
          <dt>{HELP_TIPS.lendingNetIncome.label} <HelpTip tip="lendingNetIncome" /></dt>
          <dd className="num"><strong className="nowrap"><Amounts>{net}</Amounts></strong></dd>
        </div>
      </dl>
      <dl className="lp-lines lp-context">
        <div className="lp-line">
          <dt>{HELP_TIPS.lendingArrearsNow.label} <HelpTip tip="lendingArrearsNow" /></dt>
          <dd className="num"><Amounts>{money(statement.arrears_now_minor)}</Amounts> <span className="nowrap">across {loans(statement.arrears_now_loans)}</span></dd>
        </div>
        <div className="lp-line">
          <dt>{HELP_TIPS.lendingDisbursed.label} <HelpTip tip="lendingDisbursed" /></dt>
          <dd className="num"><Amounts>{money(f.disbursed_minor)}</Amounts> <span className="hint">{loans(f.disbursed_loans)}, not income</span></dd>
        </div>
      </dl>
      <details className="lp-meaning">
        <summary>What these mean</summary>
        <dl>
          {STATEMENT_TIPS.map((t) => (
            <div key={t}>
              <dt>{HELP_TIPS[t].label}</dt>
              <dd>{HELP_TIPS[t].text}</dd>
            </div>
          ))}
        </dl>
      </details>
    </div>
  );
}

/** One level of the drill: the chart of its periods, the best and lowest in words, and the periods as rows. */
export function LevelView({ level, rows, currency, basis, onOpen }: { level: Level; rows: IncomePeriod[]; currency: string; basis: Basis; onOpen: (row: IncomePeriod) => void }) {
  const money = (minor: number) => lendingMoney(minor, currency);
  const amount = (minor: number) => (minor < 0 ? `Loss ${money(-minor)}` : money(minor));
  const words = bestAndLowest(level, rows, basis, money);
  const what = basis === 'net' ? 'Net income' : 'Gross income';
  return (
    <>
      {rows.length > 1 && (
        <ColumnChart
          title={`${what} by ${level}`}
          label={what}
          points={rows.map((r) => ({ label: barLabel(level, r), values: [incomeOf(r, basis)] }))}
          kind="money"
          currency={currency}
          onPick={(i) => { const r = rows[i]; if (r) onOpen(r); }}
          pickWords={pickWords(level)}
        />
      )}
      {words && <p className="lp-best" data-testid="best-lowest"><Amounts>{words}</Amounts></p>}
      <RowList label={`Each ${level}`}>
        {rows.map((r) => (
          <ListRow
            key={r.start}
            title={titleOf(level, r)}
            meta={`Interest ${money(r.interest_minor)}, fees ${money(r.fees_minor)}`}
            amount={<span className="num"><Amounts>{amount(incomeOf(r, basis))}</Amounts></span>}
            onClick={() => onOpen(r)}
          />
        ))}
      </RowList>
    </>
  );
}

function MadeSoFar({ focus }: { focus: string | null }) {
  const branchIds = focus ? [focus] : undefined;
  const [basis, setBasis] = useState<Basis>('net');
  const drill = useDrillOpen(() => new Map(), (open) => pathParts(open) !== undefined);
  useUnderTheBars();
  const section = useRef<HTMLElement>(null);
  // Each level is a step of the address, and the router takes the page to its top on every step (issue #1418). What was opened is
  // here, so this part's own top comes back into view as the step is drawn, before the person sees it move. On Back the browser
  // then puts the page where the person tapped, as on every screen.
  const router = useRouter({ warn: false });
  const seen = useRef(drill.open);
  const place = useRef(drill.open);
  place.current = drill.open;
  useEffect(() => router?.subscribe('onRendered', () => {
    if (seen.current === place.current) return;
    seen.current = place.current;
    section.current?.scrollIntoView?.({ block: 'start' });
  }), [router]);
  const path = pathParts(drill.open) ?? [];
  const depth = path.length;
  const here = path.at(-1);
  const range = here ? rangeOf(here.level, here.key) : undefined;
  const level = rowsLevel(depth);
  // No answer is kept from the period before (issue #1731): its money would stand under the name of the one just opened.
  const periods = useQuery({
    queryKey: performanceKeys.periods(level ?? 'day', range?.from, range?.to, branchIds),
    queryFn: ({ signal }) => lendingPerformance.periods(level ?? 'day', range ?? {}, branchIds, signal),
    enabled: level !== undefined,
  });
  const statement = useQuery({
    queryKey: performanceKeys.statement(range?.from, range?.to, branchIds),
    queryFn: ({ signal }) => lendingPerformance.statement(range ?? {}, branchIds, signal),
  });
  const parentKey = [...drill.open.keys()].at(-1) ?? '';
  const open = (r: IncomePeriod) => {
    if (!level) return;
    drill.go((o) => new Map([...o, [`${parentKey}/${level}:${keyOf(level, r)}`, titleOf(level, r)]]));
  };
  const crumbs = [...drill.open.entries()].map(([key, label]) => ({ key, label }));
  const s = statement.data;
  const title = here ? `${crumbs.at(-1)?.label ?? ''}` : 'Everything so far';
  const shown = s ? (here ? title : `Everything so far, ${shortRange(s.from, s.to)}`) : title;
  return (
    // While a period is open or its figures are on their way this part is at least as tall as the screen: a page too short to scroll left
    // the cards over it (review of #1745), and the height stays when the answer comes, so nothing moves under the finger.
    <section ref={section} className={`lp-made${here || periods.isLoading || statement.isLoading ? ' lp-made-tall' : ''}`} aria-labelledby="lp-made-title" data-tour="lending-perf-drill">
      <h2 id="lp-made-title">Made so far</h2>
      <Covers of={s?.covers} days={shown} />
      <Segmented label="Show income" options={BASES} value={basis} onChange={setBasis} tour="lending-perf-basis" />
      {/* Issue #1317 (ADR-196): the loan book, the level and days on screen, and their statement. */}
      <ExportButton exportKey="lending.export.performance" what="how your lending is doing" params={{ level, branch_id: branchIds, from: range?.from, to: range?.to, basis }} />
      <DrillTrail
        crumbs={crumbs}
        onRoot={() => drill.go(() => new Map())}
        onJump={(key) => drill.go((o) => new Map([...o].slice(0, [...o.keys()].indexOf(key))))}
      />
      {level && periods.isPending && (periods.fetchStatus === 'paused' ? <ReadWaiting read={periods} /> : <SkeletonList label="Loading the periods" />)}
      {level && periods.isError && <p role="alert" className="alert alert-danger">{(periods.error as Error).message}</p>}
      {level && periods.data && (
        periods.data.rows.length === 0
          ? <p className="empty-state">Nothing collected in this period yet.</p>
          : <LevelView level={level} rows={periods.data.rows} currency={periods.data.currency} basis={basis} onOpen={open} />
      )}
      <div data-tour="lending-perf-statement">
        {statement.isError && <p role="alert" className="alert alert-danger">{(statement.error as Error).message}</p>}
        {/* Said once: while the periods wait too, they say it. */}
        {!(level && periods.isPending) && <ReadWaiting read={statement} />}
        {s && <StatementView statement={s} title={shown} />}
        {/* Keyed by the period, so moving to another one never asks again without a tap (an answer may cost a call). */}
        {s && <ExplainLending key={`${s.from}~${s.to}`} from={s.from} to={s.to} branchIds={branchIds} />}
      </div>
    </section>
  );
}

export function LendingPerformancePage() {
  const { me } = useStaff();
  const [focus, setFocus] = useState<string | null>(null);
  if (!showPerformance(me)) return <RefusedPage title="How my lending is doing" off={lendingOff(me, showPerformance)} className="rt ln" />;
  return (
    <main className="rt ln lp">
      <PageTitle title="How my lending is doing" />
      <Cards me={me} focus={focus} onFocus={setFocus} />
      <MadeSoFar key={focus ?? 'all'} focus={focus} />
    </main>
  );
}

export const Route = createLazyRoute('/staff/lending/performance')({ component: LendingPerformancePage });
