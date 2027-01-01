import { useQuery } from '@tanstack/react-query';
import { createLazyRoute } from '@tanstack/react-router';
import { useState } from 'react';
import { businessToday, lastDays, retail, type DailyProfit, type DailyProfitRow, type Valuation } from '../../../api/retail';
import { ListSwitches, SettingRow } from '../../../app/ui/SettingRow';
import { showDate, showPercent, showQty } from './maths';
import { SkeletonList } from '../../../components/states';
import { KeyFigure, KeyFigureRow } from '../../../app/ui/KeyFigure';
import { ToItems, ToSales, ToStock } from './analytics-ui';
import { Covers } from '../covers';
import { asOf } from '../covers-words';
import { BranchRequired, CategoryLabel, Gate, Problem, money, useBranchView, useIsPhone, useReportBranchName } from './ui';
import { needsOf } from './permissions';
import { ReportToolsSlot, showRange } from '../../../app/ui/PeriodPicker';
import { Hint } from '../../../app/ui/Hint';
import { PeriodButton } from '../../../app/ui/ReportHead';
import { GroupControls, GroupedBodies, GroupedRows, useCategoryGroups } from './category-groups';
import { NothingSaved, SavedReportNotice, nothingSaved, shownError, useReportOffline } from '../../../offline/saved-report';
import { ExportButton } from '../../../app/ui/ExportButton';
import { Amounts } from '../../../components/Amounts';
import { WideTable, type PhoneRow } from '../../../app/ui/PhoneRows';
import { ViewPick, WORTH_VIEWS } from './page-views';

// Stock value (FR-RET-09) is a stock read; the value at buying price arrives with the buying prices (ADR-247), the value at
// selling price and the expected profit only with retail.profit.read.
// Daily profit (FR-RET-10) needs retail.profit.read (the Gate), and the server refuses it otherwise.

type Sent = { value_at_cost_minor?: number; expected_sales_minor?: number; expected_profit_minor?: number };

/** True when the server sent what this total or row cost (at the shops whose buying prices the person may see, ADR-247). */
const hasCost = (x: Sent) => x.value_at_cost_minor !== undefined || x.expected_profit_minor !== undefined;
/** True when the server sent what it sells for, and with it the expected profit (retail.profit.read where it is held). */
const hasSales = (x: Sent) => x.expected_sales_minor !== undefined || x.expected_profit_minor !== undefined;
/** Which columns a table draws; the selling price when no figure at all was sent. */
const columnsOf = (all: Sent[]) => ({ withCost: all.some(hasCost), withSales: all.some(hasSales) || !all.some(hasCost) });

type Sums = { sales?: number; cost?: number; profit?: number; bp?: number };

/** The headline figures of a valuation as a small two column table, so no figure wraps on a phone. */
/** The stock at price as the key figure (issue #526), with the cost and the profit expected under it for a reader of profit. */
function Headline({ sums, covers, date }: { sums: Sums; covers: Valuation['covers']; date: string | undefined }) {
  const withCost = sums.cost !== undefined;
  // A shop in it is not this person's to see, so no total was sent: never a false UGX 0.
  if (!withCost && sums.sales === undefined) {
    return <div role="note" className="alert alert-info" data-tour="valuation-total"><p>There is no total, because you do not see the stock value at every shop here.</p></div>;
  }
  // Someone who may see buying prices and no profit reads one figure: what the stock cost (ADR-247).
  if (withCost && sums.sales === undefined) {
    return <KeyFigure label="Stock at buying price" covers={<Covers of={covers} days={asOf(date)} />} value={money(sums.cost ?? 0)} tour="valuation-total" />;
  }
  return (
    <KeyFigure label="Stock at selling price" covers={<Covers of={covers} days={asOf(date)} />} value={money(sums.sales ?? 0)} tour="valuation-total">
      {withCost && (
        <>
          <KeyFigureRow label="At buying price" value={money(sums.cost ?? 0)} />
          <KeyFigureRow label="Expected profit" value={money(sums.profit ?? 0)} />
          <KeyFigureRow label="Expected profit % (over buying price)" value={showPercent(sums.bp)} />
        </>
      )}
    </KeyFigure>
  );
}

