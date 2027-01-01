import { useQuery } from '@tanstack/react-query';
import { Navigate, createLazyRoute } from '@tanstack/react-router';
import { useId, useState, type ReactNode } from 'react';
import { businessToday } from '../../../api/retail';
import { retailAnalytics, type Evaluation } from '../../../api/retail-analytics';
import { SkeletonList } from '../../../components/states';
import { presetRange, showRange } from '../../../app/ui/PeriodPicker';
import { PageDays } from '../../../app/ui/ReportHead';
import { Choice, Empty, MAX_RANGE_DAYS, ToItems, ToStock, percentOrNone } from './analytics-ui';
import { qtyWords } from './units-state';
import { Gate, Problem, money, useReportBranchName } from './ui';
import { useStaff } from '../context';
import { Covers, useSaysCovers } from '../covers';
import type { FiguresCover } from '../covers-words';
import { WORDS } from '../../../app/glossary';
import { LeakageCard } from './leakage-card';
import { useAddressText } from '../../../app/back';
import { ProfitDrill, isBasis, type Basis } from './profit-drill';
import { canUse, profitInEveryShop } from './permissions';
import { ExplainProfit } from './explain-profit';
import { ItemByShopReport } from './item-by-shop';
import { Amounts } from '../../../components/Amounts';
import { WideTable } from '../../../app/ui/PhoneRows';
import { ViewPick, WORTH_VIEWS } from './page-views';

// Business evaluation (issue #149, step 5; summary first, issue #1248 and ADR-198). The top is one card per shop and one for the
// shops together, each in two blocks: Made so far (profit in the chosen period, today and a day over the last 30 days), then If you
// sell today's stock (You paid, You can sell it for, and the profit expected with its % over cost), like the owner's old one-screen Stock
// valuation. The cards come from one light read (detail=false). The categories and items sit below them, closed: a shop's detail is
// read only when it is opened, and each category opens on its own, so the first screen is short and fast on a phone. Someone who
// reads profit in every shop always sees every shop and All shops together, whatever branch the header shows; a person whose
// retail.profit.read is kept to some branches sees only theirs, and the together card says Your shop, so it never reads as the
// whole business. A business of one shop gets one card.
// Issue #1582 (ADR-041 amendment): a closed shop keeps its card for what it made; its stock is in no figure, its card says so, and
// the together card says which shops its stock covers.
// Issue #1255 (ADR-194): under the cards, the profit drill (profit-drill.tsx), by year, month, week and day, gross or net, with
// its statement; each card's See it by year, month and day opens it on that card's shop (`?shop=`), the together card on all.
// Issue #1275 (ADR-197): Each item in each shop, the item by shop matrix for the same dates, every shop the person may read; it
// adds up every seller's sales, so it shows only for someone who may open Sales analysis, and stays away on a refusal (a person
// whose every-seller read covers only some shops).

const TOPS = [5, 10, 20, 50].map((n) => ({ value: n, label: `Top ${n} per category` }));

type Figures = {
  period?: { sales_minor?: number; profit_minor?: number };
  today?: { sales_minor?: number; profit_minor?: number };
  stock?: { at_cost_minor?: number; at_price_minor?: number; expected_profit_minor?: number; over_cost_bp?: number };
  run_rate?: { avg_daily_sales_minor?: number; avg_daily_profit_minor?: number; days_of_stock?: string; days_of_stock_capped?: boolean };
};

/** An amount with "(loss)" after a loss, so a minus is never told by colour alone. */
const profitWords = (minor: number) => `${money(minor)}${minor < 0 ? ' (loss)' : ''}`;

