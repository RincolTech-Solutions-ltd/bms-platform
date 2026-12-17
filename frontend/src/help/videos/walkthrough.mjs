// The walkthrough tests (walkthrough suite, issue #1197, slice #1198, ADR-185): every how-to video script is also an end-to-end
// test. This runs the scripts the way the recorder does, with no recording, no voice and no overlay, and fails on the first step of
// a script that cannot find its control or whose check (`d.see`) fails, with a screenshot and the step's name:
//
//   npm run walkthrough [-- article-id ...]                 (make walkthrough) on the mock seed: fast, on every pull request
//   npm run walkthrough -- --staging [article-id ...]       against the staging demo businesses: nightly
//
// On the mock it starts its own Vite dev server on each script's fabricated seed, as the recorder does: no backend, no tenant, no
// secret. Against staging it opens https://<tenant>-bms-staging.rincoltech.com for each script that names its `staging` tenant,
// signs in with WALKTHROUGH_<TENANT>_LOGIN and WALKTHROUGH_<TENANT>_PASSWORD (GitHub secrets in the workflow; demoshop's public
// demo login is read from its sign-in page when they are not set), and runs the same steps against the real server. A script with
// no `staging` is skipped there, with its reason. Every name a staging run makes carries the run's mark (`d.unique`), so the
// nightly run repeats on the same data. Never point it at a client's business: it refuses any address but a staging demo.
//
// It writes walkthrough-results/results.json, summary.md (the table the nightly issue shows) and a PNG of each failed step, and
// exits 1 when a script failed (docs/runbooks/help-videos.md, "Walkthrough tests").

import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { driver } from './driver.mjs';
import { openContext, problemsOf, startApp } from './record.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const FRONTEND = fileURLToPath(new URL('../../../', import.meta.url));
const OUT = join(FRONTEND, 'walkthrough-results');

/** The staging businesses a walkthrough test may use: fabricated demos only, never a client's (ADR-185). */
export const STAGING_TENANTS = ['demoshop', 'retaildemo', 'tradedemo', 'lendingdemo'];

/** The address of a staging demo business. */
export function stagingUrl(tenant) {
  if (!STAGING_TENANTS.includes(tenant)) throw new Error(`${tenant} is not a staging demo business; a walkthrough test never runs anywhere else`);
  return `https://${tenant}-bms-staging.rincoltech.com`;
}

/** The names of the secrets that hold a staging business's login: WALKTHROUGH_RETAILDEMO_LOGIN and WALKTHROUGH_RETAILDEMO_PASSWORD. */
export function secretNames(tenant) {
  const key = tenant.toUpperCase().replace(/[^A-Z0-9]/g, '_');
  return { login: `WALKTHROUGH_${key}_LOGIN`, password: `WALKTHROUGH_${key}_PASSWORD` };
}

/** A short mark of this run, for the names a staging run makes: the day and a few letters, "d1217k3f". */
export function runMark(now = new Date(), random = Math.random) {
  const day = `${String(now.getUTCMonth() + 1).padStart(2, '0')}${String(now.getUTCDate()).padStart(2, '0')}`;
  return `d${day}${random().toString(36).slice(2, 5)}`;
}

/** The Markdown table of a run: one row per script, the failing step and its error, for the summary and the nightly issue. */
export function summary(results, { target, url } = {}) {
  const failed = results.filter((r) => r.result === 'failed');
  const rows = results.map((r) => `| ${r.id} | ${r.where} | ${r.result === 'passed' ? 'passed' : r.result === 'skipped' ? 'skipped' : '**failed**'} | ${r.step ?? ''} | ${(r.error ?? r.reason ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ')} |`);
  return [
    `Walkthrough tests on ${target}: ${results.filter((r) => r.result === 'passed').length} passed, ${failed.length} failed, ${results.filter((r) => r.result === 'skipped').length} skipped.`,
    url ? `\nRun: ${url}` : '',
    '',
    '| Script | Where | Result | Step | What went wrong |',
    '|---|---|---|---|---|',
    ...rows,
    '',
  ].join('\n');
}

