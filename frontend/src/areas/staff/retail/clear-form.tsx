import { useState, type ReactNode } from 'react';
import { Answers } from '../../../app/ui/ActionBar';
import { showDate } from '../../../app/ui/PeriodPicker';
import { ListRow } from '../../../app/ui/ListRow';
import { SENT_EARLIER, sentOn, sentTooLongAgo } from '../../../api/sent-keys';
import { KEY_REUSED_CODE, SETTLED_WORDS, entryStateWords, mayBeRecorded, serverHasWords } from '../../../offline/entry-state';
import { BeingChanged, LookFirst } from '../../../offline/being-changed';
import { carriesDay } from '../../../offline/entries';
import { mayForget } from '../../../offline/keep-entry';
import { useOffline, useOutbox } from '../../../offline/offline-context';
import { beingChanged, type OutboxItem } from '../../../offline/outbox';
import { Amounts } from '../../../components/Amounts';
import { icons } from '../../../components/icons';
import { sentEarlierWords, whatItIs } from './entry-nouns';
import { forgetSentEarlier, formNameOf, sentEarlierBy } from './idempotency';
import type { SentEarlier as Earlier } from '../../../app/tab-work';

/** What the outbox holds under a form's key (issue #1734). Not while the form itself waits for its answer. */
export function useHeldInOutbox(key: string): OutboxItem | undefined {
  const { items, formHeld } = useOutbox();
  return items.find((i) => i.id === key && i.state !== 'discarded' && !formHeld?.includes(i.id));
}

/** What a form and its parts need to know of the entry it holds. A form gives the same to {@link SentEarlier}, {@link SaveButton} and {@link UnsureEntry}. */
export interface EntryOf {
  save: { isPending: boolean; error: unknown };
  /** The form's Idempotency-Key. */
  formKey: string;
  /** The key the entry goes under, where that is not the form's own (a list of items). */
  heldKey?: string;
  onClear: () => void;
  /** What the button to a new entry says. */
  children?: string;
}

/** What to say of what went under `key` once it can only be checked: how it was settled, where the outbox knows that, else what it was and when. */
function useCheckWords(key: string, form: string | undefined): { words: string; settled: boolean } {
  const how = useOutbox().settled?.[key];
  return { words: how ? SETTLED_WORDS[how] : sentEarlierWords(form, sentOn(key)), settled: how !== undefined };
}

const maySendAgain = (held: OutboxItem | undefined): held is OutboxItem & { state: 'failed' } => held?.state === 'failed' && held.error?.code !== KEY_REUSED_CODE && !beingChanged(held);

function SendAgain({ held, main = false }: { held: OutboxItem; main?: boolean }) {
  const offline = useOffline();
  return <button type="button" className={main ? 'rt-primary' : undefined} onClick={() => void offline?.engine.sendAgain(held.id)}>Send again</button>;
}

/** How an entry of the outbox stands there, with what it is. */
function HeldWords({ held }: { held: OutboxItem }) {
  const what = whatItIs(held);
  const state = entryStateWords(held);
  if (held.state === 'failed' || held.state === 'held') return <><p><strong><Amounts>{what}</Amounts></strong></p><p role="status"><Amounts>{state}</Amounts></p></>;
  const words = held.state === 'sent' ? `${what} is sent.${state.replace(/^Sent\./, '')}${serverHasWords(held)}`
    : held.state === 'sending' ? `${what} is being sent.`
      : held.attempts > 0 && held.error ? `${what} is waiting to be sent again: ${held.error.message}` : `${what} is waiting to be sent.`;
  return <p role="status"><Amounts>{words}</Amounts></p>;
}

/** The tinted box of a note: a warning while a person has to look, else only to know. */
function NoteBox({ held, children }: { held?: OutboxItem; children: ReactNode }) {
  if (held && held.state !== 'failed') return <div className="alert alert-info stack entry-note" data-testid="maybe-saved">{children}</div>;
  return (
    <div className="alert alert-warning entry-warning" data-testid="maybe-saved">
      <span className="entry-warning-icon" aria-hidden="true">{icons.error}</span>
      <div className="stack">{children}</div>
    </div>
  );
}