/** One card: Made so far first and largest, then If you sell today's stock (issue #1248). */
export function PlaceCard({ title, sub, figures, period, closed, stockCovers, onDrill }: { title: ReactNode; sub?: string; figures: Figures; period: string; /** A closed shop: its stock is left out (issue #1582). */ closed?: boolean; /** On the card of several shops: what its stock covers, which is not what its profit covers once a shop has closed. */ stockCovers?: FiguresCover; onDrill?: () => void }) {
  const id = useId();
  const stock = figures.stock ?? {};
  const over = percentOrNone(stock.over_cost_bp);
  return (
    <section className="ev-card" aria-labelledby={id} data-testid="ev-card">
      <h2 id={id} className="ev-card-title">{title}</h2>
      {sub && <p className="hint">{sub}</p>}
      <div className="ev-block">
        <h3 className="ev-block-title">Made so far</h3>
        <p className="hint ev-period">{period}</p>
        <p className="ev-hero num" aria-label={`Profit ${period}`}><Amounts>{profitWords(figures.period?.profit_minor ?? 0)}</Amounts></p>
        <dl className="ev-rows">
          <div className="ev-row"><dt>Today</dt><dd className="num"><Amounts>{profitWords(figures.today?.profit_minor ?? 0)}</Amounts></dd></div>
          <div className="ev-row"><dt>A day, last 30 days</dt><dd className="num"><Amounts>{profitWords(figures.run_rate?.avg_daily_profit_minor ?? 0)}</Amounts></dd></div>
        </dl>
        {onDrill && <button type="button" className="btn ev-drill" onClick={onDrill}>See it by year, month and day</button>}
      </div>
      <div className="ev-block">
        <h3 className="ev-block-title">If you sell today's stock</h3>
        {stockCovers && <p className="hint"><Covers of={stockCovers} days="as of today" /></p>}
        {closed ? <p className="hint">This shop is closed, so its stock is not counted.</p> : <dl className="ev-figures">
          <div className="ev-figure"><dt>{WORDS.youPaid}</dt><dd className="num"><Amounts>{money(stock.at_cost_minor ?? 0)}</Amounts></dd></div>
          <div className="ev-figure"><dt>{WORDS.youCanSellItFor}</dt><dd className="num"><Amounts>{money(stock.at_price_minor ?? 0)}</Amounts></dd></div>
          <div className="ev-figure">
            <dt>Expected profit</dt>
            <dd className="num"><Amounts>{profitWords(stock.expected_profit_minor ?? 0)}</Amounts></dd>
            <dd className="hint">{over ? `${over} over cost` : 'No cost to compare'}</dd>
          </div>
        </dl>}
      </div>
    </section>
  );
}

/**
 * The cards (issue #1248): every shop, then the shops together. A person kept to one shop gets one card, Your shop, with the
 * shop's name under it; kept to several, Your shops together closes the list. A business of one shop gets that shop's card alone.
 */
export function EvaluationCards({ data, nameOf, scoped, onDrill }: { data: Evaluation; nameOf: (id: string | undefined) => string; scoped: boolean; /** Opens the profit drill on a shop, or on all of them with ''. */ onDrill?: (shop: string) => void }) {
  const branches = data.branches ?? [];
  const period = showRange(data.from ?? '', data.to ?? '');
  if (branches.length === 0) return <Empty>No stock and no sales to evaluate.</Empty>;
  if (branches.length === 1) {
    // The card is that shop's, so it shows the shop's own figures.
    const shop = branches[0] ?? {};
    const title = scoped ? 'Your shop' : <ToStock branch={shop.branch_id}>{nameOf(shop.branch_id)}</ToStock>;
    return <div className="ev-cards"><PlaceCard title={title} sub={scoped ? nameOf(shop.branch_id) : undefined} figures={shop} period={period} closed={shop.closed} onDrill={onDrill && (() => onDrill(''))} /></div>;
  }
  return (
    <div className="ev-cards">
      {branches.map((b) => <PlaceCard key={b.branch_id} title={<ToStock branch={b.branch_id}>{nameOf(b.branch_id)}</ToStock>} figures={b} period={period} closed={b.closed} onDrill={onDrill && (() => onDrill(b.branch_id ?? ''))} />)}
      <PlaceCard title={scoped ? 'Your shops together' : 'All shops together'} figures={data.total ?? {}} period={period} stockCovers={data.stock_covers} onDrill={onDrill && (() => onDrill(''))} />
    </div>
  );
}

/** The category groups' header button (category-groups.tsx): 48px tall, a turning arrow, its state said by aria-expanded. */
function Opener({ open, onToggle, controls, children }: { open: boolean; onToggle: () => void; controls: string; children: ReactNode }) {
  return (
    <button type="button" className="cat-head" aria-expanded={open} aria-controls={controls} onClick={onToggle}>
      {children}
    </button>
  );
}

type Category = NonNullable<NonNullable<Evaluation['branches']>[number]['categories']>[number];