/**
 * Rows of totals (branches, categories): a table with a column for each figure, or on a phone one card
 * each with a line per figure, so the profit is never off the edge of the screen.
 */
function SummaryRows({ label, rows, withCost, withSales }: { label: string; rows: { key: string; name: string; sums: Sums }[]; withCost: boolean; withSales: boolean }) {
  const phone = useIsPhone();
  if (phone) {
    return (
      <ul style={{ listStyle: 'none', padding: 0 }}>
        {rows.map(({ key, name, sums }) => (
          <li key={key} className="rt-card">
            <strong>{label === 'Branch' ? <ToStock branch={key}>{name}</ToStock> : name}</strong>
            {withSales && sums.sales !== undefined && <div className="rt-row"><span>At selling price</span><span className="num"><Amounts>{money(sums.sales)}</Amounts></span></div>}
            {withCost && sums.cost !== undefined && <div className="rt-row"><span>At buying price</span><span className="num"><Amounts>{money(sums.cost)}</Amounts></span></div>}
            {withCost && sums.profit !== undefined && <div className="rt-row"><span>Expected profit</span><span className="num"><Amounts>{money(sums.profit)}</Amounts></span></div>}
            {withCost && sums.profit !== undefined && <div className="rt-row"><span>Profit % (over buying price)</span><span className="num">{showPercent(sums.bp)}</span></div>}
          </li>
        ))}
      </ul>
    );
  }
  return (
    <div className="table-wrap" tabIndex={0}><table>
      <thead>
        <tr>
          <th>{label}</th>
          {withCost && <th className="num">At buying price</th>}
          {withSales && <th className="num">At selling price</th>}
          {withCost && withSales && <th className="num">Expected profit</th>}
          {withCost && withSales && <th className="num">Profit %</th>}
        </tr>
      </thead>
      <tbody>
        {rows.map(({ key, name, sums }) => (
          <tr key={key}>
            <td>{label === 'Branch' ? <ToStock branch={key}>{name}</ToStock> : label === 'Category' ? <ToItems category={key}>{name}</ToItems> : name}</td>
            {withCost && <td className="num">{sums.cost !== undefined ? money(sums.cost) : ''}</td>}
            {withSales && <td className="num">{sums.sales !== undefined ? money(sums.sales) : ''}</td>}
            {withCost && withSales && <td className="num">{sums.profit !== undefined ? money(sums.profit) : ''}</td>}
            {withCost && withSales && <td className="num">{sums.profit !== undefined ? showPercent(sums.bp) : ''}</td>}
          </tr>
        ))}
      </tbody>
    </table></div>
  );
}

const sumsOf = (r: { expected_sales_minor?: number; value_at_cost_minor?: number; expected_profit_minor?: number; expected_profit_bp?: number }): Sums => ({
  sales: r.expected_sales_minor, cost: r.value_at_cost_minor, profit: r.expected_profit_minor, bp: r.expected_profit_bp,
});

