import { useInfiniteQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useEffect, useState, type ReactNode } from 'react';
import { businessToday, retail, type CreditDebtor, type CreditDue } from '../../../api/retail';
import { CountChips } from '../../../app/ui/CountChips';
import { EmptyState } from '../../../app/ui/EmptyState';
import { ExportButton } from '../../../app/ui/ExportButton';
import { KeyFigure } from '../../../app/ui/KeyFigure';
import { Card, ListRow, RowChevron, RowList } from '../../../app/ui/ListRow';
import { PageColumns } from '../../../app/ui/PageFrame';
import { shortRange } from '../../../app/ui/ReportHead';
import { NoResults, SearchBox } from '../../../app/ui/SearchBox';
import type { LiveSearch } from '../../../app/ui/useLiveSearch';
import { Amounts } from '../../../components/Amounts';
import { NothingSaved, nothingSaved, shownError, useReportOffline } from '../../../offline/saved-report';
import { useStaff } from '../context';
import { Covers } from '../covers';
import type { FiguresCover } from '../covers-words';
import { ContactLinks } from './contact-links';
import { customersWord, daysTo, dueWords, salesOf } from './credit-buyers-state';
import { DrillTrail, useMissingChoice } from './drill-ui';
import { heldWhile } from './held-answer';
import { canOpenAccount, canPay } from './permissions';
import { RecordPaymentLink } from './record-payment-link';
import { SaleRow } from './sale-row';
import { useSales } from './sales-data';
import { salesWord } from './sales-grouped-state';
import { Problem, money } from './ui';

// What customers owe, buyer by buyer (issue #1509): the total as the one big amount, how much of it is late, then the buyers whose debt is
// late and the others, the first due first. Every total and count is the server's (GET /retail/sales/credit-buyers), so a list cut into
// pages never changes one. A buyer opens on Record payment and their sales still owing, and a sale on its own view (issue #1510).

export type DueChoice = CreditDue | 'all';
const PARTS: { value: CreditDue; label: string; when: string }[] = [
  { value: 'late', label: 'Late', when: 'The day has passed' },
  { value: 'soon', label: 'Due soon', when: 'Within 7 days' },
  { value: 'later', label: 'Later', when: 'After that, or no due date' },
];

function BuyerRow({ buyer, onOpen }: { buyer: CreditDebtor; onOpen: (key: string) => void }) {
  const owed = buyer.owed_minor ?? 0;
  const late = buyer.late_minor ?? 0;
  const { tag, act } = dueWords(buyer.days_left);
  const today = businessToday();
  const about = [
    buyer.due_date && `Due ${shortRange(buyer.due_date, buyer.due_date, today)}`,
    salesWord(buyer.sales_count ?? 0),
    late > 0 && late < owed && `${money(late)} of it is late`,
  ].filter(Boolean).join(', ');
  return <ListRow title={buyer.name || 'No buyer name'} meta={about} amount={money(owed)} tag={tag} tone={act ? 'warning' : undefined} onClick={() => onOpen(buyer.key ?? '')} />;
}

/** One buyer: what they owe, how to reach them, and each sale that still owes. */
function OneBuyer({ buyer, covers, branchId, own, onOpen, branchOf }: { buyer: CreditDebtor; /** The shops the answer counted what they owe over. */ covers?: FiguresCover; branchId?: string; /** Only this person's own sales are in the total, so only those are listed. */ own: boolean; onOpen: (id: string) => void; branchOf?: (id: string | undefined) => string }) {
  const { me } = useStaff();
  const today = businessToday();
  const offline = useReportOffline();
  const { query, items } = useSales({
    branchId, paymentMethod: 'credit', status: 'completed', owing: 'open', sellerId: own ? me.user_id : undefined,
    ...(buyer.customer_id ? { customerId: buyer.customer_id } : { buyer: buyer.name }),
  }, true);
  // Read whole: the total above is the server's own, so its sales show only once all of them are in hand.
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = query;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && !isFetchNextPageError) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);
  const missing = nothingSaved({ ...query, data: query.isPlaceholderData ? undefined : query.data }, offline);
  const error = shownError({ data: undefined, error: query.error });
  const fee = buyer.delivery_fee_minor ?? 0;
  const whole = query.data !== undefined && !query.isPlaceholderData && !hasNextPage;
  return (
    <>
      <KeyFigure label={`${buyer.name || 'This buyer'} owes`} covers={<Covers of={covers} />} value={money(buyer.owed_minor ?? 0)} note={(buyer.late_minor ?? 0) > 0 ? <span className="words-late"><Amounts>{`${money(buyer.late_minor ?? 0)} is late`}</Amounts></span> : 'Nothing is late'} />
      {fee > 0 && <p className="hint"><Amounts>{`${money(fee)} of this is a delivery fee, paid on its order.`}</Amounts></p>}
      <RecordPaymentLink customerId={buyer.customer_id} name={buyer.name} owed={(buyer.owed_minor ?? 0) - fee} payable={!whole || items.some((s) => canPay(me, s))} main />
      <ContactLinks contact={buyer.contact} name={buyer.name} />
      {missing ? <NothingSaved /> : error && !query.data ? (
        <><Problem error={error} /><button type="button" onClick={() => void query.refetch()}>Try again</button></>
      ) : isFetchNextPageError ? (
        <><Problem error={query.error} /><button type="button" onClick={() => void fetchNextPage()}>Try again</button></>
      ) : !query.data || query.isPlaceholderData || hasNextPage ? <p className="loading">Loading</p> : (
        <Card title="Sales still owing">
          <RowList label="Sales still owing">
            {salesOf(buyer, items).map((s) => (
              <SaleRow key={s.id} sale={s} today={today} onOpen={onOpen} dated buyer={false} branchOf={branchOf} amount={(s.balance_minor ?? 0) + (s.delivery_fee_owed_minor ?? 0)} due={dueWords(s.due_date ? daysTo(s.due_date, today) : undefined)} />
            ))}
          </RowList>
        </Card>
      )}
      {buyer.customer_id && canOpenAccount(me) && (
        <Link className="link-row" to="/staff/retail/accounts/$customerId" params={{ customerId: buyer.customer_id }}>Open the account<RowChevron /></Link>
      )}
    </>
  );
}

