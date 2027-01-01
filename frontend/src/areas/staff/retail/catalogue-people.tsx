import { keepPreviousData, useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { createLazyRoute } from '@tanstack/react-router';
import { useState, type ReactNode } from 'react';
import { BusyButton } from '../../../app/ui/BusyButton';
import { ExportButton } from '../../../app/ui/ExportButton';
import { NoResults, SearchBox, SearchResults } from '../../../app/ui/SearchBox';
import { useLiveSearch } from '../../../app/ui/useLiveSearch';
import { retail, type Customer, type Supplier } from '../../../api/retail';
import { BuyerAccount } from './buyer-account';
import { BuyerPricing } from './buyer-pricing';
import { AddPanel } from './catalogue';
import { ContactLinks } from './contact-links';
import { RecordPaymentLink } from './record-payment-link';
import { AddHere, ScreenLink } from './screen-link';
import { ChangedMeanwhile, inWords, isStale, useEditForm } from '../../../app/ui/edit-form';
import { Gate, Money, Problem, changeFailureText, money, requireVersion, useIsPhone, useToast } from './ui';
import { ListHeader } from '../../../app/ui/ListHeader';
import { ListRow, RowList } from '../../../app/ui/ListRow';
import { ReportToolsSlot } from '../../../app/ui/PeriodPicker';
import { Sheet } from '../../../app/ui/Sheet';
import { ListPending, ShopNow, useTopOnSearch } from './phone-list';
import { ALL_CUSTOMERS } from './permissions';
import { useStaff } from '../context';
import { allPlaces, placesInText } from '../page-scope';
import { useComeBack } from '../../../app/ui/EmptyChoice';
import { Amounts } from '../../../components/Amounts';
import { ActionBar } from '../../../app/ui/ActionBar';

// Suppliers and Credit buyers (#146): a name and a contact, added and edited by the shop. A supplier
// can be switched off (it stays on its past restocks); a credit buyer is never removed. The contact
// is shown as typed and is not written to the audit log.

type Person = Supplier | Customer;

export interface PersonEdit { name?: string; contact?: string }

export function PersonRow({ row, busy, extra, onSave, onRead, onToggle, bare = false, over = 'all your branches' }: {
  row: Person;
  busy?: boolean;
  /** More about the person, between the balance and the buttons (a buyer's price list). */
  extra?: ReactNode;
  /** Saves over this version of the person, and throws when it was not saved; the page says any other failure than a stale one. */
  onSave: (edit: PersonEdit, version: number) => Promise<Person>;
  /** The person as they are now, read after a save was refused. */
  onRead?: (person: Person) => Promise<Person | undefined>;
  onToggle?: () => void;
  /** In a sheet headed by the name already: no card and no name of its own (issue #1402). */
  bare?: boolean;
  /** The shops what is owed is counted over. */
  over?: string;
}) {
  // Over the person as they were when the form opened (issue #1436): a newer change by someone else is never undone.
  const form = useEditForm<Person>();
  const { from } = form;
  const [name, setName] = useState('');
  const [contact, setContact] = useState('');
  const [filled, setFilled] = useState(0);
  if (from && filled !== form.round) {
    setFilled(form.round);
    setName(from.name ?? '');
    setContact(from.contact ?? '');
  }
  const editing = from !== null;
  const save = async () => {
    if (!from) return;
    const edit: PersonEdit = { ...(name.trim() !== from.name ? { name: name.trim() } : {}), ...(contact.trim() !== (from.contact ?? '') ? { contact: contact.trim() } : {}) };
    if (Object.keys(edit).length === 0) {
      if (!form.nothingToSave()) form.close();
      return;
    }
    try {
      await form.save({ send: (version) => onSave(edit, version), read: async () => onRead?.(from), fields: (p) => [p.name, p.contact ?? ''] },
        inWords(edit.name !== undefined && `name ${edit.name}`, edit.contact !== undefined && (edit.contact ? `phone or other contact ${edit.contact}` : 'no contact')));
      form.close();
    } catch {
      // A stale save is said over the form, any other failure by the page.
    }
  };
  const off = 'active' in row && row.active === false;
  const owed = 'balance_minor' in row ? row.balance_minor : undefined;
  const Box = bare ? 'div' : 'li';
  return (
    <Box className={bare ? 'stack' : 'rt-card'}>
      {!bare && (
        <p>
          <strong>{row.name}</strong> {off && <span className="badge badge-warning">Switched off</span>}
        </p>
      )}
      <p className="hint">{row.contact ? row.contact : 'No contact saved.'}</p>
      {!editing && <ContactLinks contact={row.contact} name={row.name} />}
      {owed !== undefined && (
        <p>{owed > 0 ? <>Owes <strong><Amounts>{money(owed)}</Amounts></strong> on credit sales, {over}.</> : `Owes nothing, ${over}.`}</p>
      )}
      {extra}
      {editing ? (
        <div className="stack">
          <ChangedMeanwhile name={row.name ?? 'this record'} refused={form.refused} />
          <label htmlFor={`name-${row.id}`}>Name</label>
          <input id={`name-${row.id}`} value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />
          <label htmlFor={`contact-${row.id}`}>Phone or other contact</label>
          <input id={`contact-${row.id}`} value={contact} maxLength={100} onChange={(e) => setContact(e.target.value)} />
          <p className="cluster">
            <BusyButton
              busy={busy ?? false}
              type="button"
              disabled={name.trim() === ''}
              onClick={() => void save()}
            >
              Save
            </BusyButton>
            <button type="button" className="btn-ghost" onClick={form.close}>Cancel</button>
          </p>
        </div>
      ) : (
        <p className="cluster">
          <button type="button" className="btn-sm" onClick={() => form.open(row)} aria-label={`Edit ${row.name}`}>Edit</button>
          {onToggle && (
            <BusyButton busy={busy ?? false} type="button" className="btn-sm" onClick={onToggle} aria-label={`${off ? 'Switch on' : 'Switch off'} ${row.name}`}>
              {off ? 'Switch on' : 'Switch off'}
            </BusyButton>
          )}
        </p>
      )}
    </Box>
  );
}

/** What is owed is counted for the list only, so a saved row keeps what was last read. */
function withOwed(row: Person, was: Person): Person {
  return 'balance_minor' in was && !('balance_minor' in row) ? { ...row, balance_minor: was.balance_minor } : row;
}

type ListPeople = (q: { query: string; cursor?: string; signal?: AbortSignal }) => Promise<PersonPage>;

async function findPerson(list: ListPeople, id: string, name: string): Promise<Person | undefined> {
  const named = (await list({ query: name })).items?.find((r) => r.id === id);
  if (named) return named;
  // Someone else may have changed the name.
  let cursor: string | undefined;
  do {
    const page = await list({ query: '', ...(cursor ? { cursor } : {}) });
    const found = page.items?.find((r) => r.id === id);
    if (found) return found;
    cursor = page.next_cursor || undefined;
  } while (cursor);
  return undefined;
}

interface PersonPage { items?: Person[]; next_cursor?: string | null }

function PeopleList({ noun, plural, queryKey, list, create, update, canAdd, canSwitch, note, searchable, exportKey }: {
  noun: string;
  /** Issue #1317 (ADR-196): the list's Export, sent the search on screen. */
  exportKey?: string;
  note?: string;
  plural: string;
  queryKey: string;
  list: ListPeople;
  create: (b: { name: string; contact?: string }) => Promise<Person>;
  update: (id: string, version: number, b: PersonEdit & { active?: boolean }) => Promise<Person>;
  canAdd: boolean;
  canSwitch: boolean;
  searchable?: boolean;
}) {
  const queryClient = useQueryClient();
  const back = useComeBack();
  const phone = useIsPhone();
  // Every shop the person may read, in the words of the bar (issue #1401): the page never follows the shop chosen at the top.
  const { me } = useStaff();
  const places = allPlaces(me, 'retail.sale.read');
  const over = placesInText(me);
  // Issue #1402: the customer whose sheet is open, as last read or saved: the list may not hold them (one just added, or past its pages).
  const [opened, setOpened] = useState<Person | null>(null);
  const keep = (row: Person) => setOpened((was) => (was && was.id === row.id ? withOwed(row, was) : was));
  /** A save refused as stale: reads the customer again wherever they are, by name first, then through every page. */
  const readAgain = async (person: Person): Promise<Person | undefined> => {
    try {
      const now = await findPerson(list, person.id ?? '', person.name ?? '');
      if (now) keep(now);
      return now;
    } catch {
      return undefined; // The form says it could not be read; its old version keeps the next save safe.
    }
  };
  const { show, toast } = useToast();
  const [failure, setFailure] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [contact, setContact] = useState('');
  const [adding, setAdding] = useState(false);
  const search = useLiveSearch();
  const query = search.term;
  useTopOnSearch(query, phone);
  const rows = useInfiniteQuery({
    queryKey: ['retail', 'catalogue', queryKey, query],
    queryFn: ({ pageParam, signal }) => list({ query, ...(pageParam ? { cursor: pageParam } : {}), signal }),
    initialPageParam: '',
    getNextPageParam: (last) => last.next_cursor || undefined,
    placeholderData: keepPreviousData,
  });
  const finding = rows.isPlaceholderData || (rows.isFetching && !rows.isFetchingNextPage);
  const people = (rows.data?.pages ?? []).flatMap((p) => p.items ?? []);
  const done = (text: string) => {
    show(text, 'success');
    void queryClient.invalidateQueries({ queryKey: ['retail'] });
  };
  const add = useMutation({
    meta: { what: `The new entry ${name.trim()}` },
    mutationFn: () => create({ name: name.trim(), ...(contact.trim() ? { contact: contact.trim() } : {}) }),
    onSuccess: (row) => {
      setName(''); setContact(''); setAdding(false); done(`Added the ${noun} "${row.name}".`);
      if (phone && !back) setOpened({ ...row, balance_minor: 0 } as Person);
      // Opened from an empty list on a form (issue #619): what was added takes the person back to that form.
      back?.();
    },
  });
  const change = useMutation({
    meta: { what: 'The change to the list' },
    mutationFn: (v: { id: string; version: number | undefined; body: PersonEdit & { active?: boolean }; text: (row: Person) => string }) => update(v.id, requireVersion(v.version), v.body).then((row) => ({ row, text: v.text })),
    onMutate: () => setFailure(null),
    onSuccess: ({ row, text }) => { keep(row); done(text(row)); },
    onError: (error) => setFailure(changeFailureText(error, queryClient)),
  });
  const saveEdit = (person: Person) => async (edit: PersonEdit, version: number): Promise<Person> => {
    try {
      return (await change.mutateAsync({ id: person.id ?? '', version, body: edit, text: (x) => `Saved the changes to "${x.name}".` })).row;
    } catch (error) {
      // The form says it, beside what was typed.
      if (isStale(error)) setFailure(null);
      throw error;
    }
  };
  const closeAdd = () => { setAdding(false); setName(''); setContact(''); };
  const send = <BusyButton busy={add.isPending} type="submit" className="rt-primary" notReady={name.trim() === ''}>{`Add ${noun}`}</BusyButton>;
  const addForm = (
    <>
        <form onSubmit={(e) => { e.preventDefault(); if (name.trim()) add.mutate(); }}>
          <label htmlFor={`new-${queryKey}-name`}>Name</label>
          <input id={`new-${queryKey}-name`} value={name} maxLength={200} onChange={(e) => setName(e.target.value)} autoComplete="off" />
          <label htmlFor={`new-${queryKey}-contact`}>Phone or other contact (optional)</label>
          <input id={`new-${queryKey}-contact`} value={contact} maxLength={100} onChange={(e) => setContact(e.target.value)} autoComplete="off" />
          {phone ? send : <ActionBar>{send}</ActionBar>}
        </form>
        <Problem error={add.error} />
    </>
  );
  const problems = <Problem error={failure && new Error(failure)} />;
  const box = { id: `search-${queryKey}`, label: 'Search by name or phone', search, fetching: finding, count: rows.data ? people.length : undefined, more: rows.hasNextPage };
  const counted = rows.data && !rows.hasNextPage && !finding ? people.length : undefined;
  const person = (r: Person, bare = false) => (
    <PersonRow
      key={r.id}
      row={r}
      bare={bare}
      over={bare ? over : undefined}
      busy={change.isPending}
      extra={'balance_minor' in r
        ? <><RecordPaymentLink customerId={r.id} name={r.name} owed={r.balance_minor ?? 0} main={bare} /><BuyerPricing row={r} onSaved={keep} onRead={readAgain} /><BuyerAccount row={r} /></>
        : <p><ScreenLink screen="supplierPayments" to="/staff/retail/supplier-payments/new" search={{ supplier: r.id ?? '' }} label={`Open items of ${r.name}`}>Open items</ScreenLink></p>}
      onSave={saveEdit(r)}
      onRead={readAgain}
      {...(canSwitch
        ? {
            onToggle: () =>
              change.mutate({
                id: r.id ?? '',
                version: r.version,
                body: { active: 'active' in r && r.active === false },
                text: (x) => ('active' in x && x.active === false
                  ? `"${x.name}" is switched off. It stays on past purchases; new purchases cannot choose it.`
                  : `"${x.name}" is switched on again.`),
              }),
          }
        : {})}
    />
  );
  // The newer of the list's row and the one kept here, so a change shows at once and the next save is never sent with an old version.
  const listed = opened && people.find((r) => r.id === opened.id);
  const shown = listed && (listed.version ?? 0) >= (opened?.version ?? 0) ? listed : opened;
  const exporting = exportKey && <ExportButton exportKey={exportKey} what={`the ${plural} on screen`} params={{ q: query || undefined }} />;
  return (
    <>
      {phone ? (
        <>
          <ListHeader
            tour="person-search"
            search={<SearchBox {...box} placeholder={counted ? `Search ${counted.toLocaleString('en')} ${counted === 1 ? noun : `${noun}s`}` : `Search ${noun}s`} trailing={<ReportToolsSlot />} />}
            where={<ShopNow name={places} />}
            heads={people.length > 0 && (
              <div className="ps-headings people-heads" data-columns="2" aria-hidden="true">
                <span className="ps-first">Customer</span>
                <span>{over === places ? 'Owes' : `Owes, ${over}`}</span>
              </div>
            )}
          />
          {exporting}
          {canAdd && <AddHere label={`Add a ${noun}`} onClick={() => setAdding(true)} tour="person-add" />}
          <Sheet open={adding} onClose={closeAdd} title={`Add a ${noun}`}>{addForm}</Sheet>
          <Sheet open={shown !== null} onClose={() => { setOpened(null); setFailure(null); }} title={shown?.name ?? ''}>{shown && <>{problems}{person(shown, true)}</>}</Sheet>
        </>
      ) : (
        <>
          {note && <p className="hint">{note}</p>}
          {canAdd && (
            <div data-tour="person-add">
              <AddPanel label={`Add a ${noun}`} open={adding} onOpen={() => setAdding(true)} onClose={closeAdd}>{addForm}</AddPanel>
            </div>
          )}
          {problems}
        </>
      )}
      {rows.isPending && <ListPending paused={rows.fetchStatus === 'paused'} />}
      <Problem error={rows.error} />
      {!phone && searchable && <div data-tour="person-search"><SearchBox {...box} /></div>}
      {!phone && exporting}
      {rows.data && people.length === 0 && (query ? <NoResults term={query} onClear={search.clear} noun={plural} /> : <p className="empty-state">{`No ${plural} yet. Add the first one with Add a ${noun}.`}</p>)}
      <div data-tour="person-list">
      <SearchResults fetching={finding}>
        {phone ? (
          people.length > 0 && (
            <RowList label="Customers">
              {people.map((r) => {
                const owed = 'balance_minor' in r ? (r.balance_minor ?? 0) : 0;
                return <ListRow key={r.id} title={r.name} meta={r.contact || 'No contact saved.'} amount={owed > 0 ? <Money minor={owed} /> : 'Nothing'} onClick={() => setOpened(r)} />;
              })}
            </RowList>
          )
        ) : <ul style={{ listStyle: 'none', padding: 0 }}>{people.map((r) => person(r))}</ul>}
      </SearchResults>
      </div>
      {rows.hasNextPage && <button type="button" onClick={() => void rows.fetchNextPage()} disabled={rows.isFetchingNextPage || rows.isPlaceholderData}>{rows.isFetchingNextPage ? 'Loading' : `Show more ${plural}`}</button>}
      {toast}
    </>
  );
}

// Suppliers have their own list and page with their details and deliveries (issue #820): suppliers.tsx.

export function BuyersPage() {
  return (
    // Issue #1889: the customers' own list, a step of Customers who owe.
    <Gate screen="buyers" title={ALL_CUSTOMERS}>
      <PeopleList
        note="What each buyer owes is counted over all the branches you may read, whichever branch is chosen."
        noun="customer" plural="customers who owe" queryKey="buyers"
        list={(q) => retail.listCustomerPage(q)} create={(b) => retail.createCustomer(b)}
        update={(id, v, b) => retail.updateCustomer(id, v, b)}
        canAdd canSwitch={false} searchable exportKey="retail.export.customers"
      />
    </Gate>
  );
}

export const BuyersRoute = createLazyRoute('/staff/retail/catalogue/buyers')({ component: BuyersPage });
