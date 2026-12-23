import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { askFigures, type FigureAnswer, type FiguresArea } from '../../../api/figures';
import { BusyButton } from '../../../app/ui/BusyButton';
import { Field } from '../../../app/ui/Field';
import { Card, ListRow, RowList } from '../../../app/ui/ListRow';
import { useStaff } from '../context';
import { AskBusiness, useAskStatus } from '../insights/ask-business';

// Ask about your figures (issue #1148, ADR-176): the owner types a plain question about the business's own figures ("how much
// did the main shop sell this week?") and gets the figure in a sentence with a link to the report behind it. The server
// picks the report through the AI assistant and writes the sentence from the report itself; the model never writes a number.
// Shown only while the server says the AI assistant may be asked, and only to someone who reads the shops' sales and profit
// (retail: the shops' answers include profit, so a seller or cashier without it does not get a box that mostly says no) or
// uses the assistant (lending). An answer with no figure says why in one line and links the closest report.

export const FIGURES_STATUS_KEY = ['help', 'ask', 'figures'] as const;

/** Which figures this person may ask about, or null: the shops for a reader of sales and profit, else the loan book. */
export function figuresArea(permissions: readonly string[] | undefined): FiguresArea | null {
  const held = permissions ?? [];
  if (held.includes('retail.sale.read') && held.includes('retail.profit.read')) return 'retail';
  if (held.includes('lending.advisor.use')) return 'lending';
  return null;
}

const EXAMPLE: Record<FiguresArea, string> = {
  retail: 'For example: how much did the main shop sell this week?',
  lending: 'For example: how much did we collect in November?',
};

function Answer({ result }: { result: FigureAnswer }) {
  const link = result.link ? (
    <RowList label={result.source === 'figure' ? 'From the report' : 'Closest report'}>
      <ListRow title={result.link.label} to={result.link.to} />
    </RowList>
  ) : null;
  if (result.source === 'figure') {
    return (
      <Card title="Answer">
        <p className="help-answer" data-testid="figures-answer">
          {result.answer}
        </p>
        <p className="hint">Read from the report below, which has the details.</p>
        {link}
      </Card>
    );
  }
  return (
    <div className="stack" data-testid="figures-unanswered">
      <p role="note" className="alert alert-info">
        {result.answer}
      </p>
      {link}
    </div>
  );
}

/**
 * What a person may ask here. A lender who is offered Ask your business (issue #1393) gets that box, which answers in their own
 * words; until it is offered to their business, the four figures of the older one.
 */
export function AskFigures() {
  const { me } = useStaff();
  const area = figuresArea(me.permissions);
  const { status: business } = useAskStatus(area === 'lending');
  if (area === 'lending' && business.isPending) return null;
  if (area === 'lending' && business.data && business.data.reason !== 'off') return <AskBusiness place="help" />;
  return <FigureBox area={area} />;
}

/** The question box; draws nothing while the assistant may not be asked or the person has no figures to ask about. */
function FigureBox({ area }: { area: FiguresArea | null }) {
  const status = useQuery({ queryKey: FIGURES_STATUS_KEY, queryFn: askFigures.status, staleTime: 5 * 60_000, retry: false, enabled: area !== null });
  const [question, setQuestion] = useState('');
  const [tried, setTried] = useState(false);
  // toast-exempt: saves nothing: asking a question saves nothing, the answer shows in the box
  const ask = useMutation({ mutationFn: (q: string) => askFigures.ask(area ?? 'retail', q) });
  if (area === null || status.data?.enabled !== true) return null;
  const text = question.trim();
  const tooShort = text.length < 3 ? 'Type your question, in your own words.' : null;
  return (
    <section className="stack help-ask-figures" aria-labelledby="ask-figures-title">
      <h2 id="ask-figures-title">Ask about your figures</h2>
      <form
        className="stack"
        aria-label="Ask about your figures"
        onSubmit={(e) => {
          e.preventDefault();
          setTried(true);
          if (tooShort || ask.isPending) return;
          ask.mutate(text);
        }}
      >
        <Field
          label="Your question about the figures"
          hint={EXAMPLE[area]}
          value={question}
          maxLength={300}
          autoComplete="off"
          error={tooShort}
          showError={tried}
          onChange={(e) => setQuestion(e.target.value)}
        />
        <p>
          <BusyButton type="submit" className="rt-primary" busy={ask.isPending}>
            Get the figure
          </BusyButton>
        </p>
      </form>
      <div aria-live="polite">
        {ask.isError && (
          <p role="alert" className="alert alert-danger">
            {ask.error instanceof Error ? ask.error.message : 'Could not ask now. Try again in a moment.'}
          </p>
        )}
        {ask.data && <Answer result={ask.data} />}
      </div>
    </section>
  );
}