/** Before what was typed is thrown away. `reused`: the server said the first one under the key is saved and this one is not. */
function ClearQuestion({ reused = false, onYes, onNo }: { reused?: boolean; onYes: () => void; onNo: () => void }) {
  return (
    <div role="alert" className="stack" data-testid="confirm-clear">
      <p>{reused ? 'The first one is saved. If you enter the same one again, it is recorded twice. Clear this and start a new one?' : 'Look first whether it was saved. If it was, and you enter it again, it is recorded twice. Clear it and start a new one?'}</p>
      <Answers>
        <button type="button" className="btn-danger" onClick={onYes}>Clear it</button>
        <button type="button" onClick={onNo}>Keep it</button>
      </Answers>
    </div>
  );
}

/** Before a note goes. Nothing that was typed goes with it. */
function NoteQuestion({ main = false, onYes, onNo }: { main?: boolean; onYes: () => void; onNo: () => void }) {
  return (
    <div role="alert" className="stack" data-testid="confirm-note">
      <p>Have you checked it?</p>
      <Answers>
        <button type="button" className={main ? 'btn-primary' : undefined} onClick={onYes}>Yes, remove this note</button>
        <button type="button" onClick={onNo}>Keep it</button>
      </Answers>
    </div>
  );
}

/**
 * What a money form says beside Save while what was sent from it may be recorded (issue #1571), and the way to a new entry, which asks first as Sell
 * does. Nothing while the outbox has it (issue #1734): the top of the form says that, {@link SentEarlier}.
 */
export function MaybeSaved({ onClear, sentKey, error, row = false, reused = false, note, children = 'Start again' }: {
  onClear: () => void;
  /** The key it went out under: too old to be sent again, it is only to be checked (issue #1734). */
  sentKey: string;
  /** What the form shows of the last try, so nothing is said twice. */
  error?: unknown;
  row?: boolean;
  /** The server said the first entry under the key was saved and this one was not: the form's error says it, so here only the way on. */
  reused?: boolean;
  /** One more thing to know before it is sent again. */
  note?: string;
  children?: string;
}) {
  const [asking, setAsking] = useState(false);
  const held = useHeldInOutbox(sentKey);
  const check = useCheckWords(sentKey, formNameOf(sentKey));
  if (held) return null;
  const old = check.settled || sentTooLongAgo(sentKey);
  const said = reused || (error as { code?: string } | null | undefined)?.code === SENT_EARLIER;
  const way = asking ? <ClearQuestion reused={reused} onYes={() => { setAsking(false); onClear(); }} onNo={() => setAsking(false)} />
    : row ? <ListRow title={children} tone="danger" chevron={false} onClick={() => setAsking(true)} />
      : <button type="button" onClick={() => setAsking(true)}>{children}</button>;
  if (asking || (old && !said)) return <NoteBox>{old && !said && <p role="status">{check.words}</p>}{way}</NoteBox>;
  return (
    <div className="stack" data-testid="maybe-saved">
      {!said && <p className="hint" role="status">This may already be saved. Send it again to check: it is never saved twice.{note && ` ${note}`}</p>}
      {way}
    </div>
  );
}

/** The notes of what went from the form of `formKey` more than 6 days ago with no answer, and the way to forget one. */
export function useSentEarlier(formKey: string): { notes: Earlier[]; forget: (note: Earlier) => void } {
  const [, again] = useState(0);
  // Drawn again when the outbox sends one of them.
  useOutbox();
  return { notes: sentEarlierBy(formKey), forget: (n) => { forgetSentEarlier(n); again((x) => x + 1); } };
}

