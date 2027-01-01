import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { OnlineOnly } from '../../../offline/keep-entry';
import { createLazyRoute, getRouteApi, useNavigate } from '@tanstack/react-router';
import { LineTable } from '../../../app/ui/LineTable';
import { Card, ListRow, RowList } from '../../../app/ui/ListRow';
import { EmptyState } from '../../../app/ui/EmptyState';
import { FoldedRow, FoldedRows } from '../../../app/ui/FoldedRow';
import { KeyFigure } from '../../../app/ui/KeyFigure';
import { PageColumns } from '../../../app/ui/PageFrame';
import { PeriodButton, shortRange } from '../../../app/ui/ReportHead';
import { Covers } from '../covers';
import { DRILL_PARAM, useAddressText, writeParams } from '../../../app/back';
import { useAddressReportDays } from './remembered';
import { reportPage } from './report-page';
import { keepSteps, useFirstStep, useOpensOnSteps, useReportShops } from './reports-open';
import { useCrumbLabel } from '../../../components/breadcrumbs';
import { useEffect, useRef, useState } from 'react';
import { businessToday, retail, type Purchase, type PurchasesSummary } from '../../../api/retail';
import { useStaff } from '../context';
import { SentEarlier, UnsureEntry } from './clear-form';
import { usePersistedDraft } from './idempotency';
import { showDate } from './maths';
import { holdsAt, PURCHASE_CREATE } from './permissions';
import { ReceiptPhoto } from './receipt-photo';
import { ReasonField, reasonToSend, useChangeReasons } from './change-reasons';
import { alreadyVoided, listIsStale, quantityWords, stateOf, MIN_VOID_REASON } from './restock-correct-state';
import { Gate, Problem, Success, money, useBranchView, useProfitAccess } from './ui';
import { ItemLink } from './screen-link';
import { ListGroupBy, ViewSwitch, useListView } from './list-chain';
import { PURCHASE_ALL, PURCHASE_NAMES, PURCHASE_ORDER, listUser, opensOnOwnOrder, restocksWord, withoutShop } from './list-chain-state';
import { useRestockVariantLevel } from './catalogue-variants';
import { GroupedRestocks } from './restocks-grouped';
import { BusyButton } from '../../../app/ui/BusyButton';
import { WORDS } from '../../../app/glossary';
import { ReportTool, ReportToolsSlot } from '../../../app/ui/PeriodPicker';
import { DaysOrSteps } from './shop-rail';
import { ExportButton } from '../../../app/ui/ExportButton';
import { SendToStaff } from './send-to-staff';
import { Hint } from '../../../app/ui/Hint';
import { useNavigateHere } from '../../../app/ui/still-here';

// Past restocks (issue #351, ADR-044): every restock, newest first, a voided one marked and never deleted. A restock entered with a
// wrong quantity, price, unit or supplier is corrected here: "Correct this restock" voids it (the stock, the books and the prices go
// back) and opens the restock form again with the same lines to enter them right. The server refuses a void when the stock has
// moved, in plain words; the screens only show the refusal.

const PAYMENT: Record<string, string> = { cash: 'Cash', mobile_money: 'Mobile money', bank: 'Bank', credit: WORDS.onCredit };

/** The branches a restock added stock to. */
function branchesOf(purchase: Purchase): string[] {
  return [...new Set((purchase.lines ?? []).flatMap((l) => (l.qty_by_branch ?? []).map((b) => b.branch_id ?? '')))];
}

