import type { Me } from '../api/client';
import { HELP_TIPS, type HelpTipKey } from '../app/help-tips';
import { featureKey, featuresFor, type Feature } from '../areas/staff/feature-search-state';
import { COST, SCREEN_CAPABILITY } from '../areas/staff/retail/permissions';

// The app map (issue #1242, ADR-189): every staff screen Find a screen can open, with its name, its one-line hint and the words
// that find it, and every help tip with the screen it sits on, written to src/words/app-map.json, which the server reads (the
// `words` build context) to answer an Ask BMS question that no article answers. The server must never suggest a screen the
// person cannot open, so each screen carries what opens it: the permissions, modules and capabilities of a smallest session that
// still lists it in feature search, found by taking away one at a time from a session that holds everything and keeping only
// what it cannot lose. A permission of that session another one can stand in for goes to `needs_any` with those others (issue
// #1384), for the first such permission; when only two together can (buying prices with a role that sees selling prices, for Stock
// value, issue #1666), the entry names both as `a + b`. That rule may be stricter than the app's, never looser. app-map.test.ts fails while the file is not what this makes; `npm run help:app-map` writes it.

export interface AppMapScreen {
  /** The address with its search and section, as feature search opens it: `/staff/retail/stock`, `/staff/setup#your-data`. */
  path: string;
  label: string;
  hint: string;
  /** The words that find it but never show (feature search's synonyms). */
  words: string[];
  /** Every one needed. */
  needs: string[];
  /** One of these at least, when any one of several permissions opens it (issue #1384); `a + b` is both together (issue #1666). */
  needs_any?: string[];
  /** The modules the business must have on. */
  modules: string[];
  /** The capabilities the business must have on, as `module:capability`. */
  capabilities: string[];
}

export interface AppMapTip {
  key: string;
  label: string;
  text: string;
  /** The screen the tip sits on; a tip shows to whoever may open that screen. */
  path: string;
}

export interface AppMap {
  screens: AppMapScreen[];
  tips: AppMapTip[];
}

/** The screen each help tip sits on (src/app/ui/help-tips-guard.dom.test.tsx proves each tip is drawn). */
export const TIP_SCREENS: Record<HelpTipKey, string> = {
  averageBuyingPrice: '/staff/retail/stock',
  sellingPrice: '/staff/retail/stock',
  lowStockLevel: '/staff/retail/catalogue/products',
  priceList: '/staff/retail/customer-groups',
  onCredit: '/staff/retail',
  itemSizes: '/staff/retail/catalogue/products',
  joinSizes: '/staff/retail/catalogue/products',
  countItNow: '/staff/retail/catalogue/products',
  saveCount: '/staff/retail/stocktake',
  appraisal: '/staff/lending',
  guarantor: '/staff/lending',
  collateral: '/staff/lending/members',
  outstanding: '/staff/lending',
  inArrears: '/staff',
  singleUnit: '/staff/retail/catalogue/units',
  package: '/staff/retail/catalogue/units',
  tokensADay: '/staff/assistant',
  kyc: '/staff',
  portfolioAtRisk: '/staff/insights',
  postedLinesOnly: '/staff/insights',
  reconciliation: '/staff/setup',
  // The profit drill's statement on Business evaluation (issue #1255, ADR-194).
  profitSales: '/staff/retail/evaluation',
  profitCostOfGoods: '/staff/retail/evaluation',
  grossProfit: '/staff/retail/evaluation',
  ownUseDamage: '/staff/retail/evaluation',
  badDebts: '/staff/retail/evaluation',
  profitExpenses: '/staff/retail/evaluation',
  netProfit: '/staff/retail/evaluation',
  stillOwed: '/staff/retail/evaluation',
  // How my lending is doing (issue #1256).
  lendingPrincipalOut: '/staff/lending/performance',
  lendingToCollect: '/staff/lending/performance',
  lendingInterestExpected: '/staff/lending/performance',
  lendingPar30: '/staff/lending/performance',
  lendingInterestCollected: '/staff/lending/performance',
  lendingFeesCollected: '/staff/lending/performance',
  lendingPenaltiesCollected: '/staff/lending/performance',
  lendingGrossIncome: '/staff/lending/performance',
  lendingRecovered: '/staff/lending/performance',
  lendingWrittenOff: '/staff/lending/performance',
  lendingExpenses: '/staff/lending/performance',
  lendingNetIncome: '/staff/lending/performance',
  lendingArrearsNow: '/staff/lending/performance',
  lendingDisbursed: '/staff/lending/performance',
};

const MODULES = ['retail', 'lending'];

interface Session {
  permissions: Set<string>;
  modules: Set<string>;
  capabilities: Set<string>;
}

function meOf(s: Session): Me {
  const caps: Record<string, string[]> = {};
  for (const c of s.capabilities) {
    const [module, capability] = c.split(':') as [string, string];
    (caps[module] ??= []).push(capability);
  }
  const permissions = [...s.permissions];
  const scope = { all_branches: true, branch_ids: [] };
  return {
    user_id: '00000000-0000-4000-8000-0000000000f1',
    full_name: 'Test Map',
    kind: 'staff',
    permissions,
    permission_scopes: Object.fromEntries(permissions.map((p) => [p, scope])),
    all_branches: true,
    branches: [],
    modules: [...s.modules],
    module_capabilities: caps,
    reports_enabled: true,
    is_owner: true,
  } as unknown as Me;
}

