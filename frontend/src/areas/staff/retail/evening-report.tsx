import { useMutation, useQuery } from '@tanstack/react-query';
import { Link, createLazyRoute, useNavigate } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { businessToday } from '../../../api/retail';
import { businessNow } from '../../../api/server-time';
import { evening, type EveningReport, type EveningShopDay } from '../../../api/evening';
import { DayButton } from '../../../app/ui/ReportHead';
import { ExportButton } from '../../../app/ui/ExportButton';
import { forgetEveningLink, linkSettled, peekEveningLink } from '../../../auth/evening-link';
import { KeyFigure, KeyFigureRow } from '../../../app/ui/KeyFigure';
import { Segmented } from '../../../app/ui/Segmented';
import { BusyButton } from '../../../app/ui/BusyButton';
import { SkeletonList } from '../../../components/states';
import { useStaff } from '../context';
import { Covers, useSaysCovers } from '../covers';
import { asOf } from '../covers-words';
import { LAYOUT_HOME, currentLayout } from '../layout-choice';
import { changeWords, salesWord, weekdayOf } from './evening-state';
import { showDate } from './maths';
import { canUse } from './permissions';
import { Gate, Problem, money } from './ui';
import { useOffline, useOutbox } from '../../../offline/offline-context';
import { type OutboxItem, waiting } from '../../../offline/outbox';
import { nothingSaved, savedTime, useReportOffline } from '../../../offline/saved-report';
import { qtyWords } from './units-state';
import { Amounts } from '../../../components/Amounts';
import { Reach } from '../../../offline/not-the-internet';

// The Evening report (issue #1144, ADR-170 decision 8): the close of one day for every shop, the same figures as the picture
// that goes to the owner's WhatsApp. A report page only: the day picker, the figures, and the picture and its PDF to share.
// No form, no primary action (the settings live in Retail settings). The figures are live, as on every other screen; a day
// that was sent offers a small "As sent at 21:30" switch that shows the copy sent, with its "What to look at" lines.

/** "6% more than Monday, UGX 1,635,000": a change in words and a sign, never colour alone. */
function Compared({ now, then, label }: { now: number; then: { sales_minor?: number } | undefined; label: string }) {
  const before = then?.sales_minor ?? 0;
  const words = changeWords(now, before);
  if (words === null) return <p className="hint">No sales {label} to compare with.</p>;
  return <p className="hint">{words === 'the same' ? 'The same as' : `${words} than`} {label}, <Amounts>{money(before)}</Amounts></p>;
}

function Row({ label, minor, strong = false }: { label: string; minor: number | undefined; strong?: boolean }) {
  return (
    <p className="rt-row">
      <span>{label}</span>
      {strong ? <strong className="num"><Amounts>{money(minor ?? 0)}</Amounts></strong> : <span className="num"><Amounts>{money(minor ?? 0)}</Amounts></span>}
    </p>
  );
}

function Paid({ day }: { day: EveningShopDay }) {
  return (
    <>
      <KeyFigureRow label="Cash" value={money(day.cash_minor ?? 0)} />
      <KeyFigureRow label="Mobile money" value={money(day.mobile_money_minor ?? 0)} />
      <KeyFigureRow label="Credit" value={money(day.credit_minor ?? 0)} />
      {(day.other_minor ?? 0) !== 0 && <KeyFigureRow label="Other" value={money(day.other_minor ?? 0)} />}
    </>
  );
}

/** The cash side of a shop's day: profit, expenses by category, savings, what the drawer should hold, banked. */
function CashLines({ day }: { day: EveningShopDay }) {
  // A shop that has sold nothing says so once; of its other lines only the ones with money in them are drawn (issue #1410).
  if ((day.sale_count ?? 0) === 0) {
    const lines: [string, number | undefined][] = [
      ['Profit', day.profit_minor], ...(day.expenses ?? []).map((e): [string, number | undefined] => [`Expense: ${e.category}`, e.amount_minor]), ['Savings set aside', day.savings_minor],
      ['Cash expected in the drawer', day.cash_expected_minor], ['Expected to bank', day.expected_to_bank_minor], ['Banked', day.banked_minor],
    ];
    return <>{lines.map(([label, minor]) => (minor ?? 0) !== 0 && <Row key={label} label={label} minor={minor} strong={label === 'Profit'} />)}</>;
  }
  return (
    <>
      <Row label="Profit" minor={day.profit_minor} strong />
      {(day.expenses ?? []).length === 0
        ? <Row label="Expenses" minor={0} />
        : (day.expenses ?? []).map((e) => <Row key={e.category} label={`Expense: ${e.category}`} minor={e.amount_minor} />)}
      <Row label="Savings set aside" minor={day.savings_minor} />
      <Row label="Cash expected in the drawer" minor={day.cash_expected_minor} />
      <Row label="Expected to bank" minor={day.expected_to_bank_minor} />
      <Row label="Banked" minor={day.banked_minor} />
    </>
  );
}