export function ValuationTable({ valuation, nameOf }: { valuation: Valuation; nameOf?: (id: string | undefined) => string }) {
  // A cost or profit column exists when the server sent a figure for the total, a row or a category:
  // a caller who holds retail.profit.read at some branches only still sees it where it was sent.
  const categories = valuation.categories ?? [];
  const { withCost, withSales } = columnsOf([valuation, ...categories, ...(valuation.rows ?? [])]);
  const withProfit = withCost && withSales;
  const rows = valuation.rows ?? [];
  const hidden = rows.length > 0 && ![valuation, ...(valuation.branches ?? []), ...rows].some((x) => hasCost(x) || hasSales(x));
  // By item sits under one header per category with its count and stock at selling price (rule 1, issue #798): only the
  // selling price total, so the header never shows a cost, but where only the buying price was sent it is that total (ADR-247).
  const g = useCategoryGroups({
    screen: 'valuation', items: rows, categoryOf: (r) => r.category, resetKey: nameOf ? 'all' : 'one', searching: false, minGroups: 2,
    subtotalOf: (items) => (withSales
      ? `${money(items.reduce((sum, r) => sum + (r.expected_sales_minor ?? 0), 0))} at selling price`
      : `${money(items.reduce((sum, r) => sum + (r.value_at_cost_minor ?? 0), 0))} at buying price`),
  });
  const columns = 2 + Number(withCost) + Number(withSales) + (withProfit ? 2 : 0);
  // One stock row of By item, drawn the same in the grouped and the flat body.
  const row = (r: (typeof rows)[number]) => (
    <tr key={`${r.branch_id}-${r.product_id}`}>
      <td>
        <ToStock item={r.product_id} branch={r.branch_id}>{r.description}</ToStock>
        {!g.active && <><br /><CategoryLabel category={r.category} /></>}
        {nameOf && <><br /><span className="hint"><ToStock branch={r.branch_id}>{nameOf(r.branch_id)}</ToStock></span></>}
      </td>
      <td className="num">{showQty(r.qty ?? '0')}</td>
      {withCost && <td className="num">{r.value_at_cost_minor !== undefined ? money(r.value_at_cost_minor) : ''}</td>}
      {withSales && <td className="num">{r.expected_sales_minor !== undefined ? money(r.expected_sales_minor) : ''}</td>}
      {withProfit && <td className="num">{r.expected_profit_minor !== undefined ? money(r.expected_profit_minor) : ''}</td>}
      {withProfit && <td className="num">{r.expected_profit_minor !== undefined ? showPercent(r.expected_profit_bp) : ''}</td>}
    </tr>
  );
  // The same row on a phone: what the stock sells for, or what it was bought for where only that was sent, and the profit under it.
  const line = (r: (typeof rows)[number]): PhoneRow => ({
    key: `${r.branch_id}-${r.product_id}`,
    title: <ToStock item={r.product_id} branch={r.branch_id}>{r.description}</ToStock>,
    note: (
      <>
        {!g.active && r.category && <span className="rt-line">{r.category}</span>}
        {nameOf && <span className="rt-line"><ToStock branch={r.branch_id}>{nameOf(r.branch_id)}</ToStock></span>}
        <span className="rt-line">{showQty(r.qty ?? '0')} in stock{withProfit && r.expected_profit_minor !== undefined ? `, profit ${showPercent(r.expected_profit_bp)}` : ''}</span>
        {withSales && r.value_at_cost_minor !== undefined && <span className="rt-line">Cost <Amounts>{money(r.value_at_cost_minor)}</Amounts></span>}
      </>
    ),
    amount: withSales ? (r.expected_sales_minor !== undefined ? money(r.expected_sales_minor) : undefined) : r.value_at_cost_minor !== undefined ? money(r.value_at_cost_minor) : undefined,
    state: withProfit && r.expected_profit_minor !== undefined ? `Profit ${money(r.expected_profit_minor)}` : undefined,
  });
  const heads: [string, string] = ['Item', withSales ? 'At selling price' : 'At buying price'];
  if (hidden) return <div role="note" className="alert alert-info" data-tour="valuation-total"><p>You do not see the stock value at this shop.</p></div>;
  return (
    <>
      <Headline sums={sumsOf(valuation)} covers={valuation.covers} date={valuation.as_of} />
      {categories.length > 0 && (
        <>
          <h2>By category</h2>
          <SummaryRows label="Category" {...columnsOf(categories)} rows={categories.map((c) => ({ key: c.category_id ?? '', name: c.category ?? '', sums: sumsOf(c) }))} />
        </>
      )}
      <h2>By item</h2>
      <GroupControls state={g} />
      <WideTable label="By item" heads={withCost || withSales ? heads : undefined} rows={rows.map(line)} drawn={g.active ? <GroupedRows state={g} rowOf={line} /> : undefined}><table>
        <thead>
          <tr>
            <th>Item</th>
            <th className="num">Qty</th>
            {withCost && <th className="num">At buying price</th>}
            {withSales && <th className="num">At selling price</th>}
            {withProfit && <th className="num">Expected profit</th>}
            {withProfit && <th className="num">Profit %</th>}
          </tr>
        </thead>
        {g.active ? <GroupedBodies state={g} colSpan={columns} renderRow={row} /> : <tbody>{rows.map(row)}</tbody>}
      </table></WideTable>
    </>
  );
}

