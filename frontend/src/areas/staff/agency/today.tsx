import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, createLazyRoute } from '@tanstack/react-router';
import { useState } from 'react';
import { agencyApi, type AgencyDay, type Purpose } from '../../../api/agency';
import { showDate, showWhen } from '../../../api/business-day';
import { ActionBar, ActionWords } from '../../../app/ui/ActionBar';
import { BusyButton } from '../../../app/ui/BusyButton';
import { EmptyState, NoAccess } from '../../../app/ui/EmptyState';
import { Field } from '../../../app/ui/Field';
import { Figures } from '../../../app/ui/Figures';
import { KeyFigure, KeyFigureRow } from '../../../app/ui/KeyFigure';
import { Card, ListRow, RowList } from '../../../app/ui/ListRow';
import { MoneyInput } from '../../../app/ui/MoneyInput';
import { PageTitle } from '../../../app/ui/PageFrame';
import { Segmented } from '../../../app/ui/Segmented';
import { Sheet } from '../../../app/ui/Sheet';
import { useBusinessToday } from '../../../app/ui/useBusinessToday';
import { Amounts } from '../../../components/Amounts';
import { icons } from '../../../components/icons';
import { formatMinor } from '../../../components/money';
import { NeedsInternet } from '../../../offline/keep-entry';
import { useStaff } from '../context';
import { Problem } from '../retail/ui';
import { LinesEditor } from './lines';
import {
  AGENCY_NAME,
  IN_PURPOSES,
  OUT_PURPOSES,
  answerWords,
  mayCount,
  maySeeAll,
  nextStep,
  purposeWords,
  startingAmounts,
  stoppedSince,
  totalOf,
  useAgencyLines,
} from './state';

// Agent banking and mobile money, Today (issue #1878, ADR-260, FR-AGB-02 to FR-AGB-05): one branch's counter, one thing to do next.
// Morning: cash and every float. During the day: money put in or taken out. Evening: cash and every float, then the answer in big
// words. Entries need the internet (ADR-260 decision 9); the page says so when the phone is offline.

const dayKey = (branch: string | null, date?: string) => ['agency', 'day', branch, date ?? 'today'] as const;

/** The one quiet line: this count is kept apart from the books (ADR-260 decision 6). */
export const APART = 'Kept apart: this does not go into the books, the cash book, savings or loans.';

const money = (minor: number | null | undefined, currency: string) => (minor === null || minor === undefined ? '' : formatMinor(minor, currency));

