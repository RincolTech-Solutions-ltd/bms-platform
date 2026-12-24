import { useMutation } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { askFigures, type FiguresArea } from '../../../api/figures';
import { askBms } from '../../../api/help';
import { BusyButton } from '../../../app/ui/BusyButton';
import { SearchBox } from '../../../app/ui/SearchBox';
import type { LiveSearch } from '../../../app/ui/useLiveSearch';
import { AskAnswerCard, notFound, tooShortToAsk } from './ask';
import { FigureCard } from './ask-figures';

// The one question box of How do I...? (issue #1412, ADR-216). It used to be up to three: Ask BMS, the figures and the article
// search. Now the articles that match show under the box while a person types, on every phone and offline. While Ask BMS is on,
// Ask (or Enter) sends the same words to it; while the figures may be asked, Get the figure sends them there. One answer shows
// at a time, for the words that were sent.

/** The most characters of a question; the server takes no more. */
export const QUESTION_MAX = 300;


/**
 * `onAnswered` says which words the answer on show is for (null when there is none), so the page does not list the articles
 * twice; `onNotFound` whether Ask BMS said the help has no answer, with its own Ask us.
 */
export function QuestionBox({ search, count, example, ask, figures, screen, onAnswered, onNotFound }: {
  search: LiveSearch;
  /** How many articles match, undefined while nothing is typed. */
  count: number | undefined;
  /** A question this person's own articles answer, said under the empty box. */
  example: string | undefined;
  /** Whether Ask BMS can be asked now. */
  ask: boolean;
  /** Which figures can be asked about now, or null. */
  figures: FiguresArea | null;
  /** The screen the question is about, sent with it (issue #1242). */
  screen: string | null;
  onAnswered: (text: string | null) => void;
  onNotFound: (shown: boolean) => void;
}) {
  const [tried, setTried] = useState(false);
  // toast-exempt: saves nothing: asking a question saves nothing, the answer shows under the box
  const help = useMutation({ mutationFn: (q: string) => (screen ? askBms.ask(q, screen) : askBms.ask(q)) });
  // toast-exempt: saves nothing: asking a question saves nothing, the answer shows under the box
  const figure = useMutation({ mutationFn: (q: string) => askFigures.ask(figures ?? 'retail', q) });
  const text = search.text.trim();
  const tooShort = tooShortToAsk(text);
  const error = tried ? tooShort : null;
  const busy = help.isPending || figure.isPending;
  const { reset: resetHelp } = help;
  const { reset: resetFigure } = figure;

  // The phone went offline, or the switch went off: an answer from what is gone goes too, and with it its own Ask us (issue #611).
  useEffect(() => { if (!ask) resetHelp(); }, [ask, resetHelp]);
  useEffect(() => { if (figures === null) resetFigure(); }, [figures, resetFigure]);
  const missing = ask && help.data !== undefined && notFound(help.data);
  // Other words than the ones it was about: that line goes, and the page's own Ask us comes back.
  useEffect(() => { if (missing && text !== help.variables) resetHelp(); }, [missing, text, help.variables, resetHelp]);
  useEffect(() => { onNotFound(missing); }, [missing, onNotFound]);
  // Other words start a new search: the answer to the old ones goes (issue #1412). One that arrives after the words changed stays,
  // with the question it was for, until the next change.
  const latest = useRef({ help, figure });
  latest.current = { help, figure };
  useEffect(() => {
    for (const asked of [latest.current.help, latest.current.figure]) if (!asked.isPending && !asked.isIdle && asked.variables !== text) asked.reset();
  }, [text]);
  const about = help.data ? help.variables : figure.data ? figure.variables : undefined;
  const answered = (help.data !== undefined ? help.variables : undefined) ?? (figure.data?.source === 'figure' ? figure.variables : undefined) ?? null;
  useEffect(() => { onAnswered(answered); }, [answered, onAnswered]);

  const box = useRef<HTMLFormElement>(null);
  const send = (to: 'help' | 'figure') => {
    search.flush();
    setTried(true);
    if (busy) return;
    if (tooShort) {
      box.current?.querySelector('input')?.focus();
      return;
    }
    const [asked, other] = to === 'help' ? [help, figure] : [figure, help];
    other.reset();
    setTried(false);
    asked.mutate(text);
  };
  const failed = help.error ?? figure.error;
  return (
    <section className="stack help-question" aria-label="Your question">
      <form ref={box} role="search" data-tour="help-search" onSubmit={(e) => { e.preventDefault(); if (ask) send('help'); else search.flush(); }}>
        <SearchBox
          id="help-q" label="What do you want to do?" fetching={false} count={count} hint={figures !== null ? 'Say what you want to do, or ask about your figures.' : example} errorId={error ? 'help-q-error' : undefined}
          // Enter asks while there is somebody to ask; else it only settles the list, as every search box does.
          search={ask ? { ...search, inputProps: { ...search.inputProps, onKeyDown: (e) => { if (e.key !== 'Enter') search.inputProps.onKeyDown(e); } } } : search}
        />
        {error && <p id="help-q-error" role="alert" className="field-error">{error}</p>}
        {(ask || figures !== null) && (
          <div className="help-question-send">
            {ask && <BusyButton type="submit" className="rt-primary" busy={help.isPending}>Ask</BusyButton>}
            {figures !== null && <BusyButton type="button" className={ask ? 'btn-ghost' : 'rt-primary'} busy={figure.isPending} onClick={() => send('figure')}>Get the figure</BusyButton>}
          </div>
        )}
      </form>
      <div aria-live="polite">
        {failed && (
          <p role="alert" className="alert alert-danger">
            {failed instanceof Error ? failed.message : 'Could not ask now. The articles below still answer.'}
          </p>
        )}
        {about !== undefined && about !== text && <p className="hint">{`You asked: ${about}`}</p>}
        {help.data && <AskAnswerCard result={help.data} question={help.variables ?? text} />}
        {figure.data && <FigureCard result={figure.data} />}
      </div>
    </section>
  );
}
