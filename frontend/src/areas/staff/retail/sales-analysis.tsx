import { useQuery } from '@tanstack/react-query';
import { ExportButton } from '../../../app/ui/ExportButton';
import { createLazyRoute } from '@tanstack/react-router';
import { useState } from 'react';
import { retailAnalytics, type AnalysisRow, type SalesAnalysis, type SoldAs, type StockedItem } from '../../../api/retail-analytics';
import { SkeletonList } from '../../../components/states';
import { Bars, Choice, Empty, MAX_RANGE_DAYS, Section, Sparkline, ToSales, ToStock, moneyOrNone, percentOrNone, rangeProblem } from './analytics-ui';
import { qtyWords } from './units-state';
import { Gate, Problem, money, useBranchView, useIsPhone } from './ui';
import { Hint } from '../../../app/ui/Hint';
import { NothingSaved, SavedReportNotice, nothingSaved, shownError, useReportOffline } from '../../../offline/saved-report';
import { ReportViewSwitch, ShopRail, chosenUnder, reportShops, shopsWithFigures, type FiguresState, type FoundFigures, type ReportView } from './shop-rail';
import { ReportToolsSlot, showRange } from '../../../app/ui/PeriodPicker';
import { ListFilter } from '../../../app/ui/ListHeader';
import { KeyFigure, KeyFigureRow } from '../../../app/ui/KeyFigure';
import { NothingIn, PeriodButton } from '../../../app/ui/ReportHead';
import { useRemembered, useReportDays } from './remembered';
import { showDate } from './maths';
import { useStaff } from '../context';
import { Covers } from '../covers';
import { ALL_SELLERS } from './permissions';
import { Segmented } from '../../../app/ui/Segmented';
import { FoldedRow, FoldedRows } from '../../../app/ui/FoldedRow';
import { ItemByShopReport } from './item-by-shop';
import { salesWord } from './sales-grouped-state';
import { BothKinds } from './sold-as';
import { Amounts } from '../../../components/Amounts';

// Sales analysis (issue #149, step 1): totals over time and by branch, category, item and seller for a
// date range, the top ten as bars, and the stock that does not move. Profit columns exist only when the
// server sent them (retail.profit.read in every branch reported). Issue #975: a Cash or Profit switch picks which of the two the
// tables lead with, and with All branches at the top a shop list narrows the whole report to one shop.

const GROUPS = [{ value: 'day', label: 'By day' }, { value: 'week', label: 'By week' }, { value: 'month', label: 'By month' }] as const;
const TOPS = [5, 10, 20, 50].map((n) => ({ value: n, label: `Top ${n}` }));
const VIEWS: { value: ReportView }[] = [{ value: 'cash' }, { value: 'profit' }];
const SLOW = [7, 14, 30, 60, 90, 180].map((n) => ({ value: n, label: `${n} days` }));

/**
 * Rows of one dimension as a compact table; qty and code go under the name on a phone. `profit`: the profit view (issue #975),
 * where Profit and Margin are columns and, on a phone, Profit is the one figure column with the sales under it.
 */