/** Every branch's totals side by side: what the owner reads first in All branches (#144). */
export function BranchTotals({ valuation, nameOf }: { valuation: Valuation; nameOf: (id: string | undefined) => string }) {
  const branches = valuation.branches ?? [];
  if (branches.length === 0) return null;
  return (
    <>
      <h2>By branch</h2>
      <SummaryRows label="Branch" {...columnsOf([valuation, ...branches])} rows={branches.map((b) => ({ key: b.branch_id ?? '', name: nameOf(b.branch_id), sums: sumsOf(b) }))} />
      {/* The figure under it says which shops: the ones the answer counted, not the choice at the top (issue #1401). */}
      <h2>Together</h2>
    </>
  );
}

export function ValuationPage() {
  const { all, branchId } = useBranchView();
  // ADR-041 amendment (issue #1582): a closed shop is left out of the stock totals unless Show closed shops is on.
  const [showClosed, setShowClosed] = useState(false);
  const includeClosed = all && showClosed;
  const valuation = useQuery({
    queryKey: ['retail', 'valuation', all ? 'all' : branchId, includeClosed],
    queryFn: () => retail.valuation({ branchId: all ? undefined : (branchId ?? ''), includeClosed }),
    enabled: all || branchId !== null,
  });
  const hidden = valuation.data?.closed_branches ?? 0;
  // A closed shop shown is not in me.branches, so the answer's own names come first, flagged (closed).
  const nameOf = useReportBranchName(valuation.data?.branches);
  return (
    // Issue #1889: the By item view of What my stock is worth.
    <Gate screen="valuation" title="What my stock is worth" head={<ViewPick views={WORTH_VIEWS} now="item" />}>
      {!all && branchId === null ? <BranchRequired permissions={needsOf('valuation')} /> : (
        <>
          {/* The key figure carries valuation-total once loaded; until then the skeleton holds its place for the tour. */}
          {valuation.isPending && <div data-tour="valuation-total"><SkeletonList label="Loading stock value" /></div>}
          {/* Issue #1311 (ADR-196): Export takes the shop on screen, and closed shops only while they are shown (issue #1582); cost only where this person may see it. */}
          <ExportButton exportKey="retail.export.valuation" what={`the stock value on screen, every item${all && !showClosed && hidden > 0 ? ', without closed shops' : ''}`} params={{ branch_id: !all && branchId ? [branchId] : undefined, include_closed: includeClosed ? 'yes' : undefined }} />
          {all && (showClosed || hidden > 0) && (
            <ListSwitches>
              <SettingRow type="switch" title="Show closed shops" hint={showClosed ? undefined : `${hidden} closed ${hidden === 1 ? 'shop' : 'shops'} with stock left out`} checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} />
            </ListSwitches>
          )}
          <div data-tour="valuation-figures">
          <Problem error={valuation.error} />
          {valuation.data && (
            <>
              {all && <BranchTotals valuation={valuation.data} nameOf={nameOf} />}
              <ValuationTable valuation={valuation.data} nameOf={all ? nameOf : undefined} />
            </>
          )}
          </div>
        </>
      )}
    </Gate>
  );
}

