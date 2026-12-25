import { Navigate, createLazyRoute } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import type { Me } from '../../../api/client';
import { useStaff } from '../context';
import { icons } from '../../../components/icons';
import { Tile, TileGrid } from '../../../app/ui/Tile';
import { CATALOGUE_LINKS, canUse, type RetailScreen } from './permissions';
import { Gate } from './ui';
import { AddHere } from './screen-link';

// Catalogue (#146): the lists a shop keeps for itself, so it needs no operator to add an item or a
// supplier. Each link shows only when the session holds the permissions of its screen.

/** The catalogue screens a session may use, in the order the Catalogue home lists them. */
export function catalogueLinksFor(me: Pick<Me, 'permissions'>) {
  return CATALOGUE_LINKS.filter((l) => canUse(me, l.screen));
}

/** A form that stays closed behind a button until asked for, so a long list is not pushed below the fold on a phone.
    That button is the page's main one, in the bar; a page with more than one such form keeps each in its place (`one` false). */
export function AddPanel({ label, open, onOpen, onClose, one = true, children }: { label: string; open: boolean; onOpen: () => void; onClose: () => void; one?: boolean; children: ReactNode }) {
  if (!open) {
    return one ? <AddHere label={label} onClick={onOpen} /> : <p><button type="button" onClick={onOpen}>{label}</button></p>;
  }
  return (
    <section className="rt-card" aria-label={label}>
      {children}
      <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
    </section>
  );
}

export const TILE_ICONS: Partial<Record<RetailScreen, keyof typeof icons>> = {
  products: 'stock', categories: 'categories', units: 'units', suppliers: 'restock', importer: 'importer', labels: 'labels', shopSetup: 'shop',
};

export function CatalogueLinks() {
  const { me } = useStaff();
  const links = catalogueLinksFor(me);
  return (
    <TileGrid label="Items and categories pages" tour="catalogue-links">
      {/* Set up your shop (issue #625): the starting categories, units and packs of a kind of shop, first so a new shop finds it. */}
      {canUse(me, 'shopSetup') && (
        <Tile to="/staff/retail/catalogue/set-up" icon={icons[TILE_ICONS.shopSetup ?? 'catalogue']} label="Set up your shop" hint="Starting categories, units and packs for your kind of shop" tour="catalogue-shopSetup" />
      )}
      {links.map((l) => (
        <Tile key={l.screen} to={l.path} icon={icons[TILE_ICONS[l.screen] ?? 'catalogue']} label={l.label} hint={l.hint} tour={`catalogue-${l.screen}`} />
      ))}
      {canUse(me, 'importer') && (
        <Tile to="/staff/retail/catalogue/import" icon={icons[TILE_ICONS.importer ?? 'catalogue']} label="Import items" hint="Add many items from a spreadsheet file" tour="catalogue-importer" />
      )}
    </TileGrid>
  );
}

export function CataloguePage() {
  const { me } = useStaff();
  // Customers who owe moved to Money (issue #1412). For someone who opened this page for it alone, its old address leads there.
  if (!canUse(me, 'catalogue') && canUse(me, 'buyers')) return <Navigate to="/staff/retail/catalogue/buyers" replace />;
  return (
    <Gate screen="catalogue" title="Items and categories">
      <p>What would you like to look after?</p>
      <CatalogueLinks />
    </Gate>
  );
}

export const Route = createLazyRoute('/staff/retail/catalogue')({ component: CataloguePage });
