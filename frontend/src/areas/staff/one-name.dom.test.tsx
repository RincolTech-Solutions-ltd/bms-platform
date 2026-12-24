// @vitest-environment jsdom
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, normalize } from 'node:path';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../api/client';
import { mockMe } from '../../api/retail-mock';
import { WORDS } from '../../app/glossary';
import { router as appRouter } from '../../app/router';
import { StaffContext } from './context';
import { featuresFor } from './feature-search-state';
import { HELP_NAME, staffMenu } from './menu';
import { RetailHome } from './retail/home';
import { CATALOGUE_LINKS, SCREENS, SCREEN_CAPABILITY, needsOf } from './retail/permissions';
import { MoneyPage, MorePage } from './tab-pages';
import { moneyLinks, staffTabs } from './tabs';

// One name and one home for each page (issue #1412, FR-UXN-30, ADR-216): the menu, the search, the breadcrumb, the title on the page
// and every list that links it say the same words, and on a phone no page is listed on two of Retail, Money and More.

vi.mock('./retail/dashboard', () => ({ RetailDashboard: () => null }));
vi.mock('./retail/own-sales', () => ({ OwnSales: () => null }));

const EXTRA = ['core.approvals.read', 'core.users.read', 'core.settings.manage', 'core.data_export.run', 'lending.loans.read', 'lending.members.read', 'lending.savings.read', 'lending.investments.read', 'lending.insights.read', 'lending.reports.portfolio', 'retail.catalogue.manage'];
const base = mockMe('admin') as Me;
const permissions = [...new Set([...(base.permissions ?? []), ...SCREENS.flatMap((s) => needsOf(s.screen)), ...EXTRA])];
const scope = { all_branches: true, branch_ids: [] };
/** A session that may open everything, with every feature on but branch roles, which hold Sell back until the server has said who sells. */
const everything = {
  ...base, permissions, modules: ['retail', 'lending'], permission_scopes: Object.fromEntries(permissions.map((p) => [p, scope])),
  module_capabilities: { retail: [...new Set(Object.values(SCREEN_CAPABILITY)), 'units'].filter((c) => c !== 'branch_roles') },
} as Me;

const crumbOf = (path: string): string | undefined => {
  const route = (appRouter.routesByPath as Record<string, { options: { staticData?: { crumb?: string } } }>)[path];
  return route?.options.staticData?.crumb;
};
const named = [...SCREENS, ...CATALOGUE_LINKS].filter((s) => !s.path.includes('?'));

