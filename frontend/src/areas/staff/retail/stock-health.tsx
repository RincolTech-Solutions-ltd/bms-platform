import { useQuery } from '@tanstack/react-query';
import { createLazyRoute } from '@tanstack/react-router';
import { useState, type ReactNode } from 'react';
import { CountChips, type CountChip } from '../../../app/ui/CountChips';
import { retailAnalytics, type CoverRow, type StockHealth } from '../../../api/retail-analytics';
import { SkeletonList } from '../../../components/states';
import { Choice, Empty, MAX_RANGE_DAYS, Section, ToStock, ToUsage, moneyOrNone, plural, rangeProblem } from './analytics-ui';
import { showQty } from './maths';
import { qtyWords } from './units-state';
import { StockMinimumEditor } from './stock-minimum';
import { SlowMoversSection } from './slow-movers';
import { DamageShareSection } from './damage-share';
import { Gate, Problem, money, useReportBranchName, useBranchView, useIsPhone } from './ui';
import { Hint } from '../../../app/ui/Hint';
import { ListFilter } from '../../../app/ui/ListHeader';
import { ReportToolsSlot } from '../../../app/ui/PeriodPicker';
import { NothingIn, usePeriodButton } from '../../../app/ui/ReportHead';
import { useRemembered, useReportDays } from './remembered';
import { ExportButton } from '../../../app/ui/ExportButton';
import { Amounts } from '../../../components/Amounts';
import { WideTable } from '../../../app/ui/PhoneRows';

// Stock health (issue #149, step 3): how long the stock lasts at the pace of the last 30 days, what to
// buy, what sells too slowly (issue #414), what has not sold in 90 days, and what was used, damaged or found
// missing. Cost figures arrive only with retail.profit.read in the branch.

const TOPS = [5, 10, 20, 50].map((n) => ({ value: n, label: `Top ${n}` }));
const LEADS = [7, 14, 21, 30, 45].map((n) => ({ value: n, label: `${n} days` }));
const COVERS = [30, 45, 60, 90].map((n) => ({ value: n, label: `${n} days` }));

type NameOf = (id: string | undefined) => string;

/** "Below your minimum of 10" from the server's words, which start in lower case for use inside a sentence. */
export function lowWords(row: CoverRow): string | null {
  const words = row.low_words;
  return words ? words.charAt(0).toUpperCase() + words.slice(1) + '.' : null;
}

/** How long the stock lasts, in words: none left, less than a day, or the days. */
export function lastsWords(row: CoverRow): string {
  if (Number(row.qty_on_hand ?? 0) <= 0) return 'Finished';
  const days = Number(row.days_of_cover ?? 0);
  if (days < 1) return 'Under a day';
  return `${row.capped ? 'over ' : ''}${row.days_of_cover} ${days === 1 ? 'day' : 'days'}`;
}

/** The same under how many to buy, where no heading says what it is: "Lasts 4 days". */
const lastsState = (row: CoverRow): string => (lastsWords(row) === 'Finished' ? 'Finished' : `Lasts ${lastsWords(row).toLowerCase()}`);

/** Warn me when stock is below, opened on a tap from a reorder row, so the list itself loads nothing more (issue #412). */
function LevelToggle({ row }: { row: CoverRow }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="btn-ghost btn-sm" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? 'Close' : row.min_qty ? 'Change the level' : 'Set a level'}
      </button>
      {open && <StockMinimumEditor productId={row.product_id ?? ''} item={row.description} unit={row.unit} />}
    </>
  );
}