/** Signs in on a staging business with its login, and waits for the staff app. */
async function signIn(page, base, tenant) {
  const names = secretNames(tenant);
  let login = process.env[names.login];
  let password = process.env[names.password];
  if ((!login || !password) && tenant === 'demoshop') {
    // The demo business shows its login to everyone on its sign-in page (ADR-163), so it needs no secret.
    const branding = await (await fetch(`${base}/api/v1/branding`)).json();
    login = branding.demo?.email;
    password = branding.demo?.password;
  }
  if (!login || !password) throw new Error(`no login for ${tenant}: set the secrets ${names.login} and ${names.password}`);
  await page.goto(`${base}/sign-in`);
  await page.getByLabel('Email or phone').fill(login);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.waitForURL(/\/staff(\/|$)/, { timeout: 45000 });
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await closeTour(page, tenant);
}

/**
 * Closes the first-run tour if it stands in front of the screen. On a business of our own (retaildemo and the others) it ticks
 * "Do not show tours again", which is saved on that login. Never on demoshop: its login is the one every prospect shares
 * (ADR-163), and although the nightly reset puts its preferences back (DemoLoginService sets preferences to {}), a run at 03:30
 * would turn the tour off for every visitor of that day. There it only taps "Skip the tour", which hides it until the page loads
 * again, so it is closed again after each load.
 */
export async function closeTour(page, tenant) {
  const skip = page.getByRole('button', { name: 'Skip the tour' });
  // The tour starts by itself shortly after a page loads, once per load.
  if (!(await skip.waitFor({ state: 'visible', timeout: 3000 }).then(() => true, () => false))) return;
  if (tenant !== 'demoshop') await page.getByRole('checkbox', { name: 'Do not show tours again' }).check();
  await skip.click();
}

/** What went wrong, in one line: the error's first line, and Playwright's first "waiting for" line, which names the control. */
export function errorText(e) {
  const lines = String(e?.message ?? e).split('\n').map((l) => l.trim()).filter(Boolean);
  const waiting = lines.find((l) => /waiting for/i.test(l));
  return [lines[0] ?? '', waiting && waiting !== lines[0] ? waiting.replace(/^-\s*/, '') : ''].filter(Boolean).join(' ');
}

/** Opens a page; a navigation the app itself interrupts (its own redirect after sign-in) is tried once more. */
async function open(page, url) {
  try {
    await page.goto(url);
  } catch (e) {
    if (!/ERR_ABORTED|interrupted/i.test(String(e?.message ?? e))) throw e;
    await page.waitForLoadState('networkidle').catch(() => undefined);
    await page.goto(url);
  }
}

/** Runs one script as a test on a page; returns its result. */
async function runOne(browser, script, { mode, base, tenant, run }) {
  const id = script.article;
  const where = mode === 'staging' ? tenant : `mock ${script.seed ?? 'demo-shop'}`;
  const context = await openContext(browser, script, { mock: mode === 'mock', overlay: false });
  const page = await context.newPage();
  page.setDefaultNavigationTimeout(60000);
  page.setDefaultTimeout(30000);
  const d = driver(page, { mode, run });
  const shot = async (name) => {
    const file = join(OUT, `${id}-${name}.png`);
    await page.screenshot({ path: file, fullPage: false }).catch(() => undefined);
    return file;
  };
  const started = Date.now();
  try {
    try {
      if (mode === 'staging') await signIn(page, base, tenant);
      await open(page, base + script.start);
      await page.waitForLoadState('networkidle').catch(() => undefined);
      if (mode === 'staging') await closeTour(page, tenant);
      if (mode === 'staging' && script.stagingSetup) await script.stagingSetup(d);
      else if (script.setup) await script.setup(d);
    } catch (e) {
      return { id, where, result: 'failed', step: 'sign in, the first screen or the setup', error: errorText(e), screenshot: await shot('start'), seconds: (Date.now() - started) / 1000 };
    }
    // A step that cannot find its control fails within 15 s on the mock, as in the recorder; the real server gets 45 s, since a
    // save there (an item in six sizes with its photo) may take a while on a slow night.
    page.setDefaultTimeout(mode === 'staging' ? 45000 : 15000);
    for (const [i, step] of script.steps.entries()) {
      try {
        await step.run(d);
        if (step.after) await step.after(d);
      } catch (e) {
        return { id, where, result: 'failed', step: `${i + 1} (${step.caption})`, error: errorText(e), screenshot: await shot(`step-${i + 1}`), seconds: (Date.now() - started) / 1000 };
      }
    }
    return { id, where, result: 'passed', seconds: (Date.now() - started) / 1000 };
  } finally {
    await context.close();
  }
}

