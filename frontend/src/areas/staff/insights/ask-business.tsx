import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { ASK_OFFLINE, AskStopped, askBusiness, type AskAnswer, type AskLine, type AskLink, type AskQuestion, type AskStatus, type AskTable } from '../../../api/ask-business';
import { askOffered } from '../../../api/ask-offered';
import { businessToday, businessZone } from '../../../api/retail';
import { branchFilter } from '../../../auth/branch';
import { icons } from '../../../components/icons';
import { BusyButton } from '../../../app/ui/BusyButton';
import { Field } from '../../../app/ui/Field';
import { RowChevron } from '../../../app/ui/ListRow';
import { useOptionalStaff } from '../context';
import { CallButton } from '../lending/loan-top';
import { useUnderTheBars } from '../retail/under-the-bars';
import { Reach } from '../../../offline/not-the-internet';

// Ask your business (issue #1393, ADR-220), at the top of Home and on the Insights page of a lender: a box, a few questions this
// business's own records can answer now, and the answers under it, the newest first: the main figure large, then short lines, each
// with the loan or screen it speaks of one tap away. The server writes every sentence from the records; the AI only chooses among
// them. The answers follow the branch chosen at the top, and say what they are about.
//
// Answers and the conversation stay in the app's memory while the person opens a loan and comes back (ADR-159), each with the time
// it was given, until the end of the business day or a tap on Clear. They are never written to the phone, belong to the person who
// asked, and go when the session ends or somebody else signs in (session.ts). Leaving the page while an answer is coming closes the request, and the server
// stops.

export const ASK_STATUS_KEY = ['advisor', 'ask'] as const;
const KEPT_KEY = 'ask-answers';

/** Whether a person may ask now, and what the answers are about under the branch chosen at the top. */
export function useAskStatus(enabled = true) {
  const branchId = branchFilter(useOptionalStaff()?.branch ?? null)?.[0];
  const status = useQuery({
    queryKey: [...ASK_STATUS_KEY, branchId ?? 'all'],
    queryFn: async () => {
      const s = await askBusiness.status(branchId);
      askOffered(s.reason !== 'off');
      return s;
    },
    staleTime: 5 * 60_000,
    // A new day opens the box again though the app stayed open all night.
    refetchInterval: 10 * 60_000,
    // Another branch at the top changes what the answers are about, not whether one may ask: the box stays meanwhile.
    placeholderData: keepPreviousData,
    retry: false,
    enabled,
  });
  return { status, branchId };
}

type Target = { to: string; params?: Record<string, string>; search?: Record<string, string>; label: string };

/** The late loans as the Insights page lists them, of the branch and officer the line counted. */
function lateRows(link: AskLink): string {
  const filter = { ...(link.branch_id ? { branchIds: [link.branch_id] } : {}), ...(link.officer_id ? { officerId: link.officer_id } : {}) };
  return JSON.stringify({ target: { table: 'arrears', params: { min_dpd: '1' }, title: 'Late loans' }, filter });
}

/** The screen behind a link, and what its button says. */
export function targetOf(link: AskLink | null | undefined): Target | null {
  if (!link) return null;
  switch (link.screen) {
    case 'loan':
      return link.id ? { to: '/staff/lending/loans/$loanId', params: { loanId: link.id }, label: 'Open the loan' } : null;
    case 'member':
      return link.id ? { to: '/staff/lending/members/$memberId', params: { memberId: link.id }, label: 'Open the member' } : null;
    case 'members':
      return { to: '/staff/lending/members', label: 'Open the members' };
    case 'loans':
      return { to: '/staff/lending', label: 'Open the loans' };
    case 'late':
      return { to: '/staff/insights', search: { rows: lateRows(link) }, label: 'See the late loans' };
    case 'performance':
      return { to: '/staff/lending/performance', label: 'Open How my lending is doing' };
    case 'investments':
      return { to: '/staff/lending/investments/maturities', label: 'Open investments' };
    case 'reports':
      return { to: '/staff/reports', label: 'Open Reports' };
    case 'help':
      return { to: '/staff/help', label: 'Open How do I...?' };
    default:
      return { to: '/staff/insights', label: 'Open Insights' };
  }
}

/** On the Insights page a link to it goes nowhere, so it is not drawn. */
const OnInsights = createContext(false);

