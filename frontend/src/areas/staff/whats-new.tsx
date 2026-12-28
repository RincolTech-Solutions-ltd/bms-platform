import { createLazyRoute } from '@tanstack/react-router';
import { useEffect } from 'react';
import { showDate } from '../../app/ui/DateField';
import { Card, ListRow, RowList } from '../../app/ui/ListRow';
import { PageTitle } from '../../app/ui/PageFrame';
import { EmptyState } from '../../components/states';
import { ENTRIES, NEWS_DAYS, newsFor, type NewEntry } from '../../whats-new/entries';
import { markSeen } from '../../whats-new/seen';
import { useStaff } from './context';

// What is new (issue #1623, ADR-244): what changed for this person in the last weeks, newest first, each with its day and its screen. It
// opens from the line on Home, from More and from the help button of a laptop. Whoever opened it has met all of it: no line on Home.

export function WhatsNewPage({ entries = ENTRIES }: { entries?: readonly NewEntry[] }) {
  const { me } = useStaff();
  const news = newsFor(me, entries);
  useEffect(() => {
    markSeen(me.user_id, entries.map((entry) => entry.id));
  }, [me.user_id, entries]);
  return (
    <main className="tab-page">
      <PageTitle title="What is new" note={`Changes of the last ${NEWS_DAYS} days.`} />
      <div data-tour="whats-new-list">
        {news.length === 0 ? (
          <EmptyState title="Nothing new right now.">When something changes in what you can do, it is here.</EmptyState>
        ) : (
          <Card>
            <RowList label="What is new">
              {news.map((entry) => <ListRow key={entry.id} title={entry.text} meta={showDate(entry.date)} to={entry.to} />)}
            </RowList>
          </Card>
        )}
      </div>
    </main>
  );
}

export const Route = createLazyRoute('/staff/whats-new')({ component: WhatsNewPage });