function CoverTable({ rows, nameOf, reorder }: { rows: CoverRow[]; nameOf: NameOf; reorder: boolean }) {
  const phone = useIsPhone();
  // On a phone with one shop on screen the bar names it, so no row repeats it (issue #1410).
  const several = !phone || new Set(rows.map((r) => r.branch_id)).size > 1;
  if (rows.length === 0) return <Empty>{reorder ? 'Nothing needs buying at this pace.' : 'No item sold in the last 30 days.'}</Empty>;
  const sold = (r: CoverRow) => `${showQty(r.sold_last30 ?? '0')} sold in 30 days`;
  return (
    <WideTable label={reorder ? 'To buy now' : 'How long the stock lasts'} heads={['Item', reorder ? 'Buy' : 'Lasts']} rows={rows.map((r) => ({
      key: `${r.branch_id}-${r.product_id}`,
      title: <ToStock item={r.product_id} branch={r.branch_id}>{r.description}</ToStock>,
      note: <>{r.code}{several && <>, <ToStock branch={r.branch_id}>{nameOf(r.branch_id)}</ToStock></>}<span className="rt-line">{qtyWords(r.qty_on_hand ?? '0', r.unit)} in stock, {sold(r)}</span></>,
      amount: reorder ? qtyWords(r.suggested_qty ?? '0', r.unit) : lastsWords(r),
      state: reorder ? lastsState(r) : undefined,
      below: reorder ? <>{lowWords(r) && <><span className="badge badge-warning">{lowWords(r)}</span><br /></>}<LevelToggle row={r} /></> : undefined,
    }))}><table>
      <thead>
        <tr>
          <th>Item</th>
          <th className="num">In stock</th>
          <th className="num">Lasts</th>
          {reorder && <th className="num">Buy</th>}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={`${r.branch_id}-${r.product_id}`}>
            <td>
              <ToStock item={r.product_id} branch={r.branch_id}>{r.description}</ToStock><br />
              <span className="hint">{r.code}{several && <>, <ToStock branch={r.branch_id}>{nameOf(r.branch_id)}</ToStock></>}</span>
              {reorder && lowWords(r) && <><br /><span className="badge badge-warning">{lowWords(r)}</span></>}
              {reorder && !phone && <><br /><LevelToggle row={r} /></>}
            </td>
            <td className="num">{qtyWords(r.qty_on_hand ?? '0', r.unit)}</td>
            <td className="num">{lastsWords(r)}</td>
            {reorder && <td className="num">{qtyWords(r.suggested_qty ?? '0', r.unit)}</td>}
          </tr>
        ))}
      </tbody>
    </table></WideTable>
  );
}

/** Under what the stock sells for, what it was bought for, where the person may see it. */
const costState = (minor: number | undefined) => (minor === undefined ? undefined : `Cost ${money(minor)}`);
const itemsWord = (n: number | undefined) => `${n ?? 0} ${n === 1 ? 'item' : 'items'}`;

type Part = 'all' | 'buy' | 'lasts' | 'slow' | 'dead' | 'lost';
type ChosenPart = [Part, (part: Part) => void];