function Go({ link, open = false, children }: { link: AskLink | null | undefined; open?: boolean; children?: ReactNode }) {
  const here = useContext(OnInsights);
  const target = targetOf(link);
  if (!target || (here && link?.screen === 'insights')) return children ? <span className="ask-row">{children}</span> : null;
  return (
    <Link className={children ? 'ask-row' : 'link-row'} to={target.to as never} params={target.params as never} search={target.search as never}>
      <span>{children ?? target.label}</span>
      {open ? <span className="ask-open">Open</span> : <RowChevron />}
    </Link>
  );
}

/** Copies a message the person may send. A phone that will not copy it says so, and the words stand above the button. */
function Copy({ words }: { words: string }) {
  const [said, setSaid] = useState<string | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(words);
      setSaid('Copied. Paste it into a message.');
    } catch {
      setSaid('Your phone would not copy it. Press and hold the words above, then choose Copy.');
    }
  };
  return (
    <div className="ask-copy">
      <button type="button" className="btn-ghost btn-sm" onClick={() => void copy()}>Copy the message</button>
      <span className="hint" role="status">{said}</span>
    </div>
  );
}

/** How the table stands on a phone, by its longest amount: the widths each way holds are worked out in surfaces.css. */
export function sidesClass(table: AskTable): string {
  const longest = Math.max(0, ...table.rows.flatMap((row) => row.amounts.map((amount) => amount.length)));
  if (table.heads.length > 2) return longest > 11 ? 'ask-sides ask-sides-lines' : 'ask-sides ask-sides-under ask-sides-three';
  if (longest <= 11) return 'ask-sides';
  return longest > 13 ? 'ask-sides ask-sides-under ask-sides-long' : 'ask-sides ask-sides-under';
}