/** One note, until the person has looked. What was typed for it is gone from the phone, and the form is free: what is typed there is an entry of its own. */
function Note({ note, onForget }: { note: Earlier; onForget: () => void }) {
  const [asking, setAsking] = useState(false);
  const held = useHeldInOutbox(note.key);
  const check = useCheckWords(note.key, note.form);
  // The outbox sends it by itself, so there is nothing to check.
  const goes = held !== undefined && held.state !== 'failed';
  return (
    <NoteBox held={held}>
      {held ? <HeldWords held={held} /> : <p role="status">{check.words}</p>}
      {maySendAgain(held) && <SendAgain held={held} />}
      {asking ? <NoteQuestion onYes={onForget} onNo={() => setAsking(false)} /> : <button type="button" onClick={() => (goes ? onForget() : setAsking(true))}>Remove this note</button>}
    </NoteBox>
  );
}

/**
 * At the top of every form that keeps its draft and key (issue #1734), so nobody enters again what went already: the notes of what went more than 6 days
 * ago, that its entry may be recorded already ({@link LookFirst}), that it changes an entry which waits on the phone (issue #1741), and, with `onClear`, how the entry of this form stands in the outbox. Send again of one that was given up: {@link SaveButton}.
 */
export function SentEarlier({ formKey, heldKey = formKey, save, onClear, changeNote, children = 'Start again' }: Partial<EntryOf> & { formKey: string; /** What else a change of an entry that waits does. */ changeNote?: ReactNode }) {
  const { notes, forget } = useSentEarlier(formKey);
  const held = useHeldInOutbox(heldKey);
  const [asking, setAsking] = useState(false);
  return (
    <>
      {notes.map((n) => <Note key={n.key} note={n} onForget={() => forget(n)} />)}
      <LookFirst formKey={formKey} />
      {!save?.isPending && <BeingChanged formKey={heldKey} note={changeNote} />}
      {held && onClear && !save?.isPending && (
        <NoteBox held={held}>
          <HeldWords held={held} />
          {maySendAgain(held) && !mayBeRecorded(held) && <SendAgain held={held} />}
          {asking
            ? <ClearQuestion reused={held.error?.code === KEY_REUSED_CODE} onYes={() => { setAsking(false); onClear(); }} onNo={() => setAsking(false)} />
            : <button type="button" onClick={() => (held.state === 'failed' ? setAsking(true) : onClear())}>{children}</button>}
        </NoteBox>
      )}
    </>
  );
}

/**
 * The main button of a form the outbox can hold: `button`, its Save. When the outbox gave its entry up, Save would only send the same one again, so then it
 * is Send again, until the person starts a new entry. One that was refused for certain can be put right in the form, so it keeps Save.
 */
export function SaveButton({ formKey, heldKey = formKey, save, button }: EntryOf & { button: ReactNode }) {
  const held = useHeldInOutbox(heldKey);
  return held && !save.isPending && mayBeRecorded(held) ? <SendAgain held={held} main /> : <>{button}</>;
}

/**
 * All that Sell shows while an earlier sale has to be looked for, or the outbox has the one of this form (issue #1734). One question at most, however
 * many notes there are: a cashier with a queue sells again in two taps.
 */
