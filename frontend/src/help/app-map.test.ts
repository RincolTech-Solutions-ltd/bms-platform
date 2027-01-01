import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Me } from '../api/client';
import { mockMe } from '../api/retail-mock';
import { HELP_TIPS, type HelpTipKey } from '../app/help-tips';
import { featureKey, featuresFor } from '../areas/staff/feature-search-state';
import { type AppMap, TIP_SCREENS, TOGETHER, buildAppMap } from './app-map';

// The app map (issue #1242, ADR-189, FR-HLP-24): the file the server answers an unanswered Ask BMS question from is exactly what
// feature search and the help tips say today, and each screen's rule never lets someone see a screen feature search would not
// list for them. `UPDATE_APP_MAP=1 npx vitest run src/help/app-map.test.ts` (npm run help:app-map) writes the file.

// The tests run from frontend/.
const FILE = `${process.cwd()}/src/words/app-map.json`;
const built = buildAppMap();
const json = `${JSON.stringify(built, null, 2)}\n`;
if (process.env.UPDATE_APP_MAP === '1') writeFileSync(FILE, json);

/** Whether the map's rule lets this session see the screen. */
function allowed(screen: AppMap['screens'][number], me: Me) {
  const caps = (me.module_capabilities ?? {}) as Record<string, string[]>;
  return (
    screen.needs.every((p) => (me.permissions ?? []).includes(p)) &&
    (!screen.needs_any || screen.needs_any.some((any) => any.split(TOGETHER).every((p) => (me.permissions ?? []).includes(p)))) &&
    screen.modules.every((m) => (me.modules ?? []).includes(m)) &&
    screen.capabilities.every((c) => {
      const [module, capability] = c.split(':') as [string, string];
      return (caps[module] ?? []).includes(capability);
    })
  );
}

describe('the app map (FR-HLP-24)', () => {
  it('is the committed src/words/app-map.json, so the server reads what the app shows', () => {
    expect(existsSync(FILE)).toBe(true);
    expect(readFileSync(FILE, 'utf8')).toBe(json);
  });

  it('holds every screen feature search lists, each once, and every help tip on its screen', () => {
    expect(built.screens.length).toBeGreaterThan(40);
    expect(new Set(built.screens.map((s) => s.path)).size).toBe(built.screens.length);
    expect(built.screens.map((s) => s.path)).toEqual(expect.arrayContaining(['/staff/retail/sale', '/staff/retail/stock', '/staff/help', '/staff/users/new']));
    expect(built.tips.map((t) => t.key).sort()).toEqual((Object.keys(HELP_TIPS) as HelpTipKey[]).sort());
    for (const t of built.tips) expect(built.screens.some((s) => s.path === TIP_SCREENS[t.key as HelpTipKey]), t.key).toBe(true);
  });

  it('never allows a screen that feature search would not list for the same person', () => {
    for (const role of ['admin', 'sales', 'cashier']) {
      const me = { ...mockMe(role) } as Me;
      const listed = new Set(featuresFor(me, { sells: true, ask: true }).map(featureKey));
      for (const s of built.screens) if (allowed(s, me)) expect(listed.has(s.path), `${role}: ${s.path}`).toBe(true);
    }
    const seller = mockMe('sales');
    const users = built.screens.find((s) => s.path === '/staff/users/new');
    expect(users && allowed(users, seller)).toBe(false);
  });

  // Issue #1666 (ADR-247): the profit opens Stock value, or buying prices on top of a role that sees selling prices. Issue #1889: Stock
  // value is the By item view of What my stock is worth, so the page opens with the profit (its other view) or with all of that.
  it('opens What my stock is worth to a person with buying prices and no profit, as the app does, and to nobody with half of it', () => {
    const value = built.screens.find((s) => s.path === '/staff/retail/evaluation');
    if (!value) throw new Error('no What my stock is worth in the map');
    expect(built.screens.some((s) => s.path === '/staff/retail/valuation')).toBe(false);
    expect(value.needs).toEqual([]);
    expect(value.needs_any).toContain('retail.profit.read');
    const opens = (...permissions: string[]) => {
      const me = { ...mockMe('sales'), permissions } as Me;
      const app = new Set(featuresFor(me, { sells: true, ask: true }).map(featureKey)).has(value.path);
      expect(allowed(value, me), permissions.join(', ')).toBe(app);
      return app;
    };
    expect(opens('retail.stock.read', 'retail.profit.read')).toBe(true);
    expect(opens('retail.profit.read')).toBe(true);
    for (const sees of ['retail.sale.create', 'retail.price.edit', 'retail.sale.all_sellers']) {
      expect(opens('retail.stock.read', 'retail.cost.read', sees)).toBe(true);
      expect(opens('retail.stock.read', sees)).toBe(false);
    }
    expect(opens('retail.stock.read', 'retail.cost.read')).toBe(false);
    expect(opens('retail.cost.read', 'retail.sale.create')).toBe(false);
    // The pages of profit stay closed to that person.
    const me = { ...mockMe('sales'), permissions: ['retail.stock.read', 'retail.cost.read', 'retail.sale.create'] } as Me;
    for (const path of ['/staff/retail/margins', '/staff/retail/profit']) {
      expect(built.screens.filter((s) => s.path === path && allowed(s, me)), path).toEqual([]);
    }
  });

  it('carries no figure, name or phone: words only', () => {
    expect(json).not.toMatch(/\+?256\d{6,}|UGX\s?\d/);
  });
});
