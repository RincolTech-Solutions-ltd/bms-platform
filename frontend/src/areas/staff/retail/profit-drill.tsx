import { useQuery } from '@tanstack/react-query';
import { useId, useRef, type ReactNode } from 'react';
import { retailAnalytics, type ProfitDrill as Drill, type ProfitFigures, type ProfitGroup } from '../../../api/retail-analytics';
import { SkeletonList } from '../../../components/states';
import { HelpTip } from '../../../app/ui/HelpTip';
import { HELP_TIPS, type HelpTipKey } from '../../../app/help-tips';
import { Card, ListRow, RowList } from '../../../app/ui/ListRow';
import { Segmented } from '../../../app/ui/Segmented';
import { usePartInPlace } from '../../../app/ui/kept-place';
import { DrillTrail, useDrillOpen, type DrillOpen } from './drill-ui';
import { ExportButton } from '../../../app/ui/ExportButton';
import { showPercent } from './maths';
import { RangeChart } from './range-ui';
import { useUnderTheBars } from './under-the-bars';
import { stepWords } from './range-state';
import { periodTitle } from './sales-grouped-state';
import { Empty } from './analytics-ui';
import { Problem, money } from './ui';
import { Amounts } from '../../../components/Amounts';

// The profit drill of Business evaluation (issue #1255, ADR-194, FR-RET-133), under the cards: the profit made so far by year,
// then month, week and day, the drill pattern of the other reports (drill-ui.tsx, ADR-159: one level at a time, the trail with
// its Back, every level in the address as `?drill=`). Each level reads one grouped answer from the server (sales, cost of goods,
// gross and net profit of each period, by the business's own dates) and draws the Home chart as bars, one per period, a tap on
// a bar opening it as its row does, with the best and the worst said in words. Gross | Net (`?profit=`, Net first) switches the
// bars, the rows' amount and their margin. Under the chart, the statement of the period open now, every line with its "?", and
// what customers still owe said apart, never taken off; then What these mean, closed.

export type Basis = 'gross' | 'net';
export const BASES = [{ value: 'net', label: 'Net' }, { value: 'gross', label: 'Gross' }] as const;
export const isBasis = (raw: string): raw is Basis => raw === 'gross' || raw === 'net';

type Level = ProfitGroup;
const CHAIN: Level[] = ['year', 'month', 'week', 'day'];

/** An amount with "(loss)" after a loss, so a minus is never told by colour alone. */
export const profitWords = (minor: number) => `${money(minor)}${minor < 0 ? ' (loss)' : ''}`;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const iso = (d: Date) => d.toISOString().slice(0, 10); // business-day-ok: calendar sum on a UTC midnight built from a business day, never an instant
const asDate = (day: string) => new Date(`${day}T00:00:00Z`);
const monthEnd = (day: string) => iso(new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)), 0)));
/** The Sunday that ends the ISO week of a day. */
const sundayOf = (day: string) => {
  const d = asDate(day);
  d.setUTCDate(d.getUTCDate() + ((7 - d.getUTCDay()) % 7));
  return iso(d);
};
const earlier = (a: string, b: string) => (a < b ? a : b);

/** The words of one period, as its row and its crumb say it. */
export function periodWords(level: Level, start: string): string {
  if (level === 'year') return start.slice(0, 4);
  if (level === 'month') return periodTitle('month', start.slice(0, 7));
  if (level === 'week') return stepWords(start, 'week');
  return periodTitle('day', start);
}

/** What one level reads: the group of its rows and the days of the period open above it. */
export interface Place {
  /** Null on a day: the day is the end of the drill, its statement alone. */
  group: Level | null;
  from?: string;
  to?: string;
}

/** The open path's levels and values, from the top down; null when the path is not one of this drill's. */
function steps(open: DrillOpen): { level: Level; value: string }[] | null {
  const out: { level: Level; value: string }[] = [];
  for (const key of open.keys()) {
    const part = key.slice(key.lastIndexOf('/') + 1);
    const level = part.slice(0, part.indexOf(':')) as Level;
    const value = part.slice(part.indexOf(':') + 1);
    if (CHAIN[out.length] !== level || !DATE.test(value)) return null;
    out.push({ level, value });
  }
  return out;
}

export const fitsDrill = (open: DrillOpen): boolean => steps(open) !== null;

/** The level a path opens: year shows months, a month its weeks (cut to the month), a week its days, a day itself. */
export function placeOf(open: DrillOpen): Place {
  const path = steps(open) ?? [];
  const last = path.at(-1);
  if (!last) return { group: 'year' };
  const v = last.value;
  if (last.level === 'year') return { group: 'month', from: `${v.slice(0, 4)}-01-01`, to: `${v.slice(0, 4)}-12-31` };
  if (last.level === 'month') return { group: 'week', from: v, to: monthEnd(v) };
  if (last.level === 'week') return { group: 'day', from: v, to: earlier(sundayOf(v), monthEnd(v)) };
  return { group: null, from: v, to: v };
}

