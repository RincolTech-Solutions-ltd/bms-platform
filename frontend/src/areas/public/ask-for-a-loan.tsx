import { useQuery } from '@tanstack/react-query';
import { createLazyRoute } from '@tanstack/react-router';
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { AskError, type AskForm, type AskPage, fetchAskPage, sendAsk } from '../../api/ask-for-a-loan';
import { BusyButton } from '../../app/ui/BusyButton';
import { Field, FieldsNeededNote, focusFirstMissing } from '../../app/ui/Field';
import { MoneyAmountInput } from '../../app/ui/MoneyInput';
import { StatusPanel } from '../../components/states';
import { newIdempotencyKey } from '../staff/retail/idempotency';
import { type AskDraft, askBody, askProblems, BLANK_ASK, PURPOSE_CHOICES } from './ask-for-a-loan-state';

// A customer asks for a loan from the link a lender shares (issue #1823, ADR-256, FR-ORG-10, FR-ORG-11): no sign-in, six short answers,
// one button. What is sent is a request that staff answer by phone; no word here sounds like a loan was agreed. The page never says
// whether the number is known to the business, and what was typed stays when the connection drops. Nothing is kept on the phone.

interface Props {
  load?: () => Promise<AskPage>;
  send?: (form: AskForm) => Promise<void>;
  /** Lets a layout page open the answer or a filled form; the page itself starts empty. */
  initial?: { draft?: AskDraft; sent?: boolean; failure?: string };
}

function Heading({ children }: { children: string }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    document.title = children;
    heading.current?.focus();
  }, [children]);
  return <h1 ref={heading} tabIndex={-1}>{children}</h1>;
}

const Card = ({ children }: { children: ReactNode }) => <main className="card auth-card">{children}</main>;

export function AskForALoan({ load = fetchAskPage, send = sendAsk, initial }: Props) {
  const page = useQuery({ queryKey: ['ask-for-a-loan'], queryFn: load, retry: (n, e) => n < 2 && !(e instanceof AskError && e.status > 0 && e.status < 500) });
  const [closed, setClosed] = useState(false);
  const [draft, setDraft] = useState<AskDraft>(initial?.draft ?? BLANK_ASK);
  const [sent, setSent] = useState(initial?.sent ?? false);

  if (closed || (page.error instanceof AskError && page.error.closed) || page.data?.open === false) {
    return (
      <Card>
        <Heading>This page is not open</Heading>
        <p>You cannot ask for a loan here now. Call or visit the business instead.</p>
      </Card>
    );
  }
  if (!page.data) {
    return (
      <Card>
        <Heading>Ask for a loan</Heading>
        {page.error ? (
          <>
            <p role="alert" className="alert alert-danger">{(page.error as Error).message}</p>
            <BusyButton type="button" className="btn-primary btn-lg btn-block" busy={page.isFetching} onClick={() => void page.refetch()}>Try again</BusyButton>
          </>
        ) : <p className="loading">Loading</p>}
      </Card>
    );
  }
  const business = page.data.business_name || 'The business';
  if (sent) {
    return (
      <Card>
        <Heading>Request sent</Heading>
        <StatusPanel tone="success" title={`${business} has your request and will call you.`} />
        <p>Keep your phone on. If something you typed was wrong, change it and send it again.</p>
        <button type="button" className="btn-lg btn-block" onClick={() => setSent(false)}>Change my request</button>
      </Card>
    );
  }
  return (
    <Card>
      <Heading>Ask for a loan</Heading>
      <p className="lead">Tell {business} what you need. They will call you.</p>
      <AskFields business={business} currency={page.data.currency || 'UGX'} draft={draft} setDraft={setDraft} send={send} failed={initial?.failure}
        onSent={() => setSent(true)} onClosed={() => setClosed(true)} />
    </Card>
  );
}