type Figures = { sold: number; received: number; sales: number; cost: number; usage: number; bad: number; difference: number; profit: number };
const add = (to: Figures, r: DailyProfitRow): Figures => ({
  sold: to.sold + (r.sold_minor ?? 0),
  received: to.received + (r.received_minor ?? 0),
  sales: to.sales + (r.sales_minor ?? 0), cost: to.cost + (r.cost_of_sales_minor ?? 0), usage: to.usage + (r.usage_cost_minor ?? 0), bad: to.bad + (r.bad_debt_minor ?? 0), difference: to.difference + (r.stocktake_difference_minor ?? 0), profit: to.profit + (r.profit_minor ?? 0),
});
const none = (): Figures => ({ sold: 0, received: 0, sales: 0, cost: 0, usage: 0, bad: 0, difference: 0, profit: 0 });

function FiguresTable({ label, rows, onPayment }: { label: string; rows: { key: string; name: string; f: Figures }[]; onPayment?: boolean }) {
  // Debts written off (ADR-043) get a column only once there is one, so a shop that never writes a debt off sees no new column.
  const withBad = rows.some((r) => r.f.bad !== 0);
  // On a phone a row is its profit with the sales under it, and what the profit is made of opens in place (issue #1810).
  const phone = useIsPhone();
  // Issue #1410: on a phone a figure of UGX 0 is left out of the lines under the name, and so is a row with nothing in it.
  const empty = (f: Figures) => Object.values(f).every((minor) => minor === 0);
  const shown = phone ? rows.filter((r) => !empty(r.f)) : rows;
  const left = rows.length - shown.length;
  const lines = (f: Figures) => [
    onPayment && { word: 'Sold', minor: f.sold }, onPayment && { word: 'Counted for profit', minor: f.sales }, { word: 'Cost', minor: f.cost }, { word: 'Usage', minor: f.usage }, { word: 'Debts written off', minor: f.bad }, { word: 'Stock count difference', minor: f.difference },
  ].filter((l): l is { word: string; minor: number } => l !== false && l !== undefined && l.minor !== 0);
  const quiet = left > 0 && <p className="hint">Nothing sold or spent {label === 'Day' ? `on ${left === 1 ? '1 of these days' : `${left} of these days`}` : `at ${left === 1 ? '1 branch' : `${left} branches`}`}.</p>;
  if (shown.length === 0) return quiet || null;
  return (
    <>
    <WideTable label={label} heads={[label, 'Profit']} rows={shown.map(({ key, name, f }) => {
      const made = lines(f);
      return {
        key,
        title: name,
        note: f.profit < 0 ? 'Loss' : undefined,
        amount: money(f.profit),
        state: onPayment ? `Received ${money(f.received)}` : `Sales ${money(f.sales)}`,
        parts: made.length > 0 ? made.map((l): [string, string] => [l.word, money(l.minor)]) : undefined,
      };
    })}><table>
      <thead>
        <tr>
          <th>{label}</th>
          {onPayment && <th className="num">Sold</th>}
          {onPayment && <th className="num">Received</th>}
          <th className="num">{onPayment ? 'Counted for profit' : 'Sales'}</th>
          <th className="num">Cost of goods sold</th>
          <th className="num">Usage</th>
          {withBad && <th className="num">Debts<br />written off</th>}
          <th className="num">Stock count<br />difference</th>
          <th className="num">Profit</th>
        </tr>
      </thead>
      <tbody>
        {shown.map(({ key, name, f }) => (
          <tr key={key}>
            <td>{name}</td>
            {onPayment && <td className="num">{money(f.sold)}</td>}
            {onPayment && <td className="num">{money(f.received)}</td>}
            <td className="num">{money(f.sales)}</td>
            <td className="num">{money(f.cost)}</td>
            <td className="num">{money(f.usage)}</td>
            {withBad && <td className="num">{money(f.bad)}</td>}
            <td className="num">{money(f.difference)}</td>
            <td className="num"><Amounts>{money(f.profit)}</Amounts>{f.profit < 0 ? ' (loss)' : ''}</td>
          </tr>
        ))}
      </tbody>
    </table></WideTable>
    {quiet}
    </>
  );
}

