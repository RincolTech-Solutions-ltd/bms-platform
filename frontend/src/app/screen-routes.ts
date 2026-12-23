// Which screen files an address needs (#1425), read from the text of router.tsx by the build (vite.config.ts), so a worker can tell
// whether an opened screen of a new build is on the phone whole. An address this does not know is never called ready, and the saved
// version opens; screen-routes.test.ts compares it with the router itself.

export interface ScreenRoute {
  /** The whole address, with $names for its parameters. */
  path: string;
  /** The screen files it loads, its layouts' first, as router.tsx writes them. */
  files: string[];
}

export function screenRoutes(source: string): ScreenRoute[] {
  const helpers = new Map([...source.matchAll(/^const (\w+Screen) = [\s\S]*?getParentRoute: \(\) => (\w+)/gm)].map((m) => [m[1], m[2]]));
  const routes = new Map<string, { parent: string; path: string; files: string[] }>();
  for (const text of source.split(/^(?=const |export |function )/m)) {
    const name = /^const (\w+Route) = /.exec(text)?.[1];
    if (!name) continue;
    const helped = /^const \w+ = (\w+Screen)\(\s*'([^']*)'/.exec(text);
    const parent = helped ? helpers.get(helped[1]) : /getParentRoute: \(\) => (\w+)/.exec(text)?.[1];
    const path = helped ? helped[2] : /\bpath: '([^']*)'/.exec(text)?.[1];
    if (parent === undefined || path === undefined) continue;
    routes.set(name, { parent, path, files: [...text.matchAll(/\bimport\('([^']+)'\)/g)].map((m) => m[1] ?? '') });
  }
  const whole = (name: string): ScreenRoute => {
    const own = routes.get(name);
    if (!own) return { path: '', files: [] };
    const above = whole(own.parent);
    return { path: `${above.path}${own.path === '/' ? '' : own.path}`, files: [...above.files, ...own.files] };
  };
  return [...routes.keys()].map(whole).map((r) => ({ ...r, path: r.path || '/' }));
}