function RowsTable({ title, rows, profit }: { title: string; rows: AnalysisRow[]; profit: boolean }) {
  const phone = useIsPhone();
  if (rows.length === 0) return <Empty />;
  if (profit && phone) {
    return (
      <div className="table-wrap" tabIndex={0}><table>
        <thead><tr><th>{title}</th><th className="num">Profit</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id ?? r.label}>
              <td>
                {title === 'Item' || title === 'Branch' ? <ToStock {...(title === 'Item' ? { item: r.id } : { branch: r.id })}>{r.label ?? 'Unknown'}</ToStock> : (r.label ?? 'Unknown')}
                <br /><span className="hint">{qtyWords(r.qty ?? '0', r.unit)} sold{r.margin_bp !== undefined && r.margin_bp !== null ? `, margin ${percentOrNone(r.margin_bp)}` : ''}</span>
              </td>
              <td className="num">
                <Amounts>{moneyOrNone(r.gross_profit_minor)}</Amounts>
                <br /><span className="hint">sales <Amounts>{money(r.sales_minor ?? 0)}</Amounts></span>
              </td>
            </tr>
          ))}
        </tbody>
      </table></div>
    );
  }
  return (
    <div className="table-wrap" tabIndex={0}><table>
      <thead>
        <tr>
          <th>{title}</th>
          {!phone && <th className="num">Sold</th>}
          <th className="num">Sales</th>
          {profit && !phone && <th className="num">Profit</th>}
          {profit && !phone && <th className="num">Margin</th>}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id ?? r.label}>
            <td>
              {title === 'Item' || title === 'Branch' ? <ToStock {...(title === 'Item' ? { item: r.id } : { branch: r.id })}>{r.label ?? 'Unknown'}</ToStock> : (r.label ?? 'Unknown')}
              {r.code && <><br /><span className="hint">{r.code}</span></>}
              {phone && <><br /><span className="hint">{qtyWords(r.qty ?? '0', r.unit)} sold{profit && r.margin_bp !== undefined && r.margin_bp !== null ? `, margin ${percentOrNone(r.margin_bp)}` : ''}</span></>}
            </td>
            {!phone && <td className="num">{qtyWords(r.qty ?? '0', r.unit)}</td>}
            <td className="num">
              <Amounts>{money(r.sales_minor ?? 0)}</Amounts>
              {phone && profit && r.gross_profit_minor !== undefined && <><br /><span className="hint">profit <Amounts>{money(r.gross_profit_minor)}</Amounts></span></>}
            </td>
            {profit && !phone && <td className="num">{moneyOrNone(r.gross_profit_minor)}</td>}
            {profit && !phone && <td className="num">{percentOrNone(r.margin_bp)}</td>}
          </tr>
        ))}
      </tbody>
    </table></div>
  );
}

function Stocked({ items, total, empty }: { items: StockedItem[]; total: number; empty: string }) {
  if (items.length === 0) return <Empty>{empty}</Empty>;
  return (
    <>
      <div className="table-wrap" tabIndex={0}><table>
        <thead><tr><th>Item</th><th className="num">In stock</th><th className="num">At selling price</th></tr></thead>
        <tbody>
          {items.map((i) => (
            <tr key={i.product_id}>
              <td><ToStock item={i.product_id}>{i.description}</ToStock><br /><span className="hint">{i.code}</span></td>
              <td className="num">{qtyWords(i.qty_on_hand ?? '0', i.unit)}</td>
              <td className="num">{i.stock_at_price_minor !== undefined ? money(i.stock_at_price_minor) : ''}</td>
            </tr>
          ))}
        </tbody>
      </table></div>
      {total > items.length && <p className="hint">Showing {items.length} of {total}. Raise the Top number to see more.</p>}
    </>
  );
}

/**
 * Retail and each price list used (issue #1817, ADR-255), a row that opens to the items sold that way. The server sends them only when
 * something was sold at a price list in these days, and they add up to the totals above, goods taken back included.
 */
function SoldAsRows({ groups, total, profit }: { groups: SoldAs[]; total: number; profit: boolean }) {
  return (
    <Section title="Sold as">
      <FoldedRows label="Sold as">
        {groups.map((g) => {
          const items = g.items ?? [];
          const count = salesWord(g.sale_count ?? 0);
          return (
            <FoldedRow
              key={g.price_list_id ?? 'retail'} label={g.label ?? 'Unknown'} value={profit ? `Profit ${moneyOrNone(g.gross_profit_minor)}` : money(g.sales_minor ?? 0)}
              meta={profit ? `${count} for ${money(g.sales_minor ?? 0)}${percentOrNone(g.margin_bp) ? `, margin ${percentOrNone(g.margin_bp)}` : ''}` : count}
            >
              <RowsTable title="Item" rows={items} profit={profit} />
              {(g.items_total ?? 0) > items.length && <p className="hint">Showing {items.length} of {g.items_total}. Raise Rows to show to see more.</p>}
            </FoldedRow>
          );
        })}
      </FoldedRows>
      <BothKinds rows={groups.map((g) => g.sale_count)} total={total} />
    </Section>
  );
}

const ITEM_VIEWS = [{ value: 'list', label: 'List' }, { value: 'shops', label: 'Shops as columns' }] as const;

