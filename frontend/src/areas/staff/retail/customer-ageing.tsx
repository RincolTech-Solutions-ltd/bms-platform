import { useQuery } from '@tanstack/react-query';
import { createLazyRoute } from '@tanstack/react-router';
import { useState } from 'react';
import { retailAnalytics, type AgeingCustomer, type CustomerAgeing } from '../../../api/retail-analytics';
import { NoResults, SearchBox, SearchResults } from '../../../app/ui/SearchBox';
import { foldText } from '../../../app/ui/fold';
import { useLiveSearch } from '../../../app/ui/useLiveSearch';
import { SkeletonList } from '../../../components/states';
import { Covers } from '../covers';
import { asOf } from '../covers-words';
import { useStaff } from '../context';
import { Bars, Choice, Empty, Section } from './analytics-ui';
import { termsWords } from './account-state';
import { canOpenAccount } from './permissions';
import { ScreenLink } from './screen-link';
import { Gate, Problem, money, useBranchView } from './ui';
import { ExportButton } from '../../../app/ui/ExportButton';
import { Amounts } from '../../../components/Amounts';
import { WideTable } from '../../../app/ui/PhoneRows';
import { AccountLink, BUCKETS, ageParts, lateState, termsPart } from './ageing-rows';
import { salesWord } from './sales-grouped-state';

// Customer ageing (customer_accounts capability, ADR-033, issue #196): what each credit buyer with a record owes, by days past
// the due date, with their limit and terms. It reads the same sales and buckets as Credit control. A buyer is marked over the
// limit only when the server says so, and it says so only for a report over every branch, because the limit is measured across
// all of them. The search narrows the rows already loaded (the Top number sets how many); it is the shared live search box.

const TOPS = [10, 20, 50, 100].map((n) => ({ value: n, label: `Top ${n}` }));

/** The rows whose name holds every word of `term`, ignoring case and accents; all of them for an empty term. */
export function matchingBuyers(rows: readonly AgeingCustomer[], term: string): AgeingCustomer[] {
  const words = foldText(term).split(' ').filter((w) => w !== '');
  return rows.filter((r) => {
    const name = foldText(r.name ?? '');
    return words.every((w) => name.includes(w));
  });
}

/** The report as a table: one row a buyer, the most owed first. `accounts` adds the link to each buyer's account. */
export function CustomerAgeingView({ data, rows, accounts = false }: { data: CustomerAgeing; rows?: readonly AgeingCustomer[]; accounts?: boolean }) {
  const totals = data.totals ?? { owed_minor: 0 };
  const shown = rows ?? data.customers ?? [];
  return (
    <>
      <p className="rt-total"><Covers of={data.covers} days={asOf(data.as_of)} />Owed by customers with a record <Amounts>{money(totals.owed_minor ?? 0)}</Amounts></p>
      <p className="hint">{data.customer_count ?? 0} {data.customer_count === 1 ? 'buyer owes' : 'buyers owe'} this. Days are counted from the due date; a sale with no due date counts as not yet due.</p>
      <Section title="Ageing">
        <Bars label="Owed by age" rows={BUCKETS.map((b) => ({ key: b.key, name: b.label, value: totals[b.key] ?? 0, text: money(totals[b.key] ?? 0) }))} />
      </Section>
      <Section title="By buyer" hint="The buyers owing the most first.">
        {shown.length === 0 ? <Empty>Nobody owes anything.</Empty> : (
          <>
            <WideTable label="By buyer" heads={['Buyer', 'Owes']} rows={shown.map((b) => ({
              key: b.customer_id ?? '',
              title: b.name,
              note: salesWord(b.sale_count ?? 0),
              amount: money(b.ageing?.owed_minor ?? 0),
              state: lateState(b.oldest_overdue_days),
              parts: [termsPart(b.terms_days), ...ageParts(b.ageing, b.credit_limit_minor)],
              action: accounts && b.customer_id ? <AccountLink customerId={b.customer_id} name={b.name} button /> : undefined,
              below: b.over_limit === true ? <span className="rt-flag">Above the credit limit</span> : undefined,
            }))}><table>
              <thead>
                <tr>
                  <th>Buyer</th>
                  <th className="num">Owes</th>
                  <th className="num">Limit</th>
                  {BUCKETS.map((b) => <th key={b.key} className="num">{b.label}</th>)}
                </tr>
              </thead>
              <tbody>
                {shown.map((b) => (
                  <tr key={b.customer_id} data-testid={`ageing-${b.customer_id}`}>
                    <td>
                      {accounts && b.customer_id ? <AccountLink customerId={b.customer_id} name={b.name} /> : b.name}
                      <br /><span className="hint">{salesWord(b.sale_count ?? 0)}. {termsWords(b.terms_days)}</span>
                      {b.over_limit === true && <><br /><span className="rt-flag">Above the credit limit</span></>}
                    </td>
                    <td className="num">{money(b.ageing?.owed_minor ?? 0)}</td>
                    <td className="num">{b.credit_limit_minor !== undefined ? money(b.credit_limit_minor) : ''}</td>
                    {BUCKETS.map((x) => <td key={x.key} className="num">{b.ageing?.[x.key] ? money(b.ageing[x.key] ?? 0) : ''}</td>)}
                  </tr>
                ))}
              </tbody>
            </table></WideTable>
            {(data.customer_count ?? 0) > (data.customers ?? []).length && <p className="hint">Showing {(data.customers ?? []).length} of {data.customer_count}. Raise the Top number to see more.</p>}
          </>
        )}
      </Section>
    </>
  );
}

export function CustomerAgeingPage() {
  const { me } = useStaff();
  const { all, branchId } = useBranchView();
  const [top, setTop] = useState(20);
  const search = useLiveSearch();
  const report = useQuery({
    queryKey: ['retail', 'customer-ageing', all ? 'all' : branchId, top],
    queryFn: () => retailAnalytics.customerAgeing({ branchId: all ? undefined : (branchId ?? ''), top }),
    enabled: all || branchId !== null,
  });
  const rows = report.data ? matchingBuyers(report.data.customers ?? [], search.term) : [];
  return (
    <Gate screen="customerAgeing" title="Customer ageing">
      <p className="hint" data-tour="ageing-help">What each customer who owes has to pay, as of today, by how late it is.</p>
      <p><ScreenLink screen="creditSales" to="/staff/retail/credit-sales">Customers who owe</ScreenLink></p>
      <div className="rt-row" data-tour="ageing-top">
        <Choice id="ca-top" label="Rows to show" value={top} options={TOPS} onChange={setTop} />
      </div>
      <div data-tour="ageing-search">
        <SearchBox id="search-ageing" label="Find a buyer in this list" search={search} fetching={false} count={report.data ? rows.length : undefined} />
      </div>
      <ExportButton exportKey="retail.export.customer_ageing" what="the customers who owe on screen, every one" params={{ branch_id: !all && branchId ? [branchId] : undefined, q: search.term }} />
      {report.isPending && <SkeletonList label="Loading customer ageing" />}
      <Problem error={report.error} />
      <div data-tour="ageing-report">
        {report.data && search.term !== '' && rows.length === 0 ? (
          <NoResults term={search.term} onClear={search.clear} noun="customers who owe" />
        ) : (
          report.data && <SearchResults fetching={false}><CustomerAgeingView data={report.data} rows={rows} accounts={canOpenAccount(me)} /></SearchResults>
        )}
      </div>
    </Gate>
  );
}

export const Route = createLazyRoute('/staff/retail/customer-ageing')({ component: CustomerAgeingPage });
