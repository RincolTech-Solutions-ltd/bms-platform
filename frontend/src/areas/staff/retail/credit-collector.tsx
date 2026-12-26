import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createLazyRoute } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { creditCollector, type Collector, type CollectorBuyer, type ConsentHow, type ReminderChannel } from '../../../api/credit-collector';
import { businessToday } from '../../../api/retail';
import { BusyButton } from '../../../app/ui/BusyButton';
import { DateField } from '../../../app/ui/DateField';
import { EmptyState } from '../../../app/ui/EmptyState';
import { Hint } from '../../../app/ui/Hint';
import { KeyFigure, KeyFigureRow } from '../../../app/ui/KeyFigure';
import { MoneyInput } from '../../../app/ui/MoneyInput';
import { Segmented } from '../../../app/ui/Segmented';
import { SkeletonList } from '../../../components/states';
import { icons } from '../../../components/icons';
import {
  REMINDER_MAX, STOP_LINE, consentWords, owesWords, promiseProblem, promiseWords, promisesSummary, reminderBody, reminderHrefs, remindBlockedWords,
} from './credit-collector-state';
import { Covers, useSaysCovers } from '../covers';
import { asOf } from '../covers-words';
import { useStaff } from '../context';
import { canUse } from './permissions';
import { RecordPaymentLink } from './record-payment-link';
import { Gate, Problem, money, useToast } from './ui';
import { Amounts } from '../../../components/Amounts';
import { useBusinessToday } from '../../../app/ui/useBusinessToday';

// Collect credit (issue #1151, ADR-179, FR-RET-126). The buyers with a record who owe, the one owing most for longest first. For
// each: what they said about reminders, a reminder our code writes from their real balance and last purchase that the owner reads,
// changes if they like and sends from their own phone through WhatsApp or a text (the platform sends nothing), and the day they
// promised to pay, which the app marks kept or not from the payments. The server holds every rule: a yes on the number they have
// now, at most one reminder in three days, only from 8 in the morning to 8 in the evening, and a stop is kept.

const HOW: { value: ConsentHow; label: string }[] = [
  { value: 'in_person', label: 'In person' },
  { value: 'on_the_phone', label: 'On the phone' },
  { value: 'in_writing', label: 'In writing' },
];

const LIST_KEY = ['retail', 'credit-collector'] as const;

/**
 * The reminder: our draft, whose words the owner may change, the fixed line on how to stop under it (never editable, always
 * sent), and the two buttons that open the owner's own phone with it. The reminder is recorded first; WhatsApp or the texts app
 * opens only once the server says it may go (ADR-179 decision 4), so a refusal (reminded meanwhile, a stop, the evening) sends
 * nothing.
 */