/** The void form: why, what it will do, and the two ways to go on. */
export function CorrectPanel({ purchase, onDone, onCancel }: { purchase: Purchase; onDone: (message: string | null) => void; onCancel: () => void }) {
  const { me } = useStaff();
  const queryClient = useQueryClient();
  const navigate = useNavigateHere();
  const id = purchase.id ?? '';
  const { key, draft, setDraft, discard } = usePersistedDraft<{ reason: string }>(`restock-void:${me.user_id ?? ''}:${id}`, { reason: '' });
  // Issue #1865 (ADR-148): while the business asks for no reasons the words are a note, and the server keeps "Voided".
  const asked = useChangeReasons();
  const ready = reasonToSend(asked, draft.reason, MIN_VOID_REASON);
  // A second press before the first request has started must not send another one: the ref answers at once.
  const sending = useRef(false);
  const send = useMutation({
    mutationFn: (again: boolean) => retail.voidPurchase(id, draft.reason.trim(), key).then(() => again),
    onSuccess: (again) => {
      discard();
      void queryClient.invalidateQueries({ queryKey: ['retail'] });
      if (again) void navigate({ to: '/staff/retail/restock', search: { again: id } as never });
      else onDone(null);
    },
    onError: (error) => {
      if (listIsStale(error)) void queryClient.invalidateQueries({ queryKey: ['retail'] });
      if (alreadyVoided(error)) onDone(`Purchase ${purchase.purchase_no ?? ''} was voided already.`);
    },
    onSettled: () => { sending.current = false; },
    meta: { success: () => (purchase.purchase_no ? `Purchase ${purchase.purchase_no} voided` : 'Purchase voided'), what: `The void of ${purchase.purchase_no ? `purchase ${purchase.purchase_no}` : 'the purchase'}`, key },
  });
  const press = (again: boolean) => {
    if (ready === null || sending.current) return;
    sending.current = true;
    send.mutate(again);
  };
  return (
    <form className="stack" aria-label="Correct this purchase" onSubmit={(e) => { e.preventDefault(); press(true); }}>
      <SentEarlier formKey={key} />
      <p className="hint" data-testid="void-warning">
        Voiding takes the stock this purchase added back out, reverses what it posted and puts the prices back if nothing has changed them since.
        The purchase stays in this list, marked Voided. If fewer than its quantity are left at a branch it cannot be voided: use Change on the item in My stock instead.
      </p>
      <ReasonField id={`void-${id}`} label={`Why is it being corrected? (at least ${MIN_VOID_REASON} characters)`} value={draft.reason} onChange={(reason) => setDraft({ reason })} asked={asked} />
      <Problem error={send.error} />
      <UnsureEntry save={send} formKey={key} onClear={() => { discard(); send.reset(); }} />
      <p className="cluster">
        <BusyButton type="submit" className="rt-primary" busy={send.isPending && send.variables === true} disabled={ready === null || send.isPending}>Void and enter it again</BusyButton>
        <BusyButton type="button" busy={send.isPending && send.variables === false} disabled={ready === null || send.isPending} onClick={() => press(false)}>Void only</BusyButton>
        <button type="button" /* busy-exempt: keep waits for the void */ className="btn-ghost" disabled={send.isPending} onClick={onCancel}>Keep the purchase</button>

      </p>
    </form>
  );
}