describe('one name for each page', () => {
  it.each(named.map((s) => [s.path, s.label] as const))('%s is "%s" in the breadcrumb too', (path, label) => {
    expect(crumbOf(path) ?? (path === '/staff/retail' ? 'Retail' : undefined)).toBe(label);
  });

  it('is the same in the menu, the search and the lists of the tabs', () => {
    const names = new Map<string, Set<string>>();
    const say = (to: string, label: string) => names.set(to, (names.get(to) ?? new Set()).add(label));
    for (const g of staffMenu(everything, { sells: true })) for (const l of g.links) say(l.to + JSON.stringify(l.search ?? '') + (l.hash ?? ''), l.label);
    // Add an item is a job inside Categories, not a name of that page.
    for (const f of featuresFor(everything, { sells: true })) if (f.label !== 'Add an item') say(f.to + JSON.stringify(f.search ?? '') + (f.hash ?? ''), f.label);
    for (const l of moneyLinks(everything)) say(l.to + JSON.stringify(''), l.label);
    expect(names.size).toBeGreaterThan(40);
    expect([...names].filter(([, said]) => said.size > 1).map(([to, said]) => `${to}: ${[...said].join(' / ')}`)).toEqual([]);
    // And no name stands for two pages.
    const pages = new Map<string, string[]>();
    for (const [to, said] of names) for (const n of said) pages.set(n, [...(pages.get(n) ?? []), to]);
    // The two Check mobile money pages are the shop's and the lender's.
    expect([...pages].filter(([n, to]) => to.length > 1 && n !== 'Check mobile money')).toEqual([]);
  });

  it('is the title on the page: the words of each route\'s breadcrumb are a heading in its file', () => {
    const src = join(process.cwd(), 'src');
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : /(?<!\.test)\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []));
    const consts = new Map(Object.entries(WORDS).map(([k, v]) => [`WORDS.${k}`, v as string]));
    consts.set('HELP_NAME', HELP_NAME);
    for (const f of files(join(src, 'areas/staff'))) for (const [, name, value] of readFileSync(f, 'utf8').matchAll(/const ([A-Z_]+)(?::[^=]+)? = '([^']+)'/g)) if (!consts.has(name!)) consts.set(name!, value!);
    const titles = (code: string) => {
      const said = new Set<string>();
      for (const [, t] of code.matchAll(/<(?:h1|Title)[^>]*>([^<{]+)</g)) said.add(t!.trim());
      for (const [, t] of code.matchAll(/title="([^"]+)"/g)) said.add(t!);
      // A title worked out: every text in its expression, and every name of a text.
      for (const [line] of code.matchAll(/(?:title=\{|<h1[^>]*>\{|title(?::[^=\n]+)? = )[^\n]*/g)) {
        for (const [, t] of line.replaceAll("''", '').matchAll(/'([^']+)'/g)) said.add(t!);
        for (const [c] of line.matchAll(/\b[A-Z][\w.]+/g)) if (consts.has(c)) said.add(consts.get(c)!);
      }
      return said;
    };
    // Named after what they open (a purchase number, an article), or sections of one page with their own row of links.
    const other = new Set(['Home', 'Purchase', 'Answer', 'Wording', 'Opt-outs']);
    const router = readFileSync(join(src, 'app/router.tsx'), 'utf8');
    const wrong: string[] = [];
    let read = 0;
    for (const [route] of router.matchAll(/^const \w+Route = [\s\S]*?;$/gm)) {
      const file = /import\('\.\.\/(areas\/staff\/[^']+)'\)/.exec(route)?.[1];
      const found = /crumb: (?:'([^']+)'|([A-Z][\w.]+))/.exec(route) ?? /Screen\('[^']+', (?:'([^']+)'|([A-Z][\w.]+))/.exec(route);
      const crumb = found?.[1] ?? consts.get(found?.[2] ?? '');
      if (!file || !crumb || other.has(crumb)) continue;
      const path = normalize(join(src, `${file}.tsx`));
      if (!existsSync(path)) continue;
      read += 1;
      if (!titles(readFileSync(path, 'utf8')).has(crumb)) wrong.push(`${crumb}: ${file}`);
    }
    expect(read).toBeGreaterThan(90);
    expect(wrong).toEqual([]);
  });
});

describe('one home for each page on a phone', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  const at = (px: number) => vi.stubGlobal('matchMedia', (query: string) => ({ matches: px <= Number(/max-width: (\d+)px/.exec(query)?.[1] ?? 0), media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));
  const links = (me: Me, node: ReactNode) => {
    const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff/more'] }) });
    render(
      <RouterContextProvider router={router}>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })}>
          <StaffContext.Provider value={{ me, branch: me.branches?.[0]?.id ?? null, signOut: () => undefined }}>{node}</StaffContext.Provider>
        </QueryClientProvider>
      </RouterContextProvider>,
    );
    const rows = screen.getAllByRole('list').filter((l) => l.getAttribute('aria-label') !== 'Money shortcuts').flatMap((l) => [...l.querySelectorAll('a')]).map((a) => a.getAttribute('href') ?? '');
    cleanup();
    return rows;
  };

  it('lists no page on two of the tabs and their lists, and leaves none out', () => {
    at(412);
    const tabs = staffTabs(everything, { sells: true }).map((t) => t.to);
    const lists = { retail: links(everything, <RetailHome />), money: links(everything, <MoneyPage />), more: links(everything, <MorePage />) };
    const all = [...tabs, ...lists.retail, ...lists.money, ...lists.more];
    expect(all.filter((to, i) => all.indexOf(to) !== i)).toEqual([]);
    // Whatever the menu lists on a laptop is on one of them.
    const menu = staffMenu(everything, { sells: true }).flatMap((g) => g.links.map((l) => l.to));
    for (const to of menu) expect(all.some((a) => a.split(/[?#]/)[0] === to), to).toBe(true);
  });

  it('never opens Retail on an empty page: someone with only the pages of the tabs keeps them there', () => {
    at(412);
    const seller = { ...base, permissions: ['retail.sale.create'], permission_scopes: { 'retail.sale.create': scope } } as Me;
    expect(links(seller, <RetailHome />)).toContain('/staff/retail/sale');
  });

  it('keeps every page on Retail on a laptop, which has no tabs', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }));
    const wide = links(everything, <RetailHome />);
    expect(wide).toContain('/staff/retail/sale');
    expect(wide).toContain('/staff/retail/cash-summary');
  });
});
