// Issue #1107: the pictures in docs/ui/public-page-1107, at 412x900 (phone, 2x, touch), with reduced motion. The public page
// /about with Try it yourself off (no demoLink, as on production) and on (demoLink on in /app-config.json, as on staging), and the
// sign-in page with its What is this app? link. /app-config.json is answered here as the web container would. No page may scroll
// sideways and /about may make no API data call (the tab icon and manifest index.html names are the host's, ADR-164 decision 2,
// so image and manifest requests are not counted); a miss is printed and fails the run.
//
//   npx vite --port 5174
//   node scripts/public-page-screenshots.mjs

import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

const BASE = process.env.PUBLIC_URL ?? 'http://localhost:5174';
const OUT = new URL('../../docs/ui/public-page-1107/', import.meta.url);
mkdirSync(OUT, { recursive: true });
const problems = [];

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 412, height: 900 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });

async function shot(demoLink, path, name, full) {
  const page = await context.newPage();
  await page.route('**/app-config.json', (route) =>
    route.fulfill({ contentType: 'application/json', body: JSON.stringify({ tenantHostPattern: '{slug}.localhost', platformHost: 'localhost', demoLink }) }),
  );
  const api = [];
  page.on('request', (r) => {
    if (new URL(r.url()).pathname.startsWith('/api/') && r.resourceType() !== 'image' && r.resourceType() !== 'manifest') api.push(r.url());
  });
  await page.goto(BASE + path, { waitUntil: 'networkidle' });
  await page.getByRole('heading', { level: 1 }).first().waitFor();
  const wide = await page.evaluate(() => document.documentElement.scrollWidth);
  if (wide > 412) problems.push(`${name}: scrolls sideways (${wide}px)`);
  if (path === '/about' && name.includes('demo') !== (await page.getByTestId('public-demo').count()) > 0) problems.push(`${name}: Try it yourself is wrong`);
  if (path === '/about' && api.length > 0) problems.push(`${name}: asked the API ${api.join(', ')}`);
  await page.screenshot({ path: new URL(`${name}.png`, OUT).pathname, fullPage: full });
  await page.close();
}

await shot('off', '/about', 'about', true);
await shot('on', '/about', 'about-with-demo-link', true);
await shot('off', '/sign-in', 'sign-in-link', false);
await browser.close();

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log('public page pictures written');
