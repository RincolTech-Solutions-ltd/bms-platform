import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, createLazyRoute, getRouteApi } from '@tanstack/react-router';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { asFormError, unknownOutcome } from '../../../api/lending-forms';
import { useMembersApi } from '../../../api/lending-context';
import type { DuplicateCandidate, MemberRecord } from '../../../api/members';
import { branchLabel } from '../../../auth/branch';
import { useStaff } from '../context';
import { newIdempotencyKey } from '../retail/idempotency';
import { Problem } from '../retail/ui';
import { failureTeller, notSavedWords, useSayDone } from '../retail/toast';
import { Group, SaveBar, SelectField, TextField, useFormErrors } from './form-fields';
import { FieldsNeededNote } from '../../../app/ui/Field';
import { BesideSave, TheirsReplaced, alreadyIn, theirWords, isStale, type ChangedByOther, keepMine, saveOver } from '../../../app/ui/edit-form';
import { useStillHere } from '../../../app/ui/still-here';
import { currencyOf, tenantCurrency } from './loan-state';
import { exponentOf, parseMinor } from '../../../components/money';
import { useGivenRequest } from './loan-request';
import { MembersGate } from './member-ui';
import { SaveGuardNotice, useSaveGuard } from './save-guard';
import { mayCreateMember, mayEditMember, memberBranches } from './member-permissions';
import {
  blankMember, createBody, draftOf, duplicateHold, GENDERS, ID_TYPES, isEmpty, MARITAL, memberProblems, mendMember, normaliseNin, normaliseUganda, reasonWords,
  showPhone, updateBody, type MemberDraft,
} from './member-state';
import { KeptFormOffer, useKeptForm } from './kept-form';
import { PhotoQueueControl, usePhotoQueue, type Sender } from './photo-queue';
import { NoAccess } from '../../../app/ui/EmptyState';
import { useComeBack } from '../../../app/ui/EmptyChoice';
import { useBusinessToday } from '../../../app/ui/useBusinessToday';
import { useNavigateHere } from '../../../app/ui/still-here';

// Create and edit a member (issue #280, FR-MEM-01 to FR-MEM-04, FR-MEM-09, FR-MEM-10). One column, big inputs, a sticky save
// bar. Before anything is saved the screen asks the server for likely duplicates by phone, national ID and name and shows
// them (masked), and holds the save for the same national ID, or for the same phone until the person ticks that this is
// someone else. An edit sends the member's version as If-Match; a stale version keeps what was typed and says so.
// One Idempotency-Key per form instance, stable across retries. After an answer that may have been lost the screen looks
// the member up before it lets the person save again, so a retry cannot register someone twice.

const ORDER = ['branch_id', 'full_name', 'phone', 'alt_phone', 'national_id', 'other_id_number', 'date_of_birth', 'monthly_income_minor'] as const;
const STATUSES = [
  { value: 'active', label: 'Active' },
  { value: 'inactive', label: 'Not active for now' },
  { value: 'exited', label: 'Left the business' },
];

/** The likely duplicates of what is typed, asked after a short pause and only once the entries are worth asking about. */
function useDuplicates(draft: MemberDraft, selfId: string | undefined, allowed: boolean): { candidates: DuplicateCandidate[]; checking: boolean } {
  const api = useMembersApi();
  const phone = normaliseUganda(draft.phone) ?? undefined;
  const nin = draft.idType === 'nin' ? (normaliseNin(draft.nationalId) ?? undefined) : undefined;
  const name = draft.fullName.trim().length >= 4 ? draft.fullName.trim() : undefined;
  const [settled, setSettled] = useState({ phone, nin, name });
  useEffect(() => {
    const t = setTimeout(() => setSettled({ phone, nin, name }), 400);
    return () => clearTimeout(t);
  }, [phone, nin, name]);
  // The check is a create-permission route: a user who may only change members gets no check (and no silent refusal).
  const ask = allowed && (settled.phone !== undefined || settled.nin !== undefined || settled.name !== undefined);
  const found = useQuery({
    queryKey: ['members', 'duplicates', settled.phone ?? '', settled.nin ?? '', settled.name ?? ''],
    queryFn: ({ signal }) => api.duplicateCheck({ full_name: settled.name, phone: settled.phone, national_id: settled.nin }, signal),
    enabled: ask,
    staleTime: 30_000,
    retry: false,
  });
  const candidates = (ask ? (found.data ?? []) : []).filter((c) => c.id !== selfId);
  return { candidates, checking: ask && found.isFetching };
}