export function SalesAnalysisView({ data, view = 'profit', itemsByShop }: {
  data: SalesAnalysis;
  /** Issue #975: which figures lead; profit shows only when the server sent it. */
  view?: ReportView;
  /** Issue #1275: the period and shop of the report, for its Shops as columns view of By item; absent, only the list (a saved copy). */
  itemsByShop?: { from: string; to: string; branchId?: string };
}) {
  const phone = useIsPhone();
  const [itemView, setItemView] = useState<'list' | 'shops'>('list');
  const profit = data.profit_visible === true && view === 'profit';
  const totals = data.totals ?? { sales_minor: 0, sale_count: 0 };
  const series = data.series ?? [];
  const periodName = data.group === 'month' ? 'Month from' : data.group === 'week' ? 'Week from' : 'Day';
  const covers = <Covers of={data.covers} days={showRange(data.from ?? '', data.to ?? '')} />;
  // On a phone a part with nothing in it is a name in one line at the end, never a heading and an empty box (issue #1410).
  const shown = (rows: readonly unknown[] | undefined) => !phone || (rows ?? []).length > 0;
  return (
    <>
      {phone ? (
        <>
          <KeyFigure label="Sales" covers={covers} long={money(totals.sales_minor ?? 0).length > 15} value={<ToSales><Amounts>{money(totals.sales_minor ?? 0)}</Amounts></ToSales>}>
            <KeyFigureRow label="Number of sales" value={<ToSales>{totals.sale_count ?? 0}</ToSales>} />
            {profit && <KeyFigureRow label="Profit" value={moneyOrNone(totals.gross_profit_minor)} />}
            {profit && <KeyFigureRow label="Margin (profit over sales)" value={percentOrNone(totals.margin_bp) || 'n/a'} />}
          </KeyFigure>
        </>
      ) : (
        <>
      {covers}
      <div className="table-wrap"><table>
        <tbody>
          <tr><td>Sales</td><td className="num"><ToSales><Amounts>{money(totals.sales_minor ?? 0)}</Amounts></ToSales></td></tr>
          <tr><td>Number of sales</td><td className="num"><ToSales>{totals.sale_count ?? 0}</ToSales></td></tr>
          {profit && <tr><td>Profit</td><td className="num">{moneyOrNone(totals.gross_profit_minor)}</td></tr>}
          {profit && <tr><td>Margin (profit over sales)</td><td className="num">{percentOrNone(totals.margin_bp)}</td></tr>}
        </tbody>
      </table></div>
        </>
      )}
      {profit && <Hint>Profit here is sales less the cost the items had when they were sold. Usage, damage and stock count differences are in Daily profit.</Hint>}

      {(data.sold_as ?? []).length > 0 && <SoldAsRows groups={data.sold_as ?? []} total={totals.sale_count ?? 0} profit={profit} />}

      {shown(series) && <Section title="Over time">
        {series.length === 0 ? <Empty /> : (
          <>
            <Sparkline points={series.map((p) => p.sales_minor ?? 0)} label={`Sales by ${data.group ?? 'day'}, ${money(totals.sales_minor ?? 0)} in all`} />
            <div className="table-wrap" tabIndex={0}><table>
              <thead><tr><th>{periodName}</th>{!phone && <th className="num">Number</th>}<th className="num">Sales</th>{profit && <th className="num">Profit</th>}</tr></thead>
              <tbody>
                {series.map((p) => (
                  <tr key={p.period_start}>
                    <td>{showDate(p.period_start)}{phone && <><br /><span className="hint">{p.sale_count} {p.sale_count === 1 ? 'sale' : 'sales'}</span></>}</td>
                    {!phone && <td className="num">{p.sale_count}</td>}
                    <td className="num">{money(p.sales_minor ?? 0)}</td>
                    {profit && <td className="num">{moneyOrNone(p.gross_profit_minor)}</td>}
                  </tr>
                ))}
              </tbody>
            </table></div>
          </>
        )}
      </Section>}

      {shown(data.by_product) && <Section title="Best sellers by sales" hint="The top items by money taken.">
        {(data.by_product ?? []).length === 0 ? <Empty /> : (
          <Bars label="Top items by sales" rows={(data.by_product ?? []).slice(0, 10).map((r) => ({ key: r.id ?? '', name: r.label ?? '', value: r.sales_minor ?? 0, text: money(r.sales_minor ?? 0) }))} />
        )}
      </Section>}
      {shown(data.by_product) && <Section title="By item">
        {itemsByShop && <Segmented label="Show the items as" options={[...ITEM_VIEWS]} value={itemView} onChange={setItemView} />}
        {itemsByShop && itemView === 'shops' ? <ItemByShopReport {...itemsByShop} /> : <RowsTable title="Item" rows={data.by_product ?? []} profit={profit} />}
      </Section>}
      {shown(data.top_by_quantity) && <Section title="Best sellers by quantity"><RowsTable title="Item" rows={data.top_by_quantity ?? []} profit={profit} /></Section>}
      {/* by_branch lists every shop for the shop list (issue #975); the table keeps the Rows to show number, as before. */}
      {shown(data.by_branch) && <Section title="By branch"><RowsTable title="Branch" rows={(data.by_branch ?? []).slice(0, data.top ?? 10)} profit={profit} /></Section>}
      {shown(data.by_category) && <Section title="By category"><RowsTable title="Category" rows={data.by_category ?? []} profit={profit} /></Section>}
      {shown(data.by_seller) && <Section title="By seller"><RowsTable title="Seller" rows={data.by_seller ?? []} profit={profit} /></Section>}

      {data.slow_movers !== undefined && shown(data.slow_movers) && (
        <Section title={`Slow movers: no sale in ${data.slow_days} days`} hint="Items you hold stock of that have not sold lately. Counted back from today, whatever the dates above.">
          <Stocked items={data.slow_movers ?? []} total={data.slow_movers_total ?? 0} empty="Every item in stock has sold lately." />
        </Section>
      )}
      {data.no_sales !== undefined && shown(data.no_sales) && (
        <Section title="No sales at all in this range" hint="Active items with no sale between the two dates, with what is in stock.">
          <Stocked items={data.no_sales ?? []} total={data.no_sales_total ?? 0} empty="Every active item sold at least once." />
        </Section>
      )}
      <NothingIn parts={[
        !shown(data.by_product) && 'sales in these days',
        data.slow_movers !== undefined && !shown(data.slow_movers) && `items with no sale in ${data.slow_days} days`,
        data.no_sales !== undefined && !shown(data.no_sales) && 'items that did not sell in these days',
      ]} />
    </>
  );
}

