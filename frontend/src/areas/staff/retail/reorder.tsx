import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, createLazyRoute } from '@tanstack/react-router';
import { useState, type FormEvent } from 'react';
import { reorder, type Reorder, type ReorderBuilt, type ReorderSupplier } from '../../../api/reorder';
import { ActionBar } from '../../../app/ui/ActionBar';
import { BusyButton } from '../../../app/ui/BusyButton';
import { EmptyState } from '../../../app/ui/EmptyState';
import { Card } from '../../../app/ui/ListRow';
import { SkeletonList } from '../../../components/states';
import { useStaff } from '../context';
import { newIdempotencyKey } from './idempotency';
import { canUse } from './permissions';
import { buildLines, lineFacts, lineKey, orderCount, runsOutWords, suggestionWords } from './reorder-state';
import { ItemLink } from './screen-link';
import { Gate, Money, Problem } from './ui';

// Running out (issue #1150, ADR-175, FR-RET-124): the items that will run out before the next delivery, judged by the selling
// pace the evening report uses (#1144), grouped by the supplier each was last bought from, each with a suggested quantity in
// whole cartons or rolls. Make orders makes one draft purchase order per supplier and shop; each order page then shares its PDF
// on WhatsApp. Quantities can be changed or cleared first; a supplier's delivery days change what is listed.

export const REORDER_TITLE = 'Running out';

export function useReorder(enabled: boolean) {
  return useQuery({ queryKey: ['retail', 'reorder'], queryFn: () => reorder.plan(), enabled });
}

function LeadDaysForm({ group }: { group: ReorderSupplier }) {
  const queryClient = useQueryClient();
  const [days, setDays] = useState(group.lead_days === undefined ? '' : String(group.lead_days));
  const save = useMutation({
    mutationFn: () => reorder.setLeadDays(group.supplier_id ?? '', days.trim() === '' ? null : Number(days)),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['retail', 'reorder'] }),
    meta: { success: () => `Delivery days of ${group.supplier_name ?? 'the supplier'} saved` },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  const id = `lead-${group.supplier_id}`;
  return (
    <form className="cluster" onSubmit={submit} noValidate>
      <label htmlFor={id}>Days to deliver</label>
      <input id={id} inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} placeholder={String(group.lead_days_used ?? 7)} size={4} />
      <BusyButton type="submit" className="btn-sm" busy={save.isPending}>Save</BusyButton>
      <Problem error={save.error} />
    </form>
  );
}

