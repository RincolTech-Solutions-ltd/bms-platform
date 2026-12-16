import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, createLazyRoute, getRouteApi, useNavigate } from '@tanstack/react-router';
import { useRef, useState, type FormEvent } from 'react';
import { reorder, type Reorder, type ReorderBuilt, type ReorderLeadDays, type ReorderSupplier } from '../../../api/reorder';
import { useCrumbLabel } from '../../../components/breadcrumbs';
import { ActionBar } from '../../../app/ui/ActionBar';
import { BusyButton } from '../../../app/ui/BusyButton';
import { EmptyState } from '../../../app/ui/EmptyState';
import { Field } from '../../../app/ui/Field';
import { Hint } from '../../../app/ui/Hint';
import { Card } from '../../../app/ui/ListRow';
import { SkeletonList } from '../../../components/states';
import { useStaff } from '../context';
import { newIdempotencyKey } from './idempotency';
import { canUse } from './permissions';
import { DEFAULT_LEAD_DAYS, buildLines, leadDaysChanged, leadDaysProblem, leadDaysValue, lineFacts, lineKey, orderCount, pressKey, runsOutWords, suggestionWords, type MakePress } from './reorder-state';
import { ItemLink } from './screen-link';
import { Gate, Money, Problem } from './ui';

// Running out (issue #1150, ADR-177, FR-RET-124): the items that will run out before the next delivery, judged by the selling
// pace the evening report uses (#1144), grouped by the supplier each was last bought from, each with a suggested quantity in
// whole cartons or rolls. A report, not a form (owner rule: forms on their own page): one Make orders action makes one draft
// purchase order per supplier and shop, whose numbers are changed on the order itself before it is sent. A supplier's delivery
// days are set on their own small page, reached from the supplier's card, and saving them never makes an order.

export const REORDER_TITLE = 'Running out';
export const LEAD_DAYS_TITLE = 'Delivery days';

export function useReorder(enabled: boolean) {
  return useQuery({ queryKey: ['retail', 'reorder'], queryFn: () => reorder.plan(), enabled });
}

function SupplierCard({ group }: { group: ReorderSupplier }) {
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
    </Card>
  );
}

function Made({ built }: { built: ReorderBuilt }) {
  return (
    <Card title="Orders made">
      <Hint full>Each is a draft. Open it to change a number or take an item out, send it, then share it with the supplier on WhatsApp.</Hint>
      <ul className="row-list">
        {(built.orders ?? []).map((o) => (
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
 * The report: read only, with one action that makes the drafts. Never a form, so no Enter or nested Save can make orders.
 * Once orders are `made` from this plan the action is gone until the plan without them loads, so it cannot order twice.
 */
export function ReorderView({ plan, onMake, busy, made = false, error }: { plan: Reorder; onMake: (lines: ReturnType<typeof buildLines>) => void; busy: boolean; made?: boolean; error: unknown }) {
  const lines = buildLines(plan);
  const count = orderCount(lines);
  const groups = plan.suppliers ?? [];
  return (
    <section aria-label={REORDER_TITLE}>
      <div className="stack" data-tour="reorder-list">
        {groups.length === 0 && <EmptyState text="Nothing runs out before the next delivery." />}
        {groups.map((g) => <SupplierCard key={g.supplier_id ?? 'none'} group={g} />)}
      </div>
      {plan.truncated && <p className="muted">The list may be missing a few slow items. Look at Stock health for the rest.</p>}
      <Problem error={error} />
      {count > 0 && !made && (
        <ActionBar>
          <BusyButton busy={busy} type="button" className="rt-primary" data-tour="reorder-make" onClick={() => onMake(lines)}>
            {count === 1 ? 'Make 1 draft order' : `Make ${count} draft orders`}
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
  const [made, setMade] = useState<{ built: ReorderBuilt; planAt: number } | null>(null);
  // The key stays the same until a newer plan loads (pressKey), so a second tap on the old plan replays the first orders.
  const lastPress = useRef<MakePress | null>(null);
  const planAt = plan.dataUpdatedAt;
  // Orders made from the plan still on screen: its action is hidden until the plan without them loads.
  const madeFromThisPlan = made !== null && planAt <= made.planAt;
  const make = useMutation({
    mutationFn: ({ lines, press }: { lines: ReturnType<typeof buildLines>; press: MakePress }) => reorder.build(lines, press.key),
    onSuccess: (result, { press }) => {
      setMade({ built: result, planAt: press.planAt });
      void queryClient.invalidateQueries({ queryKey: ['retail'] });
    },
    meta: { success: (result: ReorderBuilt) => ((result.orders?.length ?? 0) === 1 ? '1 draft order made' : `${result.orders?.length ?? 0} draft orders made`) },
  });
  const onMake = (lines: ReturnType<typeof buildLines>) => {
    const press = pressKey(lastPress.current, planAt, newIdempotencyKey);
    lastPress.current = press;
    make.mutate({ lines, press });
  };
  return (
    <Gate screen="reorder" title={REORDER_TITLE}>
      <Hint tour="reorder-help">
        Items that will run out before a new delivery can arrive, from what each shop sold in the last 8 weeks, the last 4 counting more. The number to order covers the days to deliver and 2 weeks more, in whole cartons where the item has them.
      </Hint>
      {made && <Made built={made.built} />}
      {plan.isPending && <SkeletonList label="Loading the items running out" />}
      <Problem error={plan.error} />
      {plan.data && <ReorderView plan={plan.data} onMake={onMake} busy={make.isPending} made={madeFromThisPlan} error={make.error} />}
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
  const navigate = useNavigate();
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
    meta: { success: () => `Delivery days of ${name} saved` },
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
      <p className="cluster">
        <BusyButton busy={save.isPending} type="submit" className="rt-primary" data-tour="lead-days-save">Save delivery days</BusyButton>
        <Link className="btn-ghost" to="/staff/retail/reorder">Cancel</Link>
      </p>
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

function LeadDaysRouteView() {
  const { supplierId } = leadRoute.useParams();
  return <LeadDaysPage supplierId={supplierId} />;
}

export const Route = createLazyRoute('/staff/retail/reorder')({ component: ReorderPage });
export const LeadDaysRoute = createLazyRoute('/staff/retail/reorder/suppliers/$supplierId')({ component: LeadDaysRouteView });