/** One category of a shop's detail: closed until tapped, then its items. */
export function CategoryDetail({ c }: { c: Category }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="ev-detail-sub">
      <Opener open={open} onToggle={() => setOpen(!open)} controls={id}>
        <span className="cat-name">{c.category}</span>
        <span className="cat-meta num"><Amounts>{money(c.stock?.expected_profit_minor ?? 0)}</Amounts> expected profit</span>
      </Opener>
      {open && (
        <div id={id}>
          <p className="hint">
            <ToItems category={c.category_id}>See these items</ToItems>. Profit in the period <Amounts>{money(c.period?.profit_minor ?? 0)}</Amounts>; you paid <Amounts>{money(c.stock?.at_cost_minor ?? 0)}</Amounts> for the stock and can sell it for <Amounts>{money(c.stock?.at_price_minor ?? 0)}</Amounts>; {percentOrNone(c.stock?.over_cost_bp) || 'n/a'} over cost.
          </p>
          <WideTable label={c.category ?? 'Items'} heads={['Item', 'Expected profit']} rows={(c.products ?? []).map((p) => ({
            key: p.product_id ?? '',
            title: <ToStock item={p.product_id}>{p.description}</ToStock>,
            note: `${p.code}, ${qtyWords(p.qty_on_hand ?? '0', p.unit)} in stock, ${percentOrNone(p.stock?.over_cost_bp) || 'n/a'} over cost`,
            amount: money(p.stock?.expected_profit_minor ?? 0),
            state: `So far ${money(p.period?.profit_minor ?? 0)}`,
          }))}><table>
            <thead>
              <tr>
                <th>Item</th>
                <th className="num">Profit</th>
                <th className="num">In stock</th>
                <th className="num">Expected profit</th>
                <th className="num">Over buying price</th>
              </tr>
            </thead>
            <tbody>
              {(c.products ?? []).map((p) => (
                <tr key={p.product_id}>
                  <td><ToStock item={p.product_id}>{p.description}</ToStock><br /><span className="hint">{p.code}</span></td>
                  <td className="num">{money(p.period?.profit_minor ?? 0)}</td>
                  <td className="num">{qtyWords(p.qty_on_hand ?? '0', p.unit)}</td>
                  <td className="num">{money(p.stock?.expected_profit_minor ?? 0)}</td>
                  <td className="num">{percentOrNone(p.stock?.over_cost_bp) || 'n/a'}</td>
                </tr>
              ))}
            </tbody>
          </table></WideTable>
          {(c.products_total ?? 0) > (c.products ?? []).length && <p className="hint">Showing {(c.products ?? []).length} of {c.products_total} items. Raise the Top number to see more.</p>}
        </div>
      )}
    </div>
  );
}

/** A shop's categories and items, read when the shop is opened (issue #1248). */
function ShopDetailBody({ branchId, from, to, top }: { branchId: string; from: string; to: string; top: number }) {
  const detail = useQuery({
    queryKey: ['retail', 'evaluation', 'detail', branchId, from, to, top],
    queryFn: () => retailAnalytics.evaluation({ branchId, from, to, top }),
  });
  const branch = detail.data?.branches?.find((b) => b.branch_id === branchId);
  const run = branch?.run_rate;
  return (
    <>
      {detail.isPending && <SkeletonList label="Loading the shop's categories" />}
      <Problem error={detail.error} />
      {detail.data && !branch && <Empty>No stock and no sales here.</Empty>}
      {branch && (
        <>
          <p className="hint">
            Sales a day over the last 30 days <Amounts>{money(run?.avg_daily_sales_minor ?? 0)}</Amounts>{branch.closed ? '. This shop is closed, so its stock is not counted.' : `; at that pace the stock lasts ${run?.days_of_stock ? `${run.days_of_stock_capped ? 'over ' : ''}${run.days_of_stock} days` : 'n/a'}.`}
          </p>
          {(branch.categories ?? []).map((c) => <CategoryDetail key={c.category_id} c={c} />)}
        </>
      )}
    </>
  );
}

/** One shop under Details: closed by default; its read starts when it is opened. */
export function ShopDetail({ branchId, name, from, to, top, atPrice, closed }: { branchId: string; name: string; from: string; to: string; top: number; atPrice: number; closed?: boolean }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="ev-detail">
      <Opener open={open} onToggle={() => setOpen(!open)} controls={id}>
        <span className="cat-name">{name}</span>
        <span className="cat-meta num">{closed ? 'stock not counted' : <>you can sell it for <Amounts>{money(atPrice)}</Amounts></>}</span>
      </Opener>
      {open && <div id={id}><ShopDetailBody branchId={branchId} from={from} to={to} top={top} /></div>}
    </div>
  );
}

