import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Rollup } from 'vite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DEMO_SHOP, NEW_SHOP, UNNAMED_SHOP, demoShopSeed } from '../../api/retail-mock-demo-shop';
import { offlineFiles } from '../../../vite.config';
import { ARTICLES } from '../corpus';
import { files, inRounds } from '../../../scripts/help-videos.mjs';
import { inWords, totalInWords } from '../../api/retail-documents-mock';
import { BROKEN, OVERLAY, TEST_PAUSE, WAITING } from './driver.mjs';
import { APP, BLUE, CANVAS, INK, pictureFilter } from './frame.mjs';
import { CLOTHES_SHOP } from '../../api/retail-mock-clothes-shop';
import { WHOLESALER } from '../../api/retail-mock-wholesaler';
import { LENDING_GROUP, balancesOf, createBook } from './lending-book.mjs';
import { comparedWith, periodsOf } from './lending.mjs';
import { KINDS, pictureSvg } from './pictures.mjs';
import { STAGING_TENANTS, runMark, secretNames, stagingUrl, summary } from './walkthrough.mjs';
import { BUSINESS, CLOSING, FASTEST, GAP, LEAD, SPREAD, TAIL, UNSAID, VOICE, articleTitle, pace, problemsOf, retime, sentences, spans, stepLength, timeline, tooFast, vtt, vttTime } from './record.mjs';
import manifest from './manifest.json';

// The how-to videos (issue #1098, ADR-162): every video script sits next to its article and has a recorded video; the videos stay
// outside the offline precache and the run-time list, so the app shell does not grow; and the Demo Shop they show is fabricated.
// The MP4, poster and captions files are assets of the help-videos release, not git (issue #1105): the manifest names each by its
// SHA-256, and the file checks below run on the files `npm run help:videos:fetch` (CI, the web image) or the recorder wrote.

const HERE = new URL('./', import.meta.url);
const VIDEOS = new URL('../../../public/help-videos/', import.meta.url);
const PICTURES = new URL('../../../public/help/', import.meta.url);
const CONFIG = readFileSync(new URL('../../../vite.config.ts', import.meta.url), 'utf8');
const sha = (url: URL) => createHash('sha256').update(readFileSync(url)).digest('hex');
const fetched = Object.keys(manifest).every((id) => ['mp4', 'jpg', 'vtt'].every((kind) => existsSync(new URL(`${id}.${kind}`, VIDEOS))));
const scripts = readdirSync(HERE).filter((n) => n.endsWith('.video.mjs')).map((n) => n.replace(/\.video\.mjs$/, '')).sort();
interface Script { article: string; title: string; outcome: string; start: string; seed?: string; pending?: string; staging?: string; stagingSkip?: string; steps: { caption: string; say: string }[] }
const modules = Object.fromEntries(
  Object.entries(import.meta.glob<{ default: Script }>('./*.video.mjs', { eager: true })).map(([path, m]) => [path.replace(/^\.\/|\.video\.mjs$/g, ''), m.default]),
);
/** The script of a video, by its article id. */
function script(id: string): Script {
  const found = modules[id];
  if (!found) throw new Error(`no script ${id}`);
  return found;
}
// Scripts in the house style of ADR-183 that have not been recorded and published yet (issue #1098): they are recorded and their
// files published once the owner has seen the style on record-a-sale, then they leave this list. A pending script (a screen that
// has not shipped) waits here too.
// The lending videos of slice 3 (issue #1197), How my lending is doing among them, are recorded and published, and so is the profit
// drill (#1297).
const NOT_YET_RECORDED: string[] = ['how-much-is-my-stock-worth', 'download-my-data'];