function Reminder({ buyer, onSend, busy }: { buyer: CollectorBuyer; onSend: (channel: ReminderChannel) => Promise<unknown>; busy: boolean }) {
  const id = buyer.customer_id ?? '';
  const [wanted, setWanted] = useState(false);
  const [body, setBody] = useState<string | null>(null);
  const [empty, setEmpty] = useState(false);
  const draft = useQuery({
    queryKey: ['retail', 'credit-collector-draft', id],
    queryFn: () => creditCollector.draft(id),
    enabled: wanted,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  // Seeded once from the first draft, so a refetch never overwrites what the owner typed.
  useEffect(() => {
    if (draft.data && body === null) setBody(reminderBody(draft.data.text ?? ''));
  }, [draft.data, body]);
  if (!wanted) {
    return <button type="button" className="btn" onClick={() => setWanted(true)}>Write the reminder</button>;
  }
  if (draft.isPending) return <SkeletonList label="Writing the reminder" />;
  if (draft.error) return <Problem error={draft.error} />;
  const words = body ?? reminderBody(draft.data?.text ?? '');
  const hrefs = reminderHrefs(draft.data?.contact ?? buyer.contact, words);
  const send = async (channel: ReminderChannel) => {
    if (!hrefs) return;
    if (words.trim() === '') {
      setEmpty(true);
      return;
    }
    // A blank tab is opened inside the tap (a phone blocks one opened later) and only pointed at WhatsApp once the reminder
    // is recorded; a refusal closes it. A text opens in this tab, also only after the answer.
    const tab = channel === 'whatsapp' ? window.open('about:blank', '_blank') : null;
    try {
      await onSend(channel);
    } catch {
      tab?.close();
      return;
    }
    if (channel === 'whatsapp') {
      if (tab) {
        tab.opener = null;
        tab.location.href = hrefs.whatsApp;
      } else {
        window.location.href = hrefs.whatsApp;
      }
    } else {
      window.location.href = hrefs.sms;
    }
  };
  return (
    <div className="collector-reminder" data-tour="collector-reminder">
      <label htmlFor={`reminder-${id}`}>Reminder</label>
      <textarea
        id={`reminder-${id}`}
        rows={5}
        maxLength={REMINDER_MAX}
        value={words}
        onChange={(e) => { setBody(e.target.value); setEmpty(false); }}
        aria-describedby={`reminder-stop-${id}`}
      />
      <p id={`reminder-stop-${id}`} className="collector-stop">{STOP_LINE}</p>
      <Hint>Change the words above if you like. The last line is always added, so they can stop the reminders.</Hint>
      {empty && <p role="alert" className="rt-flag">Write the reminder first. It cannot be empty.</p>}
      {hrefs ? (
        <div className="rt-row">
          <BusyButton type="button" className="btn btn-primary btn-icon" busy={busy} onClick={() => void send('whatsapp')}>{icons.chatRound}Send on WhatsApp</BusyButton>
          <BusyButton type="button" className="btn btn-icon" busy={busy} onClick={() => void send('sms')}>{icons.chat}Send as a text</BusyButton>
        </div>
      ) : (
        <Hint>Their contact is not a phone number this phone can open. Fix it on Customers first.</Hint>
      )}
    </div>
  );
}

/** What can be done for one buyer: their yes or stop, the reminder, and a promise to pay. */
export function BuyerActions({ buyer, today: asOf }: { buyer: CollectorBuyer; today: string }) {
  // The day the list was read, or a later one: a promise is never for a day that has gone.
  const now = useBusinessToday();
  const today = now > asOf ? now : asOf;
  const id = buyer.customer_id ?? '';
  const name = buyer.name ?? 'this buyer';
  const queryClient = useQueryClient();
  const { toast, show } = useToast();
  const [how, setHow] = useState<ConsentHow | null>(null);
  const [noHow, setNoHow] = useState(false);
  const [day, setDay] = useState('');
  const [amount, setAmount] = useState<number | null>(null);
  const [tried, setTried] = useState(false);
  const refresh = () => void queryClient.invalidateQueries({ queryKey: LIST_KEY });
  const consent = useMutation({
    meta: { what: `The consent of ${name}` },
    mutationFn: (v: { status: 'agreed' | 'stopped'; how?: ConsentHow }) => creditCollector.consent(id, v.status, v.how),
    onSuccess: (_r, v) => { show(v.status === 'agreed' ? `${name} agreed to reminders` : `Reminders stopped for ${name}`, 'success'); refresh(); },
  });
  const remind = useMutation({
    meta: { what: `The reminder to ${name}` },
    mutationFn: (channel: ReminderChannel) => creditCollector.remind(id, channel),
    onSuccess: () => { show(`Reminder to ${name} recorded`, 'success'); refresh(); },
  });
  const promise = useMutation({
    meta: { what: `The promise from ${name}` },
    mutationFn: (v: { day: string; amount: number }) => creditCollector.promise(id, v.day, v.amount),
    onSuccess: (p) => {
      show(`Promise of ${money(p.amount_minor ?? 0)} from ${name} saved`, 'success');
      setDay('');
      setAmount(null);
      setTried(false);
      refresh();
    },
  });
  const cancel = useMutation({
    meta: { what: `The cancelling of the promise from ${name}` },
    mutationFn: (promiseId: string) => creditCollector.cancelPromise(id, promiseId),
    onSuccess: () => { show(`Promise from ${name} cancelled`, 'success'); refresh(); },
  });
  const blocked = remindBlockedWords(buyer.remind, buyer.next_remind_on);
  const problem = promiseProblem(day, amount, buyer.owed_minor ?? 0, today);
  const live = buyer.promise && buyer.promise.state !== 'kept' ? buyer.promise : undefined;
  return (
    <div className="collector-actions">
      {toast}
      <section aria-label={`Reminders for ${name}`} data-tour="collector-consent">
        <p>{consentWords(buyer.consent)}</p>
        {buyer.consent === 'agreed' ? (
          <BusyButton type="button" className="btn btn-sm" busy={consent.isPending} onClick={() => consent.mutate({ status: 'stopped' })}>They said stop</BusyButton>
        ) : (
          <>
            {buyer.contact ? (
              <>
                <Hint>Ask {name} if they want reminders on their phone. If they say yes, choose how, then tap They said yes.</Hint>
                <Segmented label={`How ${name} said yes`} options={HOW} value={how} onChange={(v) => { setHow(v); setNoHow(false); }} />
                {noHow && <p role="alert" className="rt-flag">Choose how they said yes first.</p>}
                <BusyButton type="button" className="btn" busy={consent.isPending} onClick={() => (how ? consent.mutate({ status: 'agreed', how }) : setNoHow(true))}>They said yes</BusyButton>
              </>
            ) : null}
            {buyer.consent !== 'stopped' && (
              <BusyButton type="button" className="btn btn-sm" busy={consent.isPending} onClick={() => consent.mutate({ status: 'stopped' })}>They said stop</BusyButton>
            )}
          </>
        )}
        <Problem error={consent.error} />
      </section>
      <section aria-label={`Remind ${name}`}>
        {blocked ? <p className="hint">{blocked}</p> : <Reminder buyer={buyer} busy={remind.isPending} onSend={(channel) => remind.mutateAsync(channel)} />}
        <Problem error={remind.error} />
      </section>
      <section aria-label={`Promise from ${name}`} data-tour="collector-promise">
        {live && (
          <div className="rt-row">
            <p><Amounts>{promiseWords(live)}</Amounts></p>
            <BusyButton type="button" className="btn btn-sm" busy={cancel.isPending} onClick={() => cancel.mutate(live.id ?? '')}>Cancel promise</BusyButton>
          </div>
        )}
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            setTried(true);
            if (problem === null && amount !== null) promise.mutate({ day, amount });
          }}
        >
          <DateField id={`promise-day-${id}`} label={live ? 'New promise: the day they will pay' : 'The day they will pay'} value={day} min={today} onChange={setDay} />
          <MoneyInput id={`promise-amount-${id}`} label="How much they will pay" valueMinor={amount} onChange={setAmount} />
          {tried && problem && <p role="alert" className="rt-flag"><Amounts>{problem}</Amounts></p>}
          <BusyButton type="submit" className="btn" busy={promise.isPending}>Save promise</BusyButton>
        </form>
        <Problem error={promise.error ?? cancel.error} />
      </section>
    </div>
  );
}

