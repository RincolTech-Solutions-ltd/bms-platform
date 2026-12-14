// Issue #1107: the pictures in docs/ui/public-page-1107, at 412x900 (phone, 2x, touch), with reduced motion. The public page
// /about with Try it yourself off (BMS_DEMO_SHOP_URL empty, the default) and on (an /app-config.json that names the demo shop),
// and the sign-in page with its What is this app? link. No page may scroll sideways and /about may make no API data call (the
// tab icon and manifest are the host's public branding files, ADR-164); a miss is printed and fails the run.
//
//   npx vite --port 5174
//   node scripts/public-page-screenshots.mjs

import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

const BASE = process.env.PUBLIC_URL ?? 'http://localhost:5174';
const DEMO_SHOP_URL = 'https://demoshop-bms-staging.rincoltech.com/sign-in';
const OUT = new URL('../../docs/ui/public-page-1107/', import.meta.url);
mkdirSync(OUT, { recursive: true });
const problems = [];

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 412, height: 900 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });

async function shot(path, name, full, demoShopUrl = '') {
  const page = await context.newPage();
  await page.route('**/app-config.json', (route) =>
    route.fulfill({ contentType: 'application/json', body: JSON.stringify({ tenantHostPattern: '{slug}.localhost', platformHost: 'localhost', demoShopUrl }) }),
  );
  const api = [];
  page.on('request', (r) => {
    if (new URL(r.url()).pathname.startsWith('/api/') && r.resourceType() !== 'image' && r.resourceType() !== 'manifest') api.push(r.url());
  });
  await page.goto(BASE + path, { waitUntil: 'networkidle' });
  await page.getByRole('heading', { level: 1 }).first().waitFor();
  const wide = await page.evaluate(() => document.documentElement.scrollWidth);
  if (wide > 412) problems.push(`${name}: scrolls sideways (${wide}px)`);
  if (path === '/about' && api.length > 0) problems.push(`${name}: asked the API ${api.join(', ')}`);
  await page.screenshot({ path: new URL(`${name}.png`, OUT).pathname, fullPage: full });
  await page.close();
}

await shot('/about', 'about', true);
await shot('/about', 'about-with-demo-link', true, DEMO_SHOP_URL);
await shot('/sign-in', 'sign-in-link', false);
await browser.close();

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log('public page pictures written');
