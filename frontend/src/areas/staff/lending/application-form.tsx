import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, createLazyRoute, getRouteApi } from '@tanstack/react-router';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { asFormError, unknownOutcome, type FormError } from '../../../api/lending-forms';
import { useApplicationsApi, useCollateralApi, useMembersApi } from '../../../api/lending-context';
import type { Loan, LoanListItem } from '../../../api/lending';
import type { LoanRequest } from '../../../api/loan-requests';
import { FieldsNeededNote } from '../../../app/ui/Field';
import { showChoice } from '../../../app/ui/clash';
import { isStale } from '../../../app/ui/edit-form';
import { useStillHere } from '../../../app/ui/still-here';
import { NoAccess } from '../../../app/ui/EmptyState';
import { exponentOf } from '../../../components/money';
import { useIsPhone } from '../../../components/side-menu';
import { useStaff } from '../context';
import { Problem } from '../retail/ui';
import { failureTeller, notSavedWords, useSayDone } from '../retail/toast';
import {
  applicationOrder, applicationProblems, blankApplication, createBody, draftOf, draftQuestion, guarantorsBody, mendApplication, mergeApplication, partiesChanged, pledgeable, pledgesBody,
  PURPOSES, rateWords, requestedApplication, requestedTerm, sameSent, termsOf, termWords, updateBody, type ApplicationDraft, type ApplicationField, type ChosenMember, type GuarantorDraft,
} from './application-state';
import { AlreadySent, ClashChoice, type Gone, type Moved } from './application-clash';
import { KeptFormOffer, useKeptForm } from './kept-form';
import { typeWords } from './collateral-state';
import { Group, SaveBar, SelectField, TextField, useFormErrors, type FormErrors } from './form-fields';
import { AskedFor, borrowerOf } from './loan-top';
import { useGivenRequest } from './loan-request';
import { LendingGate } from './loans';
import { businessZone } from '../../../api/retail';
import { amountText, currencyOf, draftsFirst, money, tenantCurrency } from './loan-state';
import { mayManageCollateral } from './member-permissions';
import { MemberPicker } from './member-picker';
import { applicationSteps, mayApply } from './permissions';
import { SaveGuardNotice, useSaveGuard } from './save-guard';
import { Amounts } from '../../../components/Amounts';
import { StepRefused } from './step-refused';
import { useBusinessToday } from '../../../app/ui/useBusinessToday';
import { useNavigateHere } from '../../../app/ui/still-here';

// A loan application (issue #280 slice 3, FR-ORG-01 to FR-ORG-03): the member, the product, how much and for how long, what for,
// guarantors and the member's collateral, then "Send for appraisal". The same form changes a draft (a send-back returns one). It
// saves in steps, each carrying the loan's version: the draft, then its guarantors, then its collateral, then the submit. A step
// that fails after the draft exists leaves the draft saved, says so, and the next press carries on from it. After a create whose
// answer was lost the form looks for the member's drafts before it lets the person send again (save-guard.tsx).

interface Props {
  /** A draft to change. */
  loan?: Loan;
  /** The member to start from (from the member's page). */
  memberId?: string;
  /** What a customer asked for online, to start from (issue #1823). */
  request?: LoanRequest;
}