/** `range` is the page's days: a used or damaged count opens Past usage and damage on them, for that branch (issue #798). */
export function StockHealthView({ data, nameOf, range = {}, days, chosen }: { data: StockHealth; nameOf: NameOf; range?: { from?: string; to?: string }; /** The button of the days, beside the one part they are for. */ days?: ReactNode; /** The part on screen, held by the page so that other days keep it. */ chosen?: ChosenPart }) {
  const phone = useIsPhone();
  const dead = data.dead_stock;
  const withCost = data.profit_visible === true || (dead?.branches ?? []).some((b) => b.value_at_cost_minor !== undefined);
  const reorder = data.reorder ?? { items: [], total: 0 };
  const cover = data.cover ?? { items: [], total: 0 };
  const shrink = data.shrinkage ?? [];
  const shrinkCost = shrink.some((s) => s.net_cost_minor !== undefined);
  const buy = reorder.total ?? (reorder.items ?? []).length;
  // On a phone a part with nothing in it is a name in one line at the end, never a heading and an empty box (issue #1410).
  const shown = (rows: readonly unknown[] | undefined) => !phone || (rows ?? []).length > 0;
  // Every part, or the one a chip chose; the count of each is the server's.
  const own = useState<Part>('all');
  const [part, setPart] = chosen ?? own;
  const on = (which: Part, rows: readonly unknown[] | undefined) => (part === 'all' ? shown(rows) : part === which);
  const chips: CountChip<Part>[] = [
    { value: 'all', label: 'All' },
    { value: 'buy', label: 'To buy now', count: buy },
    { value: 'lasts', label: 'How long it lasts', count: cover.total ?? (cover.items ?? []).length },
    { value: 'slow', label: 'Slow movers', count: data.slow_movers?.total ?? (data.slow_movers?.items ?? []).length },
    { value: 'dead', label: 'Not sold', count: dead?.items_total ?? 0 },
    { value: 'lost', label: 'Used or lost' },
  ];
  return (
    <>
      <CountChips label="Show" chips={chips} value={part} onChange={setPart} />
      {(part === 'all' || part === 'buy') && <Section
        title={`To buy now: ${buy === 1 ? '1 item' : `${buy} items`}`}
        hint={`Below the level you set for the item, or finished within ${data.lead_days} days at the pace of the last ${data.velocity_days} days, whichever comes first. Buy enough to last ${data.cover_days} days and at least the level.`}
      >
        <CoverTable rows={reorder.items ?? []} nameOf={nameOf} reorder />
        {(reorder.total ?? 0) > (reorder.items ?? []).length && <p className="hint">Showing {(reorder.items ?? []).length} of {reorder.total}. Raise the Top number to see more.</p>}
      </Section>}
      {on('lasts', cover.items) && <Section title="How long the stock lasts" hint="If sales go on at the pace of the last 30 days. The lowest first. Items with no sale in 30 days are not listed.">
        <CoverTable rows={cover.items ?? []} nameOf={nameOf} reorder={false} />
      </Section>}
      {(part === 'all' || part === 'slow') && <SlowMoversSection data={data.slow_movers} nameOf={nameOf} />}
      {on('dead', dead?.branches) && <Section title={`Dead stock: no sale in ${dead?.days ?? 90} days`} hint="Stock on hand that did not sell in the branch.">
        {(dead?.branches ?? []).length === 0 ? <Empty>Everything in stock has sold lately.</Empty> : (
          <>
            <WideTable label="Dead stock by branch" heads={['Branch', 'At selling price']} rows={(dead?.branches ?? []).map((b) => ({
              key: b.branch_id ?? '',
              title: <ToStock branch={b.branch_id}>{nameOf(b.branch_id)}</ToStock>,
              note: itemsWord(b.item_count),
              amount: b.value_at_price_minor !== undefined ? money(b.value_at_price_minor) : undefined,
              state: costState(b.value_at_cost_minor),
            }))} total={{
              key: 'all', title: 'All', note: itemsWord(dead?.items_total), amount: dead?.value_at_price_minor !== undefined ? money(dead.value_at_price_minor) : undefined, state: costState(dead?.value_at_cost_minor),
            }}><table>
              <thead><tr><th>Branch</th><th className="num">Items</th><th className="num">At selling price</th>{withCost && <th className="num">At buying price</th>}</tr></thead>
              <tbody>
                {(dead?.branches ?? []).map((b) => (
                  <tr key={b.branch_id}>
                    <td><ToStock branch={b.branch_id}>{nameOf(b.branch_id)}</ToStock></td>
                    <td className="num">{b.item_count}</td>
                    <td className="num">{moneyOrNone(b.value_at_price_minor)}</td>
                    {withCost && <td className="num">{moneyOrNone(b.value_at_cost_minor)}</td>}
                  </tr>
                ))}
                <tr>
                  <td><strong>All</strong></td>
                  <td className="num">{dead?.items_total}</td>
                  <td className="num">{moneyOrNone(dead?.value_at_price_minor)}</td>
                  {withCost && <td className="num">{moneyOrNone(dead?.value_at_cost_minor)}</td>}
                </tr>
              </tbody>
            </table></WideTable>
            <p className="hint">The biggest by value at selling price:</p>
            <WideTable label="Dead stock by item" heads={['Item', 'At selling price']} rows={(dead?.items ?? []).map((i) => ({
              key: `${i.branch_id}-${i.product_id}`,
              title: <ToStock item={i.product_id} branch={i.branch_id}>{i.description}</ToStock>,
              note: `${i.code}, ${nameOf(i.branch_id)}, ${qtyWords(i.qty_on_hand ?? '0', i.unit)} in stock`,
              amount: i.value_at_price_minor !== undefined ? money(i.value_at_price_minor) : undefined,
              state: costState(i.value_at_cost_minor),
            }))}><table>
              <thead><tr><th>Item</th><th className="num">In stock</th><th className="num">At selling price</th>{withCost && <th className="num">At buying price</th>}</tr></thead>
              <tbody>
                {(dead?.items ?? []).map((i) => (
                  <tr key={`${i.branch_id}-${i.product_id}`}>
                    <td><ToStock item={i.product_id} branch={i.branch_id}>{i.description}</ToStock><br /><span className="hint">{i.code}, {nameOf(i.branch_id)}</span></td>
                    <td className="num">{qtyWords(i.qty_on_hand ?? '0', i.unit)}</td>
                    <td className="num">{moneyOrNone(i.value_at_price_minor)}</td>
                    {withCost && <td className="num">{moneyOrNone(i.value_at_cost_minor)}</td>}
                  </tr>
                ))}
              </tbody>
            </table></WideTable>
          </>
        )}
      </Section>}
      {(part === 'all' || part === 'lost') && <Section title="Used, damaged and found missing" hint="In the days chosen. Usage and damage reports, and the differences stock counts found.">
        {days}
        {shrink.length === 0 ? <Empty /> : phone ? (
          <ul className="an-cards">
            {shrink.map((x) => (
              <li key={x.branch_id} className="rt-card">
                <strong className="target-line"><ToStock branch={x.branch_id}>{nameOf(x.branch_id)}</ToStock></strong>
                <div className="rt-row"><span>Used</span><span className="num"><ToUsage branch={x.branch_id} {...range} kind="used">{plural(x.used_reports, 'report')}</ToUsage></span></div>
                <div className="rt-row"><span>Damaged</span><span className="num"><ToUsage branch={x.branch_id} {...range} kind="damaged">{plural(x.damaged_reports, 'report')}</ToUsage></span></div>
                <div className="rt-row"><span>Found missing</span><span className="num"><ToUsage branch={x.branch_id} {...range} kind="missing">{plural(x.short_lines, 'line')}</ToUsage></span></div>
                {x.net_cost_minor !== undefined && <div className="rt-row"><span>At buying price</span><span className="num"><Amounts>{money(x.net_cost_minor)}</Amounts></span></div>}
              </li>
            ))}
          </ul>
        ) : (
          <div className="table-wrap" tabIndex={0}><table>
            <thead>
              <tr>
                <th>Branch</th>
                <th className="num">Used</th>
                <th className="num">Damaged</th>
                <th className="num">Found missing</th>
                {shrinkCost && <th className="num">At buying price</th>}
              </tr>
            </thead>
            <tbody>
              {shrink.map((x) => (
                <tr key={x.branch_id}>
                  <td><ToStock branch={x.branch_id}>{nameOf(x.branch_id)}</ToStock></td>
                  <td className="num"><ToUsage branch={x.branch_id} {...range} kind="used">{plural(x.used_reports, 'report')}</ToUsage></td>
                  <td className="num"><ToUsage branch={x.branch_id} {...range} kind="damaged">{plural(x.damaged_reports, 'report')}</ToUsage></td>
                  <td className="num"><ToUsage branch={x.branch_id} {...range} kind="missing">{plural(x.short_lines, 'line')}</ToUsage></td>
                  {shrinkCost && <td className="num">{moneyOrNone(x.net_cost_minor)}</td>}
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
        {shrinkCost && <Hint>Cost is used and damaged stock plus what counts found missing, less what they found extra, at buying price.</Hint>}
      </Section>}
      {part === 'all' && <NothingIn parts={[!shown(cover.items) && 'how long the stock lasts, as nothing sold in 30 days', !shown(dead?.branches) && `items with no sale in ${dead?.days ?? 90} days`]} />}
    </>
  );
}

export function StockHealthPage() {
  const { all, branchId } = useBranchView();
  // A closed shop with sales or losses in the days has a line and is not in me.branches (issue #1582): never an empty name.
  const nameOf = useReportBranchName(undefined);
  const phone = useIsPhone();
  const days = useReportDays('health', 'Last 30 days');
  const { from, to } = days;
  const [top, setTop] = useRemembered('health.top', 10, TOPS);
  const [lead, setLead] = useRemembered('health.lead', 14, LEADS);
  const [cover, setCover] = useRemembered('health.cover', 30, COVERS);
  const problem = rangeProblem(from, to);
  const chosen = useState<Part>('all');
  const report = useQuery({
    queryKey: ['retail', 'stock-health', all ? 'all' : branchId, from, to, top, lead, cover],
    queryFn: () => retailAnalytics.stockHealth({ branchId: all ? undefined : (branchId ?? ''), from, to, top, leadDays: lead, coverDays: Math.max(cover, lead) }),
    enabled: !problem && (all || branchId !== null),
  });
  const choices = (
    <>
      <Choice id="sh-lead" label="Buy when the stock lasts under" value={lead} options={LEADS} onChange={setLead} />
      <Choice id="sh-cover" label="Buy enough for" value={cover} options={COVERS} onChange={setCover} />
      <Choice id="sh-top" label="Rows to show" value={top} options={TOPS} onChange={setTop} />
    </>
  );
  // The days choose only what was used, damaged and found missing, so their button stands there, not over the list.
  // The button moves there when the report arrives; its sheet is drawn once, below, so it stays open with the days typed.
  const daysButton = usePeriodButton({ from, to, onChange: days.set, named: days.name, maxDays: MAX_RANGE_DAYS, tour: 'health-range' });
  const head = !phone ? <ReportToolsSlot /> : <ListFilter tour="health-buy" on={Number(lead !== 14) + Number(cover !== 30) + Number(top !== 10)} done="Show the stock" onClear={() => { setLead(14); setCover(30); setTop(10); }}>{choices}</ListFilter>;
  return (
    <Gate screen="stockHealth" title="Stock health" head={head}>
      {!phone && <div className="rt-row" data-tour="health-buy">{choices}</div>}
      {!problem && <ExportButton exportKey="retail.export.stock_health" what="the stock health on screen, every row" params={{ branch_id: !all && branchId ? [branchId] : undefined, from, to, lead_days: lead, cover_days: Math.max(cover, lead) }} />}
      <div data-tour="health-results">
      {report.isPending && !problem && <SkeletonList label="Loading stock health" />}
      {/* The days stand by the part they are for; with no report they stand here, so other days can still be chosen. */}
      {!report.data && <div className="rh-row">{daysButton.button}</div>}
      <Problem error={report.error} />
      {report.data && <StockHealthView data={report.data} nameOf={nameOf} range={{ from, to }} days={daysButton.button} chosen={chosen} />}
      </div>
      {daysButton.sheets}
      {(chosen[0] === 'all' || chosen[0] === 'lost') && <DamageShareSection nameOf={nameOf} />}
    </Gate>
  );
}

export const Route = createLazyRoute('/staff/retail/stock-health')({ component: StockHealthPage });
