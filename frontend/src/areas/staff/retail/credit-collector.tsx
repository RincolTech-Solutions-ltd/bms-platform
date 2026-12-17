import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createLazyRoute } from '@tanstack/react-router';
import { useState } from 'react';
import { creditCollector, type Collector, type CollectorBuyer, type ConsentHow, type ReminderChannel } from '../../../api/credit-collector';
import { businessToday } from '../../../api/retail';
import { BusyButton } from '../../../app/ui/BusyButton';
import { DateField } from '../../../app/ui/DateField';
import { EmptyState } from '../../../app/ui/EmptyState';
import { Hint } from '../../../app/ui/Hint';
import { MoneyInput } from '../../../app/ui/MoneyInput';
import { Segmented } from '../../../app/ui/Segmented';
import { SkeletonList } from '../../../components/states';
import { icons } from '../../../components/icons';
import {
  REMINDER_MAX, consentWords, owesWords, promiseProblem, promiseWords, promisesSummary, reminderHrefs, remindBlockedWords,
} from './credit-collector-state';
import { useStaff } from '../context';
import { canUse } from './permissions';
import { Gate, Problem, money, useToast } from './ui';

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

/** The reminder: our draft, which the owner may change, and the two buttons that open their own phone with it. */
function Reminder({ buyer, onSent, busy }: { buyer: CollectorBuyer; onSent: (channel: ReminderChannel) => void; busy: boolean }) {
  const id = buyer.customer_id ?? '';
  const [wanted, setWanted] = useState(false);
  const [text, setText] = useState<string | null>(null);
  const draft = useQuery({
    queryKey: [...LIST_KEY, 'draft', id],
    queryFn: async () => {
      const d = await creditCollector.draft(id);
      setText(d.text ?? '');
      return d;
    },
    enabled: wanted,
    staleTime: 0,
    gcTime: 0,
  });
  if (!wanted) {
    return <button type="button" className="btn" onClick={() => setWanted(true)}>Write the reminder</button>;
  }
  if (draft.isPending) return <SkeletonList label="Writing the reminder" />;
  if (draft.error) return <Problem error={draft.error} />;
  const words = text ?? draft.data?.text ?? '';
  const hrefs = reminderHrefs(draft.data?.contact ?? buyer.contact, words);
  const send = (channel: ReminderChannel) => {
    if (!hrefs) return;
    // Opened inside the tap, so the phone lets it through; the reminder is recorded at the same time.
    if (channel === 'whatsapp') window.open(hrefs.whatsApp, '_blank', 'noopener');
    else window.location.href = hrefs.sms;
    onSent(channel);
  };
  return (
    <div className="collector-reminder" data-tour="collector-reminder">
      <label htmlFor={`reminder-${id}`}>Reminder</label>
      <textarea id={`reminder-${id}`} rows={6} maxLength={REMINDER_MAX} value={words} onChange={(e) => setText(e.target.value)} />
      <Hint>Change the words if you like. It goes from your own phone. Nothing is sent until you press send there.</Hint>
      {hrefs ? (
        <div className="rt-row">
          <BusyButton type="button" className="btn btn-primary btn-icon" busy={busy} onClick={() => send('whatsapp')}>{icons.chatRound}Send on WhatsApp</BusyButton>
          <BusyButton type="button" className="btn btn-icon" busy={busy} onClick={() => send('sms')}>{icons.chat}Send as a text</BusyButton>
        </div>
      ) : (
        <Hint>Their contact is not a phone number this phone can open. Fix it on Customers first.</Hint>
      )}
    </div>
  );
}

/** What can be done for one buyer: their yes or stop, the reminder, and a promise to pay. */
export function BuyerActions({ buyer, today }: { buyer: CollectorBuyer; today: string }) {
  const id = buyer.customer_id ?? '';
  const name = buyer.name ?? 'this buyer';
  const queryClient = useQueryClient();
  const { toast, show } = useToast();
  const [how, setHow] = useState<ConsentHow | null>(null);
  const [day, setDay] = useState('');
  const [amount, setAmount] = useState<number | null>(null);
  const [tried, setTried] = useState(false);
  const refresh = () => void queryClient.invalidateQueries({ queryKey: LIST_KEY });
  const consent = useMutation({
    mutationFn: (v: { status: 'agreed' | 'stopped'; how?: ConsentHow }) => creditCollector.consent(id, v.status, v.how),
    onSuccess: (_r, v) => { show(v.status === 'agreed' ? `${name} agreed to reminders` : `Reminders stopped for ${name}`, 'success'); refresh(); },
  });
  const remind = useMutation({
    mutationFn: (channel: ReminderChannel) => creditCollector.remind(id, channel),
    onSuccess: () => { show(`Reminder to ${name} recorded`, 'success'); refresh(); },
  });
  const promise = useMutation({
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
        ) : buyer.contact ? (
          <>
            <Segmented label={`How ${name} said yes`} options={HOW} value={how} onChange={setHow} />
            <BusyButton type="button" className="btn" busy={consent.isPending} disabled={how === null} onClick={() => how && consent.mutate({ status: 'agreed', how })}>They said yes</BusyButton>
          </>
        ) : null}
        <Problem error={consent.error} />
      </section>
      <section aria-label={`Remind ${name}`}>
        {blocked ? <p className="hint">{blocked}</p> : <Reminder buyer={buyer} busy={remind.isPending} onSent={(channel) => remind.mutate(channel)} />}
        <Problem error={remind.error} />
      </section>
      <section aria-label={`Promise from ${name}`} data-tour="collector-promise">
        {live && (
          <div className="rt-row">
            <p>{promiseWords(live)}</p>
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
          {tried && problem && <p role="alert" className="rt-flag">{problem}</p>}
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
        <span className="num">{money(buyer.owed_minor ?? 0)}</span>
      </button>
      <p className="hint">{owesWords(buyer)}{buyer.promise ? ` ${promiseWords(buyer.promise)}` : ''}</p>
      {open && (
        <div id={`collector-${id}`}>
          <BuyerActions buyer={buyer} today={today} />
        </div>
      )}
    </li>
  );
}

/** The list alone (ADR-169): a line about promises, then the buyers, first to chase first. */
export function CreditCollectorView({ data, today }: { data: Collector; today: string }) {
  const [open, setOpen] = useState<string | null>(null);
  const buyers = data.buyers ?? [];
  const summary = promisesSummary(data.promises_due_today ?? 0, data.promises_broken ?? 0);
  if (buyers.length === 0) return <EmptyState text="Nobody with a customer record owes you anything." />;
  return (
    <>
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