export function EvaluationPage() {
  const { me } = useStaff();
  // The server keeps the report to the retail.profit.read scope, not the header's All branches, so only profit read in every
  // shop earns the word All (ADR-198 decision 2).
  const scoped = !profitInEveryShop(me);
  const [range, setRange] = useState(() => presetRange('month', businessToday()));
  const [top, setTop] = useState(10);
  const summary = useQuery({
    queryKey: ['retail', 'evaluation', 'summary', range.from, range.to],
    queryFn: () => retailAnalytics.evaluation({ from: range.from, to: range.to, top: 1, detail: false }),
  });
  const branches = summary.data?.branches ?? [];
  // A closed shop that sold in the days has a card and is not in me.branches: the answer names it (issue #1582).
  const nameOf = useReportBranchName(summary.data?.branches);
  useSaysCovers(summary.data?.covers);
  // The profit drill's shop and Gross | Net, in the address (ADR-159): Back undoes each, a reload keeps them.
  const [shop, setShop] = useAddressText<string>('shop', '');
  const [basis, setBasis] = useAddressText<Basis>('profit', 'net', isBasis);
  // One card is the whole of what the person reads: Your shop, or the one shop's own name for a business of one shop.
  const together = branches.length === 1 ? (scoped ? 'Your shop' : nameOf(branches[0]?.branch_id)) : scoped ? 'Your shops together' : 'All shops together';
  const drillShop = shop !== '' && branches.some((b) => b.branch_id === shop) ? shop : undefined;
  const openDrill = (next: string) => {
    setShop(next);
    document.getElementById('profit-drill')?.scrollIntoView?.({ block: 'start' });
  };
  return (
    <Gate screen="evaluation" title="What my stock is worth" head={<ViewPick views={WORTH_VIEWS} now="shop" />}>
      <PageDays from={range.from} to={range.to} named="This month" maxDays={MAX_RANGE_DAYS} tour="evaluation-range" onChange={setRange} />
      <div data-tour="evaluation-results">
        {summary.isPending && <SkeletonList label="Loading what my stock is worth" />}
        <Problem error={summary.error} />
        {summary.data && <EvaluationCards data={summary.data} nameOf={nameOf} scoped={scoped} onDrill={openDrill} />}
        <ExplainProfit from={range.from} to={range.to} />
      </div>
      {/* Where money is leaking (#1152, ADR-195), in the caller's own profit scope. */}
      <LeakageCard />
      {!(summary.data && branches.length === 0) && (
        <ProfitDrill at={shop} shop={drillShop} shopName={drillShop ? nameOf(drillShop) : together} basis={basis} onBasis={setBasis} />
      )}
      {/* Drawn while the cards load too, so the page tour finds Rows to show; left out only when there is nothing to open. */}
      {!(summary.data && branches.length === 0) && (
        <section className="an-section" aria-labelledby="ev-detail-heading">
          <h2 id="ev-detail-heading">By category and item</h2>
          <p className="hint">Open a shop to see its categories, then a category to see its items.</p>
          <div className="rt-row" data-tour="evaluation-top"><Choice id="ev-top" label="Rows to show" value={top} options={TOPS} onChange={setTop} /></div>
          {branches.map((b) => (
            <ShopDetail key={b.branch_id} branchId={b.branch_id ?? ''} name={nameOf(b.branch_id)} from={range.from} to={range.to} top={top} atPrice={b.stock?.at_price_minor ?? 0} closed={b.closed} />
          ))}
        </section>
      )}
      {canUse(me, 'salesAnalysis') && !(summary.data && branches.length === 0) && (
        <ItemByShopReport
          from={range.from}
          to={range.to}
          quietOnForbidden
          heading={<><h2>Each item in each shop</h2><p className="hint">Sold, sales, bought in, used or spoilt and profit for these dates; the stock as of today.</p></>}
        />
      )}
      <p className="hint">{summary.data?.note ?? "An estimate from today's prices and the last 30 days of sales. It is not a forecast or a promise."}</p>
    </Gate>
  );
}

/**
 * The page's own address (issue #1889): By shop or kind, or By item for a person who may see only that view, as the menu row and the old
 * Stock value address both lead here.
 */
export function WorthPage() {
  const { me } = useStaff();
  if (!canUse(me, 'evaluation') && canUse(me, 'valuation')) return <Navigate to="/staff/retail/evaluation/items" replace />;
  return <EvaluationPage />;
}

export const Route = createLazyRoute('/staff/retail/evaluation')({ component: WorthPage });
