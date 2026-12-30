import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { retail, RetailError, type CashParty, type CashPartyKind } from '../../../api/retail';
import { useStaff } from '../context';
import { addableKinds } from './permissions';
import { Problem } from './ui';
import { BusyButton } from '../../../app/ui/BusyButton';
import { DataPicker } from '../../../app/ui/DataPicker';
import { EmptyChoice } from '../../../app/ui/EmptyChoice';
import { useSayLate } from './toast';
import { useOnScreen } from '../../../app/ui/edit-form';
import { addChoice, nowOnPhone, lateWords, nowIn, useAddInPlace, type Outcome, type Picked } from '../../../app/ui/PickerWithAdd';
import { Segmented } from '../../../app/ui/Segmented';
import { plural } from '../../../app/glossary';
import { keptWords } from '../../../offline/entries';
import { useRecordAdd } from '../../../offline/keep-entry';
import { useKeptRecords } from '../../../offline/offline-context';

// One list of cash parties serves beneficiaries and advance parties (FR-RET-17). Issue #1030, ADR-138: the picker is the
// shared data picker (DataPicker over ItemCombobox), the same as the Item field: every active party of the allowed kinds A
// to Z, typed filters at once, and "+ Add a <thing>" at the end for whoever may add one, in the shared add sheet
// (useAddInPlace). Adding is not a money move, so it needs no idempotency key. A party switched off since is not offered on
// a new entry, but one already chosen (an old expense's beneficiary, say) stays listed so the field still names it.

export const KIND_LABELS: Record<string, string> = {
  owner: 'Owner', staff: 'Staff member', related_entity: 'Related company', supplier: 'Supplier', other: 'Other',
};

export function useCashParties() {
  return useQuery({ queryKey: ['retail', 'cash-parties'], queryFn: () => retail.listCashParties() });
}

/** The add sheet's fields: a name, and, with more than one kind to choose from, which kind (a short fixed list: a Segmented). */
function AddParty({ id, addable, thing, keeps, onAdded, onCancel }: {
  id: string;
  keeps: boolean;
  /** The party in the screen's words, for what the outbox calls it: "New beneficiary, Test Porter". */
  thing: string;
  addable: CashPartyKind[];
  /** Answers what became of it. */
  onAdded: (row: CashParty) => Outcome;
  onCancel: () => void;
}) {
  const [name, setName] = useState('');
  const [kind, setKind] = useState<CashPartyKind>(addable[0] ?? 'other');
  // Issue #1039, ADR-147: a name that matches one switched off (case blind, trimmed) is not refused as a duplicate. The
  // server names it (409 party_switched_off), and whoever may manage the lists switches that same party back on and
  // chooses it, so every old expense keeps its link; anyone else is told who can. Kept in state so the offer stays on
  // screen while the switch is on its way; editing the name or the kind clears it.
  const [off, setOff] = useState<Record<string, unknown> | undefined>();
  // Issue #1055 (ADR-153): Expenses and Advances name a party by a temporary id, so offline a new one is kept on the phone and
  // chosen at once; a switch back on (ADR-147) needs the server's list, so it is only ever sent online.
  const addRecord = useRecordAdd('party');
  const open = useOnScreen();
  const sayLate = useSayLate();
  const added = (party: CashParty & { keptWords?: string }, switchOn: boolean) => {
    const what = party.keptWords ? nowOnPhone(party.name) : switchOn ? `${party.name ?? ''} is switched on again` : nowIn(party.name, 'list');
    sayLate(lateWords(onAdded(party), what));
  };
  const add = useMutation({
    mutationFn: async (switchOn: boolean): Promise<CashParty & { keptWords?: string }> => {
      if (switchOn) return retail.createCashParty({ name: name.trim(), kind, switch_on: true });
      if (!keeps) return retail.createCashParty({ name: name.trim(), kind });
      const a = await addRecord(
        { body: { name: name.trim(), kind }, shown: { name: name.trim(), kind, active: true }, title: `New ${thing}` },
        (ref) => retail.createCashParty({ name: name.trim(), kind, client_ref: ref }),
      );
      return a.kept ? { ...a.row, keptWords: keptWords(a.kept) } : a.row;
    },
    onSuccess: added,
    onError: (e, switchOn) => {
      // Two managers pressing Switch on at once (the review of #1040): the second finds the party on already and is
      // answered duplicate_party, but the party it asked for is now usable, so it is chosen as if this switch had won.
      const id = off?.existing_id;
      if (switchOn && e instanceof RetailError && e.code === 'duplicate_party' && typeof id === 'string') {
        added({ id, name: typeof off?.existing_name === 'string' ? off.existing_name : name.trim(), kind, active: true }, true);
        return;
      }
      setOff(e instanceof RetailError && e.code === 'party_switched_off' ? e.problem : undefined);
    },
    meta: { success: (party: CashParty & { keptWords?: string }, switchOn: boolean) => (!open() ? null : party.keptWords ?? (party.name ? `${party.name} ${switchOn ? 'switched back on' : 'added'}` : 'Added to the list')), what: 'The new name on the list' },
  });
  const edited = () => { setOff(undefined); add.reset(); };
  const offName = typeof off?.existing_name === 'string' ? off.existing_name : name.trim();
  return (
    <div className="cp-add">
      <label htmlFor={`${id}-add-name`}>Name</label>
      <input id={`${id}-add-name`} value={name} maxLength={120} autoFocus autoComplete="off"
        onChange={(e) => { setName(e.target.value); edited(); }} />
      {addable.length > 1 && (
        <Segmented label="Who is this?" options={addable.map((k) => ({ value: k, label: KIND_LABELS[k] ?? k }))} value={kind}
          onChange={(k) => { setKind(k); edited(); }} />
      )}
      {off ? (
        <div role="status" data-testid={`${id}-switched-off`}>
          <p>{offName} is already in the list, but switched off.</p>
          {off.may_switch_on === true ? (
            <div className="cluster">
              <BusyButton type="button" busy={add.isPending} onClick={() => add.mutate(true)}>Switch on and choose</BusyButton>
              <button type="button" className="btn-ghost" onClick={onCancel}>Cancel</button>
            </div>
          ) : (
            <p className="hint">Only the owner can switch it back on.</p>
          )}
        </div>
      ) : (
        <Problem error={add.error} />
      )}
      {!(off && off.may_switch_on === true) && (
        <div className="cluster">
          <BusyButton type="button" busy={add.isPending} disabled={name.trim() === '' || Boolean(off)} onClick={() => add.mutate(false)}>
            Add to the list
          </BusyButton>
          <button type="button" className="btn-ghost" onClick={onCancel}>Cancel</button>
        </div>
      )}
    </div>
  );
}