/**
 * The profit report. With `nameOf` (All branches) the report is shown per branch and then per day over
 * every branch, so the total is the sum of the branch lines above it (#144).
 */
export function ProfitTable({ report, nameOf }: { report: DailyProfit; nameOf?: (id: string | undefined) => string }) {
  const rows = report.rows ?? [];
  const byDay = new Map<string, Figures>();
  const byBranch = new Map<string, Figures>();
  for (const r of rows) {
    byDay.set(r.date ?? '', add(byDay.get(r.date ?? '') ?? none(), r));
    byBranch.set(r.branch_id ?? '', add(byBranch.get(r.branch_id ?? '') ?? none(), r));
  }
  const days = [...byDay.entries()].sort(([x], [y]) => x.localeCompare(y)).map(([date, f]) => ({ key: date, name: showDate(date), f }));
  // ADR-043: with credit sales counted when the buyer pays, Sales becomes Received (money collected) and the profit is that of
  // the money received; what was sold, and what is still owed, come beside it.
  const onPayment = report.credit_sale_recognition === 'on_payment';
  // Credit sales made before the rule started were counted at the sale; they are part of the profit but nobody has paid them yet.
  const atSale = report.counted_at_sale_minor ?? 0;
  return (
    <>
      <KeyFigure label={onPayment && atSale === 0 ? 'Profit from money received, for the period' : 'Profit for the period'} covers={<Covers of={report.covers} days={showRange(report.from ?? '', report.to ?? '')} />} value={money(report.profit_minor ?? 0)} />
      <p><ToSales>See the sales behind it</ToSales></p>
      {onPayment && <Covers of={report.covers} days={showRange(report.from ?? '', report.to ?? '')} />}
      {onPayment && (
        <ul className="an-stats" data-testid="credit-recognition-summary">
          <li className="an-stat"><span className="an-stat-label">Sold</span><strong className="an-stat-value num"><Amounts>{money(report.sold_minor ?? 0)}</Amounts></strong><span className="hint">Everything sold, credit included</span></li>
          <li className="an-stat"><span className="an-stat-label">Received</span><strong className="an-stat-value num"><Amounts>{money(report.received_minor ?? 0)}</Amounts></strong><span className="hint">Money collected, including payments on earlier credit sales</span></li>
          {atSale !== 0 && <li className="an-stat"><span className="an-stat-label">Net credit profit counted at the sale</span><strong className="an-stat-value num"><Amounts>{money(atSale)}</Amounts></strong><span className="hint">From credit made before the rule started, after returns. In the profit, not taken off Received</span></li>}
          <li className="an-stat"><span className="an-stat-label">Still on credit</span><strong className="an-stat-value num"><Amounts>{money(report.on_credit_minor ?? 0)}</Amounts></strong><span className="hint">Not paid yet when these figures were read, whatever the days above; not counted as profit. Credit sales from before the rule started are not in it</span></li>
        </ul>
      )}
      {nameOf && (
        <>
          <h2>By branch</h2>
          <FiguresTable label="Branch" onPayment={onPayment} rows={[...byBranch.entries()].map(([id, f]) => ({ key: id, name: nameOf(id), f }))} />
          <h2>By day</h2>
        </>
      )}
      <FiguresTable label="Day" onPayment={onPayment} rows={days} />
      {onPayment && <Hint>A credit sale counts on the day the buyer pays, with its share of the profit. A part payment gives part of the profit. Savings use this profit.</Hint>}
      {report.credit_recognition_starts_on && (
        <p className="hint" data-testid="credit-starts-on">
          {onPayment
            ? `Credit sales entered and dated before ${showDate(report.credit_recognition_starts_on)} count as they did, on the day of the sale.`
            : `From ${showDate(report.credit_recognition_starts_on)}, credit sales will count when the buyer pays.`}
        </p>
      )}
      <Hint>Usage and damage reports count here. A debt written off is a loss on the day it was written off. The stock count difference is the value of what a count found missing (a minus) or extra (a plus), at cost, on the day the count was committed.</Hint>
    </>
  );
}

