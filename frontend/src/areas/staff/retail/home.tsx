import { createLazyRoute } from '@tanstack/react-router';
import { Card, ListRow, RowList } from '../../../app/ui/ListRow';
import { useStaff } from '../context';
import { RetailDashboard } from './dashboard';
import { OwnSales } from './own-sales';
import { ALL_SELLERS, HOME_GROUPS, WHOLESALE_SCREENS, canUse, holds, homeGroupOf, screensFor, showRetail } from './permissions';
import { useCanSellAnywhere } from './ui';
import { NoAccess } from '../../../app/ui/EmptyState';

// The Retail landing page (issue #1026): a plain list of every shop screen the session may use, grouped like the shop's own
// menu (Sell and sales, Stock, Buying, Money, Reports, Controls; HOME_GROUPS). The wholesale tools' pages keep their own
// Wholesale heading after the groups (issue #424), the same words as the menu's Wholesale group.

export function RetailHome() {
  const { me } = useStaff();
  const sells = useCanSellAnywhere(me);
  const all = showRetail(me) ? screensFor(me, { sells }) : [];
  const screens = all.filter((s) => !WHOLESALE_SCREENS.includes(s.screen));
  const wholesale = all.filter((s) => WHOLESALE_SCREENS.includes(s.screen));
  // The dashboard adds up every seller's sales, so it is the owner's (ADR-055); its profit and stock parts depend on the other
  // permissions. A seller who sees only their own figures gets their own sales instead.
  const dashboard = showRetail(me) && canUse(me, 'salesHistory') && holds(me, ALL_SELLERS);
  const ownSales = showRetail(me) && canUse(me, 'salesHistory') && !holds(me, ALL_SELLERS);
  // The owner reads the figures first; a seller starts from the grouped list (Record a sale) and finds them below.
  const ownerFirst = canUse(me, 'profit');
  return (
    <main className={dashboard ? 'rt rt-wide' : 'rt'}>
      <div className="page-header">
        <div>
          <h1>Retail</h1>
          <p>Every shop page, grouped the way your shop works.</p>
        </div>
      </div>
      {dashboard && ownerFirst && <RetailDashboard />}
      {all.length === 0 && <NoAccess what="any retail pages" />}
      {screens.length > 0 && (
        <div data-tour="retail-tiles">
          {HOME_GROUPS.map((group) => {
            const rows = screens.filter((s) => homeGroupOf(s.screen) === group.id);
            if (rows.length === 0) return null;
            return (
              <Card title={group.label} key={group.id}>
                <RowList label={group.label}>
                  {rows.map((s) => (
                    <ListRow key={s.screen} to={s.path} title={s.label} meta={s.hint} tour={`retail-${s.screen}`} />
                  ))}
                </RowList>
              </Card>
            );
          })}
        </div>
      )}
      {wholesale.length > 0 && (
        <section aria-labelledby="retail-wholesale-heading" data-tour="retail-wholesale-tiles">
          <h2 id="retail-wholesale-heading">Wholesale</h2>
          <Card>
            <RowList label="Wholesale pages">
              {wholesale.map((s) => (
                <ListRow key={s.screen} to={s.path} title={s.label} meta={s.hint} tour={`retail-${s.screen}`} />
              ))}
            </RowList>
          </Card>
        </section>
      )}
      {dashboard && !ownerFirst && <RetailDashboard />}
      {ownSales && <OwnSales />}
    </main>
  );
}

export const Route = createLazyRoute('/staff/retail/')({ component: RetailHome });