/** One purchase, in the shape of one sale (issue #1509): what it came to, from whom, when and how it was paid, the items, then the rest. */
export function RestockCard({ purchase, supplier, onDone }: { purchase: Purchase; supplier?: string; onDone: (message: string | null) => void }) {
  const { me } = useStaff();
  const navigate = useNavigate();
  const today = businessToday();
  const voided = purchase.status === 'voided';
  const lines = purchase.lines ?? [];
  // Issue #821: the server sends the worth only to someone who may read profit; nothing is worked out here for anyone else.
  // A voided delivery will never sell, so it shows its total alone, as the server sends it (review of #850).
  // A null worth: an item has no selling price yet, which the server says with has_unpriced_items.
  const worth = !useProfitAccess() || voided ? undefined : purchase.has_unpriced_items ? null : purchase.sell_worth_minor;
  const profit = typeof worth === 'number' ? worth - (purchase.total_minor ?? 0) : 0;
  // A scoped caller's copy hides the other branches the restock touched (`partial`): the server would refuse the void with 403.
  const mayVoid = purchase.partial !== true && branchesOf(purchase).every((b) => holdsAt(me, PURCHASE_CREATE, b));
  const paidBy = PAYMENT[purchase.payment_method ?? ''] ?? purchase.payment_method ?? '';
  const day = purchase.purchased_on ?? '';
  const from = [supplier ? `From ${supplier}` : 'No supplier', day && shortRange(day, day, today), paidBy].filter(Boolean).join(', ');
  // The amount of each item, when the server sent it for all of them.
  const sums = lines.length > 0 && lines.every((l) => l.line_total_minor !== undefined);
  return (
    <section aria-label="Purchase" className="sale-detail" data-testid="restock-card">
      {/* The amount is sent only to whoever recorded the purchase or may see profit (ADR-055). */}
      {purchase.total_minor === undefined ? <p className="hint">{from}</p> : <KeyFigure label="Total" covers="one record" value={money(purchase.total_minor)} note={from} />}
      {/* Issue #830: an edited delivery names the one it replaces, which stays in this list marked Voided. */}
      {purchase.note && <p className="hint" data-testid="purchase-note">{purchase.note}</p>}
      {voided && (
        <p className="hint" data-testid="void-note">
          Voided {showDate(purchase.voided_on)}. Reason: {purchase.void_reason}
        </p>
      )}
      <div className="table-wrap" tabIndex={0}>
        <LineTable
          rows={lines}
          keyOf={(l) => l.id ?? ''}
          columns={[
            { head: 'Item', is: 'item', cell: (l) => <ItemLink productId={l.product_id}>{l.description}</ItemLink> },
            { head: 'Qty', is: 'qty', cell: (l) => quantityWords(l) },
            sums && { head: 'Total', is: 'total', cell: (l) => money(l.line_total_minor ?? 0) },
          ]}
        />
      </div>
      {typeof worth === 'number' && (
        <div className="table-wrap facts-table" data-testid="delivery-worth"><table aria-label={`What purchase ${purchase.purchase_no ?? ''} is worth`}>
          <tbody>
            <tr><td>Should sell for</td><td className="num">{money(worth)}</td></tr>
            <tr><td>{profit < 0 ? 'Expected loss' : 'Expected profit'}</td><td className="num">{money(Math.abs(profit))}</td></tr>
          </tbody>
        </table></div>
      )}
      {worth === null && <p className="hint" data-testid="unpriced-note">Some items have no selling price yet.</p>}
      {/* Issue #1881: the items, quantities and selling prices of this purchase as a PDF for the staff, no buying price. */}
      {!voided && holdsAt(me, PURCHASE_CREATE, undefined) && <OnlineOnly what="Sending a purchase to staff"><SendToStaff purchase={purchase} /></OnlineOnly>}
      <ReceiptPhoto kind="delivery" recordId={purchase.id} has={purchase.has_receipt_photo} canAdd={!voided && holdsAt(me, PURCHASE_CREATE, undefined)} />
      {!voided && mayVoid && (
        <OnlineOnly what="Changing or correcting a saved delivery">
          <FoldedRows label="Change this purchase">
            {/* Issue #830: the old app's Edit opens the Buy stock form filled in; saving goes through the same void and enters it again. */}
            <ListRow title="Edit this purchase" meta="Opens Buy stock with it filled in" onClick={() => void navigate({ to: '/staff/retail/restock', search: { edit: purchase.id } as never })} />
            <FoldedRow label="Correct this purchase">
              {(close) => <CorrectPanel purchase={purchase} onDone={(m) => { close(); onDone(m); }} onCancel={close} />}
            </FoldedRow>
          </FoldedRows>
        </OnlineOnly>
      )}
      {!voided && !mayVoid && <p className="hint">Only someone who manages every branch this purchase touched can correct it.</p>}
    </section>
  );
}

/** One purchase as a row (issue #1509): what was bought, when and from whom, the total and how it was paid. It opens the purchase, where Edit and Correct this purchase are. */
export function RestockRow({ purchase, supplier }: { purchase: Purchase; supplier?: string }) {
  const lines = purchase.lines ?? [];
  const goods = lines[0]?.description ? `${lines[0].description}${lines.length > 1 ? ` and ${lines.length - 1} more` : ''}` : (purchase.purchase_no ?? 'Purchase');
  const voided = purchase.status === 'voided';
  const day = purchase.purchased_on ?? '';
  return (
    <ListRow
      title={goods}
      meta={[shortRange(day, day, businessToday()), supplier ? `from ${supplier}` : 'no supplier'].join(', ')}
      amount={purchase.total_minor === undefined ? undefined : money(purchase.total_minor)}
      tag={voided ? stateOf(purchase) : (PAYMENT[purchase.payment_method ?? ''] ?? purchase.payment_method)}
      tone={voided ? 'warning' : undefined}
      to={`/staff/retail/restocks/${purchase.id ?? ''}`}
    />
  );
}