function SupplierCard({ group, typed, skipped, onType, onSkip }: {
  group: ReorderSupplier;
  typed: Record<string, string>;
  skipped: ReadonlySet<string>;
  onType: (key: string, value: string) => void;
  onSkip: (key: string, skip: boolean) => void;
}) {
  const named = Boolean(group.supplier_id);
  return (
    <Card title={named ? group.supplier_name : 'No supplier yet'} action={named ? <Money minor={group.total_minor ?? 0} /> : undefined}>
      {named ? (
        <p className="hint">
          {group.lead_days === undefined ? `Delivery taken as ${group.lead_days_used ?? 7} days. Set the real number below.` : `Delivers in ${group.lead_days} days.`}
        </p>
      ) : (
        <p className="hint">These were never bought from a supplier. Buy them once from one and they move under that supplier.</p>
      )}
      <ul className="row-list" aria-label={`Items from ${group.supplier_name ?? 'no supplier'}`}>
        {(group.lines ?? []).map((l) => {
          const key = lineKey(l);
          const off = skipped.has(key);
          return (
            <li key={key} className="list-row">
              <span className="list-row-text">
                <span className="list-row-title"><ItemLink productId={l.product_id} branch={l.branch_id}>{l.description}</ItemLink></span>{' '}
                <span className="list-row-meta">{runsOutWords(l.days_left)}. {lineFacts(l)}.</span>
              </span>
              {named && (
                <span className="cluster">
                  <label htmlFor={`qty-${key}`} className="visually-hidden">How many {l.buy_unit}</label>
                  <input id={`qty-${key}`} inputMode="numeric" size={4} disabled={off} value={typed[key] ?? String(Number(l.qty ?? 0))} onChange={(e) => onType(key, e.target.value)} />
                  <span className="muted">{suggestionWords(l, typed[key]).replace(/^\S+\s/, '')}</span>
                  <label>
                    <input type="checkbox" checked={!off} onChange={(e) => onSkip(key, !e.target.checked)} /> Order
                  </label>
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {named && <LeadDaysForm group={group} />}
    </Card>
  );
}

function Made({ built }: { built: ReorderBuilt }) {
  return (
    <Card title="Orders made">
      <p className="hint">Each is a draft. Open it to check it, send it, then share it with the supplier on WhatsApp.</p>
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

export function ReorderView({ plan, onMake, busy, error }: { plan: Reorder; onMake: (lines: ReturnType<typeof buildLines>) => void; busy: boolean; error: unknown }) {
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [skipped, setSkipped] = useState<Set<string>>(new Set());
  const [none, setNone] = useState(false);
  const lines = buildLines(plan, typed, skipped);
  const count = orderCount(lines);
  const groups = plan.suppliers ?? [];
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (lines.length === 0) {
      setNone(true);
      return;
    }
    setNone(false);
    onMake(lines);
  };
  return (
    <form aria-label={REORDER_TITLE} onSubmit={submit} noValidate>
      <div className="stack" data-tour="reorder-list">
        {groups.length === 0 && <EmptyState text="Nothing runs out before the next delivery." />}
        {groups.map((g) => (
          <SupplierCard
            key={g.supplier_id ?? 'none'}
            group={g}
            typed={typed}
            skipped={skipped}
            onType={(key, value) => setTyped((was) => ({ ...was, [key]: value }))}
            onSkip={(key, skip) => setSkipped((was) => {
              const next = new Set(was);
              if (skip) next.add(key);
              else next.delete(key);
              return next;
            })}
          />
        ))}
      </div>
      {plan.truncated && <p className="muted">The list may be missing a few slow items. Look at Stock health for the rest.</p>}
      {none && <p role="alert" className="alert alert-danger">Tick at least one item with a supplier to make an order.</p>}
      <Problem error={error} />
      {groups.some((g) => g.supplier_id) && (
        <ActionBar>
          <BusyButton busy={busy} type="submit" className="rt-primary" data-tour="reorder-make">
            {count === 1 ? 'Make 1 order' : `Make ${count} orders`}
          </BusyButton>
        </ActionBar>
      )}
    </form>
  );
}

export function ReorderPage() {
  const { me } = useStaff();
  const plan = useReorder(canUse(me, 'reorder'));
  const queryClient = useQueryClient();
  const [built, setBuilt] = useState<ReorderBuilt | null>(null);
  // One key per tap: a retry of the same tap replays it, the next tap after a success is a new one.
  const [key, setKey] = useState(newIdempotencyKey);
  const make = useMutation({
    mutationFn: (lines: ReturnType<typeof buildLines>) => reorder.build(lines, key),
    onSuccess: (result) => {
      setKey(newIdempotencyKey());
      setBuilt(result);
      void queryClient.invalidateQueries({ queryKey: ['retail'] });
    },
    meta: { success: (result: ReorderBuilt) => ((result.orders?.length ?? 0) === 1 ? '1 draft order made' : `${result.orders?.length ?? 0} draft orders made`) },
  });
  return (
    <Gate screen="reorder" title={REORDER_TITLE}>
      <p className="hint" data-tour="reorder-help">
        Items that will run out before a new delivery can arrive, from what each shop sold in the last 8 weeks, the last 4 counting more. The number to order covers the days to deliver and 2 weeks more, in whole cartons where the item has them.
      </p>
      {built && <Made built={built} />}
      {plan.isPending && <SkeletonList label="Loading the items running out" />}
      <Problem error={plan.error} />
      {plan.data && <ReorderView plan={plan.data} onMake={(lines) => make.mutate(lines)} busy={make.isPending} error={make.error} />}
    </Gate>
  );
}

export const Route = createLazyRoute('/staff/retail/reorder')({ component: ReorderPage });