/**
 * Every permission any gate of feature search asks about: read by a session whose list answers yes to all and notes each ask. A
 * gate stops asking at its first yes, so the buying prices, asked only of a person without the profit, are named here (issue #1666).
 */
function askedPermissions(): string[] {
  const asked = new Set<string>([COST]);
  const permissions = new Proxy([] as string[], {
    get(target, prop, receiver) {
      if (prop === 'includes') return (p: string) => (asked.add(p), true);
      if (prop === 'some') return () => true;
      if (prop === 'every') return () => true;
      return Reflect.get(target, prop, receiver);
    },
  });
  const caps = { retail: [...new Set(Object.values(SCREEN_CAPABILITY))] };
  const me = { permissions, permission_scopes: {}, all_branches: true, branches: [], modules: MODULES, module_capabilities: caps, reports_enabled: true, is_owner: true } as unknown as Me;
  featuresFor(me, { sells: true, ask: true });
  return [...asked].filter((p) => p.includes('.')).sort();
}

/** Two permissions that only together stand in for one (issue #1666), as an entry of `needs_any` writes them. */
export const TOGETHER = ' + ';

const keysOf = (s: Session) => new Set(featuresFor(meOf(s), { sells: true, ask: true }).map(featureKey));

/** Builds the app map from feature search, its permission gates and the help tips. */
export function buildAppMap(): AppMap {
  const all: Session = {
    permissions: new Set(askedPermissions()),
    modules: new Set(MODULES),
    capabilities: new Set([...new Set(Object.values(SCREEN_CAPABILITY))].map((c) => `retail:${c}`)),
  };
  const features = new Map<string, Feature>(featuresFor(meOf(all), { sells: true, ask: true }).map((f) => [featureKey(f), f]));
  const screens: AppMapScreen[] = [];
  for (const [key, f] of features) {
    const s: Session = { permissions: new Set(all.permissions), modules: new Set(all.modules), capabilities: new Set(all.capabilities) };
    for (const part of ['capabilities', 'modules', 'permissions'] as const) {
      for (const item of [...s[part]].sort()) {
        s[part].delete(item);
        if (!keysOf(s).has(key)) s[part].add(item);
      }
    }
    // The first permission that another can stand in for, with every other one that can, each tried alone in its place.
    let any: string[] = [];
    for (const p of [...s.permissions].sort()) {
      s.permissions.delete(p);
      const others = [...all.permissions].filter((o) => o !== p && !s.permissions.has(o) && keysOf({ ...s, permissions: new Set([...s.permissions, o]) }).has(key));
      if (others.length > 0) {
        any = [p, ...others].sort();
        break;
      }
      s.permissions.add(p);
    }
    // No single one can: a permission that is not needed when all the others are there, with every two that open the screen without it.
    if (any.length === 0) {
      for (const p of [...s.permissions].sort()) {
        const rest = [...all.permissions].filter((o) => o !== p).sort();
        if (!keysOf({ ...s, permissions: new Set(rest) }).has(key)) continue;
        s.permissions.delete(p);
        const free = rest.filter((o) => !s.permissions.has(o));
        const pairs = free.flatMap((a, i) => free.slice(i + 1).map((b) => [a, b] as const))
          .filter(([a, b]) => keysOf({ ...s, permissions: new Set([...s.permissions, a, b]) }).has(key))
          .map(([a, b]) => `${a}${TOGETHER}${b}`);
        if (pairs.length > 0) {
          any = [p, ...pairs].sort();
          break;
        }
        s.permissions.add(p);
      }
    }
    // Issue #1889: a page of views opens with one view's permission or all of another's (the profit, or stock, buying prices and a
    // way to see selling prices): the fewest that open it without `p`, then each set with one of them swapped for another.
    // JUSTIFICATION-A3: no pair stands in for the profit on What my stock is worth, so the pair step above finds nothing; this is its three-part form.
    if (any.length === 0) {
      for (const p of [...s.permissions].sort()) {
        const free = [...all.permissions].filter((o) => o !== p && !s.permissions.has(o)).sort();
        const without = new Set([...s.permissions].filter((o) => o !== p));
        const opens = (extra: readonly string[]) => keysOf({ ...s, permissions: new Set([...without, ...extra]) }).has(key);
        if (!opens(free)) continue;
        let fewest = [...free];
        for (const o of free) if (opens(fewest.filter((x) => x !== o))) fewest = fewest.filter((x) => x !== o);
        const sets = new Set([fewest.join(TOGETHER)]);
        for (const m of fewest) {
          for (const o of free.filter((x) => !fewest.includes(x))) {
            const swapped = [...fewest.filter((x) => x !== m), o].sort();
            if (opens(swapped)) sets.add(swapped.join(TOGETHER));
          }
        }
        s.permissions.delete(p);
        any = [p, ...sets].sort();
        break;
      }
    }
    screens.push({
      path: key,
      label: f.label,
      hint: f.hint ?? '',
      words: [...f.synonyms],
      needs: [...s.permissions].sort(),
      ...(any.length > 0 ? { needs_any: any } : {}),
      modules: [...s.modules].sort(),
      capabilities: [...s.capabilities].sort(),
    });
  }
  screens.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const tips = (Object.keys(TIP_SCREENS) as HelpTipKey[]).sort().map((key) => ({ key, label: HELP_TIPS[key].label, text: HELP_TIPS[key].text, path: TIP_SCREENS[key] }));
  return { screens, tips };
}
