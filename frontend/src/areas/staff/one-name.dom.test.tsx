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
import { moneyLinks, moneyShortcuts, staffTabs } from './tabs';
import { tourTitle } from '../../tour/model';
import { TOURS } from '../../tour/tours';

// One name and one home for each page (issue #1412, FR-UXN-30, ADR-216): the menu, the search, the breadcrumb, the title on the page,
// its tour and every list that links it say the same words, and on a phone no page is listed on two of Retail, Money and More.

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

const src = join(process.cwd(), 'src');
const sources = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(join(dir, e.name)) : /(?<!\.test)\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []));
/** Every text the staff files keep under a name: WORDS and the constants in capitals. */
const consts = new Map<string, string>([...Object.entries(WORDS).map(([k, v]) => [`WORDS.${k}`, v] as const), ['HELP_NAME', HELP_NAME]]);
for (const f of sources(join(src, 'areas/staff'))) for (const [, name, value] of readFileSync(f, 'utf8').matchAll(/const ([A-Z_]+)(?::[^=]+)? = '([^']+)'/g)) if (!consts.has(name!)) consts.set(name!, value!);

/** The routes whose page file matches `where`: their address as the route declares it, their breadcrumb and the file. */
function routeFiles(where: RegExp): { path: string; crumb: string | undefined; file: string }[] {
  const router = readFileSync(join(src, 'app/router.tsx'), 'utf8');
  return [...router.matchAll(/^const \w+Route = [\s\S]*?;$/gm)].flatMap(([route]) => {
    const file = where.exec(route)?.[1];
    if (!file) return [];
    const found = /crumb: (?:'([^']+)'|([A-Z][\w.]+))/.exec(route) ?? /Screen\('[^']+', (?:'([^']+)'|([A-Z][\w.]+))/.exec(route);
    const path = normalize(join(src, `${file}.tsx`));
    expect(existsSync(path), path).toBe(true);
    return [{ path: /path: '([^']+)'/.exec(route)?.[1] ?? '', crumb: found?.[1] ?? consts.get(found?.[2] ?? ''), file: path }];
  });
}

/**
 * Every main title a page's file can draw: the h1, the phone's title row, and the title a gate or a refusal draws for the page. Each
 * text of a title worked out counts, and a name of a text by its text; words with a value in them (a purchase number) name a record.
 */