/** The figure the bars and rows show: gross or net profit, with its margin. */
const pick = (f: ProfitFigures | undefined, basis: Basis) => ({
  amount: (basis === 'net' ? f?.net_minor : f?.gross_minor) ?? 0,
  margin: basis === 'net' ? f?.net_margin_bp : f?.gross_margin_bp,
});

const marginWords = (bp: number | undefined) => (bp === undefined ? 'no sales' : `${showPercent(bp)} of sales`);

/** The best and the worst bar in words (issue #1255), when a level has two periods or more. */
export function bestAndWorst(periods: { title: string; amount: number }[]): string {
  if (periods.length < 2) return '';
  let best = periods[0];
  let worst = periods[0];
  for (const p of periods) {
    if (best && p.amount > best.amount) best = p;
    if (worst && p.amount < worst.amount) worst = p;
  }
  if (!best || !worst || best === worst) return '';
  return `Best: ${best.title}, ${profitWords(best.amount)}. Worst: ${worst.title}, ${profitWords(worst.amount)}.`;
}

/** One line of the statement, with its "?". */
function Line({ tip, minor, strong = false, minus = false, children }: { tip: HelpTipKey; minor: number; strong?: boolean; minus?: boolean; children?: ReactNode }) {
  const label = HELP_TIPS[tip].label;
  const amount = minus && minor !== 0 ? `less ${money(minor)}` : strong ? profitWords(minor) : money(minor);
  return (
    <div className={strong ? 'pd-line pd-line-total' : 'pd-line'} data-testid={`pd-${tip}`}>
      <dt>{label} <HelpTip tip={tip} /></dt>
      <dd className="num"><span className="nowrap"><Amounts>{amount}</Amounts></span></dd>
      {children}
    </div>
  );
}

/** The statement of the period open now (issue #1255): gross, then net, then what customers still owe, said apart. */
export function Statement({ data, title }: { data: Drill; title: string }) {
  const s = data.statement;
  const f = s?.figures;
  const categories = s?.expense_categories ?? [];
  return (
    <section className="pd-statement" aria-label={`Profit statement, ${title}`} data-testid="pd-statement">
      <h3 className="pd-title">{title}</h3>
      <dl className="pd-lines">
        <Line tip="profitSales" minor={f?.sales_minor ?? 0} />
        <Line tip="profitCostOfGoods" minor={f?.cost_minor ?? 0} minus />
        <Line tip="grossProfit" minor={f?.gross_minor ?? 0} strong />
        <Line tip="ownUseDamage" minor={f?.own_use_minor ?? 0} minus />
        <Line tip="badDebts" minor={f?.bad_debts_minor ?? 0} minus />
        <Line tip="profitExpenses" minor={f?.expenses_minor ?? 0} minus>
          {(categories.length > 0 || (s?.other_expenses_minor ?? 0) > 0) && (
            <dd className="pd-categories">
              <ul>
                {categories.map((c) => <li key={c.category}><span>{c.category}</span> <span className="num"><Amounts>{money(c.amount_minor ?? 0)}</Amounts></span></li>)}
                {(s?.other_expenses_minor ?? 0) > 0 && <li><span>Other expenses</span> <span className="num"><Amounts>{money(s?.other_expenses_minor ?? 0)}</Amounts></span></li>}
              </ul>
            </dd>
          )}
        </Line>
        <Line tip="netProfit" minor={f?.net_minor ?? 0} strong />
      </dl>
      <dl className="pd-lines pd-owed">
        <div className="pd-line" data-testid="pd-stillOwed">
          <dt>{HELP_TIPS.stillOwed.label} <HelpTip tip="stillOwed" /></dt>
          <dd className="num"><Amounts>{money(s?.still_owed_minor ?? 0)}</Amounts></dd>
          <dd className="hint">On credit, not yet paid</dd>
        </div>
      </dl>
      <p className="hint">Credit sales count on the day they are sold, not when they are paid.</p>
    </section>
  );
}

const MEANINGS: HelpTipKey[] = ['profitSales', 'profitCostOfGoods', 'grossProfit', 'ownUseDamage', 'badDebts', 'profitExpenses', 'netProfit', 'stillOwed'];

