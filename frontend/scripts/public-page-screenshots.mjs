// Issue #1107: the pictures in docs/ui/public-page-1107, at 412x900 (phone, 2x, touch), with reduced motion. The public page
// /about with Try it yourself off (the default) and on, and the sign-in page with its What is this app? link. No page may
// scroll sideways and /about may ask nothing of the API; a miss is printed and fails the run.
//
//   npx vite --port 5174
//   VITE_BMS_DEMO_LINK=on npx vite --port 5175
//   node scripts/public-page-screenshots.mjs

import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

const OFF = process.env.PUBLIC_URL ?? 'http://localhost:5174';
const ON = process.env.PUBLIC_DEMO_URL ?? 'http://localhost:5175';
const OUT = new URL('../../docs/ui/public-page-1107/', import.meta.url);
mkdirSync(OUT, { recursive: true });
const problems = [];

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 412, height: 900 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });

async function shot(base, path, name, full) {
  const page = await context.newPage();
  const api = [];
  page.on('request', (r) => {
    if (new URL(r.url()).pathname.startsWith('/api/') && r.resourceType() !== 'image' && r.resourceType() !== 'manifest') api.push(r.url());
  });
  await page.goto(base + path, { waitUntil: 'networkidle' });
  await page.getByRole('heading', { level: 1 }).first().waitFor();
  const wide = await page.evaluate(() => document.documentElement.scrollWidth);
  if (wide > 412) problems.push(`${name}: scrolls sideways (${wide}px)`);
  if (path === '/about' && api.length > 0) problems.push(`${name}: asked the API ${api.join(', ')}`);
  await page.screenshot({ path: new URL(`${name}.png`, OUT).pathname, fullPage: full });
  await page.close();
}

await shot(OFF, '/about', 'about', true);
await shot(ON, '/about', 'about-with-demo-link', true);
await shot(OFF, '/sign-in', 'sign-in-link', false);
await browser.close();

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log('public page pictures written');
