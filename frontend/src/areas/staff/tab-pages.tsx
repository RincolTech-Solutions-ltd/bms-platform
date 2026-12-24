import { createLazyRoute } from '@tanstack/react-router';
import { BusyButton } from '../../app/ui/BusyButton';
import { Card, ListRow, RowList } from '../../app/ui/ListRow';
import type { MenuLink } from '../../components/side-menu';
import { CurrentShop } from './branch-picker';
import { useStaff } from './context';
import { FeatureSearch } from './feature-search';
import { useAskEnabled } from './help/ask';
import { FOOT_LINKS, staffMenu } from './menu';
import { useSells } from './retail/nav';
import { lenderOnly } from './lender';
import { moneyLinks, moneyShortcuts, useElsewhere } from './tabs';
import { Tile, TileGrid } from '../../app/ui/Tile';
import { NoAccess } from '../../app/ui/EmptyState';
import { OfflineReady } from '../../offline/ready';
import { AboutApp } from '../../app/about';

// The two pages the bottom tabs open that are not a screen of their own (issue #539): Money lists the money pages the session may
// use, and More lists every staff area the side menu lists on a laptop, by the same permissions (menu.tsx), with who is signed in,
// the shop in use and Sign out, which on a phone have no other place now the drawer is gone. More starts with the feature search
// (issue #551), the same one as the Search button in the staff bar.

export function MoneyPage() {
  const { me } = useStaff();
  const links = moneyLinks(me);
  const shortcuts = moneyShortcuts(me);
  return (
    <main className="tab-page">
      <div className="page-header">
        <div>
          <h1>Money</h1>
          <p>{lenderOnly(me) ? 'Payments into the business.' : 'Cash, savings, spending and who owes you.'}</p>
        </div>
      </div>
      {links.length === 0 && shortcuts.length === 0 && <NoAccess what="any money pages" />}
      {/* Issue #1276 (ADR-200): Add banking, Add savings, Add expense and New advance one tap from the tab, each only for who may record it,
          also when the person may list no money page (review of #1278). */}
      {shortcuts.length > 0 && (
        <TileGrid label="Money shortcuts" tour="money-shortcuts">
          {shortcuts.map((s) => (
            <Tile key={s.to} to={s.to} icon={s.icon} label={s.label} hint={s.hint} />
          ))}
        </TileGrid>
      )}
      {links.length > 0 && (
        <div data-tour="money-list">
          <Card>
            <RowList label="Money pages">
              {links.map((l) => (
                <ListRow key={l.to} to={l.to} title={l.label} meta={l.hint} />
              ))}
            </RowList>
          </Card>
        </div>
      )}
    </main>
  );
}

/** One card of links; Retail is every shop page, so its row says so rather than repeating the shortcuts the tabs already hold. */
function AreaCard({ title, links }: { title?: string; links: MenuLink[] }) {
  if (links.length === 0) return null;
  return (
    <Card title={title}>
      <RowList label={title ?? 'Start'}>
        {links.map((l) => (
          <ListRow key={`${l.to}#${l.hash ?? ''}`} to={l.to} search={l.search} hash={l.hash} title={<>{l.label}{l.badge}</>} meta={l.to === '/staff/retail' ? 'Every shop page' : l.hint} />
        ))}
      </RowList>
    </Card>
  );
}

export function MorePage() {
  const { me, branch, signOut, signingOut = false } = useStaff();
  const sells = useSells(me);
  // Issue #1412: the menu's own groups under the menu's own names, so a page is under one heading in both.
  const menu = staffMenu(me, { sells, ask: useAskEnabled() });
  // One home for each page (issue #1412): on a phone what the other tabs hold is not here again.
  const { onTabs, shopOnTabs } = useElsewhere(me);
  const groups = menu.map((g) => ({ ...g, links: g.links.filter((l) => !(shopOnTabs && l.section === 'shop') && !onTabs.has(l.to)) }));
  return (
    <main className="tab-page">
      <div className="page-header">
        <div>
          <h1>More</h1>
          <p>Everything else you can open.</p>
        </div>
      </div>
      <FeatureSearch me={me} place="more" />
      <div data-tour="more-list">
        {groups.map((g) => <AreaCard key={g.id} title={g.label} links={g.links} />)}
        <AreaCard title="Messages" links={FOOT_LINKS} />
      </div>
      <Card title="You">
        <div className="more-account">
          <CurrentShop me={me} branch={branch} />
          <p className="more-name">{me.full_name}</p>
          {/* Whether the app itself is saved on this phone for a start with the data off (issue #1053, ADR-150). */}
          <OfflineReady />
          {signOut && (
            <BusyButton type="button" busy={signingOut} onClick={signOut} data-tour="more-sign-out">
              Sign out
            </BusyButton>
          )}
        </div>
      </Card>
      {/* Which app and build this is, last on the page (issue #1097, ADR-161). */}
      <AboutApp />
    </main>
  );
}

export const MoneyRoute = createLazyRoute('/staff/money')({ component: MoneyPage });
export const MoreRoute = createLazyRoute('/staff/more')({ component: MorePage });