/** A morning or evening count: cash and each line's float, the total live on the button. */
export function CountForm({ day, kind, revision, onDone }: { day: AgencyDay; kind: 'morning' | 'evening'; revision: number; onDone: (d: AgencyDay) => void }) {
  const start = startingAmounts(day, kind);
  const [cash, setCash] = useState<number | null>(start.cash);
  const [floats, setFloats] = useState(start.floats);
  const [tried, setTried] = useState(false);
  const [key] = useState(() => crypto.randomUUID());
  const total = totalOf(cash, floats);
  const save = useMutation({
    mutationFn: () => agencyApi.count({
      branch_id: day.branch_id,
      business_date: day.business_date,
      kind,
      revision,
      cash_minor: cash ?? 0,
      floats: day.lines.map((l) => ({ line_id: l.id, amount_minor: floats[l.id] ?? 0 })),
    }, key),
    onSuccess: onDone,
    meta: { success: () => (kind === 'morning' ? 'Morning count saved' : 'Evening count saved'), what: 'Saving the count', key },
  });
  const hint = kind === 'morning' && revision === 0 ? day.hint : null;
  const differs = hint && total !== null && total !== hint.total_minor ? total - hint.total_minor : null;
  const stopped = hint ? stoppedSince(day) : { names: [], minor: 0 };
  const needed = (v: number | null) => (v === null ? 'Type the amount, 0 if none' : null);
  const title = kind === 'morning' ? 'Morning count' : 'Evening count';
  return (
    <form className="stack" aria-label={title} onSubmit={(e) => e.preventDefault()}>
      <h2>{revision > 0 ? `Put the ${kind} count right` : title}</h2>
      {hint && <p className="hint">{`Filled in from the evening count of ${showDate(hint.business_date)}. Change what is different, then save.`}</p>}
      <MoneyInput label="Cash in hand" valueMinor={cash} onChange={setCash} required error={needed(cash)} showError={tried} />
      {day.lines.map((l) => (
        <MoneyInput
          key={l.id}
          label={`${l.name} float`}
          valueMinor={floats[l.id] ?? null}
          onChange={(v) => setFloats((f) => ({ ...f, [l.id]: v }))}
          required
          error={needed(floats[l.id] ?? null)}
          showError={tried}
        />
      ))}
      {differs !== null && (
        <p className="alert alert-info" role="status">
          <Amounts>{`That is ${money(Math.abs(differs), day.currency)} ${differs < 0 ? 'less' : 'more'} than last evening's count.`}</Amounts>
        </p>
      )}
      {stopped.minor > 0 && (
        <p className="hint">
          <Amounts>{`${stopped.names.join(' and ')} ${stopped.names.length > 1 ? 'were' : 'was'} stopped with ${money(stopped.minor, day.currency)} on ${stopped.names.length > 1 ? 'them' : 'it'}. It is no longer counted here, so that money is not missing.`}</Amounts>
        </p>
      )}
      <Problem error={save.error} />
      <ActionBar>
        <BusyButton
          className="btn rt-primary"
          busy={save.isPending}
          notReady={total === null}
          onClick={() => {
            setTried(true);
            if (total !== null) save.mutate();
          }}
        >
          <ActionWords amount={total === null ? undefined : money(total, day.currency)}>{revision > 0 ? 'Save the change' : `Save the ${kind} count`}</ActionWords>
        </BusyButton>
      </ActionBar>
    </form>
  );
}

/** Money put in or taken out, in a sheet: in or out, amount, where from or what for, an optional note. */
export function MovementSheet({ day, open, onClose, onDone }: { day: AgencyDay; open: boolean; onClose: () => void; onDone: (d: AgencyDay) => void }) {
  const [direction, setDirection] = useState<'in' | 'out'>('in');
  const [amount, setAmount] = useState<number | null>(null);
  const [purpose, setPurpose] = useState<Purpose | null>(null);
  const [note, setNote] = useState('');
  const [tried, setTried] = useState(false);
  const [key, setKey] = useState(() => crypto.randomUUID());
  const save = useMutation({
    mutationFn: () => agencyApi.move({
      branch_id: day.branch_id,
      business_date: day.business_date,
      direction,
      amount_minor: amount ?? 0,
      purpose: purpose ?? 'other',
      ...(note.trim() ? { note: note.trim() } : {}),
    }, key),
    onSuccess: (d) => {
      setAmount(null);
      setPurpose(null);
      setNote('');
      setTried(false);
      setKey(crypto.randomUUID());
      onDone(d);
    },
    meta: { success: () => (direction === 'in' ? 'Money put in saved' : 'Money taken out saved'), what: 'Saving the money', key },
  });
  const ready = amount !== null && amount > 0 && purpose !== null;
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Money put in or taken out"
      actions={
        <BusyButton className="btn rt-primary" busy={save.isPending} notReady={!ready} onClick={() => { setTried(true); if (ready) save.mutate(); }}>
          Save
        </BusyButton>
      }
    >
      <div className="stack">
        <Segmented label="Money" equal options={[{ value: 'in', label: 'Put in' }, { value: 'out', label: 'Taken out' }]} value={direction} onChange={(v) => { setDirection(v); setPurpose(null); }} />
        <MoneyInput label="Amount" valueMinor={amount} onChange={setAmount} required error={amount ? null : 'Type the amount'} showError={tried} />
        <Segmented
          label={direction === 'in' ? 'Where from' : 'What for'}
          heading
          required
          needed={purpose === null}
          invalid={tried && purpose === null}
          options={direction === 'in' ? IN_PURPOSES : OUT_PURPOSES}
          value={purpose}
          onChange={setPurpose}
        />
        <Field label="Note" optional value={note} maxLength={120} onChange={(e) => setNote(e.target.value)} />
        <p className="hint">A float topped up from the counter's own cash changes nothing: leave it out.</p>
        <Problem error={save.error} />
      </div>
    </Sheet>
  );
}

