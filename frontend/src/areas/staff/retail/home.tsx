import { createLazyRoute } from '@tanstack/react-router';
import { Card, ListRow, RowList } from '../../../app/ui/ListRow';
import { useStaff } from '../context';
import { RetailDashboard } from './dashboard';
import { OwnSales } from './own-sales';
import { ALL_SELLERS, HOME_GROUPS, PRICES_AND_PACKS, WHOLESALE_SCREENS, canUse, holds, homeGroupOf, mayAddPacks, screensFor, showRetail } from './permissions';
import { useCanSellAnywhere } from './ui';
import { FirstItemsCard, useFirstStep } from './first-items';
import { YOUR_DATA } from '../export-notice';
import { HomeTitle } from '../home-title';
import { useElsewhere } from '../tabs';
import { Refused, RefusedPage, retailHomeOff } from '../switched-off';

// The Retail landing page (issue #1026): a plain list of every shop screen the session may use, grouped like the shop's own
// menu (Sell and sales, Stock, Buying, Money, Reports, Controls; HOME_GROUPS; on a phone without what the other tabs hold, issue #1412), comes first; the owner's dashboard (or a
// seller's own sales) follows it, so the list is what a tap on the Retail tab shows without scrolling, the owner's figures
// included. The wholesale tools' pages keep their own Wholesale heading after the groups (issue #424), the same words as
// the menu's Wholesale group. Issue #1080 (ADR-160): before it, Prices and packs holds Price lists and Cartons and boxes, each with
// its one line, as the menu does, so the two are never taken for two wholesale features. Issue #1153 (ADR-180): this is where a
// new owner lands on a phone, so a shop with no item or no sale yet starts with its one next step (Add your first item, then Record
// your first sale), and the figures, all nothing on a shop with no item, wait until there is one.

export function RetailHome() {
  const { me } = useStaff();
  const sells = useCanSellAnywhere(me);
  const all = showRetail(me) ? screensFor(me, { sells }) : [];
  // One home for each page (issue #1412): on a phone Sell, My stock and the money pages are on their own tabs, and not here again.
  // Someone with nothing else keeps them here, so the tab never opens on an empty page.
  const { onTabs, shopOnTabs } = useElsewhere(me);
  const rest = all.filter((s) => !onTabs.has(s.path));
  const screens = (rest.length > 0 ? rest : all).filter((s) => !WHOLESALE_SCREENS.includes(s.screen));
  const priceLists = all.filter((s) => s.screen === 'priceLists');
  const wholesale = all.filter((s) => WHOLESALE_SCREENS.includes(s.screen) && s.screen !== 'priceLists');
  const packs = showRetail(me) && mayAddPacks(me) && canUse(me, 'products');
  // The dashboard adds up every seller's sales, so it is the owner's (ADR-055); its profit and stock parts depend on the other
  // permissions. A seller who sees only their own figures gets their own sales instead.
  const dashboard = showRetail(me) && canUse(me, 'salesHistory') && holds(me, ALL_SELLERS);
  const ownSales = showRetail(me) && canUse(me, 'salesHistory') && !holds(me, ALL_SELLERS);
  const firstStep = useFirstStep(me).step;
  const noItems = firstStep === 'shop' || firstStep === 'shop-ask' || firstStep === 'item';
  // Issue #1241: the full copy of the business, also from the Reports group, for whoever may make it; on a phone it is on More.
  const yourData = !shopOnTabs && (me.permissions ?? []).includes('core.data_export.run');
  const off = retailHomeOff(me);
  if (off) return <RefusedPage title="Retail" off={off} />;
  return (
    <main className={dashboard ? 'rt rt-wide' : 'rt'}>
      <HomeTitle title="Retail" tour="retail-tiles" />
      <FirstItemsCard sale />
      {all.length === 0 && <Refused off={null} what="any retail pages" />}
      {screens.length > 0 && (
        <div data-tour-also="retail-tiles">
          {HOME_GROUPS.map((group) => {
            const rows = screens.filter((s) => homeGroupOf(s.screen) === group.id);
            const dataRow = group.id === 'reports' && yourData;
            if (rows.length === 0 && !dataRow) return null;
            return (
              <Card title={group.label} key={group.id}>
                <RowList label={group.label}>
                  {rows.map((s) => (
                    <ListRow key={s.screen} to={s.path} title={s.label} meta={s.hint} tour={`retail-${s.screen}`} />
                  ))}
                  {dataRow && <ListRow to={YOUR_DATA.to} hash={YOUR_DATA.hash} title="Download all my data" meta="Every table of the business in one Excel file" />}
                </RowList>
              </Card>
            );
          })}
        </div>
      )}
      {(priceLists.length > 0 || packs) && (
        <section aria-labelledby="retail-prices-heading" data-tour="retail-prices-tiles">
          <h2 id="retail-prices-heading">{PRICES_AND_PACKS.label}</h2>
          <Card>
            <RowList label={PRICES_AND_PACKS.label}>
              {priceLists.map((s) => (
                <ListRow key={s.screen} to={s.path} title={s.label} meta={PRICES_AND_PACKS.priceLists.hint} tour={`retail-${s.screen}`} />
              ))}
              {packs && <ListRow to={PRICES_AND_PACKS.packs.path} search={PRICES_AND_PACKS.packs.search} title={PRICES_AND_PACKS.packs.label} meta={PRICES_AND_PACKS.packs.hint} tour="retail-packs" />}
            </RowList>
          </Card>
        </section>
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
      {dashboard && !noItems && <RetailDashboard />}
      {ownSales && !noItems && <OwnSales />}
    </main>
  );
}

export const Route = createLazyRoute('/staff/retail/')({ component: RetailHome });