/**
 * Issue #1161 (ADR-174): items sold with no buying price count their whole price as profit, so the report names them, tinted,
 * with how many and for how much, instead of costing them at 0 in silence.
 */
/** Review of #1163: the server names at most this many items, most sold first (ReportsRepository.SOLD_WITHOUT_COST_LIMIT). */
export const SOLD_WITHOUT_COST_LIMIT = 50;

export function SoldWithoutCost({ report }: { report: DailyProfit }) {
  const items = report.sold_without_cost ?? [];
  if (items.length === 0) return null;
  // A full list may hide more: it is said as at least that many, never as the total.
  const many = items.length >= SOLD_WITHOUT_COST_LIMIT ? `At least ${items.length} items were` : `${items.length} ${items.length === 1 ? 'item was' : 'items were'}`;
  return (
    <div role="note" className="alert alert-warning stack" data-testid="profit-no-cost">
      <p>{`${many} sold with no buying price, so their whole price counts as profit. Add the buying price on Items.`}</p>
      {items.length >= SOLD_WITHOUT_COST_LIMIT && <p className="hint" data-testid="profit-no-cost-more">{`The ${SOLD_WITHOUT_COST_LIMIT} sold for the most are listed.`}</p>}
      <ul>
        {items.map((i) => (
          <li key={i.product_id}>{i.description} ({i.code}): <span className="num">{showQty(i.qty ?? '0')}</span> sold for <span className="num"><Amounts>{money(i.sales_minor ?? 0)}</Amounts></span></li>
        ))}
      </ul>
    </div>
  );
}

export function ProfitPage() {
  const { all, branchId } = useBranchView();
  // The last seven days in the business's timezone, the server's own business date (#112 item 9).
  const [to, setTo] = useState(() => businessToday());
  const [from, setFrom] = useState(() => lastDays(7).from);
  const profit = useQuery({
    queryKey: ['retail', 'profit', all ? 'all' : branchId, from, to],
    queryFn: () => retail.dailyProfit({ branchId: all ? undefined : (branchId ?? ''), from, to }),
    enabled: (all || branchId !== null) && from <= to,
  });
  // Issue #1582: each row names its own shop, a closed one too.
  const nameOf = useReportBranchName(profit.data?.rows);
  const offline = useReportOffline();
  const phone = useIsPhone();
  const show = (range: { from: string; to: string }) => { setFrom(range.from); setTo(range.to); };
  return (
    <Gate screen="profit" title="Daily profit" head={(all || branchId !== null) && <><PeriodButton from={from} to={to} onChange={show} named="Last 7 days" tour="profit-range" />{!phone && <ReportToolsSlot />}</>}>
      <SavedReportNotice report="profit" />
      {!all && branchId === null ? <BranchRequired permissions={needsOf('profit')} /> : (
        <>
          {from > to && <p role="alert" className="rt-flag">The start date must not be after the end date.</p>}
          {/* Issue #1311 (ADR-196): Export takes the days and the shop on screen. */}
          {from <= to && <ExportButton exportKey="retail.export.daily_profit" what="the daily profit on screen" params={{ branch_id: !all && branchId ? [branchId] : undefined, from, to }} />}
          <div data-tour="profit-figures">
          {nothingSaved(profit, offline, from <= to) ? <NothingSaved /> : (
            <>
              {profit.isPending && from <= to && <SkeletonList label="Loading profit" />}
              <Problem error={shownError(profit)} />
            </>
          )}
          {profit.data && <ProfitTable report={profit.data} nameOf={all ? nameOf : undefined} />}
          {profit.data && <SoldWithoutCost report={profit.data} />}
          </div>
        </>
      )}
    </Gate>
  );
}

export const ValuationRoute = createLazyRoute('/staff/retail/evaluation/items')({ component: ValuationPage });
export const Route = createLazyRoute('/staff/retail/profit')({ component: ProfitPage });