/** The button and its sheet. While the day is open for whoever counts; once it is closed, or later, for the owner (FR-AGB-03). */
export function MoveMoney({ day, onDone, tour }: { day: AgencyDay; onDone: (d: AgencyDay) => void; tour?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="btn" data-tour={tour} onClick={() => setOpen(true)}>Money put in or taken out</button>
      <MovementSheet day={day} open={open} onClose={() => setOpen(false)} onDone={(d) => { setOpen(false); onDone(d); }} />
    </>
  );
}

/**
 * The evening's answer as the page's key figure (issue #1878 review): "UGX 50,000 missing" or "All correct" at the display size, a check
 * or a warning sign before it so the state is never told by colour alone, and the sums under it.
 */
export function Answer({ day }: { day: AgencyDay }) {
  const s = day.sums;
  const words = answerWords(s, day.currency);
  const m = (v: number | null | undefined) => money(v, day.currency);
  const state = s.result === 'correct' ? 'good' : s.result === 'over' ? 'over' : 'short';
  return (
    <section aria-label="The day's answer">
      <KeyFigure
        label="The day's answer"
        covers="one record"
        // The smaller display size once the amount alone would not fit 360px at the full one.
        long={m(Math.abs(s.difference_minor ?? 0)).length >= 14}
        value={words ? (
          <span className={`agency-answer agency-answer-${state}`} role="status">
            <span className="agency-answer-icon" aria-hidden="true">{state === 'good' ? icons.check : icons.warning}</span>
            <Amounts>{words}</Amounts>
          </span>
        ) : m(s.counted_minor)}
      >
        <KeyFigureRow label="Started with" value={m(s.start_minor)} />
        {s.put_in_minor > 0 && <KeyFigureRow label="Put in" value={m(s.put_in_minor)} />}
        {s.taken_out_minor > 0 && <KeyFigureRow label="Taken out" value={m(s.taken_out_minor)} />}
        <KeyFigureRow label="Expected" value={m(s.expected_minor)} />
        <KeyFigureRow label="Counted" value={m(s.counted_minor)} />
      </KeyFigure>
    </section>
  );
}

/** Money put in or taken out, in the app's card and rows; `who` adds who typed it and when (the Day page). */
export function Movements({ day, who = false }: { day: AgencyDay; who?: boolean }) {
  if (day.movements.length === 0) return null;
  return (
    <Card title="Money put in or taken out">
      <RowList label="Money put in or taken out">
        {day.movements.map((x) => (
          <ListRow
            key={x.id}
            title={`${x.direction === 'in' ? 'Put in' : 'Taken out'}: ${purposeWords(x.purpose)}`}
            meta={[x.note, who ? `${x.made_by_name ?? 'Someone'}, ${showWhen(x.made_at)}` : null].filter(Boolean).join('. ') || undefined}
            amount={<Amounts>{`${x.direction === 'in' ? '' : '-'}${money(x.amount_minor, day.currency)}`}</Amounts>}
          />
        ))}
      </RowList>
    </Card>
  );
}