/** What the purchases of the days come to, from the server's own sums: every year in the days, whole, and the suppliers beside them. */
function usePurchaseFigures(range: { from: string; to: string; branchId?: string }, status: 'posted' | 'voided' | undefined) {
  const read = (level: 'year' | 'supplier') => ({
    queryKey: ['retail', 'restocks', 'figures', level, range, status],
    queryFn: ({ pageParam, signal }: { pageParam: string | number | undefined; signal: AbortSignal }) =>
      retail.purchasesSummary({ level, chain: [level], ...range, status, signal, ...(typeof pageParam === 'number' ? { offset: pageParam } : pageParam ? { to: pageParam } : {}) }),
    initialPageParam: undefined as string | number | undefined,
    getNextPageParam: (last: PurchasesSummary) => (last.has_more ? (level === 'year' ? last.next_to : last.next_offset) : undefined),
    enabled: range.from <= range.to,
  });
  const years = useInfiniteQuery(read('year'));
  const suppliers = useInfiniteQuery(read('supplier'));
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = years;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && !isFetchNextPageError) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);
  const groups = (years.data?.pages ?? []).flatMap((p) => p.items ?? []);
  const whole = years.data !== undefined && !hasNextPage;
  return {
    years, whole, suppliers,
    covers: years.data?.pages[0]?.covers,
    count: groups.reduce((n, g) => n + (g.purchases_count ?? 0), 0),
    voided: groups.reduce((n, g) => n + (g.voided_count ?? 0), 0),
    // Sent only to a person who may see profit in every shop counted.
    totalMinor: groups.every((g) => g.total_minor !== undefined) ? groups.reduce((n, g) => n + (g.total_minor ?? 0), 0) : undefined,
    from: (suppliers.data?.pages ?? []).flatMap((p) => p.items ?? []),
  };
}

