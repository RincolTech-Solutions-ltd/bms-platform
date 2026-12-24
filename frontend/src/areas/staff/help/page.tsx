import { onlineManager } from '@tanstack/react-query';
import { Link, createLazyRoute, useRouterState } from '@tanstack/react-router';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Card, ListRow, RowList } from '../../../app/ui/ListRow';
import { markFeatureSeen } from '../../../app/ui/NewBadge';
import { ReportHead } from '../../../app/ui/ReportHead';
import { SearchResults } from '../../../app/ui/SearchBox';
import { termFromUrl, useLiveSearch } from '../../../app/ui/useLiveSearch';
import { useCrumbLabel } from '../../../components/breadcrumbs';
import { useIsPhone } from '../../../components/side-menu';
import { JOBS, articleById, articleVisible, articlesFor, commonArticles, exampleQuestion, articleForScreen, searchArticles, type Article, type Inline } from '../../../help/corpus';
import { useStaff } from '../context';
import { HELP_FEATURE } from '../menu';
import { AskBms, useAskEnabled } from './ask';
import { useFiguresArea, useOwnWords } from './ask-figures';
import { QUESTION_MAX, QuestionBox } from './question-box';
import { HelpVideo } from './video';

// How do I...? (issue #598, ADR-095): short articles with pictures for the jobs a person does in BMS, under Help and feedback.
// The articles ship with the app (src/help), so the page and its pictures work offline once the app is installed, and nothing is
// sent anywhere while a person searches. A person sees only the articles their permissions allow. "Not answered? Ask us" opens
// Feedback with what they searched for already typed. One box asks everything (issue #1412, question-box.tsx): the articles that
// match show as a person types, and while the platform has Ask BMS on for the business (issue #20, ADR-096) or its figures may be
// asked, the same words go there. The common questions come right under it. Each article has an Ask BMS box too (issue #603).

function Words({ runs }: { runs: Inline }) {
  return <>{runs.map((r, i) => (r.strong ? <strong key={i}>{r.text}</strong> : <span key={i}>{r.text}</span>))}</>;
}

/** Opens Feedback as a question, with `text` typed in the message. */
export function AskUs({ text }: { text: string }) {
  const ask = text.trim();
  return (
    <p className="help-ask" data-tour="help-ask">
      <span>Not answered?</span>{' '}
      <Link to="/staff/feedback" search={{ ask: ask === '' ? undefined : ask }} className="btn">
        Ask us
      </Link>
    </p>
  );
}

/** The title of a help page: one small row on a phone, under its one-row bar (issue #1407). */
function Title({ children }: { children: string }) {
  return useIsPhone() ? <ReportHead title={children} /> : <h1>{children}</h1>;
}

const isOnline = () => onlineManager.isOnline();

/** Whether the Ask BMS box is drawn: on for the business and the phone online, since a question cannot be asked offline (issue #611). */
function useAskShown(enabled: boolean): boolean {
  return useSyncExternalStore((change) => onlineManager.subscribe(change), isOnline, isOnline) && enabled;
}

const row = (a: Article) => <ListRow key={a.id} title={a.title} to={`/staff/help/${a.id}`} />;

/** The question the ? of a screen's header asks: "How do I use Margins?", and that screen's address (issue #1242). */
export function aboutFromUrl(search: string): { question: string; screen: string | null } {
  const params = new URLSearchParams(search);
  const name = (params.get('about') ?? '').trim().slice(0, 80);
  const screen = params.get('screen');
  return {
    question: name ? `How do I use ${name}?` : '',
    screen: screen && screen.startsWith('/staff') && screen.length <= 200 ? screen : null,
  };
}

/**
 * The words of the box stay with this step of the browser's history, so coming back from an article finds them again. They are
 * not put in the address: a question may name a customer. An address with ?q= still opens with those words.
 */
const KEPT = 'helpQuestion';
function keptQuestion(): string {
  if (typeof window === 'undefined') return '';
  const state = window.history.state as Record<string, unknown> | null;
  const kept = state?.[KEPT];
  return typeof kept === 'string' ? kept : termFromUrl(window.location.search, 'q');
}