/** The day at one step: the form or the answer it needs next. */
function DayNow({ day, today, owner }: { day: AgencyDay; today: string; owner: boolean }) {
  const queryClient = useQueryClient();
  const [evening, setEvening] = useState(false);
  const [fixing, setFixing] = useState<'morning' | 'evening' | null>(null);
  const done = (d: AgencyDay) => {
    queryClient.setQueryData(dayKey(d.branch_id, d.business_date === today ? undefined : d.business_date), d);
    void queryClient.invalidateQueries({ queryKey: ['agency'] });
    setEvening(false);
    setFixing(null);
  };
  const step = nextStep(day, today);
  const fixed = fixing && day[fixing];
  if (fixing && fixed) return <CountForm day={day} kind={fixing} revision={fixed.revision} onDone={done} />;
  if (step === 'morning') return <CountForm day={day} kind="morning" revision={0} onDone={done} />;
  if (step === 'close_yesterday') {
    return (
      <>
        <p className="alert alert-info" role="status">{`${showDate(day.business_date)} was not closed. Count its evening first.`}</p>
        <CountForm day={day} kind="evening" revision={0} onDone={done} />
      </>
    );
  }
  if (step === 'closed') {
    return (
      <>
        <Answer day={day} />
        <Movements day={day} />
        {(owner || day.may_correct_evening) && (
          <div className="agency-actions">
            {owner && <MoveMoney day={day} onDone={done} />}
            {day.may_correct_evening && <button type="button" className="btn btn-ghost" onClick={() => setFixing('evening')}>Put the count right</button>}
          </div>
        )}
      </>
    );
  }
  if (evening) return <CountForm day={day} kind="evening" revision={0} onDone={done} />;
  return (
    <div className="stack">
      <Figures rows={[{ label: 'Started with', value: money(day.sums.start_minor, day.currency) }]} />
      <Movements day={day} />
      <div className="agency-actions">
        <MoveMoney day={day} onDone={done} />
        {day.may_correct_morning && <button type="button" className="btn btn-ghost" onClick={() => setFixing('morning')}>Put the morning count right</button>}
      </div>
      <ActionBar>
        <button type="button" className="btn rt-primary" onClick={() => setEvening(true)}>Count the evening</button>
      </ActionBar>
    </div>
  );
}

export function AgencyToday() {
  const { me, branch } = useStaff();
  const today = useBusinessToday(me.tenant_timezone ?? undefined);
  const lines = useAgencyLines(me);
  const [skipYesterday, setSkipYesterday] = useState(false);
  // The first page stays after the first bank is added, until the owner taps Start counting (issue #1878 review). Kept only while the
  // page is open: a page opened later with lines goes straight to the count.
  const [settingUp, setSettingUp] = useState(false);
  // A line stopped after the morning is still counted that evening, also when it was the only one: the day is read while any line exists.
  const anyLine = (lines.data ?? []).length > 0;
  const inUse = (lines.data ?? []).some((l) => l.active);
  const now = useQuery({ queryKey: dayKey(branch), queryFn: () => agencyApi.today(branch ?? ''), enabled: !!branch && anyLine });
  const yesterday = now.data?.open_yesterday && !skipYesterday ? now.data.open_yesterday : null;
  const before = useQuery({ queryKey: dayKey(branch, yesterday ?? ''), queryFn: () => agencyApi.today(branch ?? '', yesterday ?? undefined), enabled: !!yesterday });
  if (!mayCount(me)) return <NoAccess what={AGENCY_NAME} />;
  const owner = maySeeAll(me);
  const day = yesterday ? before.data : now.data;
  const hasLines = inUse || (!!day && day.state !== 'not_started');
  const settled = !!lines.data && (inUse || !anyLine || !branch || !!day);
  const setup = owner && (settingUp || (settled && !hasLines));
  const counting = hasLines && !setup;
  return (
    <main data-tour="agency-today">
      <PageTitle title={AGENCY_NAME}>
        <Link to="/staff/agency/days" className="btn-sm" data-tour="agency-days-link">Days</Link>
        {owner && anyLine && !setup && <Link to="/staff/agency/lines" className="btn-sm" data-tour="agency-lines-link">Banks and networks</Link>}
      </PageTitle>
      <NeedsInternet what="Counting" />
      <Problem error={lines.error ?? now.error ?? before.error} />
      {setup && <LinesEditor first onAdded={() => setSettingUp(true)} onStart={() => setSettingUp(false)} />}
      {!owner && settled && !hasLines && <EmptyState text="The owner has not added a bank or mobile money network yet." />}
      {counting && !branch && <EmptyState text="Choose a branch at the top to count its cash and floats." />}
      {day && counting && <DayNow key={`${day.business_date}-${day.state}`} day={day} today={today} owner={owner} />}
      {yesterday && day && counting && <button type="button" className="btn btn-ghost" onClick={() => setSkipYesterday(true)}>Leave it Not closed and start today</button>}
      {counting && <p className="hint agency-apart">{APART}</p>}
    </main>
  );
}

export const Route = createLazyRoute('/staff/agency')({ component: AgencyToday });