/** Loads the scripts named (or every one), checking each is in the house style. */
export async function loadScripts(wanted = []) {
  const names = readdirSync(HERE).filter((n) => n.endsWith('.video.mjs')).sort();
  const chosen = names.filter((n) => wanted.length === 0 || wanted.includes(n.replace(/\.video\.mjs$/, '')));
  if (chosen.length === 0) throw new Error(`no video script for ${wanted.join(', ')}`);
  const scripts = [];
  for (const name of chosen) {
    const script = (await import(pathToFileURL(join(HERE, name)).href)).default;
    const wrong = problemsOf(script);
    if (wrong.length > 0) throw new Error(`${name}:\n- ${wrong.join('\n- ')}`);
    scripts.push(script);
  }
  return scripts;
}

async function main() {
  const args = process.argv.slice(2);
  const mode = args.includes('--staging') ? 'staging' : 'mock';
  const wanted = args.filter((a) => !a.startsWith('--'));
  const scripts = await loadScripts(wanted);
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  const run = runMark();
  const results = [];
  const browser = await chromium.launch();
  try {
    if (mode === 'mock') {
      // A screen not shipped yet waits, as in the recorder; naming it runs it anyway.
      for (const s of scripts.filter((x) => x.pending && wanted.length === 0)) results.push({ id: s.article, where: 'mock', result: 'skipped', reason: `pending: ${s.pending}` });
      const live = scripts.filter((s) => !(s.pending && wanted.length === 0));
      for (const seed of [...new Set(live.map((s) => s.seed ?? 'demo-shop'))]) {
        const app = await startApp(seed);
        try {
          for (const script of live.filter((s) => (s.seed ?? 'demo-shop') === seed)) {
            const r = await runOne(browser, script, { mode, base: app.url });
            console.log(`[walkthrough] ${r.id} on ${r.where}: ${r.result}${r.step ? ` at step ${r.step}: ${r.error}` : ''} (${r.seconds.toFixed(1)} s)`);
            results.push(r);
          }
        } finally {
          await app.close();
        }
      }
    } else {
      for (const script of scripts) {
        if (!script.staging) {
          results.push({ id: script.article, where: 'staging', result: 'skipped', reason: script.stagingSkip ?? 'not set up for staging yet' });
          continue;
        }
        const r = await runOne(browser, script, { mode, base: stagingUrl(script.staging), tenant: script.staging, run });
        console.log(`[walkthrough] ${r.id} on ${r.where}: ${r.result}${r.step ? ` at step ${r.step}: ${r.error}` : ''} (${r.seconds.toFixed(1)} s)`);
        results.push(r);
      }
    }
  } finally {
    await browser.close();
  }
  const url = process.env.GITHUB_SERVER_URL && process.env.GITHUB_RUN_ID ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}` : undefined;
  writeFileSync(join(OUT, 'results.json'), `${JSON.stringify({ target: mode, run, results }, null, 2)}\n`);
  const text = summary(results, { target: mode === 'staging' ? 'staging' : 'the mock', url });
  writeFileSync(join(OUT, 'summary.md'), text);
  console.log(`\n${text}`);
  if (results.some((r) => r.result === 'failed')) process.exit(1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await main();
}