export function SalesAnalysisPage() {
  const { all, branchId } = useBranchView();
  const { me } = useStaff();
  // The shop is kept with the top bar's choice it was made under, so a change of branch up there starts on All again.
  const key = all ? 'all' : (branchId ?? '');
  const [shopPick, setShopPick] = useState<{ key: string; id: string | null }>({ key, id: null });
  const shop = chosenUnder(shopPick, key);
  // Profit first, as the report showed its Profit and Margin columns before the switch (review of #979); Cash is one tap away.
  const [view, setView] = useRemembered<ReportView>('analysis.view', 'profit', VIEWS);
  const phone = useIsPhone();
  const days = useReportDays('analysis', 'Last 30 days');
  const { from, to } = days;
  const [group, setGroup] = useRemembered<'day' | 'week' | 'month'>('analysis.group', 'day', GROUPS);
  const [top, setTop] = useRemembered('analysis.top', 10, TOPS);
  const [slowDays, setSlowDays] = useRemembered('analysis.slow', 30, SLOW);
  const problem = rangeProblem(from, to);
  const analysis = useQuery({
    queryKey: ['retail', 'sales-analysis', all ? 'all' : branchId, from, to, group, top, slowDays],
    queryFn: () => retailAnalytics.salesAnalysis({ branchId: all ? undefined : (branchId ?? ''), from, to, group, top, slowDays }),
    enabled: !problem && (all || branchId !== null),
  });
  const offline = useReportOffline();
  // Issue #975: one shop of the list is the same report asked for that shop; the list itself keeps the whole business's figures.
  const oneShop = useQuery({
    queryKey: ['retail', 'sales-analysis', shop, from, to, group, top, slowDays],
    queryFn: () => retailAnalytics.salesAnalysis({ branchId: shop ?? '', from, to, group, top, slowDays }),
    enabled: !problem && all && shop !== null,
  });
  const shown = all && shop !== null ? oneShop : analysis;
  // The switch shows where profit can show: for the whole business, or for the one shop shown when only it carries profit.
  const profitVisible = analysis.data?.profit_visible === true || (shop !== null && oneShop.data?.profit_visible === true);
  const found: FoundFigures = new Map((analysis.data?.by_branch ?? []).map((r) => [r.id ?? '', { name: r.label, salesMinor: r.sales_minor ?? 0, profitMinor: r.gross_profit_minor }]));
  // Amounts only once the whole report is in (review of #979): never UGX 0 while it loads, nor after it failed.
  const shopsState: FiguresState = offline && !analysis.data ? 'unsaved' : analysis.isError ? 'failed' : analysis.data ? 'ready' : 'loading';
  // The shops the analysis reads (retail.sale.read and every seller's sales), never every branch of the session.
  const shops = shopsWithFigures(reportShops(me, ['retail.sale.read', ALL_SELLERS], found), found, analysis.data?.profit_visible === true);
  const results = (
    <div data-tour="analysis-results">
      {nothingSaved(shown, offline, !problem && (all || branchId !== null)) ? <NothingSaved /> : (
        <>
          {shown.isPending && !problem && <SkeletonList label="Loading sales analysis" />}
          <Problem error={shownError(shown)} />
        </>
      )}
      {shown.data && <SalesAnalysisView data={shown.data} view={view} itemsByShop={offline ? undefined : { from, to, branchId: all ? (shop ?? undefined) : (branchId ?? undefined) }} />}
    </div>
  );
  const choices = (
    <>
      <Choice id="an-group" label="Group the days" value={group} options={[...GROUPS]} onChange={setGroup} />
      <Choice id="an-top" label="Rows to show" value={top} options={TOPS} onChange={setTop} />
      <Choice id="an-slow" label="Slow means no sale in" value={slowDays} options={SLOW} onChange={setSlowDays} />
    </>
  );
  // On a phone the shop is the one at the top or, with every shop there, one of these, each with its total.
  const inSheet = phone && (
    <>
      {profitVisible && <ReportViewSwitch view={view} onChange={setView} />}
      {all && <ShopRail shops={shops} view={profitVisible ? view : 'cash'} state={shopsState} chosen={shop} onChoose={(id) => setShopPick({ key, id })}>{null}</ShopRail>}
      {choices}
    </>
  );
  const on = Number(profitVisible && view !== 'profit') + Number(all && shop !== null) + Number(group !== 'day') + Number(top !== 10) + Number(slowDays !== 30);
  const clear = () => { setView('profit'); setShopPick({ key, id: null }); setGroup('day'); setTop(10); setSlowDays(30); };
  const head = (
    <>
      <PeriodButton from={from} to={to} onChange={days.set} named={days.name} maxDays={MAX_RANGE_DAYS} tour="analysis-range" />
      {!phone ? <ReportToolsSlot /> : <ListFilter tour="analysis-options shop-rail" on={on} done="Show the sales" onClear={clear}>{inSheet}</ListFilter>}
    </>
  );
  return (
    <Gate screen="salesAnalysis" title="Sales analysis" head={head}>
      <SavedReportNotice report="analysis" />
      {!phone && <div className="rt-row" data-tour="analysis-options">{choices}</div>}
      {/* Issue #1243 slice 2 (ADR-196): Export takes the days, shop and grouping on screen, every row, not only the top ones. */}
      <ExportButton exportKey="retail.export.sales_analysis" what="the sales analysis on screen" params={{ branch_id: all ? (shop ? [shop] : undefined) : (branchId ? [branchId] : undefined), from, to, group, slow_days: slowDays }} />
      {!phone && profitVisible && <ReportViewSwitch view={view} onChange={setView} />}
      {all && !phone ? <ShopRail shops={shops} view={profitVisible ? view : 'cash'} state={shopsState} chosen={shop} onChoose={(id) => setShopPick({ key, id })}>{results}</ShopRail> : results}
    </Gate>
  );
}

export const Route = createLazyRoute('/staff/retail/sales-analysis')({ component: SalesAnalysisPage });