function AskFields({ business, currency, draft, setDraft, send, failed, onSent, onClosed }: {
  business: string; currency: string; draft: AskDraft; setDraft: (next: AskDraft) => void; send: (form: AskForm) => Promise<void>; failed?: string; onSent: () => void; onClosed: () => void;
}) {
  const form = useRef<HTMLFormElement>(null);
  const [tried, setTried] = useState(failed !== undefined);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(failed ?? null);
  // What the server refused, until that answer is changed.
  const [refused, setRefused] = useState<Record<string, string>>({});
  // The key of what is typed now: pressed again after a dropped connection it is the same request, and one changed answer makes it another.
  const key = useRef({ of: '', id: '' });
  const problems = { ...askProblems(draft, currency), ...refused };

  const set = <K extends keyof AskDraft>(name: K, field: string, value: AskDraft[K]) => {
    setDraft({ ...draft, [name]: value });
    if (field in refused) setRefused(Object.fromEntries(Object.entries(refused).filter(([k]) => k !== field)));
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setTried(true);
    setFailure(null);
    if (Object.keys(problems).length > 0) {
      // After the messages are drawn, so the first one marked is found.
      requestAnimationFrame(() => form.current && focusFirstMissing(form.current));
      return;
    }
    setBusy(true);
    const of = JSON.stringify(draft);
    if (key.current.of !== of) key.current = { of, id: newIdempotencyKey() };
    try {
      await send(askBody(draft, currency, key.current.id));
      onSent();
    } catch (error) {
      if (error instanceof AskError && error.closed) return onClosed();
      if (error instanceof AskError) setRefused(error.fields);
      setFailure(error instanceof Error ? error.message : 'Your request was not sent. Tap Send again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form ref={form} className="form-stack" onSubmit={(e) => void submit(e)} noValidate aria-label="Ask for a loan">
      <FieldsNeededNote />
      <Field label="Your name" required autoComplete="name" maxLength={120} value={draft.name} onChange={(e) => set('name', 'full_name', e.target.value)} error={problems.full_name} showError={tried} />
      <Field label="Your phone number" required type="tel" inputMode="tel" autoComplete="tel" maxLength={30} hint="For example 0712 345 678." value={draft.phone} onChange={(e) => set('phone', 'phone', e.target.value)}
        error={problems.phone} showError={tried} />
      <Field label={`How much do you need? (${currency})`} required error={problems.amount_minor} showError={tried} control={(control) => (
        <MoneyAmountInput {...control} value={draft.amount} onChange={(v) => set('amount', 'amount_minor', v)} />
      )} />
      <Field label="What is it for?" required error={problems.purpose_category} showError={tried} control={(control) => (
        <select {...control} value={draft.purpose} onChange={(e) => set('purpose', 'purpose_category', e.target.value)}>
          <option value="">Choose</option>
          {PURPOSE_CHOICES.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
        </select>
      )} />
      {draft.purpose === 'other' && (
        <Field label="Say what it is for" required maxLength={200} value={draft.purposeText} onChange={(e) => set('purposeText', 'purpose_text', e.target.value)} error={problems.purpose_text} showError={tried} />
      )}
      <div className="ask-time">
        <Field label="For how long?" required inputMode="numeric" maxLength={3} value={draft.term} onChange={(e) => set('term', 'term_count', e.target.value.replace(/\D/g, ''))} error={problems.term_count} showError={tried} />
        <Field label="Weeks or months" control={(control) => (
          <select {...control} value={draft.unit} onChange={(e) => set('unit', 'term_count', e.target.value as AskDraft['unit'])}>
            <option value="week">Weeks</option>
            <option value="month">Months</option>
          </select>
        )} />
      </div>
      <p>
        When you tap Send, {business} gets these details so that they can call you about a loan. If no loan is started, your request is deleted within 6 months.
        If they block your number, they keep the number until they unblock it.
      </p>
      {failure && <p role="alert" className="alert alert-danger">{failure}</p>}
      <BusyButton className="btn-primary btn-lg" busy={busy}>Send</BusyButton>
    </form>
  );
}

const AskForALoanPage = () => <AskForALoan />;

export const Route = createLazyRoute('/ask-for-a-loan')({ component: AskForALoanPage });
