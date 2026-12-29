// The help videos' files live out of git (issue #1105, ADR-162 decision 9): each recorded MP4, poster and captions file is an
// asset of the rolling GitHub release `help-videos` of this repository, named `<article>-<version>.<kind>`, where version is the
// hash the manifest already carries. Assets are only ever added, so an older build still finds its files.
//
//   node scripts/help-videos.mjs fetch      writes public/help-videos/<article>.{mp4,jpg,vtt} for every manifest entry, from the
//                                           release, and checks each file's SHA-256 against the manifest. A file that did not
//                                           arrive whole is tried 3 times in all. The web image runs it before
//                                           `npm run build`, so Caddy serves /help-videos/* from the image as before.
//   node scripts/help-videos.mjs publish    uploads the files the recorder just wrote (public/help-videos) that the release does
//                                           not hold yet. Needs GITHUB_TOKEN (or GH_TOKEN) with contents: write.
//
// HELP_VIDEOS_REPO (owner/name) and HELP_VIDEOS_TAG change where; the defaults are this repository and `help-videos`.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const REPO = process.env.HELP_VIDEOS_REPO || 'RincolTech-Solutions-ltd/bms-platform';
const TAG = process.env.HELP_VIDEOS_TAG || 'help-videos';
const OUT = new URL('../public/help-videos/', import.meta.url);
const MANIFEST = new URL('../src/help/videos/manifest.json', import.meta.url);
const KINDS = { mp4: 'video/mp4', jpg: 'image/jpeg', vtt: 'text/vtt' };

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const manifest = () => JSON.parse(readFileSync(MANIFEST, 'utf8'));

/** Every file the manifest names: where it is served from, its asset name on the release and its SHA-256. */
export function files(entries) {
  return Object.entries(entries).flatMap(([id, video]) =>
    Object.keys(KINDS).map((kind) => ({ id, kind, local: `${id}.${kind}`, asset: `${id}-${video.version}.${kind}`, sha256: video.sha256?.[kind] })),
  );
}

const sleep = (ms) => new Promise((done) => { setTimeout(done, ms); });

/**
 * How long, in milliseconds: one request with its body (the largest video, 7 MB, needs a line of 1 Mbit/s), the pauses between the
 * rounds, and all files together (all 195 need about 3.6 Mbit/s to fit). The last one ends the step well inside the 30 minutes of a CI
 * part, so that it says what is missing.
 */
const LIMITS = { request: 60_000, pauses: [5_000, 20_000], all: 600_000 };

/**
 * Tries every file, then only those that failed again after each pause (issue #1685), because one lost download is not a fault.
 * `tryOne` answers nothing for a file that is there, or its problem and whether another try can help; a request that breaks off can.
 * It hands the signal to its request, which ends one that hangs, while it connects or in its body. Once the time for all files is
 * over nothing more is asked for. Returns the problems that stayed, every file not reached among them.
 */
export async function inRounds(list, tryOne, limits = LIMITS) {
  const problems = [];
  const over = AbortSignal.timeout(limits.all);
  let left = list.map((file) => ({ file, text: `${file.asset}: not asked for, the ${limits.all / 1000} s for all files were over` }));
  for (let round = 0; left.length > 0; round++) {
    const again = [];
    for (const { file, text } of left) {
      if (over.aborted) {
        problems.push(text);
        continue;
      }
      const problem = await tryOne(file, AbortSignal.any([AbortSignal.timeout(limits.request), over])).catch((e) => ({ text: `${file.asset}: ${e.cause?.code ?? e.message}`, again: true }));
      if (!problem) continue;
      if (problem.again && round < limits.pauses.length) again.push({ file, text: problem.text });
      else problems.push(problem.text);
    }
    if (again.length > 0 && !over.aborted) {
      console.warn(`[help-videos] ${again.length} file(s) did not arrive, trying again in ${limits.pauses[round] / 1000} s: ${again.slice(0, 5).map((f) => f.file.asset).join(', ')}`);
      await sleep(limits.pauses[round]);
    }
    left = again;
  }
  return problems;
}