export function PartyPicker({ id, label, parties, loading = false, load, kinds, listed, value, onChange, thing, things, noneLabel, optional = false, keeps = false }: {
  id: string;
  /**
   * Issue #1055 (ADR-153): the screen's entry is kept on the phone offline and its route names a party by a temporary id
   * (a new expense, a new advance), so a party added here offline is kept too and listed with any other added on this phone.
   */
  keeps?: boolean;
  label: string;
  parties: CashParty[];
  /** The list is not known yet (on its way, or its read failed): the picker shows, never the empty line. */
  loading?: boolean;
  /** The read of the parties: a failed one says so with Try again (EmptyChoice). */
  load?: { isError: boolean; refetch: () => unknown };
  /** The kinds a party added here may be; one means the kind is fixed, several means the person chooses. */
  kinds: CashPartyKind[];
  /** The kinds the list shows; every kind when absent (a beneficiary may be anyone in the list). */
  listed?: CashPartyKind[];
  value: string;
  onChange: (partyId: string) => void;
  /** The party in plain words, for the add row ("+ Add a beneficiary") and the add sheet's title. */
  thing: string;
  /** Its plural, for the empty list ("No beneficiaries yet."); the ordinary plural of `thing` when left out. */
  things?: string;
  noneLabel: string;
  optional?: boolean;
}) {
  const queryClient = useQueryClient();
  const { me } = useStaff();
  // Only the kinds the session may create: a shop user adds beneficiaries, never an owner, staff or related party.
  const addable = addableKinds(me, kinds);
  // Issue #1030: a party switched off since, or recategorised to a kind this field no longer lists, is hidden from a new
  // entry, but one already chosen (editing an old record) stays offered whatever its active flag or kind, so the field
  // still names it instead of showing nothing chosen. A party with no id can never be chosen (it would collide with the
  // blank row's own empty value), so it is left out whatever else is true of it.
  // Issue #1055 (ADR-153): a party added on this phone offline is listed at once, under its temporary id, until it is sent.
  const keptHere = useKeptRecords('party', parties, keeps);
  const all: CashParty[] = keptHere.length === 0 ? parties : [...parties, ...keptHere.map((r) => ({ id: r.id, name: r.name, kind: r.kind ?? 'other', active: true }))];
  const offered = all.filter((p) => p.id && (p.id === value || (p.active !== false && (!listed || listed.includes(p.kind as CashPartyKind)))));
  const toChoice = (p: CashParty) => ({ value: p.id ?? '', label: p.name ?? '' });
  // A party just added is chosen before the screen's own list has read it again (as the category and item pickers do),
  // dropped the moment that list does carry it: an "adjust state while rendering" reset (React's own pattern for this),
  // not an Effect, so it never lingers for even one extra paint once the refetch lands.
  const [kept, setKept] = useState<Picked | null>(null);
  if (kept && offered.some((p) => p.id === kept.value)) setKept(null);
  const options = kept && !offered.some((p) => p.id === kept.value) ? [...offered.map(toChoice), kept] : offered.map(toChoice);
  const add = useAddInPlace({
    thing,
    value,
    onAdded: (row) => { setKept(row); onChange(row.value); },
    form: (done, cancel) => (
      <AddParty
        id={id}
        thing={thing}
        keeps={keeps}
        addable={addable}
        onCancel={cancel}
        onAdded={(row) => {
          void queryClient.invalidateQueries({ queryKey: ['retail', 'cash-parties'] });
          return done({ value: row.id ?? '', label: row.name ?? '' });
        }}
      />
    ),
  });
  const addOption = addable.length > 0 ? { label: addChoice(thing), onAdd: add.open } : undefined;
  // Issue #1030's review: nothing offered yet but a party just chosen (kept, before the refetch lands, or one the refetch
  // never confirmed) must show that choice, not the empty line, however the read of the list answered or optional reads.
  // A read that failed is Try again whatever optional says (an error is not an empty list); an empty, loaded list is Try
  // again or "ask the owner" only for a required field, since an optional one opens on its own blank and add rows instead.
  if (options.length === 0 && (load?.isError || (!loading && !optional))) {
    return (
      <>
        <EmptyChoice id={id} label={label} load={load} text={`No ${things ?? plural(thing)} yet.`} ask="Ask the owner to add them first."
          add={addable.length > 0 ? { label: addChoice(thing), onClick: add.open } : null} />
        {add.sheet}
      </>
    );
  }
  return (
    <>
      <DataPicker
        id={id}
        label={label}
        noun={{ one: thing, many: things ?? plural(thing) }}
        options={loading ? undefined : options}
        value={value}
        onChange={onChange}
        placeholder={noneLabel}
        blank={optional ? noneLabel : undefined}
        required={!optional}
        add={addOption}
      />
      {add.sheet}
    </>
  );
}
