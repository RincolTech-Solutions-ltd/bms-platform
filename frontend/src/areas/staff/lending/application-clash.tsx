import { Link } from '@tanstack/react-router';
import type { Loan } from '../../../api/lending';
import { BesideSave } from '../../../app/ui/edit-form';
import { showDate } from '../../../app/ui/DateField';
import { sentOf, termWords, purposeWords, type ApplicationDraft, type ApplicationField } from './application-state';
import { money } from './loan-state';
import { Amounts } from '../../../components/Amounts';

// Two people changed the same loan application (issue #1455). What decides the loan is never chosen for the person: what they typed
// stays in the form, both values stand beside Send, and Send waits until they have chosen. Sent by someone else meanwhile, it says so.

const LABELS: Record<ApplicationField, string> = {
  amount: 'Amount asked for', term: 'How long', purpose: 'What the loan is for', purposeText: 'More about what it is for', date: 'When the member wants the money', guarantors: 'Guarantors', pledges: 'Collateral',
};

interface Unit { currency: string; termUnit: string | undefined }

/** What a draft holds in a field, in the words of the form, each guarantor and item with its amount. */
export function fieldWords(key: ApplicationField, d: ApplicationDraft, { currency, termUnit }: Unit): string {
  const amount = (text: string) => {
    const minor = sentOf('amount', { ...d, amount: text }, currency);
    return typeof minor === 'number' ? money(minor, currency) : text.trim() || 'no amount';
  };
  switch (key) {
    case 'amount': return amount(d.amount);
    case 'term': return d.term.trim() === '' ? 'the product\'s usual time' : /^\d+$/.test(d.term.trim()) ? termWords(Number(d.term), termUnit) : d.term.trim();
    case 'purpose': return d.purpose === '' ? 'nothing' : purposeWords(d.purpose);
    case 'purposeText': return d.purposeText.trim() || 'nothing';
    case 'date': return d.date === '' ? 'the day it is sent' : showDate(d.date);
    case 'guarantors': return d.guarantors.map((g) => `${g.name}, ${amount(g.amount)}${g.relationship.trim() ? ` (${g.relationship.trim()})` : ''}`).join('; ') || 'none';
    case 'pledges': return d.pledges.map((p) => `${p.label}, ${amount(p.amount)}`).join('; ') || 'none';
  }
}

const CHOICE = 'af-choice';
/** Brings the choice, or the next one, into view with the focus. */
export function showChoice(key?: ApplicationField): void {
  const at = document.getElementById(key ? `${CHOICE}-${key}` : CHOICE);
  at?.scrollIntoView?.({ block: 'center' });
  at?.focus({ preventScroll: true });
}

/** What someone else saved while the form was open: `clashes` were changed here too, `taken` were not and show their value now, `was` before. */
export interface Moved { was: ApplicationDraft; now: ApplicationDraft; clashes: ApplicationField[]; taken: ApplicationField[] }

export function ClashChoice({ moved, open, draft, unit, onChoose }: { moved: Moved; open: ApplicationField[]; draft: ApplicationDraft; unit: Unit; onChoose: (key: ApplicationField, theirs: boolean) => void }) {
  if (moved.taken.length === 0 && open.length === 0) return null;
  return (
    <BesideSave id={CHOICE}>
      <p>Someone else changed this application while it was open here. It is not sent yet.</p>
      {moved.taken.length > 0 && (
        <>
          <p>The form now shows what they saved:</p>
          <ul>{moved.taken.map((key) => <li key={key}><Amounts>{`${LABELS[key]}: ${fieldWords(key, moved.now, unit)} (it was: ${fieldWords(key, moved.was, unit)})`}</Amounts></li>)}</ul>
        </>
      )}
      {open.map((key) => (
        <div key={key} id={`${CHOICE}-${key}`} tabIndex={-1} role="group" aria-label={`Choose what to send: ${LABELS[key]}`} className="stack">
          <p><strong>{LABELS[key]}</strong></p>
          <p><Amounts>{`You: ${fieldWords(key, draft, unit)}. Saved by someone else: ${fieldWords(key, moved.now, unit)}.`}</Amounts></p>
          <p className="cluster">
            <button type="button" className="btn-sm" onClick={() => onChoose(key, false)}>Keep mine</button>
            <button type="button" className="btn-sm" onClick={() => onChoose(key, true)}>Use theirs</button>
          </p>
        </div>
      ))}
    </BesideSave>
  );
}

/** The application was sent before this form was: what was typed here and is not in it is named, never dropped without a word. */
export interface Gone { loan: Loan; byOther: boolean; draft: ApplicationDraft; lost: ApplicationField[] }

export function AlreadySent({ gone, unit }: { gone: Gone; unit: Unit }) {
  const { loan, byOther, draft, lost } = gone;
  const sent = Boolean(loan.submitted_by || loan.submitted_at || loan.status === 'submitted');
  return (
    <section className="rt-card stack" aria-labelledby="af-gone">
      <h2 id="af-gone">{sent ? 'This application is already sent' : 'This application is no longer a draft'}</h2>
      <p role="alert">{`${sent ? `${byOther ? 'Someone else' : 'You'} already sent ${loan.loan_no ?? 'it'} for appraisal.` : `${loan.loan_no ?? 'It'} cannot be changed here any more.`} This form did not send it.`}</p>
      {lost.length > 0 && (
        <>
          <p>What you typed here was not saved:</p>
          <ul>{lost.map((key) => <li key={key}><Amounts>{`${LABELS[key]}: ${fieldWords(key, draft, unit)}`}</Amounts></li>)}</ul>
          <p>If it is still right, ask for the application to be sent back, then put it in again.</p>
        </>
      )}
      <Link to="/staff/lending/loans/$loanId" params={{ loanId: loan.id ?? '' }} className="btn rt-primary btn-block">Open the application</Link>
    </section>
  );
}
