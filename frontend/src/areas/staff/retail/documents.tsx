import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, createLazyRoute } from '@tanstack/react-router';
import { useState } from 'react';
import { retail, type DocumentType } from '../../../api/retail';
import { NoResults, SearchBox, SearchResults } from '../../../app/ui/SearchBox';
import { useLiveSearch } from '../../../app/ui/useLiveSearch';
import { Loading } from '../../../components/states';
import { useStaff } from '../context';
import { DocumentCard, DocumentCards, SeriesPanel } from './documents-ui';
import { Sheet } from '../../../app/ui/Sheet';
import { showDate } from './maths';
import { ListFoot, ListPending, RecordHeader, RecordLines, chipsFor, keepWithin, useShutWhenGone } from './phone-list';
import { TYPE_LABEL, documentState, typeLabel } from './documents-state';
import { holds } from './permissions';
import { Gate, Problem, useBranchName, useBranchView, useIsPhone } from './ui';

// Documents (documents capability, ADR-033, issue #197): every invoice, delivery note and quotation issued in the branches the
// session may read, newest first, with the stored PDF one tap away, and the numbered series with their prefixes. A document is
// made from a sale (its Documents panel), a stock move or a quotation; this page finds it again. Nothing here is needed to sell.

const TYPES: DocumentType[] = ['invoice', 'delivery_note', 'quotation'];

export function DocumentsPage() {
  const { me } = useStaff();
  const { all, branchId, branchName } = useBranchView();
  const phone = useIsPhone();
  // On a phone a document opens in a sheet (issue #1402).
  const [opened, setOpened] = useState('');
  const nameOf = useBranchName();
  const queryClient = useQueryClient();
  const search = useLiveSearch();
  const [type, setType] = useState<DocumentType | ''>('');
  const list = useInfiniteQuery({
    queryKey: ['retail', 'documents', all ? 'all' : branchId, type, search.term],
    queryFn: ({ pageParam, signal }) => retail.listDocuments({ branchId: all ? undefined : (branchId ?? undefined), type: type || undefined, query: search.term, cursor: pageParam, signal }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor,
    enabled: all || branchId !== null,
    placeholderData: keepWithin(2, all ? 'all' : branchId),
  });
  const items = (list.data?.pages ?? []).flatMap((p) => p.items ?? []);
  const fetching = list.isPlaceholderData || (list.isFetching && !list.isFetchingNextPage && list.fetchStatus !== 'idle');
  useShutWhenGone(opened, items.some((d) => d.id === opened), list.data !== undefined && !fetching, () => setOpened(''));
  const series = useQuery({ queryKey: ['retail', 'document-series'], queryFn: () => retail.documentSeries() });
  const save = useMutation({
    mutationFn: ({ kind, prefix }: { kind: DocumentType; prefix: string }) => retail.setDocumentPrefix(kind, prefix),
    onSuccess: (rows) => queryClient.setQueryData(['retail', 'document-series'], rows),
    meta: { success: (_: unknown, v: { kind: DocumentType; prefix: string }) => `${TYPE_LABEL[v.kind] ?? 'Document'} numbers now start with ${v.prefix}`, what: 'The change to the document numbers' },
  });
  const help = (
    <p className="hint" data-tour="documents-help">
      Open a sale to make its invoice or delivery note, or <Link to="/staff/retail/quotations">make a quotation</Link>. The till receipt stays the default: a sale never needs a document.
    </p>
  );
  const problem = <Problem error={list.error} />;
  const more = list.hasNextPage && (
    <button type="button" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
      {list.isFetchingNextPage ? 'Loading' : 'Show more'}
    </button>
  );
  const numbers = (
    <>
      <Problem error={series.error} />
      {series.data && <SeriesPanel series={series.data} canEdit={holds(me, 'core.settings.manage')} busy={save.isPending} onSave={(kind, prefix) => save.mutate({ kind, prefix })} />}
      <Problem error={save.error} />
    </>
  );
  if (phone) {
    const heads: [string, string, string] = ['What it is', 'Made on', 'Total'];
    const shown = items.find((d) => d.id === opened);
    return (
      <Gate screen="documents" title="Invoices and delivery notes">
        <RecordHeader
          id="search-documents" label="Number or buyer" nouns={['document', 'documents']} search={search} fetching={fetching} count={list.data ? items.length : undefined} more={list.hasNextPage}
          chips={chipsFor<DocumentType | ''>(TYPES.map((t) => ({ value: t, label: `${TYPE_LABEL[t]}s` })), type, '', setType)} where={all ? undefined : branchName} heads={heads} tour="documents-list"
        />
        {list.isPending && list.fetchStatus !== 'idle' && <ListPending paused={list.fetchStatus === 'paused'} />}
        {problem}
        {list.data && items.length === 0 && (search.term ? <NoResults term={search.term} onClear={search.clear} noun="documents" /> : <p className="empty-state">No documents found.</p>)}
        <SearchResults fetching={fetching}>
          <RecordLines
            label="Invoices and delivery notes" heads={heads} onOpen={setOpened}
            lines={items.map((d) => {
              const state = documentState(d);
              return {
                id: d.id ?? '', name: d.buyer_name || 'No buyer named', note: d.number ?? '', more: all ? nameOf(d.branch_id) : undefined, first: typeLabel(d.type), second: showDate(d.issue_date), amount: d.total_minor,
                warning: state.label === 'Void' || state.label === 'Expired' ? state.label : undefined,
              };
            })}
          />
        </SearchResults>
        {more}
        <ListFoot>{help}{numbers}</ListFoot>
        <Sheet open={shown !== undefined} onClose={() => setOpened('')} title={shown?.number ?? ''}>{shown && <DocumentCard doc={shown} branchName={all ? nameOf(shown.branch_id) : undefined} bare />}</Sheet>
      </Gate>
    );
  }
  return (
    <Gate screen="documents" title="Invoices and delivery notes">
      {help}
      <div data-tour="documents-list">
        <SearchBox id="search-documents" label="Number or buyer" search={search} fetching={fetching} count={list.data ? items.length : undefined} more={list.hasNextPage} />
        <label htmlFor="documents-type">Show</label>
        <select id="documents-type" value={type} onChange={(e) => setType(e.target.value as DocumentType | '')}>
          <option value="">All documents</option>
          {TYPES.map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}s</option>)}
        </select>
        {list.isPending && list.fetchStatus !== 'idle' && <Loading />}
        {problem}
        {list.data && (
          <SearchResults fetching={fetching}>
            {items.length === 0 && search.term ? <NoResults term={search.term} onClear={search.clear} noun="documents" /> : <DocumentCards items={items} branchOf={all ? nameOf : undefined} term={search.term} />}
          </SearchResults>
        )}
        {more}
      </div>
      {numbers}
    </Gate>
  );
}

export const Route = createLazyRoute('/staff/retail/documents')({ component: DocumentsPage });