export function DuplicateList({ candidates, hold, confirmed, onConfirm, phoneShared = false }: {
  /** The server refused the phone as shared, so the box shows even when the check found nobody (or was not allowed). */
  phoneShared?: boolean;
  candidates: readonly DuplicateCandidate[];
  hold: 'nin' | 'phone' | null;
  confirmed: boolean;
  onConfirm: (yes: boolean) => void;
}) {
  if (candidates.length === 0 && !phoneShared) return null;
  const ninHeld = hold === 'nin';
  const phoneOnly = phoneShared || candidates.some((c) => (c.match_reasons ?? []).includes('phone'));
  return (
    <section className="alert alert-warning mf-dups" role="status" aria-labelledby="mf-dups-title" data-tour="member-duplicates">
      <h2 id="mf-dups-title">{candidates.length > 0 ? 'Someone like this is already registered' : 'This phone number is already on another member'}</h2>
      <ul className="ln-list">
        {candidates.map((c) => (
          <li key={c.id ?? c.member_no}>
            <strong>{c.member_no}</strong>
            {c.full_name ? `, ${c.full_name}` : ''} (matches on {reasonWords(c.match_reasons)})
            {c.phone_e164_masked ? <span className="hint"> Phone {c.phone_e164_masked}</span> : null}
            {c.id && c.in_scope ? <> <Link to="/staff/lending/members/$memberId" params={{ memberId: c.id }} target="_blank" rel="noreferrer">Open this member</Link></> : null}
          </li>
        ))}
      </ul>
      {ninHeld && <p>This national ID number is already registered, so this member cannot be saved. Check the number, or open the member above.</p>}
      {phoneOnly && !ninHeld && (
        <label>
          <input type="checkbox" checked={confirmed} onChange={(e) => onConfirm(e.target.checked)} />
          This is a different person who shares the phone number
        </label>
      )}
    </section>
  );
}

/** The form's own words for a member's fields, for one that two people changed. */
const MEMBER_LABELS = {
  fullName: 'full name', phone: 'phone number', altPhone: 'another phone number', idType: 'kind of ID', nationalId: 'national ID number', otherIdNumber: 'ID number', dateOfBirth: 'date of birth', gender: 'gender',
  maritalStatus: 'marital status', district: 'district', village: 'village or town', location: 'street or landmark', occupation: 'work or business', monthlyIncome: 'income a month', status: 'status',
};

const MEMBER_CHOICES = { idType: ID_TYPES, gender: GENDERS, maritalStatus: MARITAL, status: STATUSES };
/** What a field means, however it is written. */
const memberValue = (currency: string) => (key: keyof MemberDraft | 'status', d: MemberDraft & { status: string }): unknown => {
  if (key === 'phone' || key === 'altPhone') return normaliseUganda(d[key]) ?? d[key].trim();
  if (key === 'nationalId') return normaliseNin(d.nationalId) ?? d.nationalId.trim();
  if (key === 'monthlyIncome') return parseMinor(d.monthlyIncome, currency) ?? d.monthlyIncome.trim();
  const value = d[key];
  return typeof value === 'string' ? value.trim() : value;
};