export function ApplicationForm({ loan: loaded, memberId, request }: Props) {
  const sayDone = useSayDone();
  const { me } = useStaff();
  const phone = useIsPhone();
  const api = useApplicationsApi();
  const members = useMembersApi();
  const collateralApi = useCollateralApi();
  const navigate = useNavigateHere();
  const onScreen = useStillHere();
  const queryClient = useQueryClient();
  const [base, setBase] = useState<Loan | undefined>(loaded);
  const start = (): ApplicationDraft => (loaded ? draftOf(loaded) : request ? requestedApplication(request, memberId) : blankApplication(memberId));
  const [draft, setDraft] = useState<ApplicationDraft>(start);
  const [chosen, setChosen] = useState<{ id: string; name: string; no: string } | null>(null);
  const [addingGuarantor, setAddingGuarantor] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  // The summary line shows once Send was pressed, never on a form nobody has tried to send yet.
  const [tried, setTried] = useState(false);
  const guard = useSaveGuard<LoanListItem>();
  // Someone else changed this draft while it was open here (issue #1455): what they saved, the fields already chosen, and the
  // application as this person found it, to tell what was typed here. `gone`: it was sent before this form sent it.
  const [moved, setMoved] = useState<Moved | null>(null);
  const [chose, setChose] = useState<readonly ApplicationField[]>([]);
  const [opened, setOpened] = useState<ApplicationDraft>(start);
  const [gone, setGone] = useState<Gone | null>(null);
  const today = useBusinessToday();
  const editing = base !== undefined;
  // A new application's unfinished form stays on the phone as it is typed (issue #1013, ADR-137); it goes once the draft loan exists.
  const [blank] = useState<{ draft: ApplicationDraft; chosen: ChosenMember | null }>(() => ({ draft: start(), chosen: null }));

  const products = useQuery({ queryKey: ['lending', 'loan-products', 'active'], queryFn: () => api.products() });
  // A draft keeps the product version it was made on, and the server checks a change against that version (LoanService.update,
  // versionOf), so the form does too, even when the product has a newer version or takes no new applications.
  const made = useQuery({ queryKey: ['lending', 'loan-product', base?.product_id], queryFn: () => api.product(base?.product_id ?? ''), enabled: !!base?.product_id });
  const lockedVersion = made.data?.versions?.find((v) => v.id === base?.product_version_id);
  const product = base ? (lockedVersion ? { ...made.data, current_version: lockedVersion } : undefined) : products.data?.find((p) => p.id === draft.productId);
  const terms = termsOf(product);
  // Money is typed in the product's currency once one is chosen, the loan's on a draft, else the business's (issue #289).
  const currency = currencyOf(base?.currency ?? terms?.currency ?? tenantCurrency(me));
  const order = applicationOrder(draft);
  const form = useFormErrors(applicationProblems(draft, product, today, currency), 'af');
  const given = useQuery({ queryKey: ['members', 'one', memberId], queryFn: () => members.get(memberId ?? ''), enabled: !!memberId && !editing });
  const shown = chosen ?? (given.data && draft.memberId === given.data.id ? { id: given.data.id ?? '', name: given.data.full_name ?? '', no: given.data.member_no ?? '' } : null);
  // The member the draft was started for is always kept with it, so Continue never switches the borrower unseen; a form left
  // untouched keeps nothing, so the member it opened with is not typed work (review of #1016).
  const untouched = JSON.stringify(draft) === JSON.stringify(blank.draft);
  const typed = useMemo(() => ({ draft, chosen: untouched ? null : shown }), [draft, untouched, shown]);
  const kept = useKeptForm('loan', me.user_id, typed, blank, mendApplication, !editing);
  // A lost answer that the look-up resolves as "already saved" is a saved record too: the draft goes (issue #1013, review of #1016).
  const foundSaved = guard.state.phase === 'found';
  const { saved: keptSaved } = kept;
  useEffect(() => {
    if (foundSaved) keptSaved();
  }, [foundSaved, keptSaved]);
  const items = useQuery({
    queryKey: ['collateral', 'member', draft.memberId],
    queryFn: () => collateralApi.list({ memberId: draft.memberId }),
    enabled: draft.memberId !== '',
  });
  // A member who already has a draft (issue #704): the newest one is offered first, until "Start a new one" is chosen for them.
  const [startNew, setStartNew] = useState('');
  const drafts = useQuery({ queryKey: ['lending', 'loans', 'drafts', draft.memberId], queryFn: () => api.drafts(draft.memberId), enabled: !editing && draft.memberId !== '' });
  const open = editing || startNew === draft.memberId ? undefined : draftsFirst(drafts.data ?? [])[0];
  // Sending waits for the question above (review of #711): while the drafts are still being looked up, or a draft is offered
  // and not yet answered, Send is held and the save bar says why, so a second draft is never made unseen on a slow phone and
  // Continue that draft is the one primary action. A failed look does not hold it.
  const asking = !editing && draft.memberId !== '' && startNew !== draft.memberId && (drafts.isPending || open !== undefined);
  const clashes = (moved?.clashes ?? []).filter((key) => moved && !chose.includes(key) && !sameSent(key, draft, moved.now, currency));
  const held = clashes.length > 0 ? 'Someone else changed this too. Choose what to send first.' : guard.blocked ? 'Wait for the check above before sending again.'
    : asking ? (open ? 'Choose one first: continue that draft, or start a new one.' : 'Looking for this member\'s other drafts.') : undefined;
  // After a choice the focus goes to the next one, or to Send once there is none.
  const formBox = useRef<HTMLFormElement>(null);
  const next = clashes[0];
  useEffect(() => {
    if (chose.length === 0) return;
    if (next) showChoice('af', next);
    else formBox.current?.querySelector<HTMLButtonElement>('button[type="submit"]')?.focus();
    // Only a choice moves the focus, never typing in a field.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chose]);
  // When a draft is found after the person has started (a slow phone), its question is brought into view (review of #711):
  // Send is held until it is answered, so the two choices must never be off screen.
  const openId = open?.id;
  useEffect(() => {
    if (openId) document.getElementById('af-open-draft')?.scrollIntoView?.({ block: 'center' });
  }, [openId]);
  const set = <K extends keyof ApplicationDraft>(key: K, value: ApplicationDraft[K]) => setDraft((d) => ({ ...d, [key]: value }));
  // A form kept from before and continued may be of no request, or of another one.
  const asked = request && draft.requestId === request.id ? request : undefined;
  const inputMode = exponentOf(currency) ? 'decimal' : 'numeric';

  /** A draft of this member with the same amount, made in the last ten minutes. Rejects when the look itself fails. */
  const lookUp = async (): Promise<LoanListItem | null> => {
    const body = createBody(draft, currency);
    const since = Date.now() - 10 * 60_000;
    const list = await api.drafts(draft.memberId);
    return list.find((l) => l.requested_principal_minor === body.requested_principal_minor && Date.parse(l.created_at ?? '') >= since) ?? null;
  };

  /** Issue #1568: the form is gone, so what became of the application is said in the app's toast. A lost answer to the last step is looked up first. */
  const tellLate = async (error: FormError, saved: Loan | undefined, tell: (message: string) => void) => {
    if (!saved) return tell(notSavedWords(shown?.name ? `The loan application of ${shown.name}` : 'The loan application', error));
    const lost = unknownOutcome(error);
    const fresh = lost ? await api.get(saved.id ?? '').catch(() => undefined) : undefined;
    if (fresh && fresh.status !== 'draft' && (!fresh.submitted_by || fresh.submitted_by === me.user_id)) {
      sayDone('Application sent for appraisal');
      void queryClient.invalidateQueries({ queryKey: ['lending'] });
      return;
    }
    const draftNo = `The application is saved as draft ${saved.loan_no ?? ''}`.trim();
    tell(lost && !fresh ? `${draftNo}, but it may not be sent for appraisal: the answer was lost. Open it to check.` : `${draftNo}, but it was not sent for appraisal. ${lost ? 'Open it to send it again.' : error.message}`);
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || held) return;
    setFailure(null);
    setMoved(null);
    setChose([]);
    setTried(true);
    if (!form.attempt(order)) return;
    setBusy(true);
    const tell = failureTeller();
    let current = base;
    const keep = (l: Loan) => {
      current = l;
      setBase(l);
    };
    try {
      if (!current) {
        keep(await api.create(createBody(draft, currency)));
        kept.saved();
      } else {
        const body = updateBody(current, draft);
        if (Object.keys(body).length > 0) keep(await api.update(current.id ?? '', current.version ?? 0, body));
      }
      const loan = current as Loan;
      const changed = partiesChanged(loan, draft, currency);
      if (changed.guarantors) keep(await api.setGuarantors(loan.id ?? '', (current as Loan).version ?? 0, guarantorsBody(draft, currency)));
      if (changed.pledges) keep(await api.setCollateral(loan.id ?? '', (current as Loan).version ?? 0, pledgesBody(draft, currency)));
      const sent = await api.submit(loan.id ?? '', (current as Loan).version ?? 0);
      sayDone('Application sent for appraisal');
      void queryClient.invalidateQueries({ queryKey: ['lending'] });
      void navigate({ to: '/staff/lending/loans/$loanId', params: { loanId: sent.id ?? '' } });
    } catch (raw) {
      const error: FormError = asFormError(raw);
      if (!onScreen()) return await tellLate(error, current as Loan | undefined, tell);
      form.refuse(error.fields, order);
      const saved = current as Loan | undefined;
      const words = Object.keys(error.fields).length > 0 && error.code !== 'version_conflict' ? 'Some entries need a look. They are marked below.' : error.message;
      setFailure(saved ? `The application is saved as draft ${saved.loan_no ?? ''}, but it was not sent for appraisal. ${words}` : Object.keys(error.fields).length > 0 ? null : error.message);
      if (!saved && unknownOutcome(error)) await guard.check(lookUp);
      // The draft may have moved on (a lost answer, someone else's change): read it again so the next press sends its version.
      else if (saved && (unknownOutcome(error) || error.code === 'version_conflict')) {
        const fresh = await api.get(saved.id ?? '').catch(() => undefined);
        if (!fresh) return;
        const merged = mergeApplication(opened, draftOf(saved), draft, draftOf(fresh), currency);
        if (fresh.status !== 'draft') {
          void queryClient.invalidateQueries({ queryKey: ['lending'] });
          // This form's own Send went through and only its answer was lost: open the application. Sent by anybody else, or with
          // something typed here that is not in it, it is said.
          const own = fresh.submitted_by ? fresh.submitted_by === me.user_id : unknownOutcome(error);
          if (own && merged.lost.length === 0) void navigate({ to: '/staff/lending/loans/$loanId', params: { loanId: fresh.id ?? '' } });
          else setGone({ loan: fresh, byOther: !own, draft, lost: merged.lost });
          return;
        }
        setDraft(merged.draft);
        setOpened(merged.opened);
        setBase(fresh);
        setMoved({ was: merged.was, now: merged.now, clashes: merged.clashes, taken: merged.taken });
        // Said beside Send with both values, or, when what was saved is the same as what stands here, blamed on nobody.
        if (merged.clashes.length + merged.taken.length > 0) setFailure(null);
        else if (isStale(error)) setFailure('The application was not sent for appraisal. What you typed is kept. Press Send for appraisal again.');
      }
    } finally {
      setBusy(false);
    }
  }

  const eligible = (items.data?.items ?? []).filter((c) => pledgeable(c, currency));
  const others = (items.data?.items ?? []).length - eligible.length;
  const togglePledge = (id: string, on: boolean) => {
    form.edited('collateral');
    const item = eligible.find((c) => c.id === id);
    if (!item) return;
    setDraft((d) => ({
      ...d,
      pledges: on
        ? [...d.pledges, { collateralId: id, label: `${typeWords(item.collateral_type)}: ${item.description ?? ''}`, value: item.collateral_value_minor ?? 0, amount: amountText(item.collateral_value_minor ?? 0, currency) }]
        : d.pledges.filter((p) => p.collateralId !== id),
    }));
  };
  const setPledgeAmount = (i: number, amount: string) => setDraft((d) => ({ ...d, pledges: d.pledges.map((x, j) => (j === i ? { ...x, amount } : x)) }));
  const setGuarantor = (i: number, patch: Partial<GuarantorDraft>) => setDraft((d) => ({ ...d, guarantors: d.guarantors.map((g, j) => (j === i ? { ...g, ...patch } : g)) }));

  // Issue #1407: on a phone what the product allows stands under the amount and the time it is about, so the amount is on the first screen.
  const allows = terms && (
    <dl className="ln-facts" aria-label="What the product allows">
      <dt>Interest</dt><dd>{rateWords(terms.interest_rate_bp, terms.rate_unit, terms.interest_method)}</dd>
      <dt>Amount</dt><dd><Amounts>{money(terms.min_principal_minor, currency)}</Amounts> to <Amounts>{money(terms.max_principal_minor, currency)}</Amounts></dd>
      <dt>Time</dt><dd>{termWords(terms.min_term_count, terms.term_unit)} to {termWords(terms.max_term_count, terms.term_unit)}</dd>
      {terms.requires_guarantor && <><dt>Guarantor</dt><dd>Needed</dd></>}
      {terms.requires_collateral && <><dt>Collateral</dt><dd>Needed</dd></>}
    </dl>
  );

  if (kept.offer) {
    return (
      <KeptFormOffer what="new loan application" at={kept.offer.at}
        note={kept.offer.draft.chosen ? `It is for member ${kept.offer.draft.chosen.no}, ${kept.offer.draft.chosen.name}. Start again keeps ${shown ? `${shown.no}, ${shown.name}` : 'the member you opened this from'}.` : undefined}
        onContinue={() => { const back = kept.continueIt(); if (back) { setDraft(back.draft); setChosen(back.chosen); } }} onStartAgain={kept.startAgain} />
    );
  }

  if (gone) return <AlreadySent gone={gone} unit={{ currency, termUnit: terms?.term_unit ?? base?.term_unit }} />;

  return (
    <form ref={formBox} className="mf" {...form.press} onSubmit={(e) => void submit(e)} noValidate aria-label={editing ? 'Change the application' : 'New loan application'} data-tour="application-form">
      {open && (
        <section className="rt-card stack" aria-labelledby="af-open-draft">
          <p id="af-open-draft" role="status">{draftQuestion(open, today, businessZone())}</p>
          <Link to="/staff/lending/loans/$loanId/edit" params={{ loanId: open.id ?? '' }} className="btn rt-primary btn-block">Continue that draft</Link>
          <button type="button" className="btn btn-block" onClick={() => setStartNew(draft.memberId)}>Start a new one</button>
        </section>
      )}
      {loaded && <AskedFor loan={loaded} page="Change" />}
      {asked && !editing && (
        <p className="alert alert-info" role="note">
          <span>{asked.full_name} asked online for <Amounts>{money(asked.amount_minor, asked.currency)}</Amounts> over {termWords(asked.term_count, asked.term_unit)}. Check it with them before you send.</span>
        </p>
      )}
      <FieldsNeededNote />
      {tried && form.count(order) > 0 && <p role="alert" className="alert alert-danger">Some entries need a look. They are marked below.</p>}
      <SaveGuardNotice guard={guard} what="application" found={(l) => <Link to="/staff/lending/loans/$loanId" params={{ loanId: l.id ?? '' }}>Open draft {l.loan_no}</Link>} />
      <Group title="The loan" tourId="application-loan">
        {editing ? (
          <p className="mf-field">
            <span className="ph-label">Member and product</span>
            <br />
            {base?.member_name ? `${base.member_name} (${base.member_no ?? ''})` : `Member ${base?.member_no ?? ''}`}, product {base?.product_code}
          </p>
        ) : (
          <>
            <MemberPicker id={form.idOf('member_id')} required chosen={shown} error={form.error('member_id')} errorId={`${form.idOf('member_id')}-error`}
              onChoose={(m) => { setChosen(m); form.edited('member_id'); setDraft((d) => ({ ...d, memberId: m?.id ?? '', pledges: [] })); }} />
            <SelectField name="product_id" label="Loan product" form={form} required value={draft.productId} onChange={(v) => setDraft((d) => ({ ...d, productId: v, pledges: [], term: d.term || requestedTerm(asked, products.data?.find((p) => p.id === v)) }))}
              blankLabel={products.isPending ? 'Loading products' : 'Choose a product'} options={(products.data ?? []).map((p) => ({ value: p.id ?? '', label: `${p.name ?? ''} (${p.code ?? ''})` }))}
              empty={products.data || products.isError ? { text: 'No loan products yet.', ask: 'Ask the owner to add a loan product first.', load: products } : undefined} />
          </>
        )}
        {!phone && allows}
        <TextField name="requested_principal_minor" label={`Amount asked for (${currency})`} form={form} required inputMode={inputMode} value={draft.amount} onChange={(v) => set('amount', v)} />
        <TextField name="requested_term_count" label={`How long, in ${termWords(2, terms?.term_unit ?? base?.term_unit ?? 'month').replace(/^2 /, '')}`} form={form} inputMode="numeric" value={draft.term} onChange={(v) => set('term', v)}
          hint={terms?.default_term_count ? `Leave empty for the product's usual ${termWords(terms.default_term_count, terms.term_unit)}.` : undefined} />
        {phone && allows}
        <SelectField name="purpose_category" label="What the loan is for" form={form} required value={draft.purpose} onChange={(v) => set('purpose', v)} options={PURPOSES} blankLabel="Choose" />
        <TextField name="purpose_text" label="More about what it is for" form={form} type="textarea" rows={2} maxLength={300} value={draft.purposeText} onChange={(v) => set('purposeText', v)} />
        <TextField name="proposed_disbursement_date" label="When the member wants the money" form={form} type="day" value={draft.date} onChange={(v) => set('date', v)}
          hint="Leave empty for the day it is sent for appraisal. The schedule starts from this day." />
      </Group>

      <Group title="Guarantors" tip="guarantor" tourId="application-guarantors">
        {draft.guarantors.length === 0 && <p className="empty-state">No guarantor yet.</p>}
        <ul className="ln-list">
          {draft.guarantors.map((g, i) => (
            <li key={g.memberId} className="rt-card stack">
              <p id={form.idOf(`guarantors[${i}].member_id`)} tabIndex={-1} className="ln-item-head">
                <strong>{g.name}</strong>
                <button type="button" className="btn-sm btn-ghost" onClick={() => setDraft((d) => ({ ...d, guarantors: d.guarantors.filter((_, j) => j !== i) }))} aria-label={`Remove ${g.name}`}>Remove</button>
              </p>
              <FieldError form={form} name={`guarantors[${i}].member_id`} />
              <TextField name={`guarantors[${i}].guaranteed_amount_minor`} label={`Amount they guarantee (${currency})`} form={form} required inputMode={inputMode} value={g.amount} onChange={(v) => setGuarantor(i, { amount: v })} />
              <TextField name={`guarantors[${i}].relationship`} label="How they know the member" form={form} maxLength={60} value={g.relationship} onChange={(v) => setGuarantor(i, { relationship: v })} />
            </li>
          ))}
        </ul>
        {addingGuarantor ? (
          <MemberPicker id={form.idOf('guarantors')} errorId={form.error('guarantors') ? `${form.idOf('guarantors')}-error` : undefined} who="guarantor" chosenLabel="Guarantor" chosen={null}
            onChoose={(m) => {
              if (m) setDraft((d) => (d.guarantors.some((g) => g.memberId === m.id) ? d : { ...d, guarantors: [...d.guarantors, { memberId: m.id, name: m.name, no: m.no, amount: draft.amount, relationship: '' }] }));
              form.edited('guarantors');
              setAddingGuarantor(false);
            }} />
        ) : (
          <button type="button" id={form.idOf('guarantors')} className="btn-block" aria-describedby={form.error('guarantors') ? `${form.idOf('guarantors')}-error` : undefined} onClick={() => setAddingGuarantor(true)}>
            Add a guarantor
          </button>
        )}
        <FieldError form={form} name="guarantors" />
      </Group>

      <Group title="Collateral" tourId="application-collateral">
        {draft.memberId === '' && <p className="empty-state">Choose the member first. Their registered items show here.</p>}
        {items.isPending && draft.memberId !== '' && <p className="loading">Loading the member's collateral</p>}
        <Problem error={items.error} />
        {items.data && eligible.length === 0 && draft.pledges.length === 0 && <p className="empty-state">The member has no item that can secure this loan.</p>}
        <div id={form.idOf('collateral')} tabIndex={-1} className="stack">
          {eligible.map((c) => {
            const i = draft.pledges.findIndex((p) => p.collateralId === c.id);
            const pledge = draft.pledges[i];
            return (
              <div key={c.id} className="stack">
                <label className="mf-check">
                  <input type="checkbox" checked={pledge !== undefined} onChange={(e) => togglePledge(c.id ?? '', e.target.checked)} />
                  <span>{typeWords(c.collateral_type)}: {c.description}, worth <span className="num"><Amounts>{money(c.collateral_value_minor, c.currency)}</Amounts></span></span>
                </label>
                {pledge && <PledgeAmount form={form} index={i} currency={currency} inputMode={inputMode} amount={pledge.amount} onChange={(v) => setPledgeAmount(i, v)} />}
              </div>
            );
          })}
        </div>
        {/* A pledge on a draft whose item can no longer secure it (given back, its value removed): shown so it can be taken off. */}
        <ul className="ln-list">
          {draft.pledges.map((p, i) => (eligible.some((c) => c.id === p.collateralId) ? null : (
            <li key={p.collateralId} className="rt-card stack">
              <p className="ln-item-head">
                <strong>{p.label}</strong>
                <button type="button" className="btn-sm btn-ghost" onClick={() => setDraft((d) => ({ ...d, pledges: d.pledges.filter((_, j) => j !== i) }))} aria-label={`Remove ${p.label}`}>Remove</button>
              </p>
              <PledgeAmount form={form} index={i} currency={currency} inputMode={inputMode} amount={p.amount} onChange={(v) => setPledgeAmount(i, v)} hint={`Worth ${money(p.value, currency)}.`} />
            </li>
          )))}
        </ul>
        <FieldError form={form} name="collateral" />
        {others > 0 && <p className="field-hint">{others === 1 ? 'One item is' : `${others} items are`} not shown: given back, without a value, or in another currency.</p>}
        {draft.memberId !== '' && mayManageCollateral(me) && (
          <p><Link to="/staff/lending/collateral/new" search={{ memberId: draft.memberId }}>Register collateral for this member</Link></p>
        )}
      </Group>
      <Problem error={failure ? new Error(failure) : null} />
      {moved && (
        <ClashChoice key={base?.version} moved={moved} open={clashes} draft={draft} unit={{ currency, termUnit: terms?.term_unit ?? base?.term_unit }}
          onChoose={(key, theirs) => {
            setChose((c) => [...c, key]);
            if (theirs) setDraft((d) => ({ ...d, [key]: moved.now[key] }));
          }} />
      )}
      {/* By how the form was opened, not `editing`: the draft is made in the middle of sending, and the pressed button must stay. */}
      <SaveBar label="Send for appraisal" busy={busy} blocked={held} tourId="application-send"
        unblock={clashes.length > 0 && <button type="button" className="btn-sm" onClick={() => showChoice('af')}>Show the choice</button>}
        cancel={phone && !loaded ? undefined : editing ? <Link to="/staff/lending/loans/$loanId" params={{ loanId: base?.id ?? '' }} className="btn btn-ghost">Cancel</Link> : <Link to="/staff/lending" className="btn btn-ghost">Cancel</Link>} />
    </form>
  );
}

function PledgeAmount({ form, index, currency, inputMode, amount, onChange, hint }: {
  form: FormErrors; index: number; currency: string; inputMode: 'decimal' | 'numeric'; amount: string; onChange: (v: string) => void; hint?: string;
}) {
  return (
    <TextField name={`collateral[${index}].pledged_value_minor`} label={`Amount of the loan it secures (${currency})`} form={form} required inputMode={inputMode} value={amount} onChange={onChange} hint={hint} />
  );
}

/** A message for a key that has no input of its own (a whole list, or the guarantor chosen). */
function FieldError({ form, name }: { form: FormErrors; name: string }) {
  const error = form.error(name);
  return error ? <p id={`${form.idOf(name)}-error`} className="field-error" role="alert">{error}</p> : null;
}

const newRoute = getRouteApi('/staff/lending/applications/new');

function NewApplication() {
  const { me } = useStaff();
  const { memberId, requestId } = newRoute.useSearch();
  return (
    <LendingGate title="New loan application" form>
      {mayApply(me) ? <NewApplicationBody memberId={memberId} requestId={requestId} /> : <NoAccess what="start a loan application" />}
    </LendingGate>
  );
}

/** The new form, once the customer's request it starts from (issue #1823) is read. One that is already answered starts nothing. */
export function NewApplicationBody({ memberId, requestId }: { memberId?: string; requestId?: string }) {
  const given = useGivenRequest(requestId);
  // As it was when the form opened: its own save answers the request, and a form with typed work in it is never taken away.
  const first = useRef(given.data);
  first.current ??= given.data;
  const request = first.current;
  if (!requestId) return <ApplicationForm memberId={memberId} />;
  if (request && request.status !== 'new') {
    return (
      <section className="rt-card stack">
        <p role="status">This loan request is already answered.</p>
        <Link className="btn btn-block" to="/staff/lending/requests/$requestId" params={{ requestId }}>Open the request</Link>
      </section>
    );
  }
  if (request) return <ApplicationForm memberId={memberId} request={request} />;
  return given.error
    ? <><Problem error={given.error} /><button type="button" className="btn-block" onClick={() => void given.refetch()}>Try again</button></>
    : <p className="loading">Loading the request</p>;
}

const editRoute = getRouteApi('/staff/lending/loans/$loanId/edit');

function EditApplication() {
  const { loanId } = editRoute.useParams();
  return <EditApplicationBody loanId={loanId} />;
}

/** The page body for a loan, with its gate: the step must be offered to this session for this loan (applicationSteps). */
export function EditApplicationBody({ loanId }: { loanId: string }) {
  const { me } = useStaff();
  const api = useApplicationsApi();
  const loan = useQuery({ queryKey: ['lending', 'loan', loanId], queryFn: () => api.get(loanId) });
  const l = loan.data;
  return (
    <LendingGate title={borrowerOf(l, 'Change the application')} form>
      {loan.isPending && <p className="loading">Loading the application</p>}
      <Problem error={loan.error} />
      {l && (applicationSteps(me, l).includes('edit') ? <ApplicationForm loan={l} /> : <StepRefused loan={l} step="edit" what="change this application" />)}
    </LendingGate>
  );
}

export const NewRoute = createLazyRoute('/staff/lending/applications/new')({ component: NewApplication });
export const EditRoute = createLazyRoute('/staff/lending/loans/$loanId/edit')({ component: EditApplication });