export function HowDoIPage() {
  const { me } = useStaff();
  // Opening the page once retires its New badge on this device (issue #603).
  useEffect(() => markFeatureSeen(HELP_FEATURE), []);
  const mine = useMemo(() => articlesFor(me), [me]);
  const common = useMemo(() => commonArticles(mine), [mine]);
  // The ? of a screen's header (issue #1242): /staff/help?about=<screen name>&screen=<address>#ask fills in the question.
  const [about] = useState(() => aboutFromUrl(typeof window === 'undefined' ? '' : window.location.search));
  const [initialText] = useState(() => keptQuestion() || about.question);
  const search = useLiveSearch({ initialText, maxLength: QUESTION_MAX });
  const { term } = search;
  useEffect(() => {
    const state = window.history.state as Record<string, unknown> | null;
    if ((state?.[KEPT] ?? '') !== term) window.history.replaceState({ ...state, [KEPT]: term }, '', window.location.href);
  }, [term]);
  // The question a screen's ? filled in (issue #1242) is not one the person typed: with no match it opens the screen's own article,
  // or the page as it opens by itself, never "No article answers that yet." (issue #1412).
  const filledIn = about.question !== '' && term === about.question;
  const found = useMemo(() => {
    const matches = searchArticles(mine, term);
    const own = filledIn && matches.length === 0 && about.screen ? articleForScreen(about.screen.split(/[?#]/)[0]!, me) : undefined;
    return own ? [own] : matches;
  }, [mine, term, filledIn, about.screen, me]);
  const searching = term !== '' && !(filledIn && found.length === 0);
  const askShown = useAskShown(useAskEnabled());
  const figuresOf = useFiguresArea();
  const figures = useAskShown(figuresOf !== null) ? figuresOf : null;
  const ownWords = useOwnWords() === 'yes';
  // Ask BMS said the help has no answer, with its own Ask us right under it (issue #609): one Ask us, not two (issue #611).
  const [askNotFound, setAskNotFound] = useState(false);
  // The words the answer on show is for: it links its own articles, so the list of matches steps aside until they change.
  const [answered, setAnswered] = useState<string | null>(null);
  // The top bar's button opens /staff/help#ask (issue #603): the cursor goes to the question box, once per arrival.
  const hash = useRouterState({ select: (state) => state.location.hash });
  useEffect(() => {
    if (hash === 'ask') document.getElementById('help-q')?.focus();
  }, [hash]);
  // On a phone the box to ask in comes first and these words end the page (issue #1407).
  const phone = useIsPhone();
  const what = <p>Short answers with pictures, for the jobs you do in BMS. They work without the internet too.</p>;
  const text = search.text.trim();
  return (
    <main className="rt ln stack help-page">
      <Title>How do I...?</Title>
      {!phone && what}
      <QuestionBox
        search={searching ? search : { ...search, term: '' }} count={searching ? found.length : undefined} example={exampleQuestion(mine)}
        ask={askShown} figures={figures} screen={about.screen} onAnswered={setAnswered} onNotFound={setAskNotFound}
      />
      {answered !== null && answered === text ? null : (
        <SearchResults fetching={search.pending}>
          {searching ? (
            found.length > 0 ? (
              <Card>
                <RowList label="Answers">{found.map(row)}</RowList>
              </Card>
            ) : (
              <p className="empty-state">No article answers that yet.</p>
            )
          ) : (
            <div className="stack" data-tour="help-groups">
              {common.length > 0 && (
                <Card title="Common questions">
                  <RowList label="Common questions">{common.map(row)}</RowList>
                </Card>
              )}
              {/* A lender's own figures and members are asked about on Home (issue #1393). */}
              {ownWords && (
                <Card title="Your own business">
                  <RowList label="Your own business"><ListRow title="Ask about your loans and members" meta="The question box on Home" to="/staff" /></RowList>
                </Card>
              )}
              {JOBS.map((job) => {
                const here = mine.filter((a) => a.job === job.id && !common.includes(a));
                return here.length === 0 ? null : (
                  <Card key={job.id} title={job.label}>
                    <RowList label={job.label}>{here.map(row)}</RowList>
                  </Card>
                );
              })}
              {mine.length === 0 && <p className="empty-state">There is no article for your role yet.</p>}
            </div>
          )}
        </SearchResults>
      )}
      {!(askShown && askNotFound) && <AskUs text={text} />}
      {phone && what}
    </main>
  );
}

/** One article with its steps and pictures, or why this person cannot read it. */
export function ArticleView({ articleId }: { articleId: string }) {
  const { me } = useStaff();
  const article = articleById(articleId);
  const allowed = article !== undefined && articleVisible(article, me);
  const askShown = useAskShown(useAskEnabled());
  const [askNotFound, setAskNotFound] = useState(false);
  const phone = useIsPhone();
  // An article is part of /staff/help: reading one retires the New badge too (issue #603); one not found or for another role is not read.
  useEffect(() => {
    if (allowed) markFeatureSeen(HELP_FEATURE);
  }, [allowed]);
  useCrumbLabel(allowed ? article.title : undefined);
  if (!article || !allowed) {
    return (
      <main className="rt ln stack help-page">
        <Title>How do I...?</Title>
        <p className="empty-state">{article ? 'This article is for another role. Ask your administrator if you need to do this.' : 'This article could not be found.'}</p>
        <p>
          <Link to="/staff/help" className="btn">All the answers</Link>
        </p>
      </main>
    );
  }
  // A person the article did not answer asks straight away (issue #603); on a phone the answer comes first, so they ask under it (issue #1407).
  const ask = askShown && <AskBms onNotFound={setAskNotFound} />;
  return (
    <main className="rt ln stack help-page">
      <Title>{article.title}</Title>
      {/* Issue #1098 (ADR-162): an article with a how-to video shows it first, a poster to tap; it loads nothing until played. */}
      <HelpVideo articleId={article.id} />
      {!phone && ask}
      {article.intro.map((runs, i) => (
        <p key={i} data-tour={i === 0 ? 'help-article-intro' : undefined}>
          <Words runs={runs} />
        </p>
      ))}
      <ol className="help-steps" data-tour="help-article-steps">
        {article.steps.map((step, i) => (
          <li key={i} className="help-step">
            <p>
              <Words runs={step.text} />
            </p>
            {step.picture && <img className="help-shot" src={`/help/${step.picture.file}`} alt={step.picture.caption} width={412} height={900} loading="lazy" />}
          </li>
        ))}
      </ol>
      {article.notes.map((runs, i) => (
        <p key={i} role="note" className="alert alert-info">
          <Words runs={runs} />
        </p>
      ))}
      {phone && ask}
      {!(askShown && askNotFound) && <AskUs text={article.title} />}
      <p>
        <Link to="/staff/help" className="btn btn-ghost">All the answers</Link>
      </p>
    </main>
  );
}

export const Route = createLazyRoute('/staff/help')({ component: HowDoIPage });
function ArticlePage() {
  const { articleId } = ArticleRoute.useParams();
  return <ArticleView key={articleId} articleId={articleId} />;
}

export const ArticleRoute = createLazyRoute('/staff/help/$articleId')({ component: ArticlePage });