function ShopCard({ day, several }: { day: EveningShopDay; several: boolean }) {
  return (
    <li className="rt-card">
      <p className="rt-row"><strong>{several ? day.name : 'Cash'}</strong>{several && <strong className="num"><Amounts>{money(day.sales_minor ?? 0)}</Amounts></strong>}</p>
      {several && (
        <>
          <p className="hint">{salesWord(day.sale_count ?? 0)}</p>
          <Compared now={day.sales_minor ?? 0} then={day.yesterday} label={day.yesterday?.date ? weekdayOf(day.yesterday.date) : 'the day before'} />
          <Compared now={day.sales_minor ?? 0} then={day.last_week} label={day.last_week?.date ? `last ${weekdayOf(day.last_week.date)}` : 'last week'} />
        </>
      )}
      <CashLines day={day} />
    </li>
  );
}

/** Whether a shop has anything to say for the day: a sale, or money in or out. */
const hasFigures = (d: EveningShopDay) =>
  (d.sale_count ?? 0) > 0 || (d.expenses ?? []).length > 0 || [d.sales_minor, d.profit_minor, d.savings_minor, d.cash_expected_minor, d.expected_to_bank_minor, d.banked_minor].some((minor) => (minor ?? 0) !== 0);

function Lists({ r }: { r: EveningReport }) {
  const top = r.top_items ?? [];
  const out = r.running_out ?? [];
  const owing = r.owing ?? [];
  const sellers = r.sellers ?? [];
  const cancels = r.cancels ?? [];
  const at = (iso: string | undefined) =>
    iso ? new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: r.timezone ?? undefined }) : '';
  return (
    <>
      {top.length > 0 && (
        <section className="rt-card" aria-label="Top items">
          <h2>Top items</h2>
          <Covers of={r.covers} days={showDate(r.business_date)} />
          {top.map((i) => (
            <div key={i.name} className="rt-row">
              <span>{i.name}<br /><span className="hint">Sold {qtyWords(i.quantity ?? '0', i.unit)}</span></span>
              <span className="num"><Amounts>{money(i.sales_minor ?? 0)}</Amounts></span>
            </div>
          ))}
        </section>
      )}
      {out.length > 0 && (
        <section className="rt-card" aria-label="About to run out">
          <h2>About to run out</h2>
          {out.map((o) => (
            <div key={`${o.shop}-${o.name}`} className="rt-row">
              <span>{o.name}<br /><span className="hint">{qtyWords(o.left ?? '0', o.unit)} left at {o.shop}</span></span>
              <strong>About {o.days_left === 1 ? '1 day' : `${o.days_left} days`}</strong>
            </div>
          ))}
        </section>
      )}
      {owing.length > 0 && (
        <section className="rt-card" aria-label="Who owes you most">
          <h2>Who owes you most</h2>
          {/* What is unpaid at the moment of reading: the copy sent was read on its day, the live figures now, whatever day is picked. */}
          <Covers of={r.covers} days={r.sent_at ? asOf(r.business_date) : 'now'} />
          {owing.map((o) => (
            <div key={o.name} className="rt-row">
              <span>
                {o.name}<br />
                <span className="hint"><Amounts>{(o.overdue_minor ?? 0) > 0 ? `${money(o.overdue_minor ?? 0)} past due${o.oldest_days ? `, ${o.oldest_days} days late` : ''}` : 'Not due yet'}</Amounts></span>
              </span>
              <strong className="num"><Amounts>{money(o.owed_minor ?? 0)}</Amounts></strong>
            </div>
          ))}
        </section>
      )}
      {(sellers.length > 0 || cancels.length > 0) && <section className="rt-card" aria-label="Who recorded what">
        <h2>Who recorded what</h2>
        <Covers of={r.covers} days={showDate(r.business_date)} />
        {sellers.length === 0 && <p className="hint">No sales recorded.</p>}
        {sellers.map((s) => (
          <div key={s.name} className="rt-row">
            <span>{s.name}<br /><span className="hint">{salesWord(s.sale_count ?? 0)}</span></span>
            <span className="num"><Amounts>{money(s.sales_minor ?? 0)}</Amounts></span>
          </div>
        ))}
        <h3>Cancelled or taken back</h3>
        {cancels.length === 0 && <p className="hint">None this day.</p>}
        {cancels.map((k) => (
          <div key={`${k.kind}-${k.sale_no}-${k.at}`} className="rt-row">
            <span>
              {k.kind === 'cancelled' ? `Sale ${k.sale_no ?? ''} cancelled at ${at(k.at)}` : `Goods taken back, ${k.sale_no ?? ''} at ${at(k.at)}`}<br />
              <span className="hint">By {k.by ?? 'someone'}{k.seller ? `, sale by ${k.seller}` : ''}{k.shop ? `, ${k.shop}` : ''}{k.reason ? `. ${k.reason}` : ''}</span>
            </span>
            <span className="num"><Amounts>{money(k.value_minor ?? 0)}</Amounts></span>
          </div>
        ))}
      </section>}
    </>
  );
}