export function CreditBuyers({ branchId, enabled, search, due, onDue, who, onWho, onOpen, onEverySale, branchOf }: {
  branchId?: string;
  enabled: boolean;
  search: LiveSearch;
  due: DueChoice;
  onDue: (due: DueChoice) => void;
  /** The buyer opened, by the server's key, or none. */
  who: string;
  onWho: (key: string, options?: { push?: boolean }) => void;
  onOpen: (saleId: string) => void;
  /** Every sale still owing, whoever made it: a payment may be taken on any of them. */
  onEverySale: () => void;
  branchOf?: (id: string | undefined) => string;
}) {
  const offline = useReportOffline();
  // A buyer opened is looked for among all of them, whatever the chip says.
  const filter = { branchId, buyer: search.term || undefined, due: due === 'all' || who ? undefined : due };
  const queryKey = ['retail', 'sales', 'credit-buyers', filter];
  const query = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam, signal }) => retail.creditBuyers({ ...filter, offset: pageParam, signal }),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (last) => (last.has_more ? last.next_offset : undefined),
    enabled,
    // Another shop's figures never stand here (issue #1749). The totals are the same under every chip; a search has totals of its own (`searching`).
    placeholderData: heldWhile(['buyer', 'due'], queryKey),
  });
  const answer = query.data?.pages[0];
  // The words the figures in hand were read for: under a new search they are another sum, so only the search box and the chips stay.
  const [readFor, setReadFor] = useState(search.term);
  if (query.data && !query.isPlaceholderData && readFor !== search.term) setReadFor(search.term);
  const searching = query.isPlaceholderData && readFor !== search.term;
  const seen = new Set<string>();
  const items = (query.data?.pages ?? []).flatMap((p) => p.items ?? []).filter((b) => !seen.has(b.key ?? '') && seen.add(b.key ?? ''));
  const own = answer?.covers?.people === 'own';
  const chosen = who ? items.find((b) => b.key === who) : undefined;
  const settled = query.data !== undefined && !query.isPlaceholderData && !query.isFetching;
  useMissingChoice(who !== '' && !chosen, { settled, hasNextPage: query.hasNextPage, isFetchingNextPage: query.isFetchingNextPage, fetchNextPage: query.fetchNextPage }, () => onWho('', { push: false }));

  const searchBox = <SearchBox id="credit-buyer" label="Buyer, phone or sale number" placeholder="Buyer, phone or sale number" search={search} fetching={query.isFetching && !query.isFetchingNextPage} count={answer ? answer.all?.buyers : undefined} />;
  let waiting: ReactNode = null;
  if (nothingSaved({ ...query, data: query.isPlaceholderData ? undefined : query.data }, offline, enabled)) waiting = <NothingSaved />;
  else if (!answer) {
    const error = shownError(query);
    waiting = error ? <><Problem error={error} /><button type="button" onClick={() => void query.refetch()}>Try again</button></> : <p className="loading">Loading</p>;
  }
  if (waiting) return <>{searchBox}{waiting}</>;
  if (who) {
    return (
      <>
        <DrillTrail crumbs={[{ key: who, label: chosen?.name || 'Buyer' }]} onRoot={() => onWho('')} onJump={() => undefined} backButton={false} />
        {chosen ? <OneBuyer buyer={chosen} covers={answer?.covers} branchId={branchId} own={own} onOpen={onOpen} branchOf={branchOf} /> : <p className="loading">Loading</p>}
      </>
    );
  }

  const all = answer?.all;
  const lateBuyers = answer?.late?.buyers ?? 0;
  const lateMinor = answer?.late_minor ?? 0;
  // The rows of the last chip or search stand while this one loads, never under a heading that is not theirs.
  const rows = query.isPlaceholderData ? [] : items;
  const late = rows.filter((b) => (b.days_left ?? 0) < 0);
  const rest = rows.filter((b) => (b.days_left ?? 0) >= 0);
  // The heading counts the customers and gives no sum: a late customer may owe money that is not late yet, so their sum is not the
  // late amount above, and two late amounts read as a mistake. Each row says what they owe and how much of it is late.
  const part = (label: string, count: number, list: CreditDebtor[]) => list.length > 0 && (
    <Card title={`${label}, ${customersWord(count)}`}>
      <RowList label={label}>{list.map((b) => <BuyerRow key={b.key} buyer={b} onOpen={onWho} />)}</RowList>
    </Card>
  );
  // Nobody owes: nothing to search and nothing to choose. A search or a choice that is on stays, to be taken off.
  // An answer held while the next one loads (a search just emptied) is not one: the box, and the keyboard in it, stay.
  const nobody = !query.isPlaceholderData && (all?.buyers ?? 0) === 0;
  const [soonBuyers, laterBuyers] = [answer?.soon?.buyers ?? 0, answer?.later?.buyers ?? 0];
  const restBuyers = due === 'soon' ? soonBuyers : due === 'later' ? laterBuyers : soonBuyers + laterBuyers;
  // The money by its own due date, never by customer: Late is the late amount above, and the three add up to the total.
  const facts = !searching && (all?.buyers ?? 0) > 0 && (
    <Card title="When it is due">
      <RowList label="When it is due">
        {PARTS.map((p) => <ListRow key={p.value} title={p.label} meta={p.when} amount={money(answer?.[`${p.value}_minor`] ?? 0)} />)}
      </RowList>
    </Card>
  );
  return (
    <>
      <ExportButton exportKey="retail.export.credit_sales" what="the credit sales on screen" params={{ branch_id: branchId ? [branchId] : undefined, buyer: search.term || undefined, due }} />
      <KeyFigure
        tour="credit-total"
        label="Customers owe you"
        covers={<Covers of={answer?.covers} />}
        value={searching ? 'Loading' : money(all?.owed_minor ?? 0)}
        note={searching ? undefined : lateMinor > 0 ? <><span className="words-late"><Amounts>{`${money(lateMinor)} is late`}</Amounts></span>, from {customersWord(lateBuyers)}</> : (all?.buyers ?? 0) > 0 ? `Nothing is late, ${customersWord(all?.buyers ?? 0)}` : undefined}
      />
      {(!nobody || search.text !== '' || search.term !== '') && searchBox}
      {(!nobody || due !== 'all') && <CountChips label="When it is due" tour="credit-due" value={due} onChange={onDue} chips={[{ value: 'all', label: 'All', count: searching ? undefined : (all?.buyers ?? 0) }, ...PARTS.map((p) => ({ value: p.value, label: p.label, count: searching ? undefined : (answer?.[p.value]?.buyers ?? 0) }))]} />}
      <PageColumns label="What is owed in short" facts={facts || <></>}>
        <div data-tour="credit-buyers" className="sales-list">
          {query.isPlaceholderData ? <p className="loading">Loading</p> : rows.length === 0 ? (
            search.term ? <NoResults term={search.term} onClear={search.clear} noun="credit sales" />
              : <EmptyState text={due === 'all' && own ? 'No customer owes on your own sales now. Sales other people made are under Every sale still owing.' : due === 'all' ? 'No customer owes you now. A sale paid by Credit shows here until it is paid.' : due === 'late' ? 'Nothing is late.' : 'Nothing is due then.'} />
          ) : (
            <>
              {part('Late', lateBuyers, late)}
              {part(due === 'soon' ? 'Due soon' : due === 'later' ? 'Later' : 'Not due yet', restBuyers, rest)}
            </>
          )}
          {query.hasNextPage && !query.isPlaceholderData && !offline && (
            <button type="button" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>{query.isFetchingNextPage ? 'Loading' : 'Show more customers'}</button>
          )}
          {own && <RowList><ListRow title="Every sale still owing" meta="Sales other people made too, to take a payment" onClick={onEverySale} /></RowList>}
        </div>
      </PageColumns>
    </>
  );
}