export function MemberForm({ member: loaded, onSaved, given }: { member?: MemberRecord; onSaved?: (m: MemberRecord) => void; /** The name and phone a new member starts with (issue #1823). */ given?: Pick<MemberDraft, 'fullName' | 'phone'> }) {
  const sayDone = useSayDone();
  const { me, branch } = useStaff();
  const api = useMembersApi();
  const navigate = useNavigateHere();
  const queryClient = useQueryClient();
  // The member as last read: a stale version can be replaced by the latest without touching what was typed.
  const [member, setBase] = useState(loaded);
  const editing = member !== undefined;
  const allowed = memberBranches(me);
  const startBranch = allowed.find((b) => b.id === branch)?.id ?? (allowed.length === 1 ? allowed[0]?.id : undefined) ?? '';
  const [draft, setDraft] = useState<MemberDraft>(() => (member ? draftOf(member) : { ...blankMember(startBranch), ...given }));
  // A new member's unfinished form stays on the phone as it is typed (issue #1013, ADR-137); photos are not kept.
  const [blank] = useState(() => ({ ...blankMember(startBranch), ...given }));
  const kept = useKeptForm('member', me.user_id, draft, blank, mendMember, !editing);
  const [status, setStatus] = useState(member?.status ?? 'active');
  const [idempotencyKey] = useState(newIdempotencyKey);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [refusals, setRefusals] = useState(0);
  const onScreen = useStillHere();
  // What someone else put in a field that was changed here too (issue #1436): said before Save replaces it.
  const [both, setBoth] = useState('');
  const withStatus = (m: MemberRecord) => ({ ...draftOf(m), status: m.status ?? 'active' });
  /** What was typed; a day of birth or an income cannot be emptied, so an empty one is the saved one. */
  const typedOver = (m: MemberRecord) => ({ ...draft, status, dateOfBirth: draft.dateOfBirth || draftOf(m).dateOfBirth, monthlyIncome: draft.monthlyIncome.trim() || draftOf(m).monthlyIncome });
  /** Use their changes and keep mine: the newest member under what was typed, so a field left alone is never sent back as it was. */
  const useTheirs = async () => {
    if (!member) return;
    try {
      const latest = await api.get(member.id ?? '');
      const mine = typedOver(member);
      const { draft: next, clashes } = keepMine(withStatus(member), mine, withStatus(latest), memberValue(currencyOf(latest.currency)));
      const { status: nextStatus, ...fields } = { ...next, ...Object.fromEntries(clashes.map((key) => [key, mine[key]])) };
      setBoth(theirWords(withStatus(latest), clashes, MEMBER_LABELS, MEMBER_CHOICES));
      setDraft({ ...fields, confirmedNotDuplicate: draft.confirmedNotDuplicate });
      setStatus(nextStatus);
      setBase(latest);
      setFailure(null);
      setStale(false);
    } catch {
      setFailure('The latest version could not be loaded. Check the connection.');
    }
  };
  const guard = useSaveGuard<DuplicateCandidate>();
  // A lost answer that the look-up resolves as "already saved" is a saved record too: the draft goes (issue #1013, review of #1016).
  const foundSaved = guard.state.phase === 'found';
  const { saved: keptSaved } = kept;
  useEffect(() => {
    if (foundSaved) keptSaved();
  }, [foundSaved, keptSaved]);
  const [serverPhone, setServerPhone] = useState(false);
  // The new member whose ID photos still need sending: its retry screen shows only when a photo failed, and then `finish` (the
  // toast) has not run, so success is said once.
  const [photosFor, setPhotosFor] = useState<MemberRecord | null>(null);
  const idFront = usePhotoQueue();
  const idBack = usePhotoQueue();
  const original = useMemo(() => (member ? draftOf(member) : undefined), [member]);
  // Income is typed in the member's currency, or the business's for a new member (issue #289).
  const currency = member ? currencyOf(member.currency) : tenantCurrency(me);
  const today = useBusinessToday();
  const problems = memberProblems(draft, today, editing, original, currency);
  const form = useFormErrors(problems, 'mf');
  const mayCheck = !editing || (me.permissions ?? []).includes('lending.members.create');
  const found = useDuplicates(draft, member?.id, mayCheck);
  const { checking } = found;
  // On an edit, a phone the member already has is not a shared phone: the box and the hold apply only when the phone was changed.
  const phoneChanged = !editing || normaliseUganda(draft.phone) !== normaliseUganda(original?.phone ?? '');
  const candidates = phoneChanged ? found.candidates : found.candidates.filter((c) => !(c.match_reasons ?? []).includes('phone') || (c.match_reasons ?? []).includes('nin'));
  const phoneShared = serverPhone && phoneChanged;
  const hold = duplicateHold(candidates, draft.confirmedNotDuplicate) ?? (phoneShared && !draft.confirmedNotDuplicate ? 'phone' : null);
  const set = <K extends keyof MemberDraft>(key: K, value: MemberDraft[K]) => setDraft((d) => ({ ...d, [key]: value }));

  const sendPhotos = async (id: string): Promise<boolean> => {
    const send = (kind: 'id_front' | 'id_back'): Sender<unknown> => (p, o) => api.uploadDocument(id, kind, p.blob, p.fileName, o);
    const a = await idFront.sendAll(send('id_front'));
    const b = await idBack.sendAll(send('id_back'));
    return a.failed + b.failed === 0;
  };

  const photosBusy = idFront.busy || idBack.busy;

  const back = useComeBack();
  const finish = (m: MemberRecord) => {
    sayDone(`${m.full_name ? `Member ${m.full_name}` : 'Member'} ${editing ? 'saved' : 'added'}`);
    void queryClient.invalidateQueries({ queryKey: ['members'] });
    if (onSaved) onSaved(m);
    // Opened from a member search that found nobody (issue #619): the new member takes the person back to the form that needed one.
    else if (!editing && back) back();
    else void navigate({ to: '/staff/lending/members/$memberId', params: { memberId: m.id ?? '' } });
  };

  /** The member this form may already have saved: the same phone and the same name. Rejects when the look itself fails. */
  const lookUp = async (): Promise<DuplicateCandidate | null> => {
    const phone = normaliseUganda(draft.phone);
    if (!phone) return null;
    const candidates = await api.duplicateCheck({ phone });
    return candidates.find((c) => (c.match_reasons ?? []).includes('phone') && c.full_name?.trim().toLowerCase() === draft.fullName.trim().toLowerCase()) ?? null;
  };

  const late = member ? `The change to member ${member.full_name ?? ''}`.trim() : `The new member ${draft.fullName}`;
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setFailure(null);
    if (!form.attempt(ORDER)) return;
    if (hold || guard.blocked || photosBusy) return;
    setBusy(true);
    const tell = failureTeller();
    try {
      if (member) {
        const body = updateBody(member, draft);
        if (status !== member.status) body.status = status as 'active';
        if (isEmpty(body) && !body.status) {
          finish(member);
          return;
        }
        finish(await saveOver(member, { send: (version) => api.update(member.id ?? '', version, body), read: () => api.get(member.id ?? ''), fields: (m) => [draftOf(m), m.status] }, onScreen));
        return;
      }
      const created = await api.create(createBody(draft, currency), idempotencyKey);
      kept.saved();
      setPhotosFor(created);
      if (idFront.waiting + idBack.waiting === 0 || (await sendPhotos(created.id ?? ''))) finish(created);
      // Gone from the screen (issue #1568): the screen that sends a photo again is not there to say it.
      else if (!onScreen()) tell(`Member ${created.full_name ?? draft.fullName} is added, but a photo of the ID did not go through. Open the member to add it again.`);
    } catch (raw) {
      // Said right above Save, with Use their changes and keep mine.
      if (isStale(raw)) {
        const now = (raw as ChangedByOther<MemberRecord>).now;
        // An own save whose answer was lost: it is in there already, so there is nothing to blame on anybody.
        if (member && now && alreadyIn({ ...withStatus(member), confirmedNotDuplicate: draft.confirmedNotDuplicate }, typedOver(member), withStatus(now), memberValue(currencyOf(now.currency)))) return finish(now);
        if (!onScreen()) return tell(notSavedWords(late, raw, idempotencyKey));
        setRefusals((n) => n + 1);
        return setStale(true);
      }
      const error = asFormError(raw);
      if (!onScreen()) return tell(notSavedWords(late, error, idempotencyKey));
      form.refuse(error.fields, ORDER);
      if (error.code === 'duplicate_phone') setServerPhone(true);
      if (error.code === 'duplicate_phone' || error.code === 'duplicate_nin') void queryClient.invalidateQueries({ queryKey: ['members', 'duplicates'] });
      setFailure(Object.keys(error.fields).length > 0 ? null : error.message);
      // The answer may have been lost: look the member up, and allow no other save until that look has worked.
      if (!editing && unknownOutcome(error)) await guard.check(lookUp);
    } finally {
      setBusy(false);
    }
  }

  const branchName = branchLabel((me.branches ?? []).find((b) => b.id === draft.branchId));
  const blocked = hold === 'nin' ? 'This national ID is already registered.' : hold === 'phone' ? 'Tick the box above to say this is a different person.' : guard.blocked ? 'Wait for the check above before saving again.' : photosBusy ? 'Wait for the photo to be ready.' : undefined;
  const photoSender = (kind: 'id_front' | 'id_back'): Sender<unknown> | undefined => (photosFor ? (p, o) => api.uploadDocument(photosFor.id ?? '', kind, p.blob, p.fileName, o) : undefined);

  if (kept.offer) {
    return (
      <KeptFormOffer what="new member" at={kept.offer.at} note="The ID photos are not kept on the phone. Add them again after you continue."
        onContinue={() => { const back = kept.continueIt(); if (back) setDraft(back); }} onStartAgain={kept.startAgain} />
    );
  }

  if (photosFor) {
    return (
      <section className="rt-card stack" aria-live="polite">
        <h2>{photosFor.full_name} is saved</h2>
        <p>Member number {photosFor.member_no}. A photo did not go through. Send it again, or open the member and add it later.</p>
        <PhotoQueueControl id="mf-front-retry" label="Photo of the front of the ID" queue={idFront} sender={photoSender('id_front')} />
        <PhotoQueueControl id="mf-back-retry" label="Photo of the back of the ID" queue={idBack} sender={photoSender('id_back')} />
        <Link to="/staff/lending/members/$memberId" params={{ memberId: photosFor.id ?? '' }} className="btn btn-block rt-primary">Open the member</Link>
      </section>
    );
  }

  return (
    <form className="mf" onSubmit={(e) => void submit(e)} noValidate aria-label={editing ? 'Change member details' : 'Add a member'} data-tour="member-form">
      <FieldsNeededNote />
      {form.count(ORDER) > 0 && (
        <p role="alert" className="alert alert-danger">Some entries need a look. They are marked below.</p>
      )}
      <SaveGuardNotice guard={guard} what="member" found={(c) => <Link to="/staff/lending/members/$memberId" params={{ memberId: c.id ?? '' }}>Open {c.member_no}</Link>} />
      <Group title="Who is the member" tourId="member-who">
        {editing ? (
          <p className="field-hint">Branch: {branchName}. To move a member to another branch, ask an administrator.</p>
        ) : (
          <SelectField name="branch_id" label="Branch" form={form} required value={draft.branchId} onChange={(v) => set('branchId', v)}
            options={allowed.map((b) => ({ value: b.id ?? '', label: branchLabel(b) }))} blankLabel="Choose a branch"
            empty={{ text: 'No branch where you may add members.', ask: 'Ask the owner to give you a branch first.' }} />
        )}
        <TextField name="full_name" label="Full name" form={form} required value={draft.fullName} onChange={(v) => set('fullName', v)} autoComplete="off" maxLength={200} />
        <TextField name="phone" label="Phone number" form={form} required type="tel" inputMode="tel" value={draft.phone} onChange={(v) => { setServerPhone(false); set('phone', v); }}
          hint="For example 0712 345 678. A +256 number works too." />
        <TextField name="alt_phone" label="Another phone number (if any)" form={form} type="tel" inputMode="tel" value={draft.altPhone} onChange={(v) => set('altPhone', v)} />
      </Group>
      <Group title="ID" tourId="member-id">
        <SelectField name="id_type" label="Kind of ID" form={form} value={draft.idType} onChange={(v) => set('idType', v)} options={ID_TYPES} />
        {draft.idType === 'nin' && (
          <TextField name="national_id" label="National ID number (NIN)" form={form} required value={draft.nationalId} onChange={(v) => set('nationalId', v)}
            hint="From the card. It starts with CM or CF." />
        )}
        {draft.idType !== 'nin' && draft.idType !== 'none' && (
          <TextField name="other_id_number" label="ID number" form={form} required value={draft.otherIdNumber} onChange={(v) => set('otherIdNumber', v)} maxLength={40} />
        )}
      </Group>
      <DuplicateList candidates={candidates} phoneShared={phoneShared} hold={hold} confirmed={draft.confirmedNotDuplicate} onConfirm={(yes) => set('confirmedNotDuplicate', yes)} />
      {checking && candidates.length === 0 && <p className="field-hint" role="status">Checking whether this member is already registered</p>}
      <Group title="About the member">
        <TextField name="date_of_birth" label="Date of birth" form={form} type="day" value={draft.dateOfBirth} onChange={(v) => set('dateOfBirth', v)} max={today} />
        <SelectField name="gender" label="Gender" form={form} value={draft.gender} onChange={(v) => set('gender', v)} options={GENDERS} />
        <SelectField name="marital_status" label="Marital status" form={form} value={draft.maritalStatus} onChange={(v) => set('maritalStatus', v)} options={MARITAL} />
        <TextField name="occupation" label="Work or business" form={form} value={draft.occupation} onChange={(v) => set('occupation', v)} maxLength={120} />
        <TextField name="monthly_income_minor" label={`Usual income a month (${currency})`} form={form} inputMode={exponentOf(currency) ? 'decimal' : 'numeric'} value={draft.monthlyIncome} onChange={(v) => set('monthlyIncome', v)}
          hint={editing && original?.monthlyIncome !== '' ? 'A saved income can be changed but not removed. Type 0 for none.' : undefined} />
      </Group>
      <Group title="Where the member lives">
        <TextField name="district" label="District" form={form} value={draft.district} onChange={(v) => set('district', v)} maxLength={100} />
        <TextField name="village" label="Village or town" form={form} value={draft.village} onChange={(v) => set('village', v)} maxLength={100} />
        <TextField name="location" label="Street or landmark" form={form} value={draft.location} onChange={(v) => set('location', v)} maxLength={200} />
      </Group>
      {!editing && (
        <Group title="Photo of the ID" tourId="member-id-photo">
          <PhotoQueueControl id="mf-front" label="Front of the ID" queue={idFront} hint="Take it flat and in good light. It is shrunk before it is sent." />
          <PhotoQueueControl id="mf-back" label="Back of the ID (optional)" queue={idBack} />
          <p className="field-hint">You can also add the photo later from the member's page. Without it, the details cannot be checked.</p>
        </Group>
      )}
      {editing && (
        <Group title="Status" tourId="member-edit-status">
          <SelectField name="status" label="Member status" form={form} value={status} onChange={setStatus} options={STATUSES} />
        </Group>
      )}
      <Problem error={failure ? new Error(failure) : null} />
      {stale && (
        <BesideSave key={refusals}>
          <p>Not saved: someone else changed this member since you opened it. What you typed is kept.</p>
          <button type="button" className="btn-sm" onClick={() => void useTheirs()}>Use their changes and keep mine</button>
        </BesideSave>
      )}
      {!stale && <TheirsReplaced theirs={both} />}
      <SaveBar label={editing ? 'Save changes' : 'Save member'} busy={busy} blocked={blocked}
        cancel={<Link to={editing ? '/staff/lending/members/$memberId' : '/staff/lending/members'} params={editing ? { memberId: member?.id ?? '' } : undefined as never} className="btn btn-ghost">Cancel</Link>}
        tourId="member-save" />
    </form>
  );
}