/** Periods or branches side by side: what a column is of stands once, and its amounts whole and on the right under it. */
function Sides({ table, title }: { table: AskTable; title: string }) {
  return (
    <table className={sidesClass(table)} aria-label={title}>
      <thead>
        <tr>
          <th scope="col">{table.currency}</th>
          {table.heads.map((head) => <th key={head} scope="col">{head}</th>)}
        </tr>
      </thead>
      <tbody>
        {table.rows.map((row) => (
          <tr key={row.label}>
            <th scope="row">{row.label}</th>
            {row.amounts.map((amount, i) => <td key={table.heads[i]} data-of={table.heads[i]}>{amount}</td>)}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** A sentence that speaks of a loan or a screen is itself the way there: the whole line is the target, with its chevron. */
function Line({ line }: { line: AskLine }) {
  return (
    <div className="ask-line">
      {line.rows.length === 0 && !line.copy && !line.table && targetOf(line.link) ? <Go link={line.link}>{line.text}</Go> : <p>{line.text}</p>}
      {line.copy && <Copy words={line.copy} />}
      {line.table && <Sides table={line.table} title={line.text} />}
      {line.rows.length > 0 && (
        <ul className="ask-rows">
          {line.rows.map((row, i) => (
            <li key={`${i} ${row.text}`} className={row.call ? 'ask-callable' : undefined}>
              <Go link={row.link} open={line.call && !row.call}>{row.text}</Go>
              {/* The number comes only to a person who may see it (lending.members.contact in the loan's branch). */}
              {row.call && <CallButton phone={row.call.phone} name={row.call.name} compact />}
            </li>
          ))}
        </ul>
      )}
      {line.table && <Go link={line.link} />}
    </div>
  );
}

/** "UGX 910,000 late", the amount large and the rest beside it. */
function Figure({ text }: { text: string }) {
  const m = /^([A-Z]{3}) ([\d,.]+) (.+)$/.exec(text);
  if (!m) return <p className="ask-figure">{text}</p>;
  return (
    <p className="ask-figure">
      <span className="ask-figure-small">{m[1]}</span> <strong>{m[2]}</strong> <span className="ask-figure-small">{m[3]}</span>
    </p>
  );
}

/** How long "This answer is wrong" may be taken back before it is sent. */
export const UNDO_MS = 6_000;

/**
 * Marks an answer as wrong: kept as a mark with what was looked up, never the question or the answer. It is sent only after a few
 * seconds, so that a tap meant for something else can be undone; the person who leaves before that meant it.
 */
function Wrong({ questionId, disabled }: { questionId: string; disabled: boolean }) {
  // toast-exempt: success note: the thank you line under the answer says it was noted
  const wrong = useMutation({ meta: { what: 'Your note that the answer was wrong' }, mutationFn: () => askBusiness.wrong(questionId) });
  const [marked, setMarked] = useState(false);
  const unsent = useRef(false);
  unsent.current = marked && wrong.isIdle;
  const { mutate } = wrong;
  useEffect(() => {
    if (!marked) return;
    const soon = setTimeout(() => mutate(), UNDO_MS);
    return () => clearTimeout(soon);
  }, [marked, mutate]);
  useEffect(() => {
    // Closed or put away: it said "Marked as wrong", so it is sent now.
    const away = () => {
      if (document.visibilityState !== 'hidden' || !unsent.current) return;
      unsent.current = false;
      mutate();
    };
    const closed = () => {
      if (!unsent.current) return;
      unsent.current = false;
      void askBusiness.wrong(questionId).catch(() => undefined);
    };
    document.addEventListener('visibilitychange', away);
    window.addEventListener('pagehide', closed);
    return () => {
      document.removeEventListener('visibilitychange', away);
      window.removeEventListener('pagehide', closed);
      closed();
    };
  }, [questionId, mutate]);
  // The button that was pressed goes away: the focus goes to the one in its place, never to the top of the page.
  const place = useRef<HTMLDivElement>(null);
  const pressed = useRef(false);
  const shows = wrong.isSuccess ? 'said' : marked && wrong.isIdle ? 'undo' : 'mark';
  useEffect(() => {
    if (!pressed.current || (document.activeElement && document.activeElement !== document.body)) return;
    (place.current?.querySelector('button') ?? place.current)?.focus({ preventScroll: true });
  }, [shows]);
  return <div ref={place} className="ask-wrong" tabIndex={-1}>{state()}</div>;

  function state() {
    if (wrong.isSuccess) {
      return (
        <p className="hint" role="status">
          {wrong.data ? 'Thank you. We have noted that this answer is wrong and will look at how it was found.' : 'We could not mark this answer. Ask again and mark the new one.'}
        </p>
      );
    }
    if (marked && wrong.isIdle) {
      return (
        <div className="ask-undo">
          <span role="status">Marked as wrong.</span>
          <button type="button" className="btn-ghost btn-sm" onClick={() => setMarked(false)}>Undo</button>
        </div>
      );
    }
    return (
      <>
        <BusyButton type="button" className="btn-ghost btn-sm" busy={wrong.isPending} disabled={disabled} onClick={() => { pressed.current = true; if (wrong.isError) wrong.mutate(); else setMarked(true); }}>This answer is wrong</BusyButton>
        {wrong.isError && <p role="alert" className="alert alert-danger">{wrong.error instanceof Error ? wrong.error.message : 'Could not send that. Try again in a moment.'}</p>}
      </>
    );
  }
}

const sentence = (question: string) => question.charAt(0).toUpperCase() + question.slice(1);

/**
 * One answer as it is drawn; apart from the box so it can be rendered with a fixed answer.
 *
 * @param asking another question runs: what would ask or mark something stays in its place, switched off
 */
export function AskAnswerView({ question, answer, at, asking = false, onChoose, onAgain }: { question: string; answer: AskAnswer; at?: string; asking?: boolean; onChoose?: (word: string, id: string) => void; onAgain?: () => void }) {
  const lines = answer.lines;
  const failed = answer.kind === 'failed' || (answer.kind === 'refused' && answer.reason === 'unavailable');
  return (
    <article className="ask-answer" aria-label={`Answer to: ${question}`}>
      <h3 className="ask-question" tabIndex={-1}>
        {sentence(question)}
        {(answer.covers || at) && <span className="ask-covers">{[answer.covers, at && `asked at ${at}`].filter(Boolean).join(', ')}</span>}
      </h3>
      {answer.figure && <Figure text={answer.figure} />}
      {answer.before && <p>{answer.before}</p>}
      {answer.before && <Go link={answer.link} />}
      {failed && onAgain && <button type="button" /* busy-exempt: another question runs */ className="btn-ghost btn-sm" disabled={asking} onClick={onAgain}>Try again</button>}
      {answer.choice && (
        <ul className="ask-rows">
          {answer.choice.options.map((o) => (
            <li key={o.id}>
              <button type="button" /* busy-exempt: another question runs */ className="ask-row" disabled={asking} onClick={() => onChoose?.(answer.choice?.word ?? '', o.id)}>
                <span>{o.name}<span className="hint"> {o.detail}</span></span>
                <RowChevron />
              </button>
            </li>
          ))}
        </ul>
      )}
      {lines.map((line, i) => <Line key={`${i} ${line.text}`} line={line} />)}
      {answer.after && <p>{answer.after}</p>}
      {answer.after && <Go link={answer.link} />}
      {answer.step && (targetOf(answer.step.link)
        ? <div className="ask-step"><Go link={answer.step.link}>{answer.step.text}</Go></div>
        : <p>{answer.step.text}</p>)}
      {answer.notes.map((note) => <p key={note} className="hint">{note}</p>)}
      {answer.question_id && <Wrong questionId={answer.question_id} disabled={asking} />}
    </article>
  );
}

/** What has been looked at, each with a tick, and what goes on now. */
export interface AskWorkDone {
  now: string;
  done: string[];
}

/** What goes on now stands on top with Stop, and what is finished under it, in room kept for it: nothing on the screen moves as it grows. */
export function AskWorkView({ work, onStop }: { work: AskWorkDone; onStop?: () => void }) {
  return (
    <div className="ask-work">
      <div className="ask-work-now">
        <span className="ask-work-mark" aria-hidden="true"><span className="busy-spinner" /></span>
        <span>{`${work.now}...`}</span>
        {onStop && <button type="button" className="btn-ghost btn-sm" onClick={onStop}>Stop</button>}
      </div>
      <p className="visually-hidden" role="status">{work.now}</p>
      <ul>
        {work.done.map((text) => (
          <li key={text} className="ask-work-done"><span className="ask-work-mark" aria-hidden="true">{icons.check}</span>{text}</li>
        ))}
      </ul>
    </div>
  );
}

function Tap({ questions, label, asking, onAsk }: { questions: string[]; label: string; asking: boolean; onAsk: (question: string) => void }) {
  return (
    <ul className="ask-examples" aria-label={label}>
      {questions.map((q) => (
        <li key={q}><button type="button" /* busy-exempt: another question runs */ className="btn-ghost btn-sm" disabled={asking} onClick={() => onAsk(q)}>{q}</button></li>
      ))}
    </ul>
  );
}

interface Turn {
  /** When it was answered, in milliseconds */
  key: number;
  /** The business day it was answered on */
  day: string;
  question: string;
  answer: AskAnswer;
}

interface Kept {
  turns: Turn[];
  /** A question typed, or sent and not answered, when the person left the page */
  draft: string;
}

const NOTHING: Kept = { turns: [], draft: '' };

const clock = (at: number) => new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: businessZone() });

/** After the page has gone to another place a second tap of the same finger is meant for what stood there before. */
const SETTLE_MS = 700;

/** Answers kept on the screen; older ones have been read. */
const KEPT = 5;

const START: AskWorkDone = { now: 'Sending your question', done: [] };

/**
 * The box; draws nothing where the business may not use it.
 *
 * @param place home stands as one line until the person goes to it; insights shows the questions to begin with at once
 */
export function AskBusiness({ place = 'insights' }: { place?: 'home' | 'insights' }) {
  const box = <AskBox place={place} />;
  return place === 'home' ? <HomePlace>{box}</HomePlace> : box;
}

/** Home's cards stand in a grid, where a card that draws nothing must take no room. */
function HomePlace({ children }: { children: ReactNode }) {
  return <div className="home-advisor ask-home-place">{children}</div>;
}

function AskBox({ place }: { place: 'home' | 'insights' }) {
  const client = useQueryClient();
  const { status, branchId } = useAskStatus();
  // An answer stops under the top bar, however tall the bar is on this phone.
  useUnderTheBars();
  const statusKey = [...ASK_STATUS_KEY, branchId ?? 'all'];
  // In memory only, of this person alone, and still there when they come back from the loan they opened.
  const person = useOptionalStaff()?.me?.user_id ?? 'nobody';
  const keptKey = ['advisor', KEPT_KEY, person];
  const kept = useQuery<Kept>({ queryKey: keptKey, queryFn: () => client.getQueryData<Kept>(keptKey) ?? NOTHING, initialData: NOTHING, enabled: false, staleTime: Infinity, gcTime: Infinity });
  const keep = (change: (before: Kept) => Kept) => client.setQueryData<Kept>(keptKey, (before) => change(before ?? NOTHING));
  // "From your records now" was said of that day.
  const today = businessToday();
  const turns = kept.data.turns.filter((t) => t.day === today);
  const [text, setText] = useState(kept.data.draft);
  const [tried, setTried] = useState(false);
  const [opened, setOpened] = useState(place !== 'home');
  const [work, setWork] = useState<AskWorkDone>(START);
  const running = useRef<AbortController | null>(null);
  const answers = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLFormElement>(null);
  // The answer that has just come, until it has been gone to.
  const arrived = useRef<number | null>(null);
  // What to put back in the box if the person leaves now: the question on its way, else what is typed.
  const asking = useRef<string | null>(null);
  const draft = useRef(text);
  draft.current = asking.current ?? text;
  const leave = useRef(() => {});
  leave.current = () => {
    running.current?.abort();
    const left = draft.current;
    const now = client.getQueryData<Kept>(keptKey);
    // Cleared with the session: nothing of this person is written back.
    if (now && left !== now.draft) keep((before) => ({ ...before, draft: left }));
  };
  useEffect(() => () => leave.current(), []);

  // toast-exempt: saves nothing: a question only reads, and the answer shows under the box
  const ask = useMutation({
    mutationFn: async (body: AskQuestion) => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new Error(ASK_OFFLINE);
      const abort = new AbortController();
      running.current = abort;
      setWork(START);
      asking.current = body.question;
      return askBusiness.ask(body, (w) => setWork((before) => ({ now: w.text ?? before.now, done: w.done && !before.done.includes(w.done) ? [...before.done, w.done] : before.done })), abort.signal);
    },
    onSuccess: (answer, body) => {
      asking.current = null;
      const at = Date.now();
      arrived.current = at;
      keep((before) => ({ draft: '', turns: [{ key: at, day: businessToday(), question: body.question, answer }, ...before.turns.filter((t) => t.day === businessToday() && !t.answer.choice)].slice(0, KEPT) }));
      // How many are left, and whether the day is used up, are the server's to say: this answer's word until it is asked again.
      client.setQueryData<AskStatus>(statusKey, (now) => (now ? { ...now, left: answer.left, used: (now.used ?? 0) + Math.max(0, now.left - answer.left), ...(answer.kind === 'refused' && answer.reason === 'daily_limit' ? { on: false, reason: 'daily_limit', text: answer.before } : {}) } : now));
    },
    // The question goes back into the box, unless something else has been typed there since.
    onError: (_, body) => {
      asking.current = null;
      setText((now) => now || body.question);
    },
  });

  // To the answer, for the eye and for a screen reader, unless the person is typing the next question already. Once it is drawn, and
  // not a moment after it came: on a slow phone the heading was not there yet, and the one before it was gone to, or none.
  const newest = turns[0]?.key;
  const waiting = ask.isPending;
  const settled = useRef(0);
  // To the line that says what goes on, before the next picture: tapped under a long answer, a question seemed to do nothing.
  useLayoutEffect(() => {
    if (!waiting) return;
    settled.current = Date.now() + SETTLE_MS;
    answers.current?.querySelector('.ask-work')?.scrollIntoView?.({ block: 'start' });
  }, [waiting]);
  // Stopped or failed: back to the box, where the question stands again with what went wrong.
  const gaveUp = ask.isError;
  useEffect(() => {
    if (!gaveUp) return;
    settled.current = Date.now() + SETTLE_MS;
    box.current?.scrollIntoView?.({ block: 'center' });
  }, [gaveUp]);
  const notYet = (e: MouseEvent) => {
    // A finger only: a key or a screen reader presses what it is on, wherever that has gone.
    const on = e.target as Element;
    if (e.detail === 0 || Date.now() >= settled.current || !answers.current?.contains(on)) return;
    // Stop is heard from the start.
    if (on.closest('.ask-work')) return;
    e.preventDefault();
    e.stopPropagation();
  };
  useEffect(() => {
    if (waiting || newest === undefined || arrived.current !== newest) return;
    arrived.current = null;
    settled.current = Date.now() + SETTLE_MS;
    if (box.current?.contains(document.activeElement) && document.activeElement?.tagName === 'INPUT') return;
    const heading = answers.current?.querySelector<HTMLElement>('.ask-question');
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView?.({ block: 'start' });
  }, [newest, waiting]);

  const s = status.data;
  const send = (question: string, chosen?: AskQuestion['chosen']) => {
    if (ask.isPending) return;
    setOpened(true);
    setTried(false);
    setText('');
    // Closes the phone's keyboard, so that what comes next is seen.
    (document.activeElement as HTMLElement | null)?.blur?.();
    ask.mutate({ question, conversation_id: turns[0]?.answer.conversation_id ?? undefined, chosen, branch_id: branchId });
  };

  if (!s) {
    // Not known yet, or not to be known: said only where it was offered before, so a business without it never sees the box.
    if ((!status.isError && status.fetchStatus !== 'paused') || !askOffered()) return null;
    return (
      <section className="card ask" aria-labelledby="ask-business">
        <h2 id="ask-business" className="card-title">Ask your business</h2>
        <p>{status.fetchStatus === 'paused' ? <Reach>You are offline. You can ask again when you are connected.</Reach> : 'Could not reach BMS to ask your business.'}</p>
        <button type="button" className="btn-ghost btn-sm" onClick={() => void status.refetch()}>Try again</button>
      </section>
    );
  }
  if (!s.on && s.reason === 'off') return null;

  const closed = s.on ? null : s.text;
  const left = s.left;
  const failure = ask.isError && !(ask.error instanceof AskStopped) ? (ask.error instanceof Error ? ask.error.message : null) : null;
  const empty = text.trim().length < 2;
  return (
    <OnInsights.Provider value={place === 'insights'}>
      <section className={`card ask ask-${place}`} aria-labelledby="ask-business" data-tour="ask-business" onClickCapture={notYet}>
        <h2 id="ask-business" className={place === 'home' && !closed ? 'visually-hidden' : 'card-title'}>Ask your business</h2>
        {closed && (
          <>
            <p>{closed}</p>
            {s.reason === 'unavailable' && <button type="button" className="btn-ghost btn-sm" onClick={() => void status.refetch()}>Try again</button>}
            <Go link={{ screen: 'insights' }} />
          </>
        )}
        {!closed && (
          <form
            ref={box}
            className="ask-form"
            onFocus={() => setOpened(true)}
            onSubmit={(e) => {
              e.preventDefault();
              if (empty) setTried(true);
              else send(text.trim());
            }}
          >
            <Field
              label={turns.length > 0 ? 'Ask a follow-up, or something new' : place === 'home' ? 'Ask your business' : 'Your question'}
              hint={s.covers && !status.isPlaceholderData ? `Answers are about: ${s.covers}` : undefined}
              value={text}
              maxLength={300}
              autoComplete="off"
              enterKeyHint="send"
              // Said only when Ask is tapped with nothing typed: sending empties the field and takes the focus from it.
              error={tried && empty ? 'Type your question, in your own words.' : null}
              showError={tried}
              onChange={(e) => {
                setText(e.target.value);
                setTried(false);
              }}
            />
            <BusyButton type="submit" className="rt-primary" busy={ask.isPending}>Ask</BusyButton>
          </form>
        )}
        {!closed && left <= 5 && left > 0 && <p className="hint">{left === 1 ? '1 question left today.' : `${left} questions left today.`}</p>}
        {failure && <p role="alert" className="alert alert-danger">{failure}</p>}
        {!closed && opened && turns.length === 0 && s.examples.length > 0 && <Tap questions={s.examples} label="Questions to begin with" asking={waiting} onAsk={send} />}
        <div ref={answers} className="ask-answers">
          {ask.isPending && <AskWorkView work={work} onStop={() => running.current?.abort()} />}
          {turns.map((t, i) => (
            <div key={t.key}>
              <AskAnswerView question={t.question} answer={t.answer} at={clock(t.key)} asking={waiting} onChoose={(word, id) => send(t.question, { word, id })} onAgain={i === 0 ? () => send(t.question) : undefined} />
              {i === 0 && !closed && (t.answer.next ?? []).length > 0 && <Tap questions={t.answer.next ?? []} label="Go on with" asking={waiting} onAsk={send} />}
            </div>
          ))}
          {turns.length > 0 && <button type="button" /* busy-exempt: another question runs */ className="btn-ghost btn-sm" disabled={waiting} onClick={() => keep(() => NOTHING)}>Clear the answers</button>}
        </div>
      </section>
    </OnInsights.Provider>
  );
}