/** What these mean (issue #1255): closed at first, one plain sentence per line, the same words as each line's "?". */
export function Meanings() {
  return (
    <details className="pd-meanings" data-testid="pd-meanings">
      <summary>What these mean</summary>
      <dl>
        {MEANINGS.map((tip) => (
          <div key={tip}>
            <dt>{HELP_TIPS[tip].label}</dt>
            <dd>{HELP_TIPS[tip].text}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

/**
 * The drill itself (issue #1255). `shop` is one shop's id, or undefined for every shop the person may see together; `shopName`
 * says which in the heading; `at` is the shop in the address, there from the first render, before the shops are read. `basis` and `onBasis` are the Gross | Net switch, kept in the address by the page.
 */
export function ProfitDrill({ at = '', shop, shopName, basis, onBasis }: { at?: string; shop?: string; shopName: string; basis: Basis; onBasis: (b: Basis) => void }) {
  const headingId = useId();
  const drill = useDrillOpen(() => new Map(), fitsDrill);
  // Every level, the shop and Gross | Net are in the address: what was opened comes into view, and Gross | Net moves nothing (issue #1783).
  const part = useRef<HTMLElement>(null);
  useUnderTheBars();
  usePartInPlace(part, `${at}${[...drill.open.keys()].at(-1) ?? ''}`, basis);
  const place = placeOf(drill.open);
  const path = steps(drill.open) ?? [];
  const title = path.length === 0 ? 'Every year' : periodWords(path.at(-1)?.level ?? 'year', path.at(-1)?.value ?? '');
  const report = useQuery({
    queryKey: ['retail', 'evaluation', 'profit', shop ?? '*', place.group ?? 'day', place.from ?? '', place.to ?? ''],
    queryFn: () => retailAnalytics.profitDrill({ branchId: shop, group: place.group ?? 'day', from: place.from, to: place.to }),
  });
  const group = place.group;
  const rows = group === null ? [] : (report.data?.periods ?? []).map((p) => {
    const start = p.start ?? '';
    const { amount, margin } = pick(p.figures, basis);
    return { start, title: periodWords(group, start), amount, margin, figures: p.figures };
  });
  const openRow = (start: string, words: string) => {
    if (group === null) return;
    const parent = [...drill.open.keys()].at(-1) ?? '';
    drill.go((open) => new Map([...open, [`${parent}/${group}:${start}`, words]]));
  };
  const crumbs = [...drill.open.entries()].map(([key, label]) => ({ key, label }));
  const words = bestAndWorst(rows);
  return (
    <section ref={part} className={`an-section pd kept-part${report.isLoading ? ' kept-part-tall' : ''}`} aria-labelledby={headingId} data-tour="evaluation-drill" id="profit-drill">
      <h2 id={headingId}>Made so far, {shopName}</h2>
      <div className="pd-controls">
        <Segmented label="Profit to show" options={BASES} value={basis} onChange={onBasis} tour="evaluation-basis" />
      </div>
      {/* Issue #1243 slice 2 (ADR-196): Export takes the level, shop and days on screen, the statement with them. */}
      <ExportButton
        exportKey="retail.export.profit"
        what="the profit on screen"
        params={{ level: place.group ?? undefined, branch_id: shop ? [shop] : undefined, from: place.from, to: place.to }}
      />
      <DrillTrail
        crumbs={crumbs}
        onRoot={() => drill.go(() => new Map())}
        onJump={(key) => drill.go((open) => new Map([...open].slice(0, [...open.keys()].indexOf(key))))}
      />
      {report.isPending && <SkeletonList label="Loading the profit" />}
      <Problem error={report.error} />
      {report.data && (
        <>
          {group !== null && rows.length === 0 && <Empty>Nothing sold or spent in this period.</Empty>}
          {group !== null && rows.length > 0 && (
            <>
              <RangeChart
                bars
                points={rows.map((r) => ({ start: r.start, value: r.amount }))}
                group={group}
                label={`${basis === 'net' ? 'Net' : 'Gross'} profit by ${group}, ${title}`}
                format={profitWords}
                onOpen={(i) => {
                  const r = rows[i];
                  if (r) openRow(r.start, r.title);
                }}
              />
              {words && <p className="hint" data-testid="pd-best-worst"><Amounts>{words}</Amounts></p>}
              <Card>
                <RowList label={`${basis === 'net' ? 'Net' : 'Gross'} profit by ${group}`}>
                  {rows.map((r) => (
                    <ListRow
                      key={r.start}
                      title={r.title}
                      meta={<span className="pd-meta"><span>Sales <Amounts>{money(r.figures?.sales_minor ?? 0)}</Amounts></span> <span>Cost of goods <Amounts>{money(r.figures?.cost_minor ?? 0)}</Amounts></span> <span>Gross profit <Amounts>{profitWords(r.figures?.gross_minor ?? 0)}</Amounts></span> <span>{marginWords(r.margin)}</span></span>}
                      amount={profitWords(r.amount)}
                      onClick={() => openRow(r.start, r.title)}
                    />
                  ))}
                </RowList>
              </Card>
            </>
          )}
          <Statement data={report.data} title={title} />
        </>
      )}
      <Meanings />
    </section>
  );
}