function mainTitles(code: string): string[] {
  const said: string[] = [];
  const worked = (expression: string) => {
    if (/^\s*title\s*$/.test(expression)) {
      for (const [, line] of code.matchAll(/\btitle(?::[^=\n]+)? = ([^\n]*)/g)) worked(line!);
      return;
    }
    // The text a value is compared with is not a title.
    const text = expression.replace(/[=!]== '[^']*'/g, '').replaceAll("''", '').replace(/`[^`]*`/g, '');
    for (const [, t] of text.matchAll(/'([^']+)'/g)) said.push(t!);
    for (const [c] of text.matchAll(/\b[A-Z][\w.]+/g)) if (consts.has(c)) said.push(consts.get(c)!);
  };
  for (const [, words, expression] of code.matchAll(/<(?:h1|Title)\b[^>]*>(?:([^<{\n]+)|\{([^\n]*?)\}<)/g)) {
    if (words) said.push(words.trim());
    else worked(expression!);
  }
  for (const [, words, expression] of code.matchAll(/<(?:PageTitle|PageFrame|RefusedPage|StepHeader|\w*Gate)\b(?:[^>]|=>)*?\btitle=(?:"([^"]+)"|\{([^\n]*?)\}(?=[ >\n]))/g)) {
    if (words) said.push(words);
    else worked(expression!);
  }
  return said;
}

describe('one name for each page', () => {
  it.each(named.map((s) => [s.path, s.label] as const))('%s is "%s" in the breadcrumb too', (path, label) => {
    expect(crumbOf(path)).toBe(label);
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

  it('is on every tab, and on every shortcut of Money, which opens the page it is named after', () => {
    const opens = [...staffTabs(everything, { sells: true }), ...moneyShortcuts(everything)];
    expect(moneyShortcuts(everything).length).toBe(4);
    expect(opens.filter((l) => crumbOf(l.to) !== l.label).map((l) => `${l.to}: ${l.label} / ${crumbOf(l.to)}`)).toEqual([]);
  });

  it('is what the page tour says above its steps, and an operator page\'s tour says the title of the page', () => {
    const pages = TOURS.filter((t) => t.page !== undefined);
    const staff = pages.filter((t) => t.page!.startsWith('/staff'));
    expect(staff.length).toBeGreaterThan(130);
    // Named by the route table alone, so a tour cannot carry a name of its own.
    expect(staff.filter((t) => t.title !== undefined).map((t) => t.id)).toEqual([]);
    expect(staff.filter((t) => crumbOf(t.page!) === undefined || tourTitle(t, appRouter.routesByPath) !== `This page: ${crumbOf(t.page!)}`).map((t) => t.id)).toEqual([]);
    // Outside the staff area there are no breadcrumbs: the tour writes the title of the page's own file.
    const files = routeFiles(/import\('\.\.\/(areas\/(?:platform|onboarding)\/[^']+)'\)/);
    // Titled by the business and its import.
    const records: Record<string, string> = { '/platform/businesses/$tenantId': 'Business', '/platform/imports/$slug/$runId': 'Import' };
    const other = pages.filter((t) => !t.page!.startsWith('/staff'));
    expect(other.length).toBeGreaterThan(8);
    for (const t of other) {
      const file = files.find((f) => t.page!.replace('/platform', '') === f.path || t.page === f.path)?.file;
      const said = records[t.page!] ?? (file && mainTitles(readFileSync(file, 'utf8')).find((n) => t.title === `This page: ${n}`));
      expect(t.title, t.page).toBe(`This page: ${said}`);
    }
  });

  it('is the only title of the page: every main title in a page\'s file is the breadcrumb of a route of that file, and each has one', () => {
    // Titles that name a step or a record of the page and not the page itself.
    const steps = new Set(['Sign off the import', 'Change an expense']);
    // Named after what they open (an article), sections of Text messages, whose title its layout draws, or the greeting of Home.
    const untitled = new Set(['help/page.tsx Answer', 'sms/wording.tsx Wording', 'sms/opt-outs.tsx No texts to', 'sms/settings.tsx Text messages', 'staff/home.tsx Home', 'staff/route.tsx Home']);
    const crumbs = new Map<string, Set<string>>();
    for (const { file, crumb } of routeFiles(/import\('\.\.\/(areas\/staff\/[^']+)'\)/)) if (crumb) crumbs.set(file, (crumbs.get(file) ?? new Set()).add(crumb));
    expect(crumbs.size).toBeGreaterThan(90);
    const wrong: string[] = [];
    for (const [file, names] of crumbs) {
      const said = new Set(mainTitles(readFileSync(file, 'utf8')));
      const at = file.slice(file.indexOf('areas'));
      for (const n of names) if (!untitled.has(`${file.split('/').slice(-2).join('/')} ${n}`) && !said.has(n)) wrong.push(`${at}: no title "${n}"`);
      for (const n of said) if (!names.has(n) && !steps.has(n)) wrong.push(`${at}: "${n}" is not its name`);
    }
    expect(wrong).toEqual([]);
  });

  it('would notice a second name', () => {
    expect(mainTitles('<h1>Staff</h1>\n<h1>People</h1>')).toEqual(['Staff', 'People']);
    expect(mainTitles("<Gate screen=\"expenses\" title={edit ? 'Change it' : 'Add expense'}>")).toEqual(['Change it', 'Add expense']);
    expect(mainTitles('<Card title="Not a page">')).toEqual([]);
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