export function SaleFirst({ notes, held, forget, onClear }: { notes: Earlier[]; held?: OutboxItem; forget: (note: Earlier) => void; onClear: () => void }) {
  const { items } = useOutbox();
  const [asking, setAsking] = useState(false);
  const shown = [...notes.map((note) => ({ key: note.key, note, held: items.find((i) => i.id === note.key && i.state !== 'discarded') })), ...(held ? [{ key: held.id, note: undefined, held }] : [])];
  const failed = shown.map((s) => s.held).filter(maySendAgain);
  const start = () => { notes.forEach(forget); if (held) onClear(); };
  // What the outbox sends by itself needs no question.
  const looks = shown.some((s) => !s.held || s.held.state === 'failed');
  // Asked in the box of the last one, under what it is about.
  const question = !asking ? null : held?.state === 'failed'
    ? <ClearQuestion reused={held.error?.code === KEY_REUSED_CODE} onYes={start} onNo={() => setAsking(false)} />
    : <NoteQuestion main onYes={start} onNo={() => setAsking(false)} />;
  return (
    <div className="stack" data-testid="sale-first">
      {shown.map((s, i) => (
        <NoteBox key={s.key} held={s.held}>
          {s.held ? <HeldWords held={s.held} /> : <p role="status">{sentEarlierWords(s.note?.form, sentOn(s.key))}</p>}
          {failed.length > 1 && maySendAgain(s.held) && <SendAgain held={s.held} />}
          {i === shown.length - 1 && question}
        </NoteBox>
      ))}
      {!asking && (
        <>
          {failed.length === 1 && <SendAgain held={failed[0]!} main />}
          <button type="button" className={failed.length === 1 ? 'btn-block' : 'rt-primary'} onClick={() => (looks ? setAsking(true) : start())}>Start a new sale</button>
        </>
      )}
    </div>
  );
}

const wasReused = (error: unknown): boolean => (error as { code?: string } | null)?.code === 'idempotency_key_reused';

/**
 * The day an unsure entry of an earlier day (`day`, as the form holds it) is recorded on, should the first try not have been saved. The server
 * dates one with no day in it itself, and one sent from the phone (`offline`) also when its day has no reason (OfflineEntry.unlessChosen).
 * With no internet the form does not show the day, so there an earlier one is said too.
 */
export function dayNote(body: object, day: string, today: string, offline: boolean, field = 'business_date'): string | undefined {
  if (day >= today) return undefined;
  const chosen = (body as Record<string, unknown>)[field];
  // The same rule as what the phone sends (carriesDay), so the note and the day booked agree (review of PR 1885).
  if (typeof chosen !== 'string' || chosen === '' || (offline && !carriesDay(body as Record<string, unknown>))) return 'If it was not saved before, it is recorded for today.';
  return offline ? `It is for ${showDate(chosen)}.` : undefined;
}

/**
 * For a money form with no Clear of its own (issue #1576): nothing while nothing is unsure; else that this may already be saved, and the way
 * to a new entry. Without it a second, genuine entry of the same amount goes under the old key, is answered with the first one and is lost.
 * A key the server says was used for another entry saves nothing more, so then the way to a new entry is there too.
 */
export function UnsureEntry({ save, formKey, onClear, note, children = 'Start again' }: EntryOf & { note?: string }) {
  if (!wasReused(save.error) && mayForget(save.error, formKey)) return null;
  return <ClearForm save={save} formKey={formKey} onClear={onClear} note={note}>{children}</ClearForm>;
}

/**
 * The button that empties a money form and starts a new entry. While what was sent may be recorded it asks first (issue #1571): the same
 * entry typed again would be a new one, and recorded twice. Sending the form again asks the server under the same key.
 */
export function ClearForm({ save, formKey, onClear, row = false, className, note, children = 'Clear this form' }: {
  save: { isPending: boolean; error: unknown };
  /** The form's Idempotency-Key. */
  formKey: string;
  onClear: () => void;
  /** Drawn as one of the rows of the form (issue #1502). */
  row?: boolean;
  className?: string;
  note?: string;
  children?: string;
}) {
  // What the outbox has is said at the top, with the way to a new entry.
  if (useHeldInOutbox(formKey) || save.isPending) return null;
  // The first entry is there, so the same one typed again would be recorded twice: it asks here too.
  const reused = wasReused(save.error);
  if (reused || !mayForget(save.error, formKey)) return <MaybeSaved row={row} sentKey={formKey} error={save.error} onClear={onClear} reused={reused} note={note}>{children}</MaybeSaved>;
  if (row) return <ListRow title={children} tone="danger" chevron={false} onClick={onClear} />;
  return <button type="button" className={className} onClick={onClear}>{children}</button>;
}
