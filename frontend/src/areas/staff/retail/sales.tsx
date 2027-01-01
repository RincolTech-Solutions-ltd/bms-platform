import { hashKey, keepPreviousData, useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loading } from '../../../components/states';
import { isSavedCopy } from '../../../offline/read-cache';
import { Link, createLazyRoute, useRouter } from '@tanstack/react-router';
import { ListSwitches, SettingRow } from '../../../app/ui/SettingRow';
import { BranchLink, BuyerLink, ItemLink, useAddress, useBuyerOpens } from './screen-link';
import { useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { LineTable } from '../../../app/ui/LineTable';
import { Highlight, NoResults, SearchBox, SearchResults } from '../../../app/ui/SearchBox';
import { useLiveSearch } from '../../../app/ui/useLiveSearch';
import { RetailError, businessToday, retail, type Sale, type SalePayment, type SalesQuery, type SalesSummaryGroup, type SalesSummaryQuery } from '../../../api/retail';
import { EmptyState } from '../../../app/ui/EmptyState';
import { ExportButton } from '../../../app/ui/ExportButton';
import { Hint } from '../../../app/ui/Hint';
import { receiptNote } from './price-state';
import { soldAsWord } from './sale-row';
import { enteredPriceMinor, enteredQty } from './units-state';
import { useCrumbLabel, useCrumbTail } from '../../../components/breadcrumbs';
import { StaffContext, useStaff } from '../context';
import { CREDIT_WRITE_OFF, DOCUMENT_ISSUE, ENTRY_LOCATION, SALE_CREATE, SALE_RETURN, SALE_VOID, branchesWhere, canIssueDocuments, canRankSellers, canUse, holdsAt } from './permissions';
import { FoldedRow, FoldedRows } from '../../../app/ui/FoldedRow';
import { KeyFigure } from '../../../app/ui/KeyFigure';
import { Card, ListRow, RowList } from '../../../app/ui/ListRow';
import { CUSTOMER_STEPS, OWE_VIEWS, StepRows, ViewPick } from './page-views';
import { WORDS } from '../../../app/glossary';
import { canWriteOff } from './sale-actions-state';
import { ReceiptPhoto } from './receipt-photo';
import { useEntryDistances, whereWords } from './entry-location';
import { settledWords } from './returns-state';
import { showDate } from './transfers';
import { Gate, Problem, money, useBranchName, useBranchView, useIsPhone, useProfitAccess } from './ui';
import { SaleDocuments } from './documents-ui';
import { ShareReceipt } from './receipt-share';
import { useRootFigures } from './sales-grouped';
import { saleTime } from './sales-grouped-state';
import { SalesChain, useChainView } from './sales-chain';
import { withinAMonth } from './few-days';
import { ALL_LEVELS, DEFAULT_CHAIN, LEVEL_NAMES, chainUser, effectiveChain, usableChain, usableLevels, usualLevels, type ChainLevel, type OpenGroups, type Selection } from './sales-chain-state';
import { clearDrillPath } from './drill-ui';
import { reportPage } from './report-page';
import { keepSteps, orderInAddress, useOpensOnSteps, useReportShops } from './reports-open';
import { useLinkedShop } from './cash-ui';
import { keep, readKept } from './remembered';
import { METHODS, methodLabel, saleState } from './sale-words';
import { More, useSales } from './sales-data';
import { SalesDays } from './sales-days';
import { usualDays } from './sales-days-state';
import { GroupBy } from './sales-group-by';
import { AmountGroups } from './sales-amount-groups';
import { useSalesVariantLevel } from './catalogue-variants';
import type { Read } from '../../../offline/kept-money';
import { PaySaleAction, PaymentsNotSaved, SaleWaits, VoidSaleAction, WriteOffSaleAction } from './sale-actions';
import { EditSaleAction } from './edit-sale';
import { ReportToolsSlot } from '../../../app/ui/PeriodPicker';
import { PickMenu } from '../../../app/ui/PickMenu';
import { ListFilter } from '../../../app/ui/ListHeader';
import { PeriodButton, reportChoices, shortRange } from '../../../app/ui/ReportHead';
import { NothingSaved, SavedReportNotice, nothingSaved, shownError, useReportOffline } from '../../../offline/saved-report';
import { CreditBuyers, type DueChoice } from './credit-buyers';
import { ContactLinks } from './contact-links';
import { DaysOrSteps, ReportViewSwitch, ShopRail, chosenUnder, reportShops, shopsWithFigures, type FiguresState, type FoundFigures, type ReportView } from './shop-rail';
import { currentDrill, readParam, useAddressText, useAddressValue, writeParams } from '../../../app/back';
import { Segmented } from '../../../app/ui/Segmented';
import { MARGIN_SORTS, type MarginSort } from './sales-margin-state';
import { showQty } from './maths';
import { Amounts } from '../../../components/Amounts';
import { useBusinessToday } from '../../../app/ui/useBusinessToday';
import { SalesItems, useSellers } from './sales-items';

// Credit sales and All sales (#145): the lists the pilot's app has, 'Credit sales' and the sales
// history, read from the sales list API in the branch chosen at the top of the page (every branch the
// session may read with "All branches"), newest first. Tapping a sale opens it with its lines. Cost and
// profit show only when the server sent them (retail.profit.read).

export { saleState, type SaleState } from './sale-words';

/**
 * Issue #1287: Return goods as a button wherever a sale or a sale line shows, so an owner finds it from the sale, its card or
 * a line. Only for a completed sale, while returns are on, to whoever may take goods back at its branch (as the form itself
 * checks), and never on a saved copy. From a line the form opens with that line first and its quantity box ready.
 */
export function ReturnGoodsButton({ sale, lineId, small = false }: { sale: Sale; lineId?: string; small?: boolean }) {
  // Read without useStaff: a sale card may be drawn outside the staff layout (a server-rendered list), and then has no button.
  const me = useContext(StaffContext)?.me;
  const offline = useReportOffline();
  if (!me || offline || sale.status !== 'completed' || !sale.id || !canUse(me, 'returns') || !holdsAt(me, SALE_RETURN, sale.branch_id)) return null;
  const line = sale.lines?.find((l) => l.id === lineId);
  return (
    <Link
      className={small ? 'btn btn-sm' : 'btn'}
      to="/staff/retail/returns/new/$saleId"
      params={{ saleId: sale.id }}
      search={lineId ? { line: lineId } : {}}
      aria-label={line ? `Return ${line.description ?? 'this item'} from sale ${sale.sale_no ?? ''}` : `Return goods from sale ${sale.sale_no ?? ''}`}
      data-testid="return-goods"
    >
      Return goods
    </Link>
  );
}

/** One sale as a card: buyer, date, amount, and for credit the due date and what is still owed, with an Open button. */
export function SaleList({ items, today, onOpen, credit, branchOf, term = '', action, saved = false }: {
  items: Sale[];
  today: string;
  onOpen: (id: string) => void;
  credit?: boolean;
  branchOf?: (id: string | undefined) => string;
  /** The words searched for, marked in the buyer's name. */
  term?: string;
  /**
   * Shown under each sale's Open button. Every list of sales passes the record-payment buttons here (issue #326, tested in
   * sale-actions.dom.test.tsx): a list that renders SaleList, or rows of its own, without it has no way to take a payment.
   */
  action?: (sale: Sale) => ReactNode;
  /** The list is the copy put back from the phone, not yet answered by the server: nothing under it can be changed. */
  saved?: boolean;
}) {
  const opens = useBuyerOpens();
  // Offline the list is a saved copy and read only (issue #976, ADR-133): no payment buttons under any sale, on every path.
  const offline = useReportOffline();
  if (items.length === 0) return <p className="empty-state">{credit ? 'No credit sales found.' : 'No sales found.'}</p>;
  return (
    <ul style={{ listStyle: 'none', padding: 0 }}>
      {items.map((s) => {
        const state = saleState(s, today);
        const isCredit = s.payment_method === 'credit';
        return (
          <li key={s.id} className="rt-card">
            <p>
              <strong className={s.buyer_name && opens(s.customer_id) ? 'target-line' : undefined}>{s.buyer_name ? <BuyerLink customerId={s.customer_id}><Highlight text={s.buyer_name} term={term} /></BuyerLink> : isCredit ? 'No buyer name' : methodLabel(s.payment_method)}</strong>{' '}
              <span className={`badge badge-${state.tone}`}>{state.label}</span>
            </p>
            <p>{showDate(s.sale_date)}, <strong><Amounts>{money(s.total_minor ?? 0)}</Amounts></strong></p>
            {isCredit && (
              <p className="hint">
                {s.due_date ? `Due ${showDate(s.due_date)}` : 'No due date'}
                <Amounts>{(s.balance_minor ?? 0) > 0 ? `, still owes ${money(s.balance_minor ?? 0)}` : ''}</Amounts>
              </p>
            )}
            {!credit && !isCredit && <p className="hint">{methodLabel(s.payment_method)}</p>}
            {soldAsWord(s) && <p className="hint">{soldAsWord(s)}</p>}
            {branchOf && <p className="hint">{branchOf(s.branch_id)}</p>}
            <button type="button" className="btn-sm" aria-label={`Open the sale of ${showDate(s.sale_date)}${s.buyer_name ? ` to ${s.buyer_name}` : ''}`} onClick={() => onOpen(s.id ?? '')}>
              Open
            </button>
            {!saved && <ReturnGoodsButton sale={s} small />}
            {!offline && !saved && action?.(s)}
          </li>
        );
      })}
    </ul>
  );
}

// JUSTIFICATION-A3: pulling the opened sale's table out as SaleLinesTable is the nice-to-have of the review of #1018
// (reuse the item-table instead of hand-rolling one); SaleDetail's markup moves here unchanged, SaleLines
// below is the only new caller.
/** One line of a sale, with the sale it belongs to (more than one sale, for the All row's day lines). */
export interface SaleLineRow { sale: Sale; line: NonNullable<Sale['lines']>[number] }

/**
 * The lines of one sale, or of every sale of a day (issue #1018), as a LineTable: shared by the opened sale and the All
 * row's day lines, so the unit, price and phone layout of a line never drift between the two. A caller with more
 * than one sale on a row (SaleLines) adds its own columns after Total.
 */
export function SaleLinesTable({ rows, extra }: {
  rows: SaleLineRow[];
  extra?: { head: string; cell: (row: SaleLineRow) => ReactNode }[];
}) {
  return (
    <div className="table-wrap" tabIndex={0}>
      <LineTable
        rows={rows}
        keyOf={({ sale, line: l }) => `${sale.id}-${l.id ?? l.line_no}`}
        columns={[
          {
            head: 'Item', is: 'item',
            cell: ({ sale, line: l }) => (
              <>
                <ItemLink productId={l.product_id} branch={sale.branch_id}>{l.description}</ItemLink>
                {l.price && <><br /><span className="hint" data-testid="price-note"><Amounts>{receiptNote(l, money)}</Amounts></span></>}
                {/* Issue #1277: the shop's stock of the item just after this line, sent on the read of one sale to a stock reader. */}
                {l.left_after_qty !== undefined && <><br /><span className="hint" data-testid="left-after">Left after this sale: {showQty(l.left_after_qty)}</span></>}
              </>
            ),
          },
          { head: 'Qty', is: 'qty', cell: ({ line }) => enteredQty(line) },
          { head: 'Selling price', is: 'price', cell: ({ line }) => money(enteredPriceMinor(line)) },
          { head: 'Total', is: 'total', cell: ({ line }) => money(line.line_total_minor ?? 0) },
          ...(extra ?? []).map((e) => ({ ...e, is: 'more' as const, bare: true })),
        ]}
      />
    </div>
  );
}

/** A sale with its lines, what was paid and what is owed; profit only when the server sent it. */
export function SaleDetail({ sale, today, branchName, titled = false, children }: { sale: Sale; today: string; branchName?: string; /** The page's own title is the sale's number and state (useSaleTitle). */ titled?: boolean; /** What is done with the sale most, right under its amount (issue #1509): Record payment and Share receipt. */ children?: ReactNode }) {
  const state = saleState(sale, today);
  const canProfit = useProfitAccess();
  // ADR-122: how far from the shop the sale was made, for the owner only; a seller never asks.
  const { me } = useStaff();
  const where = useEntryDistances('sale', [sale.id ?? ''], holdsAt(me, ENTRY_LOCATION, sale.branch_id)).get(sale.id ?? '');
  const facts: [string, ReactNode][] = [
    ['Date', showDate(sale.sale_date)],
    ...(branchName ? [['Branch', <BranchLink key="branch" branchId={sale.branch_id}>{branchName}</BranchLink>] as [string, ReactNode]] : []),
    ['Paid by', methodLabel(sale.payment_method)],
    ...(sale.seller_name ? [['Sold by', sale.seller_name] as [string, string]] : []),
    ...(sale.buyer_name ? [['Buyer', <BuyerLink key="buyer" customerId={sale.customer_id}>{sale.buyer_name}</BuyerLink>] as [string, ReactNode]] : []),
    ...(sale.buyer_contact ? [['Contact', sale.buyer_contact] as [string, string]] : []),
    ...(sale.due_date ? [['Due', showDate(sale.due_date)] as [string, string]] : []),
    ...(sale.status === 'voided' && sale.void_reason ? [['Deleted because', sale.void_reason] as [string, string]] : []),
    // Issue #1010: an edited sale names the one that replaced it, and a replacement the one it replaces and the day its money counts on.
    ...(sale.edit?.replaced_by_sale_no ? [['Replaced by', sale.edit.replaced_by_sale_no] as [string, string]] : []),
    ...(sale.edit?.replaces_sale_no ? [['Replaces', sale.edit.replaces_sale_no] as [string, string]] : []),
    ...(sale.edit?.money_day ? [['Money counted on', showDate(sale.edit.money_day)] as [string, string]] : []),
    ...(sale.delivery_fee_owed_minor ? [['Delivery fee owed', `${money(sale.delivery_fee_owed_minor)} on the account, paid on its order`] as [string, string]] : []),
    ...(sale.write_off ? [['Written off', `${showDate(sale.write_off.written_off_on)}, ${money(sale.write_off.unpaid_minor ?? 0)} owed was cleared${sale.write_off.delivery_fee_minor ? `, of which ${money(sale.write_off.delivery_fee_minor)} was the delivery fee` : ''}: ${sale.write_off.reason ?? ''}`] as [string, string]] : []),
  ];
  const owed = sale.status === 'voided' ? 0 : (sale.balance_minor ?? 0);
  const owes = sale.payment_method === 'credit' && owed > 0;
  const due = sale.due_date ? `due ${shortRange(sale.due_date, sale.due_date, today)}` : 'no due date';
  return (
    <section aria-label="Sale" className="sale-detail">
      {!titled && <h2>Sale {sale.sale_no} <span className={`badge badge-${state.tone}`}>{state.label}</span></h2>}
      {/* Issue #1509: a debt says what is left of it, any other sale its total. */}
      <KeyFigure
        label={owes ? 'Still owed' : 'Total'} covers="one record" value={money(owes ? owed : (sale.total_minor ?? 0))}
        note={owes ? `of ${money(sale.total_minor ?? 0)}, ${due}` : `${methodLabel(sale.payment_method)}, ${shortRange(sale.sale_date ?? '', sale.sale_date ?? '', today)}`}
      />
      {children}
      <SaleLinesTable rows={(sale.lines ?? []).map((line) => ({ sale, line }))} />
      <div className="table-wrap facts-table"><table>
        <tbody>
          <tr><td>Total</td><td className="num">{money(sale.total_minor ?? 0)}</td></tr>
          {sale.payment_method === 'credit' && <tr><td>Paid</td><td className="num">{money(sale.paid_minor ?? 0)}</td></tr>}
          {sale.payment_method === 'credit' && <tr><td>Still owes</td><td className="num">{money(sale.balance_minor ?? 0)}</td></tr>}
          {canProfit && sale.profit_minor !== undefined && <tr><td>Profit on this sale</td><td className="num">{money(sale.profit_minor)}</td></tr>}
        </tbody>
      </table></div>
      <div className="table-wrap facts-table"><table>
        <tbody>
          {facts.map(([k, v]) => <tr key={k}><td>{k}</td><td className="num">{v}</td></tr>)}
        </tbody>
      </table></div>
      <ContactLinks contact={sale.buyer_contact} name={sale.buyer_name} />
      {where && <p data-testid="sale-where">Where: {whereWords(where)}</p>}
      {/* As the server rules (review of #846): the person who made the sale, or whoever may cancel sales at its branch. */}
      <ReceiptPhoto kind="sale" recordId={sale.id} has={sale.has_receipt_photo}
        canAdd={sale.status !== 'voided' && holdsAt(me, SALE_CREATE, sale.branch_id) && (sale.created_by === me.user_id || holdsAt(me, SALE_VOID, sale.branch_id))} />
    </section>
  );
}

/** What is done with a sale now and then, each one tap away (issue #1509). A row shows only to whoever may do what is in it. */
function MoreForSale({ sale, branchName }: { sale: Sale; branchName?: string }) {
  const { me } = useStaff();
  const at = sale.branch_id;
  const done = sale.status === 'completed';
  const returns = done && canUse(me, 'returns') && holdsAt(me, SALE_RETURN, at);
  const documents = canIssueDocuments(me) && holdsAt(me, DOCUMENT_ISSUE, at);
  const change = done && holdsAt(me, SALE_VOID, at);
  const writeOff = canWriteOff(sale) && holdsAt(me, CREDIT_WRITE_OFF, at);
  if (!returns && !documents && !change && !writeOff) return null;
  return (
    <FoldedRows label="More for this sale">
      {returns && <ListRow title="Return goods" to={`/staff/retail/returns/new/${sale.id ?? ''}`} tour="return-goods" />}
      {documents && <FoldedRow label="Invoice or delivery note" tour="sale-documents-row"><SaleDocuments saleId={sale.id ?? ''} status={sale.status} branchId={at} /></FoldedRow>}
      {change && (
        <FoldedRow label="Edit or delete" tour="sale-change">
          <EditSaleAction sale={sale} />
          <VoidSaleAction sale={sale} branchName={branchName} />
        </FoldedRow>
      )}
      {writeOff && <FoldedRow label="Write off the debt" tour="sale-write-off"><WriteOffSaleAction sale={sale} /></FoldedRow>}
    </FoldedRows>
  );
}

/** The title of a page that shows one sale (issue #1509): its number, with its state beside it. It reads the sale OpenSale loads. */
export function useSaleTitle(id: string | null): { /** None until the sale is read. */ title?: string; tag?: ReactNode } {
  const sale = useQuery({ queryKey: ['retail', 'sale', id], queryFn: () => retail.getSale(id ?? ''), enabled: false }).data;
  if (!id || !sale?.sale_no) return {};
  const state = saleState(sale, businessToday());
  return { title: `Sale ${sale.sale_no}`, tag: <span className={`badge badge-${state.tone}`}>{state.label}</span> };
}

export function OpenSale({ id, onClose, page = false, titled = page, leave }: {
  id: string;
  onClose: () => void;
  /** The sale's own page (issue #336): it names its crumb, not adds one. */
  page?: boolean;
  /** The page's title is the sale (useSaleTitle), and Back closes it: no heading and no button for that here. */
  titled?: boolean;
  /** The words of the way to the list, for a person who came by a link and has no list to go back to. */
  leave?: string;
}) {
  const nameOf = useBranchName();
  const { me } = useStaff();
  const today = useBusinessToday();
  const saleKey = ['retail', 'sale', id];
  const sale = useQuery({ queryKey: saleKey, queryFn: () => retail.getSale(id) });
  const saleHash = useQueryClient().getQueryCache().find({ queryKey: saleKey, exact: true })?.queryHash ?? hashKey(saleKey);
  // Customer returns (returns capability, issue #201): offered only while it is on, to whoever may take goods back at the branch.
  const mayReturn = sale.data !== undefined && canUse(me, 'returns') && holdsAt(me, SALE_RETURN, sale.data.branch_id);
  const returns = useQuery({ queryKey: ['retail', 'sale-returns', id], queryFn: () => retail.listSaleReturns(id), enabled: mayReturn });
  const crumb = sale.data?.sale_no ? `Sale ${sale.data.sale_no}` : undefined;
  useCrumbTail(page ? undefined : crumb, onClose);
  useCrumbLabel(page ? crumb : undefined);
  // Offline a sale is the copy saved on this phone (issue #976, ADR-133): marked as saved, and nothing on it can be changed.
  const offline = useReportOffline();
  // Nor while it still shows the saved copy online (a refresh that failed): a balance that may be old is never acted on.
  // Read through the query's own dataUpdatedAt, so a server answer equal to the copy still renders the sale live again.
  const saved = isSavedCopy({ queryHash: saleHash, state: { data: sale.data, dataUpdatedAt: sale.dataUpdatedAt } });
  const live = sale.data !== undefined && !offline && !saved;
  const noCopy = nothingSaved(sale, offline);
  return (
    <>
      {!titled && <button type="button" onClick={onClose}>Back to the list</button>}
      <SavedReportNotice report="sales" />
      {noCopy ? <NothingSaved what="sale" /> : sale.isPending && <Loading />}
      {/* The server answers 404 for an unknown sale and for one at a branch this person may not read (SalesService.get). */}
      {sale.error instanceof RetailError && (sale.error.status === 404 || sale.error.status === 403) ? (
        <EmptyState text="This sale was not found. The link may be old, or the sale is at a branch you do not work at." />
      ) : (
        !noCopy && <Problem error={shownError(sale)} />
      )}
      {!sale.data && (noCopy || !sale.isPending) && <PaymentsNotSaved saleId={id} />}
      {live && <SaleWaits sale={sale.data!} />}
      {sale.data && (
        <SaleDetail sale={sale.data} today={today} branchName={nameOf(sale.data.branch_id)} titled={titled}>
          {live ? <PaySaleAction sale={sale.data} read={sale} /> : <PaymentsNotSaved saleId={sale.data.id} />}
          {live && <ShareReceipt sale={sale.data} folded second={sale.data.status === 'completed' && (sale.data.balance_minor ?? 0) > 0} />}
        </SaleDetail>
      )}
      {live && <MoreForSale sale={sale.data!} branchName={nameOf(sale.data!.branch_id)} />}
      {mayReturn && (returns.data ?? []).length > 0 && (
        <section aria-label="Returns of this sale" data-testid="sale-returns">
          <h3>Returns of this sale</h3>
          <ul>
            {(returns.data ?? []).map((r) => (
              <li key={r.id}>
                <Link to="/staff/retail/returns/$returnId" params={{ returnId: r.id ?? '' }}>{r.credit_note_no}</Link>: <Amounts>{money(r.total_minor ?? 0)}</Amounts>, {settledWords(r)}{r.status === 'voided' ? ' (voided)' : ''}
              </li>
            ))}
          </ul>
        </section>
      )}
      {leave && <Card><RowList><ListRow title={leave} onClick={onClose} tour={page ? 'sale-page-back' : undefined} /></RowList></Card>}
    </>
  );
}

// JUSTIFICATION-A3: DaySales is the one small component that loads a day's sales with the screen's own useSales, SaleList and More (issue #328).
/** The sales of one opened day (issue #328): loaded only now, with the list's own filters and cards. */
function DaySales({ day, range, filter, today, credit, onOpen, branchOf, term, action, byAmount }: {
  /** Absent: no day range, the whole filtered list (Credit sales still owing, where grouping would hide the debts). */
  day?: string;
  /** The days of a group of the chain (issue #341), instead of one day. */
  range?: { from?: string; to?: string };
  filter: Omit<SalesQuery, 'cursor' | 'signal' | 'from' | 'to'>;
  today: string;
  credit?: boolean;
  onOpen: (id: string) => void;
  branchOf?: (id: string | undefined) => string;
  term: string;
  /** The buttons under each sale (Record payment), as SaleList takes them: a day's list with none cannot take a payment. */
  action?: (sale: Sale, read: Read) => ReactNode;
  /** Issue #983: the sales grouped by their amount in this view (All sales only). */
  byAmount?: ReportView;
}) {
  const { query, items, saved } = useSales({ ...filter, from: range ? range.from : day, to: range ? range.to : day }, true);
  const actionOf = action && ((s: Sale) => action(s, query));
  const offline = useReportOffline();
  // The last search's rows shown while this one loads are not this search's copy (fourth review of #977): offline they never stand in.
  if (nothingSaved({ ...query, data: query.isPlaceholderData ? undefined : query.data }, offline)) return <NothingSaved from={range ? range.from : day} />;
  return (
    <>
      {query.isPending && <Loading />}
      <Problem error={shownError(query)} retry={() => void query.refetch()} />
      <SearchResults fetching={query.isPlaceholderData}>
      {query.data && (byAmount && items.length > 0 ? (
        <AmountGroups key={byAmount} items={items} view={byAmount} more={query.hasNextPage} renderSales={(list) => <SaleList items={list} today={today} credit={credit} onOpen={onOpen} branchOf={branchOf} term={term} action={actionOf} saved={saved} />} />
      ) : (
        <SaleList items={items} today={today} credit={credit} onOpen={onOpen} branchOf={branchOf} term={term} action={actionOf} saved={saved} />
      ))}
      </SearchResults>
      {!offline && !saved && <More query={query} />}
    </>
  );
}

/**
 * The status the day total sums (SalesSummaryRepository: `retail_sales.status = 'completed'`, always, never a
 * filter the caller can widen): the All row's lines must be asked for the same status, or the two disagree.
 */
const SUMMARY_STATUS = 'completed' as const;

// JUSTIFICATION-A3: SaleLines is the one small component the end of the chain needs, loading the chosen group's own
// sales with the screen's useSales and flattening their lines (issues #1018 and #1060); it adds no new query.
/**
 * Every line sold under what was chosen, newest first, with the chosen row's own total (issue #1060, after issue
 * #1018's day lines): what an item (or All at the last level) opens onto. Under a category or an item only the lines of
 * `products` are listed: the sales asked for are whole sales that include it, but the row above summed that share only.
 * A sale's own total is always the sum of its own lines (SalesService.record sums `NewLine.lineTotalMinor` once, with
 * nothing added after), so the lines listed always add up to the total shown above them.
 */
function SaleLines({ sel, filter, group, products, onOpen, profitView = false, rows: asRows = false }: {
  sel: Selection;
  filter: Omit<SalesQuery, 'cursor' | 'signal' | 'from' | 'to'>;
  group?: SalesSummaryGroup;
  products?: ReadonlySet<string>;
  onOpen?: (id: string) => void;
  /** The Profit switch is on: the line above says the profit beside the sales, as the row tapped showed it. */
  profitView?: boolean;
  /** Issue #1861: one row for each sale, which opens it; what can be done with a sale (Return goods) is in the sale. */
  rows?: boolean;
}) {
  const { query, items } = useSales({ ...filter, from: sel.from, to: sel.to }, true);
  const offline = useReportOffline();
  // Issue #1287: a Return column only for someone who may take goods back somewhere; each cell checks the sale's own branch.
  const { me } = useStaff();
  const returnsHere = !offline && canUse(me, 'returns') && (me.branches ?? []).some((b) => holdsAt(me, SALE_RETURN, b.id));
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = query;
  // Within a month the lines are read whole (ADR-139): the total above is the group's own figure, so every page is in
  // before the lines show, or they would sum to less than it while a later page is still on its way. `incomplete`
  // stays true on a failed page too (review of #1020): a partial list is never shown under the full total, stuck or not.
  // Wider (All at every level, up to every sale ever recorded; review of #1060), the newest sales' lines come a page at
  // a time with Show more, under words that say so, never a phone reading the whole history before it shows anything.
  const whole = withinAMonth(sel.from, sel.to);
  useEffect(() => {
    if (whole && hasNextPage && !isFetchingNextPage && !isFetchNextPageError) void fetchNextPage();
  }, [whole, hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);
  if (nothingSaved({ ...query, data: query.isPlaceholderData ? undefined : query.data }, offline)) return <NothingSaved from={sel.from} />;
  const incomplete = whole && (hasNextPage ?? false);
  const rows: SaleLineRow[] = items.flatMap((sale) => (sale.lines ?? []).filter((line) => !products || products.has(line.product_id ?? '')).map((line) => ({ sale, line })));
  // In the profit view the row tapped showed its profit, or nothing where the server sent none: the line here says both
  // figures by name, or only the sales by name, never an unlabelled cash total under the Profit switch (review of #1060).
  // Over a wider range only some lines are listed yet, so the total is named as the total of all of them.
  const all = whole ? '' : ' of all of them';
  // Never the group's total over the lines of the last search.
  const total = group && !query.isPlaceholderData && (profitView
    ? (group.profit_minor !== undefined
      ? `Sales${all} ${money(group.total_minor ?? 0)}, profit ${money(group.profit_minor)}`
      : `Sales${all} ${money(group.total_minor ?? 0)}, profit not shown`)
    : `Total${all} ${money(group.total_minor ?? 0)}`);
  return (
    <>
      {(query.isPending || (incomplete && !isFetchNextPageError)) && <Loading />}
      {/* Older sales that did not come say why, with their Try again. */}
      <Problem error={shownError(query) ?? (isFetchNextPageError ? query.error : null)} retry={() => (isFetchNextPageError ? void fetchNextPage() : void query.refetch())} />
      {query.data && !incomplete && (rows.length === 0 && !hasNextPage ? <p className="empty-state">No sales here.</p> : (
        <>
          {total && <p className="rt-group-note"><Amounts>{total}</Amounts></p>}
          {!whole && hasNextPage && <p className="rt-group-note">The lines of the newest {salesCount(items.length)} so far. Show more for older ones.</p>}
          <SearchResults fetching={query.isPlaceholderData}>
          {asRows && onOpen ? (
            <Card>
              <RowList label="Sales">
                {rows.map(({ sale, line }) => {
                  const what = `${enteredQty(line)} x ${money(enteredPriceMinor(line))}`;
                  const on = sale.sale_date ?? '';
                  const when = [showDate(on), saleTime(sale.created_at)].filter(Boolean).join(', ');
                  // With no item chosen the row is named by its item, and the day is short so that it stays one line on a phone.
                  const named = !sel.itemId && line.description;
                  return (
                    <ListRow
                      key={`${sale.id}-${line.id ?? line.line_no}`} title={named || when} meta={named ? `${shortRange(on, on, businessToday())}, ${what}` : what}
                      amount={money(line.line_total_minor ?? 0)} tag={methodLabel(sale.payment_method)} onClick={() => onOpen(sale.id ?? '')}
                    />
                  );
                })}
              </RowList>
            </Card>
          ) : (
          <SaleLinesTable
            rows={rows}
            extra={[
              { head: 'Day', cell: ({ sale }) => `${showDate(sale.sale_date)}, ${saleTime(sale.created_at)}` },
              { head: 'Paid by', cell: ({ sale }) => methodLabel(sale.payment_method) },
              ...(onOpen ? [{
                head: 'Sale',
                cell: ({ sale }: SaleLineRow) => (
                  <button type="button" className="btn-link" aria-label={`Open sale ${sale.sale_no ?? ''}`} onClick={() => onOpen(sale.id ?? '')}>{sale.sale_no}</button>
                ),
              }] : []),
              ...(returnsHere ? [{ head: 'Return', cell: ({ sale, line }: SaleLineRow) => <ReturnGoodsButton sale={sale} lineId={line.id} small /> }] : []),
            ]}
          />
          )}
          </SearchResults>
          {!whole && !offline && <More query={query} />}
        </>
      ))}
    </>
  );
}

const salesCount = (n: number) => (n === 1 ? '1 sale' : `${n} sales`);

/** The sales list's filters for the group a person opened: the screen's own, narrowed by what was chosen above it (issue #341). */
function salesFor<F extends Omit<SalesQuery, 'cursor' | 'signal' | 'from' | 'to'>>(filter: F, sel: Selection): F {
  return { ...filter, branchId: sel.branchId ?? filter.branchId, ...(sel.paymentMethod ? { paymentMethod: sel.paymentMethod } : {}), sellerId: sel.sellerId ?? filter.sellerId, categoryId: sel.categoryId, productId: sel.itemId ?? filter.productId };
}

/** The sale shown open, if it was opened under this branch choice: a change of branch closes it. */
export function openUnder(opened: { key: string; id: string } | null, key: string): string | null {
  return opened && opened.key === key ? opened.id : null;
}

type SalesPath = '/staff/retail/sales' | '/staff/retail/credit-sales';

/**
 * The sale shown open (issue #336): `?sale=<id>` in the address, so a sale number on another screen opens it, the address can
 * be shared, and Back closes it. A change of branch after it opened closes it, as before.
 */
function useOpenSale(key: string, to: SalesPath): [string | null, (id: string | null) => void] {
  const address = useAddress();
  // Outside a router (a test drawing the list alone) the open sale is the screen's own state, as before.
  const [local, setLocal] = useState<{ key: string; id: string } | null>(null);
  const fromAddress = typeof address.search.sale === 'string' && address.search.sale !== '' ? address.search.sale : null;
  // The branch choice the sale in the address was opened under. It is taken again when the address names another sale, and while
  // the branch is not known yet (key '': the session's branch settles after the first render), so a shared link is never closed
  // by the page loading; only a change of branch after that closes it (review of #797).
  const openedAt = useRef({ sale: fromAddress, key });
  if (openedAt.current.sale !== fromAddress || openedAt.current.key === '') openedAt.current = { sale: fromAddress, key };
  const id = address.routed ? openUnder(fromAddress ? { key: openedAt.current.key, id: fromAddress } : null, key) : openUnder(local, key);
  const { routed, go } = address;
  useEffect(() => {
    if (routed && fromAddress && id === null) go(to, {}, true);
  }, [routed, fromAddress, id, go, to]);
  return [id, (next) => {
    openedAt.current = { sale: next, key };
    if (routed) go(to, next ? { sale: next } : {});
    else setLocal(next === null ? null : { key, id: next });
  }];
}

/** How Credit sales lists (issue #1509): buyer by buyer, or the sales one by one. */
type Owing = 'buyers' | 'owing' | 'overdue' | 'paid' | 'all';
const OWING: { value: Owing; label: string; hint?: string }[] = [
  { value: 'buyers', label: 'Who owes', hint: 'Customer by customer' },
  { value: 'owing', label: 'Still owing', hint: 'Sale by sale' },
  { value: 'overdue', label: 'Overdue', hint: 'Sale by sale' },
  { value: 'paid', label: 'Paid' },
  { value: 'all', label: 'All credit sales' },
];
export function CreditSales() {
  const top = useBranchView();
  const nameOf = useBranchName();
  const search = useLiveSearch({ urlParam: 'buyer' });
  // In the address, each a step of its own, so Back from a sale or a buyer finds the list as it was. A link into the levels opens them.
  // Issue #1873: who owes, as always, until this person picks All credit sales (the steps) on this phone; then the steps, until they pick
  // Who owes again. A link that names who or what is owed opens that.
  const { me } = useStaff();
  const steps = useOpensOnSteps('credit');
  const [linked] = useState<Owing>(() => (currentDrill().size > 0 || (steps && !['who', 'due', 'buyer'].some((p) => readParam(p))) ? 'all' : 'buyers'));
  const [owing, setShown] = useAddressText<Owing>('show', linked, (raw) => OWING.some((o) => o.value === raw), true, false, steps ? 'all' : 'buyers');
  const setOwing = (next: Owing) => {
    if (next === 'all' || next === 'buyers') keepSteps(me, 'credit', next === 'all');
    setShown(next);
  };
  // Issue #1889: By customer and By sale are this page's two ways of listing; By how late opens its own address.
  const pickView = (view: string) => {
    if (view === 'customer') setOwing('buyers');
    else if (view === 'sale') setOwing(steps ? 'all' : 'owing');
    else return false;
    return true;
  };
  // Issue #1861: on the levels the shops are the first step, whichever is chosen at the top.
  const shops = useReportShops('retail.sale.read', owing === 'all');
  const all = top.all || shops.every;
  const branchId = shops.every ? null : top.branchId;
  const [due, setDue] = useAddressText<DueChoice>('due', 'all', (raw) => ['late', 'soon', 'later'].includes(raw));
  const [who, setWho] = useAddressText<string>('who', '');
  const [open, setOpen] = useOpenSale(top.all ? 'all' : (top.branchId ?? ''), '/staff/retail/credit-sales');
  // A sale tapped here is a step of its own, closed by Back. One reached by a link has no list behind it, so it keeps a row to the
  // list, as does one opened in place outside a router (a test drawing the list alone).
  const router = useRouter({ warn: false });
  const tapped = useRef<string | null>(null);
  const openHere = (id: string) => { tapped.current = router ? id : null; setOpen(id); };
  const saleTitle = useSaleTitle(open);
  const title = open ? (saleTitle.title ?? 'Sale') : undefined;
  const today = businessToday();
  // Only the levels remember where they stood: the list of buyers opens nothing by itself. All credit sales are the steps.
  const view = useChainView(chainUser(me), 'credit', owing === 'buyers' ? new Map() : undefined, owing === 'all');
  // Issue #384: the Size and colour level is offered once the business has an item with sizes and colours.
  const variants = useSalesVariantLevel();
  const levels = usableLevels(canRankSellers(me, all ? null : branchId), variants);
  const shown = usableChain(view.chain, canRankSellers(me, all ? null : branchId), variants);
  const chain = effectiveChain(shown, !all || shops.passed);
  const filter = { branchId: all ? undefined : (branchId ?? undefined), buyer: search.term, paymentMethod: 'credit' as const, owing: owing === 'all' || owing === 'buyers' ? undefined : owing };
  // Debts still owing or overdue are listed together, oldest groups included: nothing is open to start with, so a debt in an old month would otherwise be hidden.
  const flat = owing === 'owing' || owing === 'overdue';
  // Issue #1319 (ADR-196): the level on screen, what was opened above it, the Show filter and the buyer search.
  const creditExport = (level: ChainLevel | undefined, sel: Selection) => ({
    level,
    branch_id: sel.branchId ?? filter.branchId ? [sel.branchId ?? filter.branchId] : undefined,
    from: sel.from, to: sel.to, buyer: filter.buyer || undefined, owing: filter.owing,
    seller_id: sel.sellerId, category_id: sel.categoryId, item_id: sel.itemId,
  });
  const phone = useIsPhone();
  const { nothing, ...figures } = useRootFigures(filter, {}, (all || branchId !== null) && !flat && owing !== 'buyers');
  // Issue #1861: only the level on screen; issue #1873: the order of the levels and the search behind Filter, with words.
  const plain = view.plain && owing === 'all';
  const buyerSearch = <SearchBox id="credit-buyer" label="Buyer, phone or sale number" search={search} {...figures} />;
  const groupBy = !nothing && <GroupBy chain={shown} levels={levels} onChange={view.setChain} />;
  return (
    <Gate screen="creditSales" title={title ?? WORDS.customersWhoOwe} tag={open ? saleTitle.tag : undefined} head={!open && <>{!who && <ViewPick views={OWE_VIEWS} now={owing === 'buyers' ? 'customer' : 'sale'} onPick={pickView} />}<PickMenu title="Show" tour="credit-owing" picks={OWING} value={owing} now={plain ? 'All' : undefined} onPick={setOwing} />{plain && <ListFilter on={Number(search.term !== '')} done="Show the sales" onClear={search.clear}>{groupBy}{buyerSearch}</ListFilter>}{(!phone || plain) && <ReportToolsSlot />}</>}>
      {open ? (
        <OpenSale key={open} id={open} onClose={() => setOpen(null)} titled leave={tapped.current === open ? undefined : 'See all credit sales'} />
      ) : owing === 'buyers' ? (
        <>
          <SavedReportNotice report="sales" />
          <CreditBuyers
            branchId={filter.branchId} enabled={all || branchId !== null} search={search} due={due} onDue={setDue} who={who} onWho={setWho}
            onOpen={openHere} onEverySale={() => setOwing('owing')} branchOf={all ? nameOf : undefined}
          />
          {!who && <StepRows steps={CUSTOMER_STEPS} />}
        </>
      ) : (
        <>
          {!plain && buyerSearch}
          {plain && search.term !== '' && <p className="hint">Showing: {filterWords({ from: '', to: today, today, buyer: search.term, method: '', item: '', byAmount: false })}</p>}
          {/* Issue #1319 (ADR-196): the debts on screen, every one, the search masked in the file. */}
          {flat && <ExportButton exportKey="retail.export.credit_sales" what="the credit sales on screen" params={creditExport(undefined, {})} />}
          {flat ? (
            <DaySales filter={{ ...filter, status: SUMMARY_STATUS }} today={today} credit onOpen={openHere} branchOf={all ? nameOf : undefined} term={search.term} action={(s, read) => <PaySaleAction compact sale={s} read={read} />} />
          ) : (
          <>
            {!plain && groupBy}
            <SalesChain
              rootLabel="Credit sales" credit filter={filter} range={{}} chain={chain} view={view} enabled={all || branchId !== null}
              exporting={{ key: 'retail.export.credit_sales', what: 'the credit sales on screen', params: creditExport }}
              empty={search.term ? <NoResults term={search.term} onClear={search.clear} noun="credit sales" /> : undefined}
              renderSales={(sel) => <DaySales range={sel} filter={salesFor({ ...filter, status: SUMMARY_STATUS }, sel)} today={today} credit onOpen={openHere} branchOf={all ? nameOf : undefined} term={search.term} action={(s, read) => <PaySaleAction compact sale={s} read={read} />} />}
              renderLines={(sel, group, only) => <SaleLines sel={sel} filter={salesFor({ ...filter, status: SUMMARY_STATUS }, sel)} group={group} products={only} onOpen={openHere} rows={plain} />}
            />
          </>
          )}
        </>
      )}
    </Gate>
  );
}

/**
 * How All sales lists (issue #1509): day by day, or by the levels a person chose (shop, year, month and on); or (issue #1616) all
 * items, one row each across every sale, which is in the address only and never kept, so what the page opens on stays as it was.
 */
type SalesBy = 'days' | 'levels' | 'items';
const isDay = (raw: string) => /^\d{4}-\d{2}-\d{2}$/.test(raw);
const EVERY_DAY = { from: '', to: '' };

/**
 * What All sales opens on: a link into the levels as it was made; else the view this person last tapped on this phone (issue #1873,
 * ADR-259 as amended): the steps over every day, or the days with their last choice of days; else the day view on this week.
 */
function openingOn(user: string, today: string, linked: boolean): { by: SalesBy; days: { from: string; to: string } } {
  if (linked && currentDrill().size > 0) return { by: 'levels', days: EVERY_DAY };
  // Issue #1870: a link that names one day (a line of a Cash book day) opens it day by day, whatever view this person kept.
  if (linked && isDay(readParam('day') ?? '') && readParam('by') === null) return { by: 'days', days: usualDays(today) };
  if (readKept(user, 'sales.by') === 'levels') return { by: 'levels', days: EVERY_DAY };
  const name = readKept(user, 'sales.days');
  const named = name === 'Every day' ? EVERY_DAY : reportChoices(today).find((c) => c.label === name);
  // This week goes on to the new day in a page left open overnight, as it does where nobody chose it.
  return { by: 'days', days: name === 'This week' || !named ? usualDays(today) : { from: named.from, to: named.to } };
}

/**
 * What All sales had chosen and open when it opened a sale (issue #933). The sale opens at its own address, a route of its own,
 * so Back to the list finds the same days, searches and groups open. It is kept for the history entry the list was on
 * (`entry`, at `index`), so reaching All sales from the menu or a link starts it fresh; the one other way in that takes it is
 * the sale page's See all sales (`adopt`). Never past the business day it was left on. In memory only: this tab, this person,
 * this branch choice and this chain of levels; the history entry carries no part of it.
 */
interface AllSalesKept { entry: string; index: number; page?: string; adopt?: boolean; sale: string; day: string; user: string; key: string; chain: string; from: string; to: string; buyer: string; method: SalePayment | ''; item: string; productId: string; open: OpenGroups; shop: string | null; view: ReportView; byAmount: boolean; sort?: MarginSort; by: SalesBy; opened: string }
let allSalesKept: AllSalesKept | null = null;

/**
 * Whether the sale page at history entry `at` is the one All sales opened, with the list just before it, so its way back is
 * Back, which finds the list as it was. The same sale reached again another way (a credit note, a link) is another entry, and
 * its way back opens All sales.
 */
export const openedFromAllSales = (saleId: string, at: { __TSR_key?: string; __TSR_index: number }) =>
  allSalesKept?.sale === saleId &&
  // The sale page sits at the index right after the list, known before it opens; its key is added once the move settles,
  // so a press before that still goes Back.
  at.__TSR_index === allSalesKept.index + 1 &&
  (allSalesKept.page === undefined || allSalesKept.page === at.__TSR_key);

/** The sale page opens All sales anew (not by Back): the list it opens takes what was kept, still only that business day. */
export function keepAllSalesForNext() {
  if (allSalesKept) allSalesKept.adopt = true;
}

export function AllSales() {
  const top = useBranchView();
  const nameOf = useBranchName();
  const today = businessToday();
  const { me } = useStaff();
  const key = top.all ? 'all' : (top.branchId ?? '');
  const user = chainUser(me);
  const router = useRouter({ warn: false });
  const entry = router?.state.location.state.__TSR_key;
  const [{ kept, stale }] = useState(() => {
    const k = allSalesKept;
    // Never past the business day it was left on: a buyer search, the To date and the open groups are not kept over midnight.
    const fresh = k !== null && ((entry !== undefined && k.entry === entry) || k.adopt === true) && k.day === today && k.user === user && k.key === key && k.chain === JSON.stringify(orderInAddress(ALL_LEVELS, DEFAULT_CHAIN));
    // A sale was opened from this list earlier in the session, but not in a way that keeps it (a new business day, a
    // different entry, shop or chain): the remembered drill-down path (issue #1019) is cleared along with it, so a day
    // that starts fresh, or a list reached another way, never finds a stale place to open on.
    if (k !== null && !fresh) clearDrillPath(user, 'all');
    return { kept: fresh ? k : null, stale: k !== null && !fresh };
  });
  useEffect(() => { allSalesKept = null; }, []);
  // Issue #1509: day by day, this week, unless this person last chose otherwise or a link names a level; issue #1614: or saved their own order.
  const [opening] = useState(() => openingOn(user, today, !stale));
  // An address that names no view (the menu's link) is the one this page opened on: the person's last tap (issue #1873).
  const [by, setBy] = useAddressText<SalesBy>('by', kept?.by ?? opening.by, (raw) => raw === 'days' || raw === 'levels' || raw === 'items', true, stale, opening.by);
  // Issue #1861: on the levels the shops are the first step, whichever is chosen at the top. Issue #1870: a line of a Cash book day names
  // its shop, which stands until the person chooses at the top.
  const linkedShop = useLinkedShop();
  const everyShop = useReportShops('retail.sale.read', by === 'levels' && !linkedShop);
  const all = !linkedShop && (top.all || everyShop.every);
  const branchId = linkedShop || (everyShop.every ? null : top.branchId);
  const usual = opening.days;
  // Issue #1075 (review of b292d9a): the period, the way of paying, the item, the Cash or Profit view and Group by amount are
  // in the address, each change a history step (the days one step for both ends); the typed buyer and item words are kept there
  // too but replace the step, so Back never undoes letters. A reload keeps them all; what the sale page kept fills any gap.
  // Issue #1079 (review of 18b8eea): the empty period is open-ended, `to: ''` in the value and the address, read as the
  // business day only where the period is used. Nothing stored moves at midnight, and a list left open overnight still
  // takes the new day's sales with no "Up to" nobody chose.
  // Before the levels' hook (useChainView) on purpose: on Back the days are read first, so an opened year is never checked against the days left (issue #1758).
  const [days, setDays] = useAddressValue<{ from: string; to: string }>('days', kept ? { from: kept.from, to: kept.to } : usual, (d) => `${d.from}~${d.to}`, (raw) => {
    const [a, b] = raw.split('~');
    return a !== undefined && b !== undefined && /^(\d{4}-\d{2}-\d{2})?$/.test(a) && /^(\d{4}-\d{2}-\d{2})?$/.test(b) ? { from: a, to: b } : undefined;
  }, true, stale, usual);
  const [opened, setOpened] = useAddressText('day', kept?.opened ?? '', isDay, true, stale, '');
  // A stale handback starts fresh (issue #933): the views the address still names from before are cleared from it once.
  useEffect(() => {
    if (stale) writeParams({ by: null, day: null, days: null, paid: null, seller: null, sold: null, product: null, view: null, amounts: null, buyer: null, item: null, shop: null, sort: null, order: null }, false);
  }, [stale]);
  const from = days.from;
  const to = days.to || today;
  const search = useLiveSearch({ initialText: kept?.buyer, urlParam: stale ? undefined : 'buyer' });
  const [method, setMethod] = useAddressText<SalePayment | ''>('paid', kept?.method ?? '', (raw) => ['cash', 'mobile_money', 'bank', 'credit'].includes(raw), true, stale, '');
  const itemBox = useLiveSearch({ initialText: kept?.item, urlParam: stale ? undefined : 'item' });
  const itemSearch = itemBox.term;
  const [productId, setProductId] = useAddressText('product', kept?.productId ?? '', undefined, true, stale, '');
  // Issue #975: with All branches at the top, the shop list narrows the report to one shop (null is All), and the owner reads it
  // by the money taken or by profit.
  // The shop is kept with the top bar's choice it was made under, so a change of branch up there starts on All again.
  // Issue #1075 (review of 3b52dde): the shop chosen is in the address too, `shop=<top bar choice>|<shop>`, one history step.
  const [shopPick, setShopPick] = useAddressValue<{ key: string; id: string | null }>('shop', { key, id: kept?.shop ?? null }, (p) => (p.id === null ? null : `${p.key}|${p.id}`), (raw) => {
    const bar = raw.indexOf('|');
    return bar < 0 || bar === raw.length - 1 ? undefined : { key: raw.slice(0, bar), id: raw.slice(bar + 1) };
  }, true, stale, { key, id: null });
  // Issue #1060: the shop is the first level of the list itself (All, then each shop, one bare list); the row of shop
  // chips (issue #975) stays only for a person who took Shop out of the Group by order.
  // Issue #1075: a stale handback also leaves the level the address still names, so the list starts at the top.
  const groups = useChainView(user, 'all', kept?.open ?? (stale || by === 'days' ? new Map() : undefined), by === 'levels');
  const daily = by === 'days';
  const allItems = by === 'items';
  const railShown = by === 'levels' && all && !groups.chain.includes('branch');
  const shop = all && (daily || allItems || railShown) ? chosenUnder(shopPick, key) : null;
  const canProfit = useProfitAccess();
  const [chosenView, setView] = useAddressText<ReportView>('view', kept?.view ?? 'cash', (raw) => raw === 'cash' || raw === 'profit', true, stale, 'cash');
  // Issue #1252: in the Profit view every level's rows go by profit or by margin, a view switch of its own in the address.
  const [marginSort, setMarginSort] = useAddressText<MarginSort>('sort', kept?.sort ?? 'profit', (raw) => (MARGIN_SORTS as readonly string[]).includes(raw), true, stale, 'profit');
  // Issue #983: the sales under a group, grouped by their amount (cash view) or their profit (profit view).
  const [byAmount, setByAmount] = useAddressValue<boolean>('amounts', kept?.byAmount ?? false, (on) => (on ? 'yes' : null), (raw) => raw === 'yes', true, stale, false);
  // A new item search clears the item chosen; the one kept from before a sale was opened stays.
  const searchedItem = useRef(itemSearch);
  useEffect(() => {
    if (searchedItem.current === itemSearch) return;
    searchedItem.current = itemSearch;
    setProductId('');
  }, [itemSearch]);
  const [open, setOpen] = useOpenSale(key, '/staff/retail/sales');
  const products = useQuery({ queryKey: ['retail', 'products', 'all', itemSearch], queryFn: ({ signal }) => retail.listProducts({ query: itemSearch, signal }), enabled: itemSearch !== '', placeholderData: keepPreviousData });
  // A sale opened here goes to its own address, so the address is the record (issue #933, rule 2); an old `?sale=` link is
  // taken there too. Outside a router (a test drawing the list alone) it opens in place, as before.
  useEffect(() => {
    if (router && open) void router.navigate({ to: '/staff/retail/sales/$saleId', params: { saleId: open }, replace: true });
  }, [router, open]);
  const openSale = (id: string) => {
    if (!router) return setOpen(id);
    const { __TSR_key: here, __TSR_index: index } = router.state.location.state;
    const kept: AllSalesKept | null = here === undefined ? null : { entry: here, index, sale: id, day: today, user, key, chain: JSON.stringify(groups.chain), from, to: days.to, buyer: search.text, method, item: itemBox.text, productId, open: groups.open, shop, view: chosenView, byAmount, sort: marginSort, by, opened };
    allSalesKept = kept;
    // The sale page's own entry, once it is there: only from that entry does its way back go Back to this list.
    void router.navigate({ to: '/staff/retail/sales/$saleId', params: { saleId: id } }).then(() => {
      if (kept) kept.page = router.state.location.state.__TSR_key;
    });
  };
  // Issue #384: the Size and colour level is offered once the business has an item with sizes and colours.
  const variants = useSalesVariantLevel();
  // Issue #970: Paid by is a level of All sales; Credit sales are all paid one way.
  const scope = all ? shop : branchId;
  const levels = usableLevels(canRankSellers(me, scope), variants, true);
  const shown = usableChain(groups.chain, canRankSellers(me, scope), variants, true);
  const chain = effectiveChain(shown, !all || shop !== null || everyShop.passed);
  // Issue #1616: who sold, for a person who may see colleagues' figures; the levels and both views read it. Anyone else ignores a
  // `seller` in the address (a link from someone who may), so their reads, words and Filter are as if it were not there.
  // Issue #1817: All items narrowed to what was sold at retail or at one price list, reached from the Sold as rows, one step for the tap.
  const [chosenSoldAs, setSoldAs] = useAddressText<string>('sold', '', (raw) => /^(retail|[0-9a-f-]{36})$/.test(raw), true, stale, '');
  const soldAs = allItems ? chosenSoldAs : '';
  const [chosenSeller, setSellerId] = useAddressText<string>('seller', '', undefined, true, stale, '');
  const sellerId = canRankSellers(me, scope) ? chosenSeller : '';
  // Issue #1616 (review): All items lists every item, so it takes no item filter. Over lines the server keeps only the chosen item's
  // lines while the total counts the whole sales that hold it; with the filter left out, the rows and the total stay one sum.
  const itemFilter = allItems ? '' : productId;
  const filter = { branchId: all ? (shop ?? undefined) : (branchId ?? undefined), buyer: search.term, paymentMethod: method || undefined, productId: itemFilter, sellerId: sellerId || undefined, soldAs: soldAs || undefined };
  const { nothing, ...figures } = useRootFigures(filter, daily && opened ? { from: opened, to: opened } : { from, to }, (all || branchId !== null) && from <= to);
  // Each shop's total under the same filters, from the summary's own shop level (issue #975): only with All branches at the top.
  const { shops, profitSent, state: shopsState } = useShopFigures({ ...filter, branchId: undefined }, { from, to }, all && from <= to);
  // The switch shows only where profit can show: with All branches, once the server sent a shop's profit (it says nothing of a
  // profit it did not send).
  const offerProfit = canProfit && (!all || profitSent);
  const view: ReportView = offerProfit ? chosenView : 'cash';
  const report = (
    <SalesChain
      rootLabel="All sales" filter={filter} range={{ from: from || undefined, to }} credit={false} chain={chain} view={groups} enabled={(all || branchId !== null) && from <= to}
      profitView={view === 'profit'}
      exporting={{
        // Issue #1243 (ADR-196): the level on screen, what was opened above it and the list's filters.
        key: 'retail.export.sales',
        what: 'the sales on screen',
        // Issue #1881: For staff, where the file would otherwise hold the profit.
        staff: offerProfit,
        params: (level, sel) => ({
          level,
          branch_id: sel.branchId ?? filter.branchId ? [sel.branchId ?? filter.branchId] : undefined,
          from: sel.from, to: sel.to, buyer: filter.buyer || undefined, payment_method: sel.paymentMethod ?? filter.paymentMethod,
          product_id: filter.productId || undefined, seller_id: sel.sellerId ?? filter.sellerId, category_id: sel.categoryId, item_id: sel.itemId,
        }),
      }}
      marginSort={marginSort}
      empty={search.term ? <NoResults term={search.term} onClear={search.clear} noun="sales" /> : undefined}
      renderSales={(sel) => <DaySales range={sel} filter={salesFor(filter, sel)} today={today} onOpen={openSale} branchOf={all ? nameOf : undefined} term={search.term} action={(s, read) => <PaySaleAction compact sale={s} read={read} />} byAmount={byAmount ? view : undefined} />}
      renderLines={byAmount ? undefined : (sel, group, only) => <SaleLines sel={sel} filter={salesFor({ ...filter, status: SUMMARY_STATUS }, sel)} group={group} products={only} onOpen={openSale} profitView={view === 'profit'} rows={groups.plain} />}
    />
  );
  const phone = useIsPhone();
  // Issue #1630: the choice tapped in the days button, which the big amount says too: This week on a Monday is not Today.
  const [picked, setPicked] = useState<string>();
  const setRange = (range: { from: string; to: string }, name?: string) => {
    setDays(!range.from && range.to === today ? EVERY_DAY : name === 'This week' ? usualDays(today) : range);
    // The days opened alone close with a step of their own only when there was one: the new days are the step.
    setOpened('', { push: false });
    // Days taken on the steps are for that visit (issue #1868); the day view keeps its choice, as it always did.
    if (name && by !== 'levels') keep(user, 'sales.days', name);
  };
  const setLevels = (next: ChainLevel[]) => {
    // Every day shows where the steps start, unless this person chose other days than the usual ones. One step for the tap (issue #1868).
    const fromAnother = by !== 'levels';
    if (fromAnother) {
      setBy('levels');
      if (daily && days.from === usualDays(today).from && days.to === '') setDays(EVERY_DAY, { push: false });
      setOpened('', { push: false });
      // Issue #1873: the next visit opens on the steps, on this phone, until By day is tapped.
      keepSteps(me, 'sales', true);
    }
    groups.setChain(next, fromAnother ? { push: false, steps: true } : undefined);
  };
  const showDays = () => {
    if (daily) return;
    setBy('days');
    if (days.from === '' && days.to === '') setDays(usualDays(today), { push: false });
    groups.setChain(groups.chain);
    keepSteps(me, 'sales', false);
  };
  // Issue #1616: All items keeps the days, the shop and the filters on screen; it is not kept for the next visit.
  const showItems = () => {
    setBy('items');
    setOpened('', { push: false });
    setSoldAs('', { push: false });
  };
  // The same days as the row that was tapped: a day opened alone becomes the days on screen, and the step is one.
  const showSoldAs = (key: string) => {
    // The step first: what follows changes the new step, so Back finds the day view as it was.
    setSoldAs(key);
    if (!daily) return;
    setBy('items', { push: false });
    if (!opened) return;
    setPicked(undefined);
    setDays({ from: opened, to: opened }, { push: false });
    setOpened('', { push: false });
  };
  // The days are in their own button, and in the day view the way of paying is a chip, so the words name only the other filters.
  const shopName = shop && (daily || allItems) ? (shops.find((s) => s.id === shop)?.name ?? 'One shop') : '';
  // The people of the days on screen: the day opened alone, where one is.
  const sellers = useSellers(filter, daily && opened ? opened : from, daily && opened ? opened : to, canRankSellers(me, scope) && (all || branchId !== null));
  const sellerName = sellerId ? (sellers.find((p) => p.id === sellerId)?.name ?? 'One salesperson') : '';
  const filtersOn = [shopName, sellerName && `Sold by ${sellerName}`, filterWords({ from: '', to: today, today, buyer: search.term, method: method && !daily ? methodLabel(method) : '', item: allItems ? '' : productId ? ((products.data ?? []).find((p) => p.id === productId)?.description ?? itemSearch) : itemSearch, byAmount })].filter(Boolean).join(', ');
  // Issue #1861: only the level on screen. The years and the months are the choice of days, and Sales or Profit is in the filter sheet.
  const plain = groups.plain && by === 'levels';
  // Issue #1873: the other ways to group (the order of the steps, All items) are behind Filter.
  const groupBy = <GroupBy chain={shown} levels={levels} usual={usualLevels(levels)} onChange={setLevels} also={{ label: 'All items', on: allItems, onPick: showItems }} />;
  // The first step: the shops for whoever may see more than one, else the years.
  // Review of #1880: the order the tap really opens with (the address, else the usual one), never an order this phone saved earlier.
  const stepsOrder = orderInAddress(ALL_LEVELS, DEFAULT_CHAIN);
  const firstStep = effectiveChain(usableChain(stepsOrder, canRankSellers(me, scope), variants, true), linkedShop !== '' || branchesWhere(me, 'retail.sale.read').length < 2)[0] ?? 'year';
  // Issue #1873: where Day by day and its list stood, one button: By shop on the days, By day anywhere else.
  const daysOrSteps = <DaysOrSteps days={daily} first={LEVEL_NAMES[firstStep].toLowerCase()} onChange={(steps) => (steps ? setLevels(stepsOrder) : showDays())} />;
  const cashOrProfit = offerProfit && <ReportViewSwitch view={view} onChange={(next) => setView(next)} />;
  // With nothing sold there is nothing to group and no profit to see, so the words that say so stand near the top. A way of paying keeps
  // both, for the other ways may have sales. The button stays either way: the steps count every day, not only the days chosen here
  // (review 2 of #1880), and on the steps it is the way back.
  const bare = nothing && method === '';
  const sorting = view === 'profit' && by === 'levels' && <MarginSortSwitch sort={marginSort} onChange={setMarginSort} />;
  const filters = (
    <>
      <SearchBox id="sales-buyer" label="Buyer, phone or sale number" search={search} {...figures} />
      {!daily && (
        <>
          <label htmlFor="sales-method">Paid by</label>
          <select id="sales-method" value={method} onChange={(e) => setMethod(e.target.value as SalePayment | '')}>
            <option value="">Any way</option>
            {METHODS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
          </select>
        </>
      )}
      {!allItems && <SearchBox id="sales-item-search" label="Item (start of a word in its name, or its code)" search={itemBox} fetching={products.isPlaceholderData || products.isFetching} count={itemSearch !== '' && products.data ? products.data.length : undefined} />}
      {!allItems && itemSearch !== '' && (
        <>
          <label htmlFor="sales-item">Choose the item</label>
          {/* empty: a filter of what the search found; Any of these is always there. */}
          <select id="sales-item" value={productId} onChange={(e) => setProductId(e.target.value)}>
            <option value="">Any of these</option>
            {(products.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.description} ({p.code})</option>)}
          </select>
        </>
      )}
      {(sellerId !== '' || sellers.length > 1) && (
        <PickMenu title="Salesperson" value={sellerId} onPick={setSellerId} picks={[
          { value: '', label: 'Anyone' },
          ...(sellerId !== '' && !sellers.some((p) => p.id === sellerId) ? [{ value: sellerId, label: sellerName }] : []),
          ...sellers.map((p) => ({ value: p.id, label: p.name })),
        ]} />
      )}
      {!allItems && <ListSwitches><SettingRow type="switch" title="Group by amount" checked={byAmount} onChange={(e) => setByAmount(e.target.checked)} /></ListSwitches>}
      {byAmount && !allItems && <Hint>The sales {daily ? 'of a day' : 'under each group'} are grouped by {view === 'profit' ? 'their profit' : 'their sale amount'}, smallest first.</Hint>}
    </>
  );
  const clear = () => { search.clear(); itemBox.clear(); setMethod(''); setProductId(''); setByAmount(false); setSellerId(''); setSoldAs(''); if (daily || allItems) setShopPick({ key, id: null }); };
  const on = Number(search.term !== '') + Number(method !== '' && !daily) + Number(itemSearch !== '' && !allItems) + Number(byAmount && !allItems) + Number(shopName !== '') + Number(sellerId !== '');
  const head = !(open && !router) && (
    <>
      {!(plain && from === '' && days.to === '') && <PeriodButton from={from} to={to} named={picked} openStart tour="sales-range" onChange={(range, name) => { setPicked(name); setRange(range, name); }} />}
      {(!phone || plain) && daysOrSteps}
      <ListFilter tour="sales-filters" on={on} done="Show the sales" onClear={clear}>{plain && !bare && cashOrProfit}{sorting}{!bare && groupBy}{filters}</ListFilter>
      {(!phone || plain) && <ReportToolsSlot />}
    </>
  );
  const switches = <>{!bare && !plain && cashOrProfit}{phone && !plain && daysOrSteps}</>;
  // What emptied the list has its way out in the list's place: the search, else the item or the shop.
  const none = search.term ? <NoResults term={search.term} onClear={search.clear} noun="sales" />
    : itemFilter || shopName || sellerId ? <EmptyState text="No sales with this filter in these days." action={{ label: 'Clear the filter', onClick: clear }} /> : undefined;
  return (
    <Gate screen="salesHistory" title="All sales" head={head}>
      {open && !router ? (
        <OpenSale key={open} id={open} onClose={() => setOpen(null)} />
      ) : (
        <>
          <SavedReportNotice report="sales" />
          {filtersOn && <p className="hint">{daily ? 'Only' : 'Showing'}: {filtersOn}</p>}
          {daily ? (
            (all || branchId !== null) && (
              <SalesDays
                filter={{ branchId: filter.branchId, buyer: filter.buyer, productId: filter.productId, sellerId: filter.sellerId }} from={from} to={to} picked={picked} day={opened} onDay={setOpened} method={method} onMethod={setMethod}
                view={view} byAmount={byAmount} sellers={canRankSellers(me, scope)} branchOf={all && shop === null ? nameOf : undefined} onOpen={openSale}
                shops={all && shop === null && !opened && !method && shopsState === 'ready' ? shops : []} onShop={(id) => setShopPick({ key, id })}
                switches={switches} empty={none} onSoldAs={showSoldAs} onEveryDay={() => setRange({ from: '', to: today }, 'Every day')}
                exporting={<ExportButton exportKey="retail.export.sales" what="the sales on screen" staff={offerProfit} params={{
                  level: opened ? undefined : 'day', branch_id: filter.branchId ? [filter.branchId] : undefined, from: opened || from || undefined, to: opened || to,
                  buyer: filter.buyer || undefined, payment_method: filter.paymentMethod, product_id: filter.productId || undefined, seller_id: filter.sellerId,
                }} />}
              />
            )
          ) : allItems ? (
            (all || branchId !== null) && (
              <SalesItems
                filter={filter} from={from} to={to} picked={picked} view={view} switches={switches} empty={none} onSoldAs={showSoldAs} onEveryDay={() => setRange({ from: '', to: today }, 'Every day')}
                shops={all && shop === null && shopsState === 'ready' ? shops : []} onShop={(id) => setShopPick({ key, id })}
                exporting={<ExportButton exportKey="retail.export.sales" what="the items on screen" staff={offerProfit} params={{
                  level: 'item', sold_as: filter.soldAs, branch_id: filter.branchId ? [filter.branchId] : undefined, from: from || undefined, to,
                  buyer: filter.buyer || undefined, payment_method: filter.paymentMethod, product_id: filter.productId || undefined, seller_id: filter.sellerId,
                }} />}
              />
            )
          ) : (
            <>
              {railShown ? (
                <ShopRail shops={shops} view={view} state={shopsState} chosen={shop} onChoose={(id) => {
                  // One step for the tap: the shop joins the step the top of the list took, or takes its own when already there.
                  const before = window.location.href;
                  groups.shutAll();
                  setShopPick({ key, id }, { push: window.location.href === before });
                }}>{report}</ShopRail>
              ) : report}
            </>
          )}
        </>
      )}
    </Gate>
  );
}

/** Issue #1252: the order of the rows in the Profit view, a small segmented control beside the Cash and Profit switch. */
export function MarginSortSwitch({ sort, onChange }: { sort: MarginSort; onChange: (sort: MarginSort) => void }) {
  return (
    <div className="rt-margin-sort">
      <span className="rt-margin-sort-label" aria-hidden="true">Sort</span>
      <Segmented
        label="Sort"
        value={sort}
        onChange={onChange}
        options={[{ value: 'profit', label: 'Profit', ariaLabel: 'Sort by profit' }, { value: 'margin', label: 'Margin', ariaLabel: 'Sort by margin' }]}
      />
    </div>
  );
}

/**
 * The short line under the closed Filters button (issue #1060): which filters are on, in a few words; nothing when none
 * is (every day up to today, any buyer, any way of paying, any item).
 */
export function filterWords({ from, to, today, buyer, method, item, byAmount }: { from: string; to: string; today: string; buyer: string; method: string; item: string; byAmount: boolean }): string {
  const words: string[] = [];
  if (from) words.push(from === to ? showDate(from) : `${showDate(from)} to ${showDate(to)}`);
  else if (to !== today) words.push(`Up to ${showDate(to)}`);
  if (buyer) words.push(`Buyer ${buyer}`);
  if (method) words.push(`Paid by ${method}`);
  if (item) words.push(`Item ${item}`);
  if (byAmount) words.push('Grouped by amount');
  return words.join(', ');
}

/**
 * Every shop the session reads with its sales and profit under the list's filters (issue #975), from the sales summary's shop
 * level: the same figures a Shop group of the list shows, so the shop list and the groups always agree.
 */
function useShopFigures(filter: Omit<SalesSummaryQuery, 'level' | 'from' | 'to' | 'signal'>, range: { from: string; to: string }, enabled: boolean) {
  const { me } = useStaff();
  const query = useInfiniteQuery({
    queryKey: ['retail', 'sales', 'summary', 'shops', filter, range],
    queryFn: ({ pageParam, signal }) => retail.salesSummary({ ...filter, level: 'branch', from: range.from, to: range.to, offset: pageParam, signal }),
    initialPageParam: 0,
    getNextPageParam: (last) => (last.has_more ? last.next_offset : undefined),
    enabled,
    placeholderData: keepPreviousData,
  });
  // Every page (review of #979): the shop level is paged like the others, and a shop on a later page must not read as nothing sold
  // nor leave All short of it.
  // A page that fails stops the reading (no loop of requests), and the totals then say Not shown, never a part read as the whole.
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = query;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && !isFetchNextPageError) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);
  // Offline with no copy of these totals (issue #976, ADR-133): they say Not saved, never Loading for ever.
  const offline = useReportOffline();
  const state: FiguresState = offline && (!query.data || query.isPlaceholderData) ? 'unsaved' : query.isError ? 'failed' : !query.data || query.isPlaceholderData || hasNextPage ? 'loading' : 'ready';
  const items = (query.data?.pages ?? []).flatMap((p) => p.items ?? []);
  const found: FoundFigures = new Map(items.map((g) => [g.key ?? '', { name: g.label, salesMinor: g.total_minor ?? 0, profitMinor: g.profit_minor }]));
  // No sale at all is no profit at all; otherwise the server sent profit only to someone who may see it in every shop.
  const profit = items.length === 0 || items.some((g) => g.profit_minor !== undefined);
  return {
    // The shops the sales list reads (retail.sale.read), never every branch of the session.
    shops: shopsWithFigures(reportShops(me, ['retail.sale.read'], found), found, profit),
    profitSent: items.some((g) => g.profit_minor !== undefined),
    state,
  };
}

export const CreditRoute = createLazyRoute('/staff/retail/credit-sales')({ component: reportPage(CreditSales) });
export const Route = createLazyRoute('/staff/retail/sales')({ component: reportPage(AllSales) });
