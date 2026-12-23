import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Amounts } from '../../components/Amounts';
import { BesideSave, keepMine } from './edit-form';

// A form that decides money or permission, changed by two people at once (issue #1436, ADR-221). What was typed stays, nothing of the
// other person's goes in without a word, and where both changed the same thing the two values stand beside Save, which waits for a choice.

const partId = (id: string, key?: string) => (key === undefined ? `${id}-choice` : `${id}-choice-${key}`);
/** Brings the choice, or one part of it, into view with the focus. */
export function showChoice(id: string, key?: string): void {
  const at = document.getElementById(partId(id, key));
  at?.scrollIntoView?.({ block: 'center' });
  at?.focus({ preventScroll: true });
}

/** `intro` says what happened; `taken` what the form now shows of theirs; `open` what still needs a choice, before the form is sent or saved. */
export function ClashPanel({ id, intro, verb, taken, open, onChoose }: {
  id: string;
  intro: ReactNode;
  verb: 'send' | 'save';
  taken: { key: string; words: string }[];
  open: { key: string; label: string; yours: string; theirs: string }[];
  onChoose: (key: string, theirs: boolean) => void;
}) {
  return (
    <BesideSave id={partId(id)}>
      <p>{intro}</p>
      {taken.length > 0 && (
        <>
          <p>The form now shows what they saved:</p>
          <ul>{taken.map((t) => <li key={t.key}><Amounts>{t.words}</Amounts></li>)}</ul>
        </>
      )}
      {open.map((c) => (
        <div key={c.key} id={partId(id, c.key)} tabIndex={-1} role="group" aria-label={`Choose what to ${verb}: ${c.label}`} className="stack">
          <p><strong>{c.label}</strong></p>
          <p><Amounts>{`You: ${c.yours}. Saved by someone else: ${c.theirs}.`}</Amounts></p>
          <p className="cluster">
            <button type="button" className="btn-sm" onClick={() => onChoose(c.key, false)}>Keep mine</button>
            <button type="button" className="btn-sm" onClick={() => onChoose(c.key, true)}>Use theirs</button>
          </p>
        </div>
      ))}
    </BesideSave>
  );
}

interface Moved<D> { was: D; now: D; clashes: (keyof D & string)[]; taken: (keyof D & string)[]; round: number }

/**
 * The clash of a short form, whose draft `D` has one key for each thing it decides. `value` is what a key means, so two ways to write
 * one value are the same. `saveId` is the button that goes on once every choice is made.
 */
export function useClash<D extends object>({ id, saveId, value, label, words }: {
  id: string;
  saveId: string;
  value: (key: keyof D & string, draft: D) => unknown;
  label: (key: keyof D & string) => string;
  words: (key: keyof D & string, draft: D) => string;
}) {
  type Key = keyof D & string;
  const [moved, setMoved] = useState<Moved<D> | null>(null);
  const [chose, setChose] = useState<readonly Key[]>([]);
  const same = (key: Key, a: D, b: D) => JSON.stringify(value(key, a)) === JSON.stringify(value(key, b));
  /** The keys that still need a choice: Save waits for them. Typing the same as theirs is a choice too. */
  const open = (draft: D): Key[] => (moved?.clashes ?? []).filter((key) => moved && !chose.includes(key) && !same(key, draft, moved.now));
  /** After a refused save: `was` as the form opened, `mine` as typed, `now` the newest. Gives the draft to go on with, over `now`. */
  const refuse = (was: D, mine: D, now: D): D => {
    const merged = keepMine(was, mine, now, (key, d) => value(key as Key, d));
    const clashes = merged.clashes as Key[];
    const untouched = (Object.keys(now) as Key[]).filter((key) => same(key, mine, was) && !same(key, now, was));
    setMoved((m) => ({ was, now, clashes, taken: untouched, round: (m?.round ?? 0) + 1 }));
    setChose([]);
    return { ...merged.draft, ...Object.fromEntries(clashes.map((key) => [key, mine[key]])) };
  };
  const clear = () => {
    setMoved(null);
    setChose([]);
  };
  // After a choice the focus goes to the next one, or to the button that goes on.
  const left = useRef<Key | undefined>(undefined);
  useEffect(() => {
    if (chose.length === 0) return;
    if (left.current !== undefined) showChoice(id, left.current);
    else document.getElementById(saveId)?.focus();
  }, [chose, id, saveId]);
  /** Over the button: what they saved, and each choice. `what` names the record; `onUse` puts theirs in the form. */
  const notice = (what: string, draft: D, onUse: (key: Key, value: D[Key]) => void): ReactNode => {
    const waiting = open(draft);
    left.current = waiting[0];
    if (!moved || (chose.length > 0 && waiting.length === 0 && moved.taken.length === 0)) return null;
    return (
      <ClashPanel key={moved.round} id={id} verb="save" intro={`Someone else changed ${what} while this form was open. Nothing of yours is saved yet, and what you put in is kept.`}
        taken={moved.taken.map((key) => ({ key, words: `${label(key)}: ${words(key, moved.now)} (it was: ${words(key, moved.was)})` }))}
        open={waiting.map((key) => ({ key, label: label(key), yours: words(key, draft), theirs: words(key, moved.now) }))}
        onChoose={(key, theirs) => {
          setChose((c) => [...c, key as Key]);
          if (theirs) onUse(key as Key, moved.now[key as Key]);
        }} />
    );
  };
  return { open, refuse, clear, notice };
}

/** Beside a held button: why, and the way back to the choice. */
export function HeldNote({ id }: { id: string }) {
  return (
    <>
      <span role="status">Someone else changed this too. Choose what to save first.</span>{' '}
      <button type="button" className="btn-sm" onClick={() => showChoice(id)}>Show the choice</button>
    </>
  );
}
