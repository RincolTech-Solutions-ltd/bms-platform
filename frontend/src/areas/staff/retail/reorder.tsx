import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, createLazyRoute, getRouteApi } from '@tanstack/react-router';
import { useRef, useState, type FormEvent } from 'react';
import { reorder, type Reorder, type ReorderBuildLine, type ReorderBuilt, type ReorderLeadDays, type ReorderSupplier } from '../../../api/reorder';
import { useCrumbLabel } from '../../../components/breadcrumbs';
import { ActionBar } from '../../../app/ui/ActionBar';
import { BusyButton } from '../../../app/ui/BusyButton';
import { EmptyState } from '../../../app/ui/EmptyState';
import { Field } from '../../../app/ui/Field';
import { Hint } from '../../../app/ui/Hint';
import { Card, RowChevron } from '../../../app/ui/ListRow';
import { SkeletonList } from '../../../components/states';
import { useStaff } from '../context';
import { newIdempotencyKey } from './idempotency';
import { canUse } from './permissions';
import { ALL, DEFAULT_LEAD_DAYS, buildLines, fitsOneTap, leadDaysChanged, leadDaysProblem, leadDaysValue, lineFacts, lineKey, madeHides, orderCount, pressKey, runsOutWords, suggestionWords, type MadeOrders, type MakePress, type MakeScope } from './reorder-state';
import { ItemLink } from './screen-link';
import { Gate, Money, Problem } from './ui';
import { useNavigateHere } from '../../../app/ui/still-here';

// Running out (issue #1150, ADR-177, FR-RET-125): the items that will run out before the next delivery, judged by the selling
// pace the evening report uses (#1144), grouped by the supplier each was last bought from at that shop, each with a suggested
// quantity in whole cartons or rolls. A report, not a form (owner rule: forms on their own page): Make all draft orders (when
// the list fits one request) and each supplier's Make this order make one draft purchase order per supplier and shop, whose
// numbers are changed on the order itself before it is sent. A supplier's delivery days are set on their own small page,
// reached from the supplier's card or from the Delivery days list at the top, and saving them never makes an order.

export const REORDER_TITLE = 'Running out';
export const LEAD_DAYS_TITLE = 'Delivery days';
export const LEAD_DAYS_LIST_TITLE = 'Delivery days of your suppliers';

export function useReorder(enabled: boolean) {
  return useQuery({ queryKey: ['retail', 'reorder'], queryFn: () => reorder.plan(), enabled });
}

/** A card's own action: its supplier's orders alone, so a list too long for one tap is still ordered (review of #1173). */
type CardMake = { onMake: () => void; busy: boolean; disabled: boolean; count: number };

function SupplierCard({ group, make }: { group: ReorderSupplier; make?: CardMake }) {
  const named = Boolean(group.supplier_id);
  const inactive = named && group.active === false;
  // Only a supplier still in use can be ordered from here, so only its card shows the order and its total.
  const orderable = named && !inactive;
  return (
    <Card title={named ? (inactive ? `${group.supplier_name ?? 'Supplier'} (not in use)` : group.supplier_name) : 'No supplier yet'} action={orderable ? <Money minor={group.total_minor ?? 0} /> : undefined}>
      {orderable && (
        <p className="hint">
          {group.lead_days === undefined ? `Delivery taken as ${group.lead_days_used ?? 7} days.` : `Delivers in ${group.lead_days} days.`}{' '}
          <Link to="/staff/retail/reorder/suppliers/$supplierId" params={{ supplierId: group.supplier_id ?? '' }}>Change delivery days</Link>
        </p>
      )}
      {inactive && <Hint>These were last bought from a supplier that is no longer in use, so they are not ordered here. Order them from another supplier on a new purchase order.</Hint>}
      {!named && <Hint>These were never bought from a supplier. Buy them once from one and they move under that supplier.</Hint>}
      <ul className="row-list" aria-label={`Items from ${group.supplier_name ?? 'no supplier'}`}>
        {(group.lines ?? []).map((l) => (
          <li key={lineKey(l)} className="list-row">
            <span className="list-row-text">
              <span className="list-row-title"><ItemLink productId={l.product_id} branch={l.branch_id}>{l.description}</ItemLink></span>{' '}
              <span className="list-row-meta">{runsOutWords(l.days_left)}. {lineFacts(l)}.</span>
            </span>
            {orderable && <span className="list-row-amount">Order {suggestionWords(l)}</span>}
          </li>
        ))}
      </ul>
      {orderable && make && make.count > 0 && (
        <p className="cluster">
          <BusyButton busy={make.busy} disabled={make.disabled} type="button" className="btn-sm" onClick={make.onMake}>
            {make.count === 1 ? 'Make this order' : `Make these ${make.count} orders`}
          </BusyButton>
        </p>
      )}
    </Card>
  );
}

