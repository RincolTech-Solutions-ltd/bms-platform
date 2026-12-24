import { useQuery } from '@tanstack/react-query';
import { askFigures, type FigureAnswer, type FiguresArea } from '../../../api/figures';
import { Card, ListRow, RowList } from '../../../app/ui/ListRow';
import { useStaff } from '../context';
import { useAskStatus } from '../insights/ask-business';

// Ask about your figures (issue #1148, ADR-176): the owner types a plain question about the business's own figures ("how much
// did the main shop sell this week?") and gets the figure in a sentence with a link to the report behind it. The server
// picks the report through the AI assistant and writes the sentence from the report itself; the model never writes a number.
// Shown only while the server says the AI assistant may be asked, and only to someone who reads the shops' sales and profit
// (retail: the shops' answers include profit, so a seller or cashier without it does not get a box that mostly says no) or
// uses the assistant (lending). It is asked in the one box of Help (question-box.tsx, issue #1412). An answer with no figure says why in one line and links the closest report.

export const FIGURES_STATUS_KEY = ['help', 'ask', 'figures'] as const;

/** Which figures this person may ask about, or null: the shops for a reader of sales and profit, else the loan book. */
export function figuresArea(permissions: readonly string[] | undefined): FiguresArea | null {
  const held = permissions ?? [];
  if (held.includes('retail.sale.read') && held.includes('retail.profit.read')) return 'retail';
  if (held.includes('lending.advisor.use')) return 'lending';
  return null;
}

/** The figure with the report it is from, or why there is none. */
export function FigureCard({ result }: { result: FigureAnswer }) {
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

/** Which figures may be asked about in the one box of Help (issue #1412), or null: nobody to ask, no figures, or not switched on. */
export function useFiguresArea(): FiguresArea | null {
  const { me } = useStaff();
  const area = figuresArea(me.permissions);
  const business = useOwnWords();
  const status = useQuery({ queryKey: FIGURES_STATUS_KEY, queryFn: askFigures.status, staleTime: 5 * 60_000, retry: false, enabled: area !== null });
  return status.data?.enabled === true && business === 'no' ? area : null;
}

/**
 * Whether a lender is offered Ask your business (issue #1393), which answers in their own words. It has its home on Home, so
 * Help links it; until it is offered to the business, Help answers the four figures of the older one.
 */
export function useOwnWords(): 'yes' | 'no' | 'waiting' {
  const { me } = useStaff();
  const lending = figuresArea(me.permissions) === 'lending';
  const { status } = useAskStatus(lending);
  if (!lending) return 'no';
  if (status.isPending) return 'waiting';
  return status.data && status.data.reason !== 'off' ? 'yes' : 'no';
}
