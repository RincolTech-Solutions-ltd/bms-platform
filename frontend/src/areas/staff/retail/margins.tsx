import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { CountChips } from '../../../app/ui/CountChips';
import { ExportButton } from '../../../app/ui/ExportButton';
import { Link, createLazyRoute } from '@tanstack/react-router';
import { retailAnalytics, type MarginRow, type Margins, type PriceChangeImpact } from '../../../api/retail-analytics';
import { RowChevron } from '../../../app/ui/ListRow';
import { SkeletonList } from '../../../components/states';
import { ReportToolsSlot, showRange } from '../../../app/ui/PeriodPicker';
import { ListFilter } from '../../../app/ui/ListHeader';
import { KeyFigure, KeyFigureRow } from '../../../app/ui/KeyFigure';
import { NothingIn, PeriodButton } from '../../../app/ui/ReportHead';
import { useRemembered, useReportDays } from './remembered';
import { useStaff } from '../context';
import { Covers } from '../covers';
import { Choice, Empty, MAX_RANGE_DAYS, Section, ToSales, ToStock, percentOrNone, rangeProblem } from './analytics-ui';
import { showPercent, showQty } from './maths';
import { qtyWords } from './units-state';
import { PRICES_TO_CHECK, canUse } from './permissions';
import { Gate, Problem, money, useBranchView, useIsPhone } from './ui';
import { showDate } from './maths';
import { Hint } from '../../../app/ui/Hint';
import { Figures } from '../../../app/ui/Figures';
import { Amounts } from '../../../components/Amounts';

// Margins (issue #149, step 2): profit and margin by item and category for a range, items sold under a
// target margin, and what a price change did. Cost is the snapshot on each sale line, never today's
// cost. The whole screen needs retail.profit.read.

const TOPS = [5, 10, 20, 50].map((n) => ({ value: n, label: `Top ${n}` }));
const TARGETS = [10, 15, 20, 25, 30, 40, 50].map((n) => ({ value: n, label: `${n}%` }));

/** A profit in words when it is a loss, so a minus is never told by its sign alone. */
const lossWords = (minor: number): string => `${money(minor)}${minor < 0 ? ' (loss)' : ''}`;

function MarginTable({ title, rows, flag }: { title: string; rows: MarginRow[]; flag?: number }) {
  const phone = useIsPhone();
  // Issue #1275: item rows carry what was used or spoilt; a category row has no such figure, so no column.
  const damage = rows.some((r) => r.damage_and_use_minor !== undefined);
  if (rows.length === 0) return <Empty />;
  const marginOf = (r: (typeof rows)[number]) => (
    flag !== undefined && (r.margin_bp === undefined || r.margin_bp === null || r.margin_bp < flag)
      ? <span className="rt-flag">{percentOrNone(r.margin_bp) || 'n/a'}</span>
      : percentOrNone(r.margin_bp) || 'n/a'
  );
  if (phone) {
    // Issue #1409: the figures under a name are label and amount pairs, never a sentence in a narrow column.
    return (
      <ul className="an-cards">
        {rows.map((r) => (
          <li key={r.id ?? r.label} className="rt-card">
            <strong>{title === 'Item' ? <ToStock item={r.id}>{r.label}</ToStock> : r.label}</strong>
            {r.code && <span className="hint"> {r.code}</span>}
            <Figures columns rows={[
              { label: 'Profit', value: lossWords(r.profit_minor ?? 0), strong: true },
              { label: 'Margin', value: marginOf(r) },
              { label: 'Sales', value: money(r.sales_minor ?? 0) },
              { label: 'Cost of goods sold', value: money(r.cost_minor ?? 0) },
              damage && { label: 'Less damage and use', value: money(r.damage_and_use_minor ?? 0) },
              damage && { label: 'Profit after damage', value: lossWords(r.profit_after_damage_minor ?? 0) },
              { label: 'Sold', value: qtyWords(r.qty ?? '0', r.unit) },
            ]} />
          </li>
        ))}
      </ul>
    );
  }
  return (
    <div className="table-wrap" tabIndex={0}><table>
      <thead>
        <tr>
          <th>{title}</th>
          <th className="num">Sales</th>
          <th className="num">Cost of goods sold</th>
          <th className="num">Profit</th>
          <th className="num">Margin</th>
          {damage && <th className="num">Less damage and use</th>}
          {damage && <th className="num">Profit after damage</th>}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id ?? r.label}>
            <td>
              {title === 'Item' ? <ToStock item={r.id}>{r.label}</ToStock> : r.label}
              {r.code && <><br /><span className="hint">{r.code}</span></>}
            </td>
            <td className="num">{money(r.sales_minor ?? 0)}</td>
            <td className="num">{money(r.cost_minor ?? 0)}</td>
            <td className="num">{lossWords(r.profit_minor ?? 0)}</td>
            <td className="num">{marginOf(r)}</td>
            {damage && <td className="num">{money(r.damage_and_use_minor ?? 0)}</td>}
            {damage && <td className="num">{lossWords(r.profit_after_damage_minor ?? 0)}</td>}
          </tr>
        ))}
      </tbody>
    </table></div>
  );
}