/** One buyer: who, what they owe and for how long, their promise, and the actions when opened. */
function BuyerRow({ buyer, today, open, onToggle }: { buyer: CollectorBuyer; today: string; open: boolean; onToggle: () => void }) {
  const id = buyer.customer_id ?? '';
  return (
    <li className="collector-row">
      <button type="button" className="collector-head" aria-expanded={open} aria-controls={`collector-${id}`} onClick={onToggle}>
        <span className="collector-name">{buyer.name}</span>
        <span className="num"><Amounts>{money(buyer.owed_minor ?? 0)}</Amounts></span>
      </button>
      <p className="hint"><Amounts>{`${owesWords(buyer)}${buyer.promise ? ` ${promiseWords(buyer.promise)}` : ''}`}</Amounts></p>
      {open && (
        <div id={`collector-${id}`}>
          <RecordPaymentLink customerId={buyer.customer_id} name={buyer.name} owed={buyer.owed_minor ?? 0} main tour="collector-pay" />
          <BuyerActions buyer={buyer} today={today} />
        </div>
      )}
    </li>
  );
}

/**
 * What is owed in all (issue #1401): the same sum as Credit control over the same shops. That page also counts names typed in with a
 * sale, which have no record to remind, so where there are any the two parts are told apart.
 */
function Owed({ data }: { data: Collector }) {
  if (data.owed_minor === undefined) return null;
  const typed = data.owed_without_record_minor ?? 0;
  return (
    <KeyFigure label="Owed by customers" covers={<Covers of={data.covers} days={asOf(data.as_of)} />} value={money(data.owed_minor + typed)}>
      {typed > 0 && (
        <>
          <KeyFigureRow label="With a record" value={money(data.owed_minor)} />
          <KeyFigureRow label="No record, only in Credit sales" value={money(typed)} />
        </>
      )}
      {(data.closed_shops ?? []).map((c) => <KeyFigureRow key={c.branch_id} label={`Of it, at ${c.name} (closed)`} value={money(c.owed_minor ?? 0)} />)}
    </KeyFigure>
  );
}

/** The list alone (ADR-169): what is owed in all, a line about promises, then the buyers, first to chase first. */
export function CreditCollectorView({ data, today }: { data: Collector; today: string }) {
  const [open, setOpen] = useState<string | null>(null);
  const buyers = data.buyers ?? [];
  const summary = promisesSummary(data.promises_due_today ?? 0, data.promises_broken ?? 0);
  if (buyers.length === 0) return <>{(data.owed_without_record_minor ?? 0) > 0 && <Owed data={data} />}<EmptyState text="Nobody with a customer record owes you anything." /></>;
  return (
    <>
      <Owed data={data} />
      {summary && <p role="note" className="alert alert-info">{summary}</p>}
      <ul className="collector-list" data-tour="collector-list">
        {buyers.map((b) => (
          <BuyerRow key={b.customer_id} buyer={b} today={today} open={open === b.customer_id} onToggle={() => setOpen(open === b.customer_id ? null : (b.customer_id ?? null))} />
        ))}
      </ul>
      {(data.buyer_count ?? 0) > buyers.length && <p className="hint">Showing the first {buyers.length} of {data.buyer_count}.</p>}
    </>
  );
}

export function CreditCollectorPage() {
  const { me } = useStaff();
  const list = useQuery({ queryKey: LIST_KEY, queryFn: () => creditCollector.list(), enabled: canUse(me, 'creditCollector') });
  const today = list.data?.as_of ?? businessToday();
  useSaysCovers(list.data?.covers);
  return (
    <Gate screen="creditCollector" title="Collect credit">
      <Hint tour="collector-rules">The one owing most for longest is first. A reminder goes only to a buyer who agreed, at most once in 3 days.</Hint>
      {list.isPending && <SkeletonList label="Loading who owes" />}
      <Problem error={list.error} />
      {list.data && <CreditCollectorView data={list.data} today={today} />}
    </Gate>
  );
}

export const Route = createLazyRoute('/staff/retail/credit-collector')({ component: CreditCollectorPage });