export function RestocksPage() {
  const today = businessToday();
  const { me } = useStaff();
  // Issue #1614: grouped by the person's own order, never chosen, opens on every day, not on the last 30.
  // Issue #1873: the page as it always was, until this person taps By shop on this phone; then the steps over every day, until By day.
  const opens = useOpensOnSteps('restocks') ? 'levels' : 'days';
  const [by, setBy] = useAddressText<'days' | 'levels'>('by', opens, (raw) => raw === 'days' || raw === 'levels', true, false, opens);
  const steps = by === 'levels';
  const [wide] = useState(() => opensOnOwnOrder(listUser(me), 'restocks'));
  const { from, to, name, set } = useAddressReportDays('restocks', 'Last 30 days', wide, steps, steps);
  const choose = (next: boolean) => {
    setBy(next ? 'levels' : 'days');
    // One step for the tap: each view starts on its own days, order and place.
    writeParams({ days: null, order: null, as: null, [DRILL_PARAM]: null }, false);
    keepSteps(me, 'restocks', next);
  };
  // In the address, as the days picked by hand are, so Back from a purchase finds the list as it was.
  const [status, setStatus] = useAddressText<'all' | 'posted' | 'voided'>('show', 'all', (raw) => raw === 'posted' || raw === 'voided');
  const list = useListView(listUser(me), 'restocks', PURCHASE_ORDER, PURCHASE_ALL, undefined, undefined, undefined, steps);
  const firstStep = useFirstStep(PURCHASE_CREATE, PURCHASE_ORDER, PURCHASE_NAMES);
  // Issue #384: the Size and colour level is offered once the business has an item with sizes and colours.
  const variants = useRestockVariantLevel(list.view === 'grouped');
  const order = variants ? PURCHASE_ALL : PURCHASE_ORDER;
  const kept = list.chain.filter((l) => variants || l !== 'variant');
  // Issue #1139: with one shop chosen at the top of the page the shop level would be a single row: it is left out, and the
  // groups are that shop's (as the grouped stock list does).
  const chosenShop = useBranchView().branchId;
  // Issue #1861: on the levels the shops are the first step, whichever is chosen at the top.
  const shops = useReportShops(PURCHASE_CREATE, steps && list.view === 'grouped');
  const branchId = shops.every ? null : chosenShop;
  const chosen = kept.length > 0 ? kept : [...PURCHASE_ORDER];
  const chained = { ...list, chain: withoutShop(chosen, branchId !== null || shops.passed) };
  const grouped = list.view === 'grouped';
  const range = { from, to, ...(branchId ? { branchId } : {}) };
  const only = status === 'all' ? undefined : status;
  const suppliers = useQuery({ queryKey: ['retail', 'suppliers'], queryFn: () => retail.listSuppliers() });
  const figures = usePurchaseFigures(range, only);
  const page = useInfiniteQuery({
    queryKey: ['retail', 'restocks', from, to, status, branchId],
    queryFn: ({ pageParam, signal }) => retail.listPurchases({ ...range, status: only, ...(pageParam ? { cursor: pageParam } : {}), signal }),
    initialPageParam: '',
    getNextPageParam: (last) => last.next_cursor || undefined,
    enabled: !grouped,
  });
  const readAgain = () => { void page.refetch(); void figures.years.refetch(); };
  const names = new Map((suppliers.data ?? []).map((s) => [s.id, s.name]));
  const items = (page.data?.pages ?? []).flatMap((p) => p.items ?? []);
  // Review of #1162: which purchases are shown stays in sight, so a list of voided purchases only is never read as purchases gone missing.
  const showing = { all: '', posted: 'Not voided', voided: 'Voided' }[status];
  const row = (p: Purchase) => <RestockRow key={p.id} purchase={p} supplier={names.get(p.supplier_id)} />;
  // The server said there is nothing in these days: nothing to group, and the words that say so stand right under the amount.
  const none = figures.whole && figures.count === 0 && figures.voided === 0;
  const everyDay = from === '' && to === today;
  const when = everyDay ? 'every day' : shortRange(from, to, today).replace(/^E/, 'e');
  // Issue #1861: only the level on screen, every day of it: the years and months are the choice of days, and the total is on the All row.
  const plain = list.plain && grouped;
  const note = [restocksWord(figures.count), when, figures.voided > 0 && `${figures.voided} voided, not counted`].filter(Boolean).join(', ');
  const facts = !plain && figures.from.length > 0 && (
    <Card title="Who you bought from">
      <RowList label="Who you bought from">
        {figures.from.map((g) => <ListRow key={g.key} title={g.label || 'No supplier'} meta={restocksWord(g.purchases_count ?? 0)} amount={g.total_minor === undefined ? undefined : money(g.total_minor)} />)}
        {figures.suppliers.hasNextPage && <ListRow title="Show more suppliers" onClick={() => void figures.suppliers.fetchNextPage()} />}
      </RowList>
    </Card>
  );
  return (
    <Gate screen="restock" title={WORDS.pastPurchases} head={<>{!(plain && everyDay) && <PeriodButton from={from} to={to} named={name} openStart tour="restocks-filters" onChange={set} />}<ReportToolsSlot /></>}>
      {/* Issue #1321 (ADR-196): the days, shop and status on screen, every purchase and line. */}
      {/* Issue #1881: everyone who may export it gets the buying prices, so For staff is offered to all. */}
      <ExportButton exportKey="retail.export.restocks" what="the purchases on screen" staff params={{ branch_id: branchId ? [branchId] : undefined, from, to, status: only }} />
      {/* Issue #1873: one button with words beside the days, By shop (By year with one shop) on the days and By day on the steps, one tap
          each way. It stays with nothing bought in the days chosen: the steps count every day, and on them it is the way back. */}
      <ReportTool><DaysOrSteps days={!steps} first={firstStep} onChange={choose} /></ReportTool>
      {/* The list or its groups, which purchases, and the Group by order are in the one sheet of the small Show and group icon. On the
          steps the order is not changed there: the sheet is Show, for which purchases and the flat list have no other place. */}
      {(!(none && status === 'all') || steps) && <ListGroupBy
        key={by} label={steps ? 'Show' : 'Show and group'} chain={chosen} order={order} names={PURCHASE_NAMES} onChange={list.setChain} levels={grouped && !steps}
        before={(
          <>
            <ViewSwitch view={list.view} onChange={list.setView} />
            <label htmlFor="restocks-status">Show</label>
            <select id="restocks-status" value={status} onChange={(e) => setStatus(e.target.value as 'all' | 'posted' | 'voided')}>
              <option value="all">All purchases</option>
              <option value="posted">Not voided</option>
              <option value="voided">Voided</option>
            </select>
          </>
        )}
      />}
      {figures.whole && !plain && (
        <KeyFigure
          label={status === 'voided' ? 'Voided in these days' : 'Bought in these days'}
          covers={<Covers of={figures.covers} />}
          value={status === 'voided' ? `${figures.voided}` : figures.totalMinor === undefined ? restocksWord(figures.count) : money(figures.totalMinor)}
          note={status === 'voided' ? when : note}
        />
      )}
      {!figures.whole && !plain && figures.years.isPending && <p className="loading">Loading</p>}
      <Problem error={figures.years.error} retry={page.error ? readAgain : undefined} />
      {showing && <p className="hint">Only: {showing}</p>}
      <PageColumns label="These purchases in short" facts={facts || <></>}>
        <div data-tour="restocks-list" className="sales-list">
          {none ? (
            <EmptyState
              text={status === 'all' ? (everyDay ? 'No purchases yet.' : 'No purchases in these days.') : status === 'voided' ? 'No voided purchases in these days.' : 'No purchases in these days, leaving out voided ones.'}
              action={status !== 'all' ? { label: 'Show all purchases', onClick: () => setStatus('all') } : !everyDay ? { label: 'See every day', onClick: () => set({ from: '', to: today }, 'Every day') } : undefined}
            />
          ) : grouped ? <GroupedRestocks view={chained} range={range} status={status} render={row} /> : (
            <>
              {page.isPending && !figures.years.isPending && <p className="loading">Loading</p>}
              {!figures.years.error && <Problem error={page.error} retry={readAgain} />}
              {page.data && items.length === 0 && <EmptyState text="No purchases in these days." />}
              {items.length > 0 && <Card><RowList label={WORDS.pastPurchases}>{items.map(row)}</RowList></Card>}
              {page.hasNextPage && <button type="button" onClick={() => void page.fetchNextPage()} disabled={page.isFetchingNextPage}>{page.isFetchingNextPage ? 'Loading' : 'Show older purchases'}</button>}
            </>
          )}
          {/* Under the list, never above the figures (issue #1159, rule 49). */}
          {!none && !plain && <Hint>Every purchase is kept. If you entered one wrongly, open it and tap Correct this purchase, then enter it again with the right quantity.</Hint>}
        </div>
      </PageColumns>
    </Gate>
  );
}