function Pace({ units, days }: { units?: string; days?: number }) {
  return <>{showQty(units ?? '0')} sold in {days ?? 0} {days === 1 ? 'day' : 'days'}</>;
}

function PriceChanges({ items }: { items: PriceChangeImpact[] }) {
  const phone = useIsPhone();
  if (items.length === 0) return <Empty>No selling price changed in this range.</Empty>;
  if (phone) {
    return (
      <ul className="an-cards">
        {items.map((c) => (
          <li key={c.product_id} className="rt-card">
            <strong><ToStock item={c.product_id}>{c.description}</ToStock></strong>
            <span className="hint">{c.code}</span>
            <Figures columns rows={[
              { label: 'Old price', value: money(c.old_sell_minor ?? 0) },
              { label: 'New price', value: money(c.new_sell_minor ?? 0) },
              { label: 'Before the change', value: <Pace units={c.units_before} days={c.days_before} /> },
              { label: 'After the change', value: <Pace units={c.units_after} days={c.days_after} /> },
              { label: 'Margin before', value: percentOrNone(c.margin_before_bp) || 'n/a' },
              { label: 'Margin after', value: percentOrNone(c.margin_after_bp) || 'n/a' },
              { label: 'Changed on', value: showDate(c.changed_on) },
            ]} />
          </li>
        ))}
      </ul>
    );
  }
  return (
    <div className="table-wrap" tabIndex={0}><table>
      <thead>
        <tr><th>Item</th><th className="num">Sold before</th><th className="num">Sold after</th><th className="num">Margin before</th><th className="num">Margin after</th></tr>
      </thead>
      <tbody>
        {items.map((c) => (
          <tr key={c.product_id}>
            <td>
              <ToStock item={c.product_id}>{c.description}</ToStock><br />
              <span className="hint">{c.code}: <Amounts>{money(c.old_sell_minor ?? 0)}</Amounts> to <Amounts>{money(c.new_sell_minor ?? 0)}</Amounts> on {showDate(c.changed_on)}</span>
            </td>
            <td className="num"><Pace units={c.units_before} days={c.days_before} /></td>
            <td className="num"><Pace units={c.units_after} days={c.days_after} /></td>
            <td className="num">{percentOrNone(c.margin_before_bp) || 'n/a'}</td>
            <td className="num">{percentOrNone(c.margin_after_bp) || 'n/a'}</td>
          </tr>
        ))}
      </tbody>
    </table></div>
  );
}

type Part = 'all' | 'below' | 'changes' | 'items' | 'categories';

