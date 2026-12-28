import { useEffect, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link, createLazyRoute } from '@tanstack/react-router';
import { Highlight, NoResults, SearchBox, SearchResults } from '../../app/ui/SearchBox';
import { useLiveSearch } from '../../app/ui/useLiveSearch';
import { HelpTip } from '../../app/ui/HelpTip';
import { listMembers } from '../../api/client';
import { branchFilter } from '../../auth/branch';
import { EmptyState, SkeletonList } from '../../components/states';
import { useStaff } from './context';
import { NewNoticeLine } from './assistant/notice';
import { HomeCards } from './home-cards';
import { PageTitle } from '../../app/ui/PageFrame';
import { FirstItemsCard, soldBefore, useFirstStep } from './retail/first-items';
import { OwnSales } from './retail/own-sales';
import { ALL_SELLERS, canUse, holds, showRetail } from './retail/permissions';
import { lineNow, loadLine } from '../../whats-new/load';

// Staff home, where the main address opens for everyone (issue #1511, ADR-236): a shop with no items yet starts from the card that
// leads to adding them (issue #615), then today and a card per module the business uses (home-cards.tsx), then a seller's own
// figures, then the member list of the active branch
// (FR-BR-04), where the user may read members.

export function StaffHome() {
  const { me, branch } = useStaff();
  // The lending module's screens are offered only to a tenant that has it (issue #185).
  const canReadMembers = (me.permissions ?? []).includes('lending.members.read') && (!me.modules || me.modules.includes('lending'));
  // A person who sees only their own sales has them on Home too, over any days, as on Retail.
  const first = useFirstStep(me);
  // What is new (issue #1623): decided as Home opens and never later, so nothing pushes the cards down. A shop that sold on this phone before
  // has no first step to do, also while that is still being read.
  const [NewsLine] = useState(() => (first.step === null && (!first.pending || soldBefore(me.user_id)) ? lineNow() : null));
  useEffect(() => void loadLine(), []);
  const noItems = first.step !== null && first.step !== 'sale';
  const ownSales = showRetail(me) && canUse(me, 'salesHistory') && !holds(me, ALL_SELLERS) && !noItems;
  const search = useLiveSearch();
  const members = useQuery({
    queryKey: ['members', branch, search.term],
    queryFn: ({ signal }) => listMembers(branchFilter(branch), 50, search.term, signal),
    enabled: canReadMembers && branch !== null,
    placeholderData: keepPreviousData,
  });
  const fetching = members.isPlaceholderData || members.isFetching;
  const found = members.data?.items ?? [];

  return (
    <main>
      <PageTitle title="Home" tour="staff-home-header" />
      <NewNoticeLine me={me} />
      <FirstItemsCard sale />
      {/* Last of all notices: a shop that still has its first step to do sees that only. */}
      {NewsLine && first.step === null && <NewsLine key={me.user_id} me={me} />}
      <HomeCards />
      {ownSales && <OwnSales />}
      {canReadMembers && (
        <section aria-labelledby="members-title" data-tour="lending-members">
          <h2 id="members-title">Members</h2>
          <div data-tour="staff-home-search">
          <SearchBox id="member-search" label="Member number, name, phone or national ID" search={search} fetching={fetching} count={members.data ? found.length : undefined} more={!!members.data?.next_cursor} />
          </div>
          {members.isPending && <SkeletonList label="Loading members" />}
          {members.isError && <p role="alert" className="alert alert-danger">Could not load members.</p>}
          {members.data && found.length === 0 && search.term && <NoResults term={search.term} onClear={search.clear} noun="members" />}
          {members.data && found.length === 0 && !search.term && (
            <EmptyState title="No members yet.">Members of this branch appear here. Add the first one with New member under Lending.</EmptyState>
          )}
          {members.data && found.length > 0 && (
            <SearchResults fetching={fetching}>
            <div className="table-wrap table-cards" tabIndex={0}>
              <table>
                <thead>
                  <tr>
                    <th>Member no</th>
                    <th>Name</th>
                    <th>Phone</th>
                    <th aria-label="KYC">KYC <HelpTip tip="kyc" /></th>
                  </tr>
                </thead>
                <tbody>
                  {found.map((m) => (
                    <tr key={m.id}>
                      <td data-label="Member no"><Highlight text={m.member_no ?? ''} term={search.term} /></td>
                      <td data-label="Name">
                        {m.id ? (
                          <Link to="/staff/lending/members/$memberId" params={{ memberId: m.id }}><Highlight text={m.full_name ?? ''} term={search.term} /></Link>
                        ) : (
                          <Highlight text={m.full_name ?? ''} term={search.term} />
                        )}
                      </td>
                      <td data-label="Phone">{m.phone_e164_masked}</td>
                      <td data-label="KYC">{m.kyc_status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            </SearchResults>
          )}
        </section>
      )}
    </main>
  );
}

export const Route = createLazyRoute('/staff/')({ component: StaffHome });
