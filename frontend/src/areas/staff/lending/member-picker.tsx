import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Highlight, SearchBox, SearchResults } from '../../../app/ui/SearchBox';
import { EmptyChoice } from '../../../app/ui/EmptyChoice';
import { MEMBERS_CREATE } from './member-permissions';
import { useIsPhone } from '../../../components/side-menu';
import { useLiveSearch } from '../../../app/ui/useLiveSearch';
import { useMembersApi } from '../../../api/lending-context';
import type { MemberListItem } from '../../../api/members';
import { branchFilter } from '../../../auth/branch';
import { useStaff } from '../context';

// Choose a member by searching as you type (number, name, phone or national ID; never in the address). Used where a record
// belongs to a member, such as new collateral. A chosen member shows as a line with a way to choose another.

export function MemberPicker({ id, chosen, onChoose, error, errorId, who = 'member', chosenLabel = 'Member', required }: {
  id: string;
  chosen: { id: string; name: string; no: string } | null;
  onChoose: (m: { id: string; name: string; no: string } | null) => void;
  error?: string;
  errorId?: string;
  /** Whom the search finds, when not the record's member (a guarantor). */
  who?: string;
  chosenLabel?: string;
  required?: boolean;
}) {
  const { me, branch } = useStaff();
  const api = useMembersApi();
  const phone = useIsPhone();
  const search = useLiveSearch();
  const found = useQuery({
    queryKey: ['members', 'picker', branch, search.term],
    queryFn: ({ signal }) => api.list({ q: search.term, status: 'active', branchIds: branchFilter(branch), signal }),
    enabled: chosen === null && search.term !== '',
    placeholderData: keepPreviousData,
  });
  if (chosen) {
    return (
      <div className="mf-field" data-tour="member-picker">
        <p className="ph-label">{chosenLabel}</p>
        <p className="cluster">
          <strong>{chosen.name}</strong> ({chosen.no})
          {/* The way to put a refused member right, so the form's first wrong box is here (issue #1407). */}
          <button type="button" id={id} className="btn-sm btn-ghost" aria-describedby={error ? errorId : undefined} onClick={() => onChoose(null)}>Choose another member</button>
        </p>
        {error && <p id={errorId} className="field-error" role="alert">{error}</p>}
      </div>
    );
  }
  const items: MemberListItem[] = found.data?.items ?? [];
  const fetching = found.isFetching;
  return (
    <div className="mf-field" data-tour="member-picker">
      <SearchBox id={id} label={phone ? `Find the ${who}` : `Find the ${who} (number, name, phone or national ID)`} hint={phone ? 'Type a number, name, phone or national ID.' : undefined} required={required} errorId={error ? errorId : undefined} search={search} fetching={fetching} count={search.term && found.data ? items.length : undefined} />
      {error && <p id={errorId} className="field-error" role="alert">{error}</p>}
      {search.term !== '' && found.data && (
        <SearchResults fetching={fetching}>
          {items.length === 0 ? (
            // Issue #619: a search that finds nobody leads to adding the member, and comes back here once they are added.
            <EmptyChoice id={`${id}-add`} text={`No members for "${search.term}".`} ask="Ask the owner to add the member first."
              add={(me.permissions ?? []).includes(MEMBERS_CREATE) ? { label: 'Add a member', to: '/staff/lending/members/new' } : null} />
          ) : (
            <ul className="ln-list">
              {items.map((m) => (
                <li key={m.id}>
                  <button type="button" className="ln-item" onClick={() => onChoose({ id: m.id ?? '', name: m.full_name ?? '', no: m.member_no ?? '' })}>
                    <strong><Highlight text={m.full_name ?? ''} term={search.term} /></strong>
                    <span>{m.member_no}, phone {m.phone_e164_masked}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </SearchResults>
      )}
    </div>
  );
}