export const Route = createLazyRoute('/staff/retail/restocks')({ component: reportPage(RestocksPage) });

// JUSTIFICATION-A3: a supplier's deliveries open one purchase (issue #820), read by id.
/** One purchase on its own page: its number is the title, with Voided or Recorded beside it. */
export function PurchasePage({ purchaseId }: { purchaseId: string }) {
  const [message, setMessage] = useState<string | null>(null);
  const purchase = useQuery({ queryKey: ['retail', 'restocks', 'one', purchaseId], queryFn: () => retail.getPurchase(purchaseId) });
  const suppliers = useQuery({ queryKey: ['retail', 'suppliers'], queryFn: () => retail.listSuppliers() });
  const p = purchase.data;
  useCrumbLabel(p?.purchase_no ? `Purchase ${p.purchase_no}` : undefined);
  const supplier = (suppliers.data ?? []).find((s) => s.id === p?.supplier_id);
  return (
    <Gate screen="restock" title={p?.purchase_no ? `Purchase ${p.purchase_no}` : 'Purchase'} tag={p ? <span className={p.status === 'voided' ? 'badge badge-warning' : 'badge badge-info'}>{stateOf(p)}</span> : null}>
      {message && <Success>{message}</Success>}
      {purchase.isPending && <p className="loading">Loading</p>}
      <Problem error={purchase.error} />
      <div data-tour="purchase-card">
        {p && <RestockCard purchase={p} supplier={supplier?.name} onDone={setMessage} />}
      </div>
      <div data-tour="purchase-links">
        <Card>
          <RowList label="More purchases">
            {supplier?.id && <ListRow title={`More from ${supplier.name}`} to={`/staff/retail/catalogue/suppliers/${supplier.id}`} />}
            <ListRow title={WORDS.pastPurchases} to="/staff/retail/restocks" />
          </RowList>
        </Card>
      </div>
    </Gate>
  );
}

const purchaseRoute = getRouteApi('/staff/retail/restocks/$purchaseId');

function PurchaseRoutePage() {
  const { purchaseId } = purchaseRoute.useParams();
  return <PurchasePage key={purchaseId} purchaseId={purchaseId} />;
}

export const PurchaseRoute = createLazyRoute('/staff/retail/restocks/$purchaseId')({ component: PurchaseRoutePage });