/** Hands the file to the phone's share sheet (to forward on WhatsApp), else saves it. */
async function shareOrSave(blob: Blob, name: string): Promise<void> {
  const file = new File([blob], name, { type: blob.type });
  const nav = typeof navigator === 'undefined' ? undefined : navigator;
  if (nav && typeof nav.share === 'function' && typeof nav.canShare === 'function' && nav.canShare({ files: [file] })) {
    try {
      await nav.share({ files: [file], title: name });
      return;
    } catch (e) {
      if ((e as { name?: string }).name === 'AbortError') return;
    }
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** How sure the page is of a day with no sale: read just now with nothing waiting on this phone, or an older answer. */
export interface EveningKnown {
  /** The answer in hand is the newest there is. */
  fresh: boolean;
  /** When the answer was read, or the copy sent, in words. */
  at: string;
  sent: boolean;
  /** Sales of this day kept on this phone and not sent yet. */
  waiting: number;
  /** What another person put in on this phone and is not sent yet. */
  others: number;
}

const waitsOf = (known: EveningKnown): string[] => [
  known.waiting > 0 && `${known.waiting} ${known.waiting === 1 ? 'sale' : 'sales'} on this phone not sent yet.`,
  known.others > 0 && 'Another person\'s work on this phone is not sent yet.',
].filter((w): w is string => w !== false);

/** What is said beside a total that may not hold everything: what waits on this phone, and when an older answer was read. */
export function besideTotalWords(known: EveningKnown): string[] {
  if (known.sent) return [];
  const waits = waitsOf(known);
  // date-ok: a clock time, 21:05
  return [...waits.map((w) => `${w.replace(/\.$/, '')}, so not in this total.`), ...(known.fresh ? [] : [`This total was read at ${known.at}.`])];
}

/** What is said in place of a total when the answer has no sale. Only a fresh answer, with nothing waiting, says there was none. */
export function noSalesWords(known: EveningKnown, today: boolean): { head: string; more: string[] } {
  // date-ok: a clock time, 21:05
  if (known.sent) return { head: `No sales when this was sent, at ${known.at}`, more: [] };
  const waits = waitsOf(known);
  if (known.fresh && waits.length === 0) return { head: today ? 'No sales yet today' : 'No sales on this day', more: [] };
  // date-ok: a clock time, 21:05
  return { head: 'Not known yet', more: [...waits, `No sales when this was read, at ${known.at}.`] };
}

const JUST_READ: EveningKnown = { fresh: true, at: '', sent: false, waiting: 0, others: 0 };

export function EveningReportView({ r, known = JUST_READ }: { r: EveningReport; known?: EveningKnown }) {
  const total = r.total ?? {};
  const every = r.shops ?? [];
  const several = every.length > 1;
  const none = (total.sale_count ?? 0) === 0 && (total.sales_minor ?? 0) === 0;
  // Before any sale a shop with nothing at all to show is not a card of zeros (issue #1410).
  const shops = none ? every.filter(hasFigures) : every;
  const covers = <Covers of={r.covers} days={showDate(r.business_date)} />;
  const said = noSalesWords(known, r.business_date === businessToday());
  const yesterday = total.yesterday?.date ? weekdayOf(total.yesterday.date) : 'the day before';
  const lastWeek = total.last_week?.date ? `last ${weekdayOf(total.last_week.date)}` : 'last week';
  const lines = r.ai_lines ?? [];
  return (
    <>
      <div data-tour="evening-total">
        {none ? (
          <>
            <p className="ev-none"><strong>{said.head}</strong>{covers}</p>
            {said.more.map((m) => <p key={m} className="hint">{m}</p>)}
            {(total.profit_minor ?? 0) !== 0 && <Row label="Profit" minor={total.profit_minor} strong />}
            {(total.yesterday?.sales_minor ?? 0) !== 0 && <p className="hint">Sales {yesterday}: <Amounts>{money(total.yesterday?.sales_minor ?? 0)}</Amounts></p>}
            {(total.last_week?.sales_minor ?? 0) !== 0 && <p className="hint">Sales {lastWeek}: <Amounts>{money(total.last_week?.sales_minor ?? 0)}</Amounts></p>}
          </>
        ) : (
          <>
            <KeyFigure label="Sales" covers={covers} value={money(total.sales_minor ?? 0)}>
              <KeyFigureRow label="Profit" value={money(total.profit_minor ?? 0)} />
              {(r.sold_at_lists ?? []).map((l) => <KeyFigureRow key={l.name} label={`${l.name ?? 'Price list'} sales`} value={money(l.sales_minor ?? 0)} />)}
              <Paid day={total} />
            </KeyFigure>
            {besideTotalWords(known).map((w) => <p key={w} className="hint">{w}</p>)}
            <p>{salesWord(total.sale_count ?? 0)}</p>
            <Compared now={total.sales_minor ?? 0} then={total.yesterday} label={yesterday} />
            <Compared now={total.sales_minor ?? 0} then={total.last_week} label={lastWeek} />
          </>
        )}
      </div>
      {lines.length > 0 && (
        <section className="rt-card" aria-label="What to look at">
          <h2>What to look at</h2>
          <ul>{lines.map((l) => <li key={l}><Amounts>{l}</Amounts></li>)}</ul>
        </section>
      )}
      <div data-tour="evening-shops">
        {several && shops.length > 0 && <h2>Each shop, {showDate(r.business_date)}</h2>}
        <ul style={{ listStyle: 'none', padding: 0 }}>
          {shops.map((s) => (
            <ShopCard key={s.branch_id ?? s.name} day={s} several={several} />
          ))}
        </ul>
      </div>
      <Lists r={r} />
    </>
  );
}

function errorStatus(error: unknown): unknown {
  return typeof error === 'object' && error !== null ? (error as { status?: unknown }).status : undefined;
}

/** How long an answer about today counts as just read (a day that is over keeps its words): a little over two looks of the page by itself. */
const FRESH_MS = 5 * 60_000;

/** Whether an answer still holds: read once its day was over, or just now. */
export const stillTrue = (day: string, readAt: number, now: number): boolean => businessToday(new Date(businessNow(readAt))) > day || now - readAt < FRESH_MS;

/** The sales among what waits on this phone that are of `day`. */
export const salesOfDay = (items: OutboxItem[], day: string): number =>
  items.filter((i) => i.request !== undefined && (i.request.sale_date ?? businessToday(new Date(i.occurredAt))) === day).length;

export function EveningReportPage() {
  const { me } = useStaff();
  const today = businessToday();
  const [day, setDay] = useState(today);
  const [asSentOf, setAsSentOf] = useState<string | null>(null);
  // The evening message's link (issue #1307, ADR-204): the server names its day, as sent, only to the owner.
  const [linkToken] = useState(peekEveningLink);
  const owner = canUse(me, 'eveningReport');
  const link = useQuery({
    queryKey: ['retail', 'evening-report', 'link', linkToken],
    queryFn: () => evening.openLink(linkToken ?? ''),
    enabled: linkToken !== null && owner,
    // A blip is tried again; a settled answer (403, 404, 410) is not (issue #1313).
    retry: (count, error) => !linkSettled(error) && count < 2,
    staleTime: Infinity,
  });
  useEffect(() => {
    if (link.data) {
      setDay(link.data);
      setAsSentOf(link.data);
    }
    // Forgotten only once settled: a network blip keeps the token for the next try in this tab (issue #1313).
    if (link.data || linkSettled(link.error)) forgetEveningLink();
  }, [link.data, link.error]);
  // Issue #1314: someone who is not the owner (a seller, a manager of one shop) who opened the link lands on their own
  // layout, not on a page they cannot use; the link is theirs no longer.
  const navigate = useNavigate();
  const notTheirs = linkToken !== null && (!owner || errorStatus(link.error) === 403);
  useEffect(() => {
    if (!notTheirs) return;
    forgetEveningLink();
    void navigate({ to: LAYOUT_HOME[currentLayout(me)], replace: true });
  }, [notTheirs, me, navigate]);
  const chosen = day === '' || day > today ? today : day;
  // While today has no sale the page looks again by itself, so No sales yet today is never an old answer.
  const live = useQuery({
    queryKey: ['retail', 'evening-report', chosen], queryFn: () => evening.report(chosen),
    refetchInterval: (q) => (chosen === businessToday() && q.state.data && (q.state.data.total?.sale_count ?? 0) === 0 ? 120_000 : false),
  });
  const offline = useReportOffline();
  const outbox = useOutbox();
  // Of the day on screen: a sale made today says nothing about last Sunday.
  const waitingSales = salesOfDay(waiting(outbox.items, outbox.formHeld), chosen);
  // Their days are not known here, so they count for today alone.
  const othersNow = useOffline()?.othersWaiting ?? 0;
  const others = chosen === today ? othersNow : 0;
  // Looked at every half minute, so an answer that could not be read again grows old on the page.
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setClock(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const sentAt = live.data?.sent_copy_at ?? null;
  const asSent = asSentOf === chosen && sentAt !== null;
  const copy = useQuery({
    queryKey: ['retail', 'evening-report', chosen, 'as-sent'],
    queryFn: () => evening.report(chosen, true),
    enabled: asSent,
  });
  const report = asSent ? copy : live;
  // toast-exempt: saves nothing: it makes the picture or the PDF and hands it to the phone's share sheet or downloads
  const share = useMutation({
    mutationFn: async (format: 'png' | 'pdf') => shareOrSave(await evening.picture(chosen, format, asSent), `evening-report-${chosen}.${format}`),
  });
  const r = report.data;
  useSaysCovers(r?.covers);
  const known: EveningKnown = asSent
    ? { fresh: false, at: savedTime(Date.parse(sentAt ?? '')), sent: true, waiting: 0, others: 0 }
    : { fresh: !offline && !live.isError && live.failureCount === 0 && stillTrue(chosen, live.dataUpdatedAt, clock), at: savedTime(live.dataUpdatedAt), sent: false, waiting: waitingSales, others };
  const at = sentAt ? new Date(sentAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: live.data?.timezone ?? undefined }) : '';
  return (
    <Gate screen="eveningReport" title="Evening report" head={<DayButton id="evening-day" day={chosen} onChange={setDay} tour="evening-day" />}>
      {sentAt && (
        <Segmented
          label="Which figures"
          options={[{ value: 'live', label: 'Now' }, { value: 'sent', label: `As sent at ${at}` }]}
          value={asSent ? 'sent' : 'live'}
          onChange={(v) => setAsSentOf(v === 'sent' ? chosen : null)}
        />
      )}
      <Problem error={link.error} />
      {nothingSaved(report, offline) ? <p role="status" className="ev-none"><strong>Not known yet</strong><Reach>You are offline. This report opens when you are back online.</Reach></p> : report.isPending && <SkeletonList label="Loading the evening report" />}
      <Problem error={report.error} />
      {r && <EveningReportView r={r} known={known} />}
      {r && (
        <div className="form-actions" data-tour="evening-picture">
          <BusyButton type="button" busy={share.isPending && share.variables === 'png'} onClick={() => share.mutate('png')}>Share picture</BusyButton>
          <BusyButton type="button" className="btn-ghost" busy={share.isPending && share.variables === 'pdf'} onClick={() => share.mutate('pdf')}>Save PDF</BusyButton>
        </div>
      )}
      {r && <ExportButton exportKey="retail.export.evening_report" what="the day on screen, every shop and list" params={{ date: chosen, figures: asSent ? 'as_sent' : 'now' }} />}
      <Problem error={share.error} />
      {canUse(me, 'settings') && (
        <p className="hint">To get this on your WhatsApp every evening, open <Link to="/staff/retail/settings">Retail settings</Link>.</p>
      )}
    </Gate>
  );
}

export const Route = createLazyRoute('/staff/retail/evening-report')({ component: EveningReportPage });