export function MarginsView({ data, chosen }: { data: Margins; /** The part on screen, held by the page so that other days keep it. */ chosen?: [Part, (part: Part) => void] }) {
  const totals = data.totals ?? { sales_minor: 0, cost_minor: 0, profit_minor: 0 };
  const below = data.below_target ?? { items: [], total: 0 };
  const changes = data.price_changes ?? { items: [], total: 0 };
  const phone = useIsPhone();
  const covers = <Covers of={data.covers} days={showRange(data.from ?? '', data.to ?? '')} />;
  // On a phone a part with nothing in it is a name in one line at the end, never a heading and an empty box (issue #1410).
  const shown = (rows: readonly unknown[] | undefined) => !phone || (rows ?? []).length > 0;
  // Every part under the figure, or the one a chip chose; a chosen part says so itself when it holds nothing.
  const own = useState<Part>('all');
  const [part, setPart] = chosen ?? own;
  const on = (which: Part, rows: readonly unknown[] | undefined) => (part === 'all' ? shown(rows) : part === which);
  return (
    <>
      <KeyFigure label="Profit" covers={covers} value={lossWords(totals.profit_minor ?? 0)}>
        <KeyFigureRow label="Sales" value={<ToSales><Amounts>{money(totals.sales_minor ?? 0)}</Amounts></ToSales>} />
        <KeyFigureRow label="Cost of what was sold" value={money(totals.cost_minor ?? 0)} />
        <KeyFigureRow label="Margin (profit over sales)" value={percentOrNone(totals.margin_bp) || 'n/a'} />
        {totals.damage_and_use_minor !== undefined && <KeyFigureRow label="Less damage and use" value={money(totals.damage_and_use_minor)} />}
        {totals.profit_after_damage_minor !== undefined && <KeyFigureRow label="Profit after damage" value={lossWords(totals.profit_after_damage_minor)} />}
      </KeyFigure>
      <Hint>Margin is profit as a share of what was sold for. Cost is what each item cost when it was sold, not today's cost. Less damage and use is the cost of what was used or spoilt in these days.</Hint>

      <CountChips
        label="Show"
        value={part}
        onChange={setPart}
        chips={[
          { value: 'all', label: 'All' },
          { value: 'below', label: `Below ${showPercent(data.target_bp)}`, count: below.total ?? (below.items ?? []).length },
          { value: 'changes', label: 'Price changes', count: changes.total ?? (changes.items ?? []).length },
          { value: 'items', label: 'By item' },
          { value: 'categories', label: 'By category' },
        ]}
      />
      {on('below', below.items) && <Section title={`Sold below ${showPercent(data.target_bp)} margin`} hint="Lowest margin first. An item that sold for nothing counts.">
        <MarginTable title="Item" rows={below.items ?? []} flag={data.target_bp} />
        {(below.total ?? 0) > (below.items ?? []).length && <p className="hint">Showing {(below.items ?? []).length} of {below.total}. Raise the Top number to see more.</p>}
      </Section>}
      {on('changes', changes.items) && <Section title="Price changes" hint="Items whose selling price changed in the range, split at the day of the last change. Margins use the buying price and selling price each sale had.">
        <PriceChanges items={changes.items ?? []} />
        {(changes.total ?? 0) > (changes.items ?? []).length && <p className="hint">Showing {(changes.items ?? []).length} of {changes.total}.</p>}
      </Section>}
      {on('items', data.by_product) && <Section title="By item" hint="The items that made the most profit."><MarginTable title="Item" rows={data.by_product ?? []} /></Section>}
      {on('categories', data.by_category) && <Section title="By category"><MarginTable title="Category" rows={data.by_category ?? []} /></Section>}
      {part === 'all' && <NothingIn parts={[!shown(below.items) && `sold below ${showPercent(data.target_bp)} margin`, !shown(changes.items) && 'price changes', !shown(data.by_product) && 'items sold', !shown(data.by_category) && 'categories sold']} />}
    </>
  );
}

/** Issue #1145 (ADR-171): Prices to check has no menu row; it is a step of Margins, a link row for whoever may open it. */
export function ToPricesToCheck() {
  const { me } = useStaff();
  if (!canUse(me, 'pricesToCheck')) return null;
  return (
    <Link className="link-row" to="/staff/retail/prices-to-check">
      {PRICES_TO_CHECK}<RowChevron />
    </Link>
  );
}

export function MarginsPage() {
  const { all, branchId } = useBranchView();
  const phone = useIsPhone();
  const days = useReportDays('margins', 'Last 30 days');
  const { from, to } = days;
  const [top, setTop] = useRemembered('margins.top', 10, TOPS);
  const [target, setTarget] = useRemembered('margins.target', 20, TARGETS);
  const problem = rangeProblem(from, to);
  const chosen = useState<Part>('all');
  const report = useQuery({
    queryKey: ['retail', 'margins', all ? 'all' : branchId, from, to, top, target],
    queryFn: () => retailAnalytics.margins({ branchId: all ? undefined : (branchId ?? ''), from, to, top, targetBp: target * 100 }),
    enabled: !problem && (all || branchId !== null),
  });
  const choices = (
    <>
      <Choice id="mg-target" label="Margin target" value={target} options={TARGETS} onChange={setTarget} />
      <Choice id="mg-top" label="Rows to show" value={top} options={TOPS} onChange={setTop} />
    </>
  );
  const head = (
    <>
      <PeriodButton from={from} to={to} onChange={days.set} named={days.name} maxDays={MAX_RANGE_DAYS} tour="margins-range" />
      {!phone ? <ReportToolsSlot /> : <ListFilter tour="margins-target" on={Number(target !== 20) + Number(top !== 10)} done="Show the margins" onClear={() => { setTarget(20); setTop(10); }}>{choices}</ListFilter>}
    </>
  );
  return (
    <Gate screen="margins" title="Margins" head={head}>
      {!phone && <div className="rt-row" data-tour="margins-target">{choices}</div>}
      {/* Issue #1243 slice 2 (ADR-196): Export takes the days, shop and target on screen, every item, not only the top ones. */}
      <ExportButton exportKey="retail.export.margins" what="the margins on screen" params={{ branch_id: !all && branchId ? [branchId] : undefined, from, to, target_bp: target * 100 }} />
      <div data-tour="margins-results">
      {report.isPending && !problem && <SkeletonList label="Loading margins" />}
      <Problem error={report.error} />
      {report.data && <MarginsView data={report.data} chosen={chosen} />}
      </div>
      <ToPricesToCheck />
    </Gate>
  );
}

export const Route = createLazyRoute('/staff/retail/margins')({ component: MarginsPage });