describe('the how-to videos (FR-HLP-16, FR-HLP-17)', () => {
  it('has a script next to the articles for each video, each naming a real article, and the first three of the issue', () => {
    expect(scripts).toEqual(expect.arrayContaining(['buy-stock', 'record-a-sale', 'sell-packs-at-their-own-price']));
    for (const id of scripts) {
      expect(script(id).article, id).toBe(id);
      // A pending script's article comes with the screen it waits for.
      if (!script(id).pending) expect(ARTICLES.some((a) => a.id === id), id).toBe(true);
    }
    expect(Object.keys(manifest).sort()).toEqual(scripts.filter((id) => !NOT_YET_RECORDED.includes(id)));
    for (const id of NOT_YET_RECORDED) expect(scripts, id).toContain(id);
  });

  it('has the first-day videos: naming the shop, the first item with a new category, and the first sale', () => {
    expect(script('add-an-item-quickly').seed).toBe('new-shop');
    expect(JSON.stringify(script('add-an-item-quickly').steps)).toMatch(/Add a category/);
    expect(script('getting-your-shop-ready').seed).toBe('new-shop');
    expect(script('getting-your-shop-ready').steps.at(-1)?.caption).toMatch(/first sale/);
    // Scripted against the merged step (#1191, ADR-182), on the business before its shop is named, with the common mistake.
    expect(script('name-your-shop').pending).toBeUndefined();
    expect(script('name-your-shop').seed).toBe('unnamed-shop');
    expect(JSON.stringify(script('name-your-shop').steps)).toMatch(/Shop 1/);
  });

  it('writes every step in the house style: a short caption and the words said, never "demo" or "fabricated" (ADR-183)', () => {
    for (const id of scripts) expect(problemsOf(script(id)), id).toEqual([]);
    expect(problemsOf({ article: 'a', title: 't', outcome: 'Done.', start: '/', steps: [{ caption: 'Tap Sell', say: 'This is the demo shop.', run: () => undefined }] })).toEqual([
      'step 1: never say demo, fabricated, fake or mock',
    ]);
    expect(problemsOf({ article: 'a', title: 't', outcome: 'Done.', start: '/', steps: [{ say: 'Tap Sell.', run: () => undefined }] })[0]).toMatch(/caption and say/);
  });

  it('opens on its article\'s own title and closes on the outcome in one plain line (ADR-252)', () => {
    expect(articleTitle('record-a-sale')).toBe(ARTICLES.find((a) => a.id === 'record-a-sale')?.title);
    for (const id of scripts.filter((s) => !script(s).pending)) expect(articleTitle(id), id).toBe(ARTICLES.find((a) => a.id === id)?.title);
    const step = { caption: 'Tap Sell', say: 'Tap Sell.', run: () => undefined };
    expect(problemsOf({ article: 'a', title: 't', start: '/', steps: [step] })).toEqual(['the outcome is needed: the closing line']);
    expect(problemsOf({ article: 'a', title: 't', outcome: 'x'.repeat(65), start: '/', steps: [step] })[0]).toMatch(/longer than 64/);
  });

  it('keeps each video between 30 and 90 seconds and under 8 MB, with a transcript and the SHA-256 of its three files', () => {
    for (const [id, video] of Object.entries(manifest)) {
      expect(video.seconds, id).toBeGreaterThanOrEqual(30);
      expect(video.seconds, id).toBeLessThanOrEqual(90);
      expect(video.bytes, id).toBeLessThanOrEqual(8 * 1024 * 1024);
      expect(video.transcript.length, id).toBeGreaterThan(3);
      expect(video.version, id).toMatch(/^[0-9a-f]{8}$/);
      for (const kind of ['mp4', 'jpg', 'vtt'] as const) expect(video.sha256[kind], `${id}.${kind}`).toMatch(/^[0-9a-f]{64}$/);
      // The version in the addresses (?v=) is the MP4's own hash, so a re-recorded video is fetched again.
      expect(video.sha256.mp4.startsWith(video.version), id).toBe(true);
    }
  });

  it('names each file on the help-videos release by its article and version, so an older build still finds its own', () => {
    const names = files(manifest).map((f) => f.asset);
    expect(names).toContain(`record-a-sale-${manifest['record-a-sale'].version}.mp4`);
    expect(new Set(names).size).toBe(Object.keys(manifest).length * 3);
    for (const f of files(manifest)) expect(f.sha256, f.asset).toBe(manifest[f.id as keyof typeof manifest].sha256[f.kind as 'mp4' | 'jpg' | 'vtt']);
  });

  it('tries a file that did not arrive 3 times in all, and still fails for one that never does (issue #1685)', async () => {
    const tries: string[] = [];
    const count = (asset: string) => tries.filter((t) => t === asset).length;
    const problems = await inRounds(['good', 'late', 'broken off', 'damaged', 'not there'].map((asset) => ({ asset })), async ({ asset }) => {
      tries.push(asset);
      if (asset === 'late' && count(asset) < 3) return { text: 'late: 503', again: true };
      if (asset === 'broken off') throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
      if (asset === 'damaged') return { text: 'damaged: SHA-256', again: true };
      return asset === 'not there' ? { text: 'not there: 404' } : undefined;
    }, { request: 5000, pauses: [0, 0], all: 20000 });
    expect(['good', 'late', 'broken off', 'damaged', 'not there'].map(count)).toEqual([1, 3, 3, 3, 1]);
    expect(problems).toEqual(['not there: 404', 'broken off: ECONNRESET', 'damaged: SHA-256']);
  });

  describe('with a server that never finishes an answer (issue #1685)', () => {
    // It takes each request and leaves it, or sends the head and the first bytes of the file and no more.
    const server = createServer((req, res) => {
      if (req.url === '/body') res.writeHead(200, { 'content-length': '1000' }).write('first bytes');
    });
    const asked: string[] = [];
    const get = async ({ asset }: { asset: string }, signal: AbortSignal) => {
      asked.push(asset);
      await (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/${asset}`, { signal })).arrayBuffer();
      return undefined;
    };
    beforeAll(() => new Promise<void>((ready) => { server.listen(0, '127.0.0.1', ready); }));
    beforeEach(() => { asked.length = 0; });
    afterAll(() => { server.closeAllConnections(); server.close(); });

    it('ends each request after its time, also in the middle of a file, and names the files', async () => {
      const problems = await inRounds([{ asset: 'answer' }, { asset: 'body' }], get, { request: 100, pauses: [0, 0], all: 20000 });
      expect(asked).toEqual(['answer', 'body', 'answer', 'body', 'answer', 'body']);
      expect(problems).toEqual([expect.stringMatching(/^answer: .*timeout/), expect.stringMatching(/^body: .*timeout/)]);
    });

    it('asks for nothing more once the time for all files is over, and names every file that is missing', async () => {
      const list = Array.from({ length: 195 }, (_, i) => ({ asset: `file-${i}` }));
      const problems = await inRounds(list, get, { request: 20000, pauses: [20000, 20000], all: 200 });
      expect(asked).toEqual(['file-0']);
      expect(problems.map((p) => p.split(':')[0]).sort()).toEqual(list.map((f) => f.asset).sort());
      expect(problems).toContain('file-194: not asked for, the 0.2 s for all files were over');
    });
  });

  it('keeps no video, poster or captions file in git (issue #1105)', () => {
    const ignored = readFileSync(new URL('../../../../.gitignore', import.meta.url), 'utf8');
    expect(ignored).toMatch(/^frontend\/public\/help-videos\/$/m);
  });

  it.skipIf(!fetched)('has every file the manifest names, as recorded: the MP4, its poster and its captions with the transcript', () => {
    for (const [id, video] of Object.entries(manifest)) {
      for (const kind of ['mp4', 'jpg', 'vtt'] as const) expect(sha(new URL(`${id}.${kind}`, VIDEOS)), `${id}.${kind}`).toBe(video.sha256[kind]);
      expect(statSync(new URL(`${id}.mp4`, VIDEOS)).size, id).toBe(video.bytes);
      const captions = readFileSync(new URL(`${id}.vtt`, VIDEOS), 'utf8');
      expect(captions.startsWith('WEBVTT\n'), id).toBe(true);
      for (const line of video.transcript) expect(captions, id).toContain(line);
      // An MP4 starts with its ftyp box.
      expect(readFileSync(new URL(`${id}.mp4`, VIDEOS)).subarray(4, 8).toString('latin1'), id).toBe('ftyp');
    }
  });

  // That no script, seed or transcript names a real client is checked by client-name-guard (ADR-224), whose list is not in git; the
  // captions are pinned by the manifest's SHA-256 and hold its transcript.

  it('says no "demo" or "fabricated" in a transcript a viewer reads (ADR-183)', () => {
    for (const [id, video] of Object.entries(manifest)) for (const line of video.transcript) expect(line, id).not.toMatch(UNSAID);
  });

  it('writes plain words: no long dashes in a script or a transcript', () => {
    for (const id of scripts) expect(readFileSync(new URL(`${id}.video.mjs`, HERE), 'utf8'), id).not.toMatch(/[\u2013\u2014]/);
    expect(JSON.stringify(manifest)).not.toMatch(/[\u2013\u2014]/);
  });
});

/** A script of a build, made of one source file, with the scripts it imports. */
const chunk = (name: string, module: string, imports: string[] = []) => ({
  type: 'chunk', fileName: `assets/${name}.js`, isEntry: name.startsWith('index'), imports: imports.map((n) => `assets/${n}.js`), moduleIds: [module], viteMetadata: { importedCss: new Set<string>() },
});
/** What offlineFiles lists of a build of these scripts. */
function filesOf(chunks: ReturnType<typeof chunk>[]): { shell: string[]; required: string[]; optional: string[] } {
  const emitted: { fileName: string; source: string }[] = [];
  const bundle = { 'index.html': { type: 'asset', fileName: 'index.html', source: '<head></head>' }, ...Object.fromEntries(chunks.map((c) => [c.fileName, c])) } as unknown as Rollup.OutputBundle;
  const plugin = offlineFiles();
  (plugin.generateBundle as unknown as { handler: (this: unknown, o: unknown, b: Rollup.OutputBundle) => void }).handler.call({ emitFile: (f: { fileName: string; source: string }) => emitted.push(f) }, {}, bundle);
  return JSON.parse(emitted.find((f) => f.fileName === 'offline-files.json')?.source ?? '{}') as { shell: string[]; required: string[]; optional: string[] };
}

describe('the files a staff screen needs (ADR-150, issue #1622)', () => {
  it('hold what the screen imports from another area, however deep, and leave out the rest of that area', () => {
    const { required, optional } = filesOf([
      chunk('index-a1', '/src/main.tsx'),
      chunk('route-b2', '/src/areas/staff/route.tsx', ['index-a1', 'plan-c3']),
      chunk('plan-c3', '/src/areas/platform/plan.ts', ['words-d4']),
      chunk('words-d4', '/src/areas/platform/words.ts'),
      chunk('console-e5', '/src/areas/platform/route.tsx', ['plan-c3']),
    ]);
    expect(required).toEqual(['assets/plan-c3.js', 'assets/route-b2.js', 'assets/words-d4.js']);
    expect(optional).toContain('assets/console-e5.js');
  });
});

describe('the videos stay out of the offline precache (FR-HLP-18, ADR-150)', () => {
  it('serves them from public/help-videos, never public/help, whose pictures the run-time list saves', () => {
    expect(readdirSync(PICTURES).some((n) => /\.(mp4|vtt|jpg)$/.test(n))).toBe(false);
  });

  it('precaches nothing but the script of the first paint and the icons, so no video file', () => {
    const patterns = /globPatterns:\s*\[([^\]]*)\]/.exec(CONFIG)?.[1] ?? '';
    expect(patterns).toBe("'theme-init.js'");
    expect(/includeAssets:\s*\[([\s\S]*?)\]/.exec(CONFIG)?.[1]).not.toMatch(/help-videos|\.(mp4|vtt|jpg)/);
  });

  it('leaves the videos out of the files the offline worker saves at run time', () => {
    const files = filesOf([chunk('index-a1', '/src/main.tsx'), chunk('page-b2', '/src/areas/staff/help/page.tsx')]);
    const all = [...files.shell, ...files.required, ...files.optional];
    expect(all.some((n) => n.startsWith('help/'))).toBe(true);
    expect(all.filter((n) => n.includes('help-videos') || /\.(mp4|vtt)(\?|$)/.test(n))).toEqual([]);
  });
});

describe('the Demo Shop seed is fabricated (FR-HLP-19)', () => {
  it('is used only when the recorder asks for it, and names no real business, item or phone', () => {
    expect(demoShopSeed(undefined)).toBeUndefined();
    expect(demoShopSeed('demo-shop')).toBe(DEMO_SHOP);
    expect(demoShopSeed('new-shop')).toBe(NEW_SHOP);
    expect(DEMO_SHOP.fabricated).toBe(true);
    for (const c of DEMO_SHOP.customers) expect(c.contact).toMatch(/^\+2567000000\d\d$/);
    for (const [code] of DEMO_SHOP.products) expect(DEMO_SHOP.stock[code], code).toBeDefined();
  });

  it('shows the viewer plain shop names, never "demo" or "fabricated" on the screen (ADR-183)', () => {
    const shown = [DEMO_SHOP.business, DEMO_SHOP.owner, DEMO_SHOP.seller, ...DEMO_SHOP.branches.map((b) => b.name), ...DEMO_SHOP.categories,
      ...DEMO_SHOP.products.map((p) => p[2]), ...DEMO_SHOP.customers.map((c) => c.name), ...DEMO_SHOP.suppliers];
    for (const name of shown) expect(name).not.toMatch(UNSAID);
  });

  it('prints a receipt total in words, as the server does: British "and", shillings for UGX', () => {
    expect(inWords(9000)).toBe('nine thousand');
    expect(inWords(1001)).toBe('one thousand and one');
    expect(inWords(115250)).toBe('one hundred and fifteen thousand two hundred and fifty');
    expect(totalInWords(2000)).toBe('two thousand shillings only');
    expect(totalInWords(15, 'USD')).toBe('fifteen USD only');
  });

  it('has a new shop on its first day: the same shop with no item, no stock and only General', () => {
    expect(NEW_SHOP.fabricated).toBe(true);
    expect(NEW_SHOP.products).toEqual([]);
    expect(NEW_SHOP.stock).toEqual({});
    expect(NEW_SHOP.categories).toEqual(['General']);
    expect(NEW_SHOP.branches).toEqual([DEMO_SHOP.branches[0]]);
    // Before its shop is named: activation's one head office, still called Head Office (ADR-182).
    expect(demoShopSeed('unnamed-shop')).toBe(UNNAMED_SHOP);
    expect(UNNAMED_SHOP.branches).toEqual([{ code: 'HQ', name: 'Head Office', is_head_office: true }]);
    expect(UNNAMED_SHOP.products).toEqual([]);
  });
});

describe('the recorder', () => {
  it('speaks and captions a scene a sentence at a time', () => {
    expect(sentences('Tap Sell. Type part of the name, then tap it.  Done!')).toEqual(['Tap Sell.', 'Type part of the name, then tap it.', 'Done!']);
    expect(sentences('If you type 90,000, the app says no.')).toEqual(['If you type 90,000, the app says no.']);
  });

  it('makes each step last at least as long as its voice', () => {
    expect(stepLength([3])).toBeCloseTo(LEAD + 3 + TAIL);
    expect(stepLength([3, 2])).toBeCloseTo(LEAD + 3 + GAP + 2 + TAIL);
    expect(LEAD).toBeGreaterThan(0);
    expect(TAIL).toBeGreaterThan(0);
  });

  it('spreads the words over a long step and plays its picture faster, so no silence passes 3 s (ADR-252)', () => {
    expect(pace(4, [3])).toEqual({ length: 4, starts: [LEAD], speed: 1 });
    for (const recorded of [4, 8, 12, 25]) {
      const { length, starts, speed } = pace(recorded, [2, 1.5]);
      const [first = 0, second = 0] = starts;
      expect(second - (first + 2)).toBeLessThan(3);
      // The silence at the end runs into the lead of the next step.
      expect(length - (second + 1.5) + LEAD).toBeLessThan(3);
      expect(length * speed).toBeCloseTo(recorded);
    }
    expect(GAP + SPREAD).toBeLessThan(3);
    // The closing card is silent, so the last step ends soon after its last words and spreads its slack before them.
    const end = pace(6, [2, 1.5], true);
    expect(end.length - ((end.starts[1] ?? 0) + 1.5) + CLOSING).toBeLessThan(3);
    expect(end.length).toBe(6);
    // A step with far too much to do for its words is refused by the recorder.
    expect(pace(25, [2, 1.5]).speed).toBeGreaterThan(FASTEST);
  });

  it('moves the frames of a step with its pace', () => {
    const frames = [{ file: 'a', start: 0, seconds: 2 }, { file: 'b', start: 2, seconds: 4 }, { file: 'c', start: 6, seconds: 2 }];
    expect(retime(frames, [{ start: 0, end: 4 }, { start: 4, end: 8 }], [{ start: 0, end: 2 }, { start: 2, end: 6 }])).toEqual([
      { file: 'a', start: 0, seconds: 1 },
      { file: 'b', start: 1, seconds: 3 },
      { file: 'c', start: 4, seconds: 2 },
    ]);
  });

  it('leaves the short waits of the app out of the picture: the screen before it stays until the next is ready', () => {
    const said = [{ at: 101, kind: 'waiting', what: 'Loading' }, { at: 101.2, kind: 'waiting', what: 'an empty page' }, { at: 101.6, kind: 'ready', what: '' }, { at: 103, kind: 'error', what: 'Not here.' }];
    const found = spans(said, 104);
    expect(found).toEqual([{ from: 101, to: 101.6, kind: 'waiting', what: 'Loading' }, { from: 103, to: 104, kind: 'error', what: 'Not here.' }]);
    const frames = [{ ts: 100, file: 'list' }, { ts: 101.1, file: 'loading' }, { ts: 101.6, file: 'page' }];
    expect(timeline(frames, [], 100, 4, found.slice(0, 1)).map((f) => [f.file, Number(f.start.toFixed(1))])).toEqual([['list', 0], ['page', 1.6]]);
    // The browser may send the loading screen just after the page said it is ready: it goes too, unless nothing comes after it.
    const slow = [{ ts: 100, file: 'list' }, { ts: 101.65, file: 'loading' }, { ts: 101.75, file: 'page' }];
    expect(timeline(slow, [], 100, 4, found.slice(0, 1)).map((f) => f.file)).toEqual(['list', 'page']);
    expect(timeline(slow.slice(0, 2), [], 100, 4, found.slice(0, 1)).map((f) => f.file)).toEqual(['list', 'loading']);
  });

  it('knows the words of a screen that is not ready or shows an error, and no others', () => {
    for (const text of ['Loading', 'Loading the items', 'Searching', 'Checking the internet']) expect(text).toMatch(WAITING);
    for (const text of ['Not here.', 'The list could not be loaded.', 'Something went wrong']) expect(text).toMatch(BROKEN);
    for (const text of ['Record a sale', 'Loans to watch', 'Checked by']) {
      expect(text).not.toMatch(WAITING);
      expect(text).not.toMatch(BROKEN);
    }
  });

  it('lays the screencast frames on the timeline, each held until the next, with a hidden step cut out', () => {
    const frames = [{ ts: 100.0, file: 'a' }, { ts: 101.0, file: 'b' }, { ts: 102.5, file: 'c' }, { ts: 104.0, file: 'd' }];
    // The hidden step ran from 102 to 104: frame c falls in it and is dropped; frame d moves back by 2 s.
    const out = timeline(frames, [{ from: 102, to: 104 }], 100, 4);
    expect(out).toEqual([
      { file: 'a', start: 0, seconds: 1 },
      { file: 'b', start: 1, seconds: 1 },
      { file: 'd', start: 2, seconds: 2 },
    ]);
    // A frame from before the first step is shown from 0.
    expect(timeline([{ ts: 99.5, file: 'x' }, { ts: 100.5, file: 'y' }], [], 100, 2)).toEqual([
      { file: 'x', start: 0, seconds: 0.5 },
      { file: 'y', start: 0.5, seconds: 1.5 },
    ]);
  });

  it('speaks with Kokoro, voice af_heart at 0.95, from model files checked by their SHA-256 (ADR-183)', () => {
    expect(VOICE).toMatchObject({ engine: 'kokoro', voice: 'af_heart', speed: 0.95 });
    for (const f of VOICE.files) {
      expect(f.url, f.name).toMatch(/^https:\/\/github\.com\/thewh1teagle\/kokoro-onnx\/releases\/download\//);
      expect(f.sha256, f.name).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(readFileSync(new URL('tts.py', HERE), 'utf8')).toMatch(/af_heart/);
    // Every Python package is pinned with its hashes, and the workflow installs it with --require-hashes and pip check.
    const lock = readFileSync(new URL('tts-requirements.txt', HERE), 'utf8');
    for (const pkg of ['kokoro-onnx==0.6.1', 'onnxruntime==', 'soundfile==', 'phonemizer==']) expect(lock, pkg).toContain(pkg);
    expect(lock).toMatch(/--hash=sha256:[0-9a-f]{64}/);
    const workflow = readFileSync(new URL('../../../../.github/workflows/help-videos.yml', import.meta.url), 'utf8');
    expect(workflow).toMatch(/--require-hashes -r src\/help\/videos\/tts-requirements\.txt/);
    expect(workflow).toMatch(/pip" check/);
    expect(workflow).toMatch(/hashFiles\('frontend\/src\/help\/videos\/kokoro-model\.json'\)/);
  });

  it('gives the record job time for every video, two minutes each and ten to set up, since a pull request records them all', () => {
    // 31 videos at about a minute and a half each ran past the old 45 minutes on #1267 and the last one was never recorded.
    const workflow = readFileSync(new URL('../../../../.github/workflows/help-videos.yml', import.meta.url), 'utf8');
    // The jobs sit at two spaces exactly; the dispatch inputs (one is also called publish) sit deeper.
    const record = workflow.slice(workflow.indexOf('\n  record:'), workflow.indexOf('\n  publish:'));
    const minutes = Number(/timeout-minutes: (\d+)/.exec(record)?.[1]);
    expect(minutes, `${scripts.length} videos`).toBeGreaterThanOrEqual(scripts.length * 2 + 10);
  });

  it('draws its overlay with inline styles and the Web Animations API only, since the app blocks an injected style sheet', () => {
    expect(OVERLAY).not.toMatch(/createElement\(['"]style['"]\)|<style|insertRule|adoptedStyleSheets/);
    expect(OVERLAY).toMatch(/\.animate\(/);
  });

  it('covers nothing of the app: the words stand in a band above the phone, and the overlay draws no words and no dimming (ADR-252)', () => {
    // The app's own pixels, whole, below the band and inside the picture; H.264 needs even sizes.
    expect(APP).toEqual({ w: 824, h: 1800 });
    expect(CANVAS.band + APP.h).toBeLessThan(CANVAS.h);
    expect(CANVAS.w % 2 + CANVAS.h % 2).toBe(0);
    // On a phone 390 px wide the app keeps at least nine tenths of the picture's width, so its words stay large.
    expect(APP.w / CANVAS.w).toBeGreaterThan(0.9);
    expect(OVERLAY).not.toMatch(/textContent|innerHTML|100vmax|9999px/);
    const { filter, length } = pictureFilter({ marks: [{ start: 0, end: 4 }, { start: 4, end: 9 }], total: 9, opening: 2, closing: 2.2, first: 1 });
    expect(length).toBeCloseTo(13.2);
    // Each step's band shows for its own time only, never over the opening or the closing.
    expect(filter.join('\n')).toContain("enable='between(t,2.000,6.000)'");
    expect(filter.join('\n')).toContain("enable='between(t,6.000,11.000)'");
  });

  it('uses the brand\'s blue and near-black, and no red', () => {
    const icon = readFileSync(new URL('../../../public/icon.svg', import.meta.url), 'utf8');
    expect(icon.toLowerCase()).toContain(BLUE);
    expect(INK).toBe('#05090c');
    for (const name of ['driver.mjs', 'frame.mjs']) {
      const source = readFileSync(new URL(name, HERE), 'utf8');
      const colours = [...source.matchAll(/#([0-9a-f]{6})\b/gi)].map((m) => [0, 2, 4].map((i) => parseInt((m[1] ?? '').slice(i, i + 2), 16)));
      for (const [red = 0, green = 0, blue = 0] of colours) expect(red, name).toBeLessThanOrEqual(Math.max(green, blue) + 8);
      expect(source, name).not.toMatch(/\bred\b['"]|rgba?\((2[0-9]{2}|1[5-9][0-9]),\s*\d{1,2},/);
    }
  });

  it('refuses a video whose ring is off its control or over a neighbour, or that shows an error or a long wait', () => {
    const recorder = readFileSync(new URL('record.mjs', HERE), 'utf8');
    expect(recorder).toMatch(/d\.faults\(\)/);
    expect(recorder).toMatch(/length > LONGEST_WAIT/);
    expect(recorder).toMatch(/s\.kind === 'error' && !script\.steps\[i\]\.meant\?\.test/);
    for (const words of ['is not whole on the screen', 'is partly under', 'runs over']) expect(OVERLAY).toContain(words);
  });

  it('makes no video, and no manifest entry, when a step would play more than two times faster', () => {
    const steps = [{ caption: 'Tap Sell' }, { caption: 'Tap Save' }];
    // Two seconds of words: thirty seconds of work are too many, three are not.
    expect(tooFast(steps, [{ start: 0, end: 3 }, { start: 3, end: 6 }], [[2], [2]])).toEqual([]);
    expect(tooFast(steps, [{ start: 0, end: 30 }, { start: 30, end: 33 }], [[2], [2]])).toEqual([expect.stringMatching(/^step 1 \(Tap Sell\) would play \d+\.\d times faster/)]);
    // Refused before it is composed, so neither its files nor its entry are written.
    const recorder = readFileSync(new URL('record.mjs', HERE), 'utf8');
    const refused = recorder.indexOf('const slow = tooFast(');
    expect(refused).toBeGreaterThan(0);
    const refusal = recorder.slice(refused, recorder.indexOf('const made = compose('));
    expect(refusal).toContain('if (slow.length > 0) {');
    expect(refusal).toContain('continue;');
    expect(recorder.indexOf('manifest[id] =')).toBeGreaterThan(refused);
  });

  it('writes WebVTT times and cues', () => {
    expect(vttTime(62.5)).toBe('00:01:02.500');
    expect(vtt([{ text: 'Tap Sell.', start: 0.35, end: 1.2 }])).toBe('WEBVTT\n\n1\n00:00:00.350 --> 00:00:01.200\nTap Sell.\n');
  });
});

describe('the walkthrough tests: every video script is an end-to-end test (issue #1198, ADR-185)', () => {
  const WORKFLOW = readFileSync(new URL('../../../../.github/workflows/walkthrough-e2e.yml', import.meta.url), 'utf8');

  it('says of every script whether it runs nightly on staging, and on which demo business, or why not yet', () => {
    for (const id of scripts) {
      const s = script(id);
      if (s.staging) expect(STAGING_TENANTS, id).toContain(s.staging);
      else expect(s.stagingSkip, id).toMatch(/\w/);
    }
    // At least the add an item with sizes video and the sale run against staging every night.
    expect(script('add-an-item-with-sizes').staging).toBe('retaildemo');
    expect(script('record-a-sale').staging).toBe('demoshop');
  });

  it('runs only against the staging demo businesses, never a client business', () => {
    expect(stagingUrl('retaildemo')).toBe('https://retaildemo-bms-staging.rincoltech.com');
    expect(() => stagingUrl('sunrise-shop')).toThrow(/not a staging demo business/);
    expect(STAGING_TENANTS).toEqual(['demoshop', 'retaildemo', 'tradedemo', 'lendingdemo']);
  });

  it('reads each login from secrets named after the business, and the workflow passes exactly those', () => {
    expect(secretNames('retaildemo')).toEqual({ login: 'WALKTHROUGH_RETAILDEMO_LOGIN', password: 'WALKTHROUGH_RETAILDEMO_PASSWORD' });
    for (const tenant of ['retaildemo', 'tradedemo', 'lendingdemo']) {
      const { login, password } = secretNames(tenant);
      expect(WORKFLOW).toContain(`${login}: \${{ secrets.${login} }}`);
      expect(WORKFLOW).toContain(`${password}: \${{ secrets.${password} }}`);
    }
  });

  it('marks every name a staging run makes, so the nightly run repeats on the same data', () => {
    expect(runMark(new Date('2026-12-17T01:00:00Z'), () => 0.5)).toMatch(/^d1217[0-9a-z]{1,3}$/);
  });

  it('writes one table of what failed, the step and why, for the one nightly issue', () => {
    const text = summary([
      { id: 'record-a-sale', where: 'demoshop', result: 'passed' },
      { id: 'buy-stock-in-sizes', where: 'retaildemo', result: 'failed', step: '3 (How many of this size)', error: 'locator.click: Timeout | 45000ms' },
      { id: 'count-stock', where: 'staging', result: 'skipped', reason: 'slice 4' },
    ], { target: 'staging' });
    expect(text).toContain('1 passed, 1 failed, 1 skipped');
    expect(text).toContain('| buy-stock-in-sizes | retaildemo | **failed** | 3 (How many of this size) | locator.click: Timeout \\| 45000ms |');
  });

  it('runs on pull requests on the mock, nightly and by hand on staging, and keeps ONE open e2e issue', () => {
    expect(WORKFLOW).toMatch(/pull_request:/);
    expect(WORKFLOW).toMatch(/schedule:/);
    expect(WORKFLOW).toMatch(/workflow_dispatch:/);
    expect(WORKFLOW).toMatch(/--label e2e/);
    expect(WORKFLOW).toMatch(/gh issue list[^\n]*--label e2e[^\n]*--state open/);
    // Actions pinned to their major version, as the other workflows are.
    for (const use of WORKFLOW.match(/uses: [^\s]+/g) ?? []) expect(use).toMatch(/@v\d+$/);
  });

  it('keeps the logins and the issue writes out of pull request code: a mock job without them, a staging job on main only', () => {
    const mock = WORKFLOW.slice(WORKFLOW.indexOf('\n  mock:'), WORKFLOW.indexOf('\n  staging:'));
    const staging = WORKFLOW.slice(WORKFLOW.indexOf('\n  staging:'));
    expect(mock).not.toMatch(/secrets\.|issues: write/);
    expect(mock).toMatch(/github\.event_name == 'pull_request'/);
    expect(staging).not.toMatch(/pull_request'/);
    expect(staging).toMatch(/github\.ref == 'refs\/heads\/main'/);
    expect(staging).toMatch(/github\.repository == 'RincolTech-Solutions-ltd\/bms-platform'/);
    expect(staging).toMatch(/runs-on: ubuntu-latest/);
    expect(staging).toMatch(/issues: write/);
    for (const job of [mock, staging]) expect(job).toMatch(/persist-credentials: false/);
    // Workflow-level permissions are read only; issues: write is the staging job's alone.
    expect(WORKFLOW.slice(0, WORKFLOW.indexOf('\njobs:'))).not.toMatch(/issues: write/);
  });

  it('never saves "Do not show tours again" on the demo business, whose login every prospect shares', async () => {
    const { closeTour, errorText } = await import('./walkthrough.mjs');
    const clicks: string[] = [];
    const fake = (name: string) => ({ waitFor: async () => undefined, check: async () => { clicks.push(`check ${name}`); }, click: async () => { clicks.push(`click ${name}`); } });
    const page = { getByRole: (_role: string, { name }: { name: string }) => fake(name) };
    await closeTour(page, 'demoshop');
    expect(clicks).toEqual(['click Skip the tour']);
    clicks.length = 0;
    await closeTour(page, 'retaildemo');
    expect(clicks).toEqual(['check Do not show tours again', 'click Skip the tour']);
    expect(errorText(new Error('locator.click: Timeout 15000ms exceeded.\nCall log:\n  - waiting for getByRole(\'button\', { name: \'Add\' })\n  - more'))).toBe(
      "locator.click: Timeout 15000ms exceeded. waiting for getByRole('button', { name: 'Add' })");
  });

  it('pauses only to let the screen settle in a test', () => {
    expect(TEST_PAUSE).toBeLessThanOrEqual(200);
  });
});

describe('the clothes and bedding shop seed is fabricated (issue #1198)', () => {
  it('sells baby clothes, clothes and bedding, most of it in sizes and colours, under made-up names', () => {
    expect(CLOTHES_SHOP.fabricated).toBe(true);
    expect(demoShopSeed('clothes-shop')).toBe(CLOTHES_SHOP);
    expect(BUSINESS['clothes-shop']).toBe(CLOTHES_SHOP.business);
    expect(CLOTHES_SHOP.categories).toEqual(expect.arrayContaining(['Baby clothes', 'Clothes', 'School uniforms', 'Bedding']));
    const names = [...CLOTHES_SHOP.products.map((p) => p[2]), ...(CLOTHES_SHOP.families ?? []).map((f) => f.name)];
    for (const n of ['Baby bodysuit', 'Baby blanket', 'T-shirt', 'Girls dress', 'School shirt', 'Bed sheet', 'Duvet 6x6', 'Pillowcase pair']) expect(names).toContain(n);
    for (const f of CLOTHES_SHOP.families ?? []) {
      expect(f.sizes.length * f.colours.length, f.name).toBeGreaterThan(1);
      expect(KINDS, f.name).toContain(f.picture.kind);
    }
    const shown = [CLOTHES_SHOP.business, CLOTHES_SHOP.owner, CLOTHES_SHOP.seller, ...CLOTHES_SHOP.categories, ...names, ...CLOTHES_SHOP.suppliers, ...CLOTHES_SHOP.customers.map((c) => c.name)];
    for (const name of shown) expect(name).not.toMatch(UNSAID);
    for (const c of CLOTHES_SHOP.customers) expect(c.contact).toMatch(/^\+2567000000\d\d$/);
    for (const [code] of CLOTHES_SHOP.products) expect(CLOTHES_SHOP.stock[code], code).toBeDefined();
  });

  it('has a few sizes running out on purpose, for the sizes running out video', () => {
    const bodysuit = CLOTHES_SHOP.families?.find((f) => f.name === 'Baby bodysuit');
    expect(bodysuit?.stock('0-3m', 'Pink', 0)).toEqual([2, 0]);
    expect(CLOTHES_SHOP.families?.find((f) => f.name === 'T-shirt')?.stock('XL', 'Red', 0)).toEqual([0, 0]);
  });

  it('draws its photos in code: a plain background, no text, no brand', () => {
    for (const kind of KINDS) {
      const svg = pictureSvg(kind, 'Blue');
      expect(svg, kind).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
      expect(svg, kind).not.toMatch(/<text|<image|href=/);
    }
    expect(() => pictureSvg('handbag')).toThrow(/no picture/);
  });
});

describe('the wholesaler seed is fabricated (walkthrough suite slice 2)', () => {
  const trade = WHOLESALER.trade;
  it('sells drinks, food and soap by the carton and the piece, under made-up names', () => {
    expect(WHOLESALER.fabricated).toBe(true);
    expect(demoShopSeed('wholesaler')).toBe(WHOLESALER);
    expect(BUSINESS.wholesaler).toBe(WHOLESALER.business);
    const shown = [WHOLESALER.business, WHOLESALER.owner, WHOLESALER.seller, ...WHOLESALER.categories, ...WHOLESALER.products.map((p) => p[2]), ...WHOLESALER.suppliers,
      ...trade.moreSuppliers, ...trade.priceLists.map((l) => l.name), ...trade.groups.map((g) => g.name), ...trade.accounts.map((a) => a.name), ...WHOLESALER.customers.map((c) => c.name)];
    for (const name of shown) expect(name).not.toMatch(UNSAID);
    for (const c of [...WHOLESALER.customers, ...trade.accounts]) expect(c.contact).toMatch(/^\+2567000000\d\d$/);
    for (const [code] of WHOLESALER.products) expect(WHOLESALER.stock[code], code).toBeDefined();
    // Two price lists, retail and wholesale; every carton price there is for an item that has a carton.
    expect(trade.priceLists.map((l) => l.name)).toEqual(['Retail', 'Wholesale']);
    for (const l of trade.priceLists) for (const [code, p] of Object.entries(l.prices)) if (p.carton) expect(trade.cartons[code], `${l.name} ${code}`).toBeDefined();
    for (const g of trade.groups) expect(trade.priceLists.map((l) => l.name)).toContain(g.priceList);
  });

  it('has credit customers with limits and terms, and orders sent, received and billed, all below the approval threshold', () => {
    expect(trade.accounts.every((a) => a.limit > 0 && a.termsDays > 0)).toBe(true);
    expect(trade.orders.map((o) => o.stage).sort()).toEqual(['billed', 'received', 'sent']);
    for (const o of trade.orders) expect(o.lines.reduce((s, l) => s + l.cartons * l.cartonCost, 0), o.supplier).toBeLessThan(5_000_000);
    // The over-the-limit video needs Sunrise Kiosk close to its limit: 12 cartons of soda at the wholesale 20,000 of a 300,000 limit.
    const sunrise = trade.accounts.find((a) => a.name === 'Sunrise Kiosk');
    const soda = trade.priceLists.find((l) => l.name === 'Wholesale')?.prices.WS01?.carton ?? 0;
    expect((sunrise?.owes ?? []).reduce((s, o) => s + o.cartons * soda, 0)).toBe(240_000);
    expect(sunrise?.limit).toBe(300_000);
  });
});

describe('the lending-group seed is fabricated (walkthrough suite slice 3, issue #1197)', () => {
  it('is a made-up savings and loans group: no real name, no "demo" on the screen, made-up phones', () => {
    expect(LENDING_GROUP.fabricated).toBe(true);
    expect(BUSINESS['lending-group']).toBe(LENDING_GROUP.business);
    const shown = [LENDING_GROUP.business, LENDING_GROUP.owner, ...LENDING_GROUP.officers, ...LENDING_GROUP.branches, ...LENDING_GROUP.products, ...LENDING_GROUP.members.map((m) => m.full_name)];
    for (const name of shown) expect(name).not.toMatch(UNSAID);
    // Made-up numbers in the 0799 range, which we do not expect any subscriber to hold, so no real person's phone is shown.
    for (const m of LENDING_GROUP.members) expect(m.phone).toMatch(/^\+2567990000\d\d$/);
  });

  it('has a loan in every state, with the arrears the videos say counted from today', () => {
    const book = createBook('2026-12-19');
    expect(new Set(book.loans.map((l: { status: string }) => l.status))).toEqual(new Set(['active', 'approved', 'appraised', 'submitted', 'draft', 'closed', 'written_off']));
    const late = (no: string) => balancesOf(book.loan(no), book.today);
    expect(late('LN000201').arrears_minor).toBe(0);
    expect(late('LN000202')).toMatchObject({ arrears_minor: 360_000, days_past_due: 18 });
    expect(late('LN000203')).toMatchObject({ arrears_minor: 885_000, days_past_due: 70 });
    expect(late('LN000150').total_outstanding_minor).toBe(0);
  });
});

describe('Explain this on the lending-group seed compares as the server does (review of #1294)', () => {
  it('sets year to date against the same days last year, a whole month against the month before, month to date against the same days', () => {
    expect(comparedWith('2026-01-01', '2026-12-19')).toEqual(['2025-01-01', '2025-12-19']);
    expect(comparedWith('2026-11-01', '2026-11-30')).toEqual(['2026-10-01', '2026-10-31']);
    expect(comparedWith('2026-03-01', '2026-03-31')).toEqual(['2026-02-01', '2026-02-28']);
    expect(comparedWith('2026-12-01', '2026-12-19')).toEqual(['2026-11-01', '2026-11-19']);
    expect(comparedWith('2026-03-01', '2026-03-30')).toEqual(['2026-02-01', '2026-02-28']);
    expect(comparedWith('2026-01-01', '2026-01-19')).toEqual(['2025-12-01', '2025-12-19']);
    expect(comparedWith('2026-03-10', '2026-03-20')).toEqual(['2026-02-27', '2026-03-09']);
    expect(comparedWith('2024-01-01', '2024-02-29')).toEqual(['2023-01-01', '2023-02-28']);
  });
});

describe('the year bars of How my lending is doing start where the server starts them (review of #1294)', () => {
  it('starts at the year of the first payout of the history, 2024, on 20 December 2026', () => {
    const rows = periodsOf(createBook('2026-12-20'), 'year').rows;
    expect(rows.map((r) => r.start)).toEqual(['2024-01-01', '2025-01-01', '2026-01-01']);
    expect(rows.at(-1)?.end).toBe('2026-12-20');
  });
});