async function fetchAll() {
  mkdirSync(OUT, { recursive: true });
  let fetched = 0;
  const problems = await inRounds(files(manifest()), async (f, signal) => {
    if (!f.sha256) return { text: `${f.local}: the manifest has no SHA-256 for it; re-record it` };
    const target = new URL(f.local, OUT);
    if (existsSync(target) && sha256(readFileSync(target)) === f.sha256) return undefined;
    const url = `https://github.com/${REPO}/releases/download/${TAG}/${f.asset}`;
    const res = await fetch(url, { signal });
    // The release does not hold it: that does not change by asking again.
    if (res.status === 404) return { text: `${f.asset}: 404 from ${url}; publish it (node scripts/help-videos.mjs publish)` };
    if (!res.ok) return { text: `${f.asset}: ${res.status} from ${url}`, again: true };
    const bytes = Buffer.from(await res.arrayBuffer());
    if (sha256(bytes) !== f.sha256) return { text: `${f.asset}: SHA-256 ${sha256(bytes)}, the manifest says ${f.sha256}`, again: true };
    writeFileSync(target, bytes);
    fetched++;
    return undefined;
  });
  if (problems.length > 0) throw new Error(`help videos not fetched:\n- ${problems.join('\n- ')}`);
  console.log(`[help-videos] ${files(manifest()).length} files in public/help-videos, ${fetched} fetched from ${REPO} release ${TAG}`);
}

async function publish() {
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (!token) throw new Error('publish needs GITHUB_TOKEN or GH_TOKEN with contents: write');
  const api = async (url, init = {}) => {
    const res = await fetch(url.startsWith('https:') ? url : `https://api.github.com/repos/${REPO}${url}`, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...init.headers },
    });
    if (!res.ok && res.status !== 404) throw new Error(`${init.method ?? 'GET'} ${url}: ${res.status} ${await res.text()}`);
    return res.status === 404 ? null : res.json();
  };
  let release = await api(`/releases/tags/${TAG}`);
  if (!release) {
    release = await api('/releases', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tag_name: TAG,
        name: 'Help videos',
        body: 'The how-to videos of the in-app help (issue #1098, ADR-162). Each asset is <article>-<version>.<kind>; the web image fetches the ones frontend/src/help/videos/manifest.json names. Assets are only added, never replaced.',
        prerelease: true,
        make_latest: 'false',
      }),
    });
  }
  const held = new Set();
  for (let page = 1; ; page++) {
    const batch = await api(`/releases/${release.id}/assets?per_page=100&page=${page}`);
    for (const a of batch) held.add(a.name);
    if (batch.length < 100) break;
  }
  let sent = 0;
  for (const f of files(manifest())) {
    if (held.has(f.asset)) continue;
    const target = new URL(f.local, OUT);
    if (!existsSync(target)) throw new Error(`${f.local} is not in public/help-videos; record it first`);
    const bytes = readFileSync(target);
    if (sha256(bytes) !== f.sha256) throw new Error(`${f.local} is not the file the manifest names; record it again`);
    await api(`https://uploads.github.com/repos/${REPO}/releases/${release.id}/assets?name=${encodeURIComponent(f.asset)}`, {
      method: 'POST',
      headers: { 'Content-Type': KINDS[f.kind] },
      body: bytes,
    });
    console.log(`[help-videos] published ${f.asset} (${(bytes.length / 1048576).toFixed(2)} MB)`);
    sent++;
  }
  console.log(`[help-videos] release ${TAG}: ${sent} new assets, ${held.size + sent} in all`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const command = process.argv[2];
  if (command === 'fetch') await fetchAll();
  else if (command === 'publish') await publish();
  else {
    console.error('usage: node scripts/help-videos.mjs fetch|publish');
    process.exit(2);
  }
}