function NewMember() {
  const { me } = useStaff();
  const { requestId } = newRoute.useSearch();
  return (
    <MembersGate title="Add a member" tourId="member-new" form>
      {!mayCreateMember(me) ? <NoAccess what="add members" /> : requestId ? <MemberFromRequest requestId={requestId} /> : <MemberForm />}
    </MembersGate>
  );
}

/** A new member out of a customer's loan request (issue #1823): the name and phone filled in, then on to the application. */
export function MemberFromRequest({ requestId }: { requestId: string }) {
  const request = useGivenRequest(requestId);
  const navigate = useNavigateHere();
  const r = request.data;
  if (!r) {
    return request.error
      ? <><Problem error={request.error} /><button type="button" className="btn-block" onClick={() => void request.refetch()}>Try again</button></>
      : <p className="loading">Loading the request</p>;
  }
  // Another person's kept form may have been continued instead: only the one who asked goes on to the application.
  const next = (m: MemberRecord) => void (r.status === 'new' && m.phone_e164 === r.phone
    ? navigate({ to: '/staff/lending/applications/new', search: { memberId: m.id, requestId } })
    : navigate({ to: '/staff/lending/members/$memberId', params: { memberId: m.id ?? '' } }));
  return <MemberForm given={{ fullName: r.full_name ?? '', phone: showPhone(r.phone) }} onSaved={next} />;
}

const newRoute = getRouteApi('/staff/lending/members/new');
const editRoute = getRouteApi('/staff/lending/members/$memberId/edit');

function EditMember() {
  const { memberId } = editRoute.useParams();
  const { me } = useStaff();
  const api = useMembersApi();
  const member = useQuery({ queryKey: ['members', 'one', memberId], queryFn: () => api.get(memberId) });
  return (
    <MembersGate title="Change member details" tourId="member-edit" form>
      {member.isPending && <p className="loading">Loading the member</p>}
      <Problem error={member.error} />
      {member.data && (mayEditMember(me, member.data.branch_id) ? <MemberForm member={member.data} /> : <NoAccess what="change this member" />)}
    </MembersGate>
  );
}

export const NewRoute = createLazyRoute('/staff/lending/members/new')({ component: NewMember });
export const EditRoute = createLazyRoute('/staff/lending/members/$memberId/edit')({ component: EditMember });