function Made({ made }: { made: readonly MadeOrders<ReorderBuilt>[] }) {
  return (
    <Card title="Orders made">
      <Hint full>Each is a draft. Open it to change a number or take an item out, send it, then share it with the supplier on WhatsApp.</Hint>
      <ul className="row-list">
        {made.flatMap((m) => m.built.orders ?? []).map((o) => (
          <li key={o.id} className="list-row">
            <Link className="list-row-title" to="/staff/retail/purchase-orders/$orderId" params={{ orderId: o.id ?? '' }}>{o.order_no}</Link>{' '}
            <span className="list-row-meta">{o.supplier_name}</span>
            <span className="list-row-amount"><Money minor={o.total_minor ?? 0} /></span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/**
 * The report: read only, with Make all draft orders when the whole list fits one request and Make this order on each
 * supplier's card, which always fits (review of #1173). Never a form, so no Enter or nested Save can make orders. `busy` is
 * the press in flight: every Make action waits until it is answered. A scope `made` from this plan has no action until the
 * plan without its orders loads, so it cannot order twice.
 */
export function ReorderView({ plan, onMake, busy, made = () => false, error }: { plan: Reorder; onMake: (lines: ReorderBuildLine[], scope: MakeScope) => void; busy: MakeScope | null; made?: (scope: MakeScope) => boolean; error: unknown }) {
  const lines = buildLines(plan);
  const count = orderCount(lines);
  const oneTap = fitsOneTap(lines);
  const groups = plan.suppliers ?? [];
  const cardMake = (g: ReorderSupplier): CardMake | undefined => {
    if (!g.supplier_id || made(g.supplier_id)) return undefined;
    const scope = g.supplier_id;
    const own = buildLines(plan, scope);
    return { onMake: () => onMake(own, scope), busy: busy === scope, disabled: busy !== null && busy !== scope, count: orderCount(own) };
  };
  return (
    <section aria-label={REORDER_TITLE}>
      {/* Every supplier's delivery days, set ahead for one with nothing running out (review of #1173). */}
      <Link className="link-row" to="/staff/retail/reorder/suppliers" data-tour="reorder-lead-days">
        Delivery days of your suppliers<RowChevron />
      </Link>
      <div className="stack" data-tour="reorder-list">
        {groups.length === 0 && <EmptyState text="Nothing runs out before the next delivery." />}
        {groups.map((g) => <SupplierCard key={g.supplier_id ?? 'none'} group={g} make={cardMake(g)} />)}
      </div>
      {plan.truncated && <p className="muted">The list may be missing a few slow items. Look at Stock health for the rest.</p>}
      {count > 0 && !oneTap && <Hint full>Too many orders for one tap. Make each supplier&apos;s orders with Make this order on its card.</Hint>}
      <Problem error={error} />
      {Boolean(error) && <Hint full>No order was made by that tap. Try again, or make each supplier&apos;s orders with Make this order on its card.</Hint>}
      {oneTap && !made(ALL) && (
        <ActionBar>
          <BusyButton busy={busy === ALL} disabled={busy !== null && busy !== ALL} type="button" className="rt-primary" data-tour="reorder-make" onClick={() => onMake(lines, ALL)}>
            {count === 1 ? 'Make 1 draft order' : `Make all ${count} draft orders`}
          </BusyButton>
        </ActionBar>
      )}
    </section>
  );
}

export function ReorderPage() {
  const { me } = useStaff();
  const plan = useReorder(canUse(me, 'reorder'));
  const queryClient = useQueryClient();
  const [made, setMade] = useState<MadeOrders<ReorderBuilt>[]>([]);
  // One key per press until it is answered or a newer plan loads (pressKey), so a second tap replays the first orders.
  const lastPress = useRef<MakePress | null>(null);
  const planAt = plan.dataUpdatedAt;
  const make = useMutation({
    mutationFn: ({ lines, press }: { lines: ReorderBuildLine[]; press: MakePress }) => reorder.build(lines, press.key),
    onSuccess: (result, { press }) => {
      // Hidden by when the answer came, not by the plan's load time (review of #1173): a list that reloaded during the press
      // may not hold these orders yet, and the reload below, which cancels any reload still under way, is the first that does.
      setMade((was) => [...was, { scope: press.scope, madeAt: Date.now(), built: result }]);
      void queryClient.invalidateQueries({ queryKey: ['retail'] });
    },
    meta: { success: (result: ReorderBuilt) => ((result.orders?.length ?? 0) === 1 ? '1 draft order made' : `${result.orders?.length ?? 0} draft orders made`), what: 'The draft purchase orders', key: ({ press }: { press: MakePress }) => press.key },
  });
  const onMake = (lines: ReorderBuildLine[], scope: MakeScope) => {
    // Every Make action waits while a press is in flight, so a tap in between never spends a second key.
    if (make.isPending) return;
    const press = pressKey(lastPress.current, scope, planAt, newIdempotencyKey);
    lastPress.current = press;
    make.mutate({ lines, press });
  };
  const busy = make.isPending ? (make.variables?.press.scope ?? ALL) : null;
  return (
    <Gate screen="reorder" title={REORDER_TITLE}>
      <Hint tour="reorder-help">
        Items that will run out before a new delivery can arrive, from what each shop sold in the last 8 weeks, the last 4 counting more. The number to order covers the days to deliver and 2 weeks more, in whole cartons where the item has them.
      </Hint>
      {made.length > 0 && <Made made={made} />}
      {plan.isPending && <SkeletonList label="Loading the items running out" />}
      <Problem error={plan.error} />
      {plan.data && <ReorderView plan={plan.data} onMake={onMake} busy={busy} made={(scope) => madeHides(made, scope, planAt)} error={make.error} />}
    </Gate>
  );
}

const leadRoute = getRouteApi('/staff/retail/reorder/suppliers/$supplierId');

/**
 * The one field of a supplier's delivery days, opened with the days saved on the supplier itself. Bad input shows a field
 * error and is never sent, and only a change is sent, so the days are cleared only when someone empties the box on purpose.
 */
function LeadDaysForm({ supplierId, supplier }: { supplierId: string; supplier: ReorderLeadDays }) {
  const queryClient = useQueryClient();
  const navigate = useNavigateHere();
  const name = supplier.supplier_name ?? 'this supplier';
  const [days, setDays] = useState(supplier.lead_days === undefined ? '' : String(supplier.lead_days));
  const [tried, setTried] = useState(false);
  const problem = leadDaysProblem(days);
  const back = () => void navigate({ to: '/staff/retail/reorder' });
  const save = useMutation({
    mutationFn: () => reorder.setLeadDays(supplierId, leadDaysValue(days)),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['retail', 'reorder'] });
      back();
    },
    meta: { success: () => `Delivery days of ${name} saved`, what: `The delivery days of ${name}` },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (problem) return;
    if (leadDaysChanged(supplier.lead_days, days)) save.mutate();
    else back();
  };
  return (
    <form aria-label={LEAD_DAYS_TITLE} onSubmit={submit} noValidate>
      <div data-tour="lead-days-field">
        <Field
          id="lead-days"
          label={`Days ${name} takes to deliver`}
          hint={`From the day you order to the day the goods arrive. Leave it empty to use ${DEFAULT_LEAD_DAYS} days.`}
          error={problem}
          showError={tried}
          value={days}
          inputMode="numeric"
          autoComplete="off"
          placeholder={String(DEFAULT_LEAD_DAYS)}
          onChange={(e) => setDays(e.target.value)}
        />
      </div>
      <Problem error={save.error} />
      <ActionBar>
        <Link className="btn btn-ghost" to="/staff/retail/reorder">Cancel</Link>
        <BusyButton busy={save.isPending} type="submit" className="rt-primary" data-tour="lead-days-save">Save delivery days</BusyButton>
      </ActionBar>
    </form>
  );
}

export function LeadDaysPage({ supplierId }: { supplierId: string }) {
  const { me } = useStaff();
  // The supplier itself, not its card on Running out: a supplier with nothing running out still opens with its saved days.
  const supplier = useQuery({ queryKey: ['retail', 'reorder', 'supplier', supplierId], queryFn: () => reorder.leadDays(supplierId), enabled: canUse(me, 'reorder') });
  useCrumbLabel(supplier.data?.supplier_name);
  return (
    <Gate screen="reorder" title={LEAD_DAYS_TITLE}>
      <Hint full>Saving the days to deliver changes what Running out lists. It never makes an order.</Hint>
      {supplier.isPending && <SkeletonList label="Loading the supplier" />}
      <Problem error={supplier.error} />
      {supplier.data && <LeadDaysForm key={supplierId} supplierId={supplierId} supplier={supplier.data} />}
    </Gate>
  );
}

/** A supplier's days in words: "Delivers in 10 days", or the 7 used while none are set. */
export function leadDaysWords(s: Pick<ReorderLeadDays, 'lead_days' | 'lead_days_used'>): string {
  return s.lead_days === undefined ? `Not set, ${s.lead_days_used ?? DEFAULT_LEAD_DAYS} days used` : `Delivers in ${s.lead_days} days`;
}

/**
 * Every supplier in use with their delivery days, reached from the top of Running out (review of #1173), so the days of a
 * supplier with nothing running out yet are set ahead. A list, not a form: each row opens that supplier's Delivery days page.
 * JUSTIFICATION-A3: the new screen the Lead asked for (Delivery days reachable from the report header); no list existed.
 */
export function LeadDaysListPage() {
  const { me } = useStaff();
  const list = useQuery({ queryKey: ['retail', 'reorder', 'suppliers'], queryFn: () => reorder.leadDaysList(), enabled: canUse(me, 'reorder') });
  const suppliers = list.data?.suppliers ?? [];
  return (
    <Gate screen="reorder" title={LEAD_DAYS_LIST_TITLE}>
      <Hint tour="lead-days-list-help" full>How many days each supplier takes from your order to the goods arriving. Running out uses them to judge what to order. Open a supplier to change them.</Hint>
      {list.isPending && <SkeletonList label="Loading the suppliers" />}
      <Problem error={list.error} />
      {list.data && suppliers.length === 0 && <EmptyState text="No suppliers yet. Add one under Suppliers, then set their days here." />}
      <ul className="row-list" aria-label="Suppliers" data-tour="lead-days-list">
        {suppliers.map((s) => (
          <li key={s.supplier_id} className="list-row">
            <Link className="list-row-title" to="/staff/retail/reorder/suppliers/$supplierId" params={{ supplierId: s.supplier_id ?? '' }}>{s.supplier_name}</Link>{' '}
            <span className="list-row-meta">{leadDaysWords(s)}</span>
          </li>
        ))}
      </ul>
      {list.data?.truncated && <p className="muted">Only the first 500 suppliers are listed.</p>}
    </Gate>
  );
}

function LeadDaysRouteView() {
  const { supplierId } = leadRoute.useParams();
  return <LeadDaysPage supplierId={supplierId} />;
}

export const Route = createLazyRoute('/staff/retail/reorder')({ component: ReorderPage });
export const LeadDaysRoute = createLazyRoute('/staff/retail/reorder/suppliers/$supplierId')({ component: LeadDaysRouteView });
export const LeadDaysListRoute = createLazyRoute('/staff/retail/reorder/suppliers')({ component: LeadDaysListPage });
