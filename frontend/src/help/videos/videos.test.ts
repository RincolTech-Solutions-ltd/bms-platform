import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import type { Rollup } from 'vite';
import { describe, expect, it } from 'vitest';
import { DEMO_SHOP, NEW_SHOP, UNNAMED_SHOP, demoShopSeed } from '../../api/retail-mock-demo-shop';
import { offlineFiles } from '../../../vite.config';
import { ARTICLES } from '../corpus';
import { files } from '../../../scripts/help-videos.mjs';
import { inWords, totalInWords } from '../../api/retail-documents-mock';
import { DARK, OVERLAY, RED, TOP_HEAVY } from './driver.mjs';
import { LEAD, TAIL, UNSAID, VOICE, problemsOf, sentences, stepLength, timeline, vtt, vttTime } from './record.mjs';
import manifest from './manifest.json';

// The how-to videos (issue #1098, ADR-162): every video script sits next to its article and has a recorded video; the videos stay
// outside the offline precache and the run-time list, so the app shell does not grow; and the Demo Shop they show is fabricated.
// The MP4, poster and captions files are assets of the help-videos release, not git (issue #1105): the manifest names each by its
// SHA-256, and the file checks below run on the files `npm run help:videos:fetch` (CI, the web image) or the recorder wrote.

const HERE = new URL('./', import.meta.url);
const VIDEOS = new URL('../../../public/help-videos/', import.meta.url);
const PICTURES = new URL('../../../public/help/', import.meta.url);
const CONFIG = readFileSync(new URL('../../../vite.config.ts', import.meta.url), 'utf8');
// Names of real clients, the live tenants' owners and people that must never appear in a seed, a script, a transcript or a captions
// file.
const REAL_NAMES = /\b(hats|hatibu|yasad|joyce|george|momo|precious|modern\s+electronics)/i;
const sha = (url: URL) => createHash('sha256').update(readFileSync(url)).digest('hex');
const fetched = Object.keys(manifest).every((id) => ['mp4', 'jpg', 'vtt'].every((kind) => existsSync(new URL(`${id}.${kind}`, VIDEOS))));
const scripts = readdirSync(HERE).filter((n) => n.endsWith('.video.mjs')).map((n) => n.replace(/\.video\.mjs$/, '')).sort();
interface Script { article: string; title: string; start: string; seed?: string; pending?: string; steps: { caption: string; say: string }[] }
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
const NOT_YET_RECORDED = ['add-an-item-quickly', 'getting-your-shop-ready', 'name-your-shop'];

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
    expect(problemsOf({ article: 'a', title: 't', start: '/', steps: [{ caption: 'Tap Sell', say: 'This is the demo shop.', run: () => undefined }] })).toEqual([
      'step 1: never say demo, fabricated, fake or mock',
    ]);
    expect(problemsOf({ article: 'a', title: 't', start: '/', steps: [{ say: 'Tap Sell.', run: () => undefined }] })[0]).toMatch(/caption and say/);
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

  it('names no real client or person in any script or transcript (FR-HLP-19)', () => {
    for (const id of scripts) expect(readFileSync(new URL(`${id}.video.mjs`, HERE), 'utf8'), id).not.toMatch(REAL_NAMES);
    expect(JSON.stringify(manifest)).not.toMatch(REAL_NAMES);
  });

  it.skipIf(!fetched)('names no real client or person in the captions files themselves, the words a viewer reads (issue #1105)', () => {
    for (const id of Object.keys(manifest)) expect(readFileSync(new URL(`${id}.vtt`, VIDEOS), 'utf8'), id).not.toMatch(REAL_NAMES);
  });

  it('knows the real names it must refuse, the live tenants among them', () => {
    for (const name of ['HATS', 'Yasad', 'Modern Electronics', 'modern  electronics']) expect(name).toMatch(REAL_NAMES);
    expect(DEMO_SHOP.business).not.toMatch(REAL_NAMES);
  });

  it('says no "demo" or "fabricated" in a transcript a viewer reads (ADR-183)', () => {
    for (const [id, video] of Object.entries(manifest)) for (const line of video.transcript) expect(line, id).not.toMatch(UNSAID);
  });

  it('writes plain words: no long dashes in a script or a transcript', () => {
    for (const id of scripts) expect(readFileSync(new URL(`${id}.video.mjs`, HERE), 'utf8'), id).not.toMatch(/[\u2013\u2014]/);
    expect(JSON.stringify(manifest)).not.toMatch(/[\u2013\u2014]/);
  });
});

describe('the videos stay out of the offline precache (FR-HLP-18, ADR-150)', () => {
  it('serves them from public/help-videos, never public/help, whose pictures the run-time list saves', () => {
    expect(readdirSync(PICTURES).some((n) => /\.(mp4|vtt|jpg)$/.test(n))).toBe(false);
  });

  it('precaches only scripts, styles, pages and offline-files.json, which no video file matches', () => {
    const patterns = /globPatterns:\s*\[([^\]]*)\]/.exec(CONFIG)?.[1] ?? '';
    expect(patterns.replace(/\s/g, '')).toBe("'**/*.{js,css,html}','offline-files.json'");
    for (const id of Object.keys(manifest)) for (const kind of ['mp4', 'jpg', 'vtt']) expect(`help-videos/${id}.${kind}`).not.toMatch(/\.(js|css|html)$|^offline-files\.json$/);
  });

  it('leaves the videos out of the files the offline worker saves at run time', () => {
    const emitted: { fileName: string; source: string }[] = [];
    const entry = { type: 'chunk', fileName: 'assets/index-a1.js', isEntry: true, imports: [], moduleIds: ['/src/main.tsx'], viteMetadata: { importedCss: new Set<string>() } };
    const screen = { type: 'chunk', fileName: 'assets/page-b2.js', isEntry: false, imports: [], moduleIds: ['/src/areas/staff/help/page.tsx'], viteMetadata: { importedCss: new Set<string>() } };
    const bundle = { 'index.html': { type: 'asset', fileName: 'index.html', source: '<head></head>' }, [entry.fileName]: entry, [screen.fileName]: screen } as unknown as Rollup.OutputBundle;
    const plugin = offlineFiles();
    (plugin.generateBundle as unknown as (this: unknown, o: unknown, b: Rollup.OutputBundle) => void).call({ emitFile: (f: { fileName: string; source: string }) => emitted.push(f) }, {}, bundle);
    const files = JSON.parse(emitted.find((f) => f.fileName === 'offline-files.json')?.source ?? '{}') as { shell: string[]; required: string[]; optional: string[] };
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
    expect(JSON.stringify(DEMO_SHOP)).not.toMatch(REAL_NAMES);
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
    expect(stepLength(3)).toBeCloseTo(LEAD + 3 + TAIL);
    expect(LEAD).toBeGreaterThan(0);
    expect(TAIL).toBeGreaterThan(0);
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

  it('draws its overlay with inline styles and the Web Animations API only, since the app blocks an injected style sheet', () => {
    expect(OVERLAY).not.toMatch(/createElement\(['"]style['"]\)|<style|insertRule|adoptedStyleSheets/);
    expect(OVERLAY).toMatch(/\.animate\(/);
    expect(RED).toBe('#e0201b');
    expect(DARK).toBe('#111827');
    expect(OVERLAY).toContain(RED);
    expect(OVERLAY).toContain(DARK);
    // The bar gets out of the way of a control it covers (the Menu button), and sits at the bottom while the side menu or a
    // full-screen search shows its own controls at the top.
    expect(OVERLAY).toMatch(/uncover\(r\)/);
    // A ring drawn under the bar is recorded, and the recorder fails that step; show, as tap, gets the bar out of the way first.
    expect(OVERLAY).toMatch(/covered\(\)/);
    expect(readFileSync(new URL('record.mjs', HERE), 'utf8')).toMatch(/window\.__wt\?\.covered\(\)/);
    const show = /async show\([\s\S]*?\n {4}\},/.exec(readFileSync(new URL('driver.mjs', HERE), 'utf8'))?.[0] ?? '';
    expect(show).toMatch(/uncover/);
    expect(TOP_HEAVY).toContain('.ip-screen');
    expect(TOP_HEAVY).toContain('.side-menu');
    // The caption bar never goes see-through: only its words fade.
    expect(OVERLAY).not.toMatch(/cap\.style\.opacity|cap\.animate/);
  });

  it('writes WebVTT times and cues', () => {
    expect(vttTime(62.5)).toBe('00:01:02.500');
    expect(vtt([{ text: 'Tap Sell.', start: 0.35, end: 1.2 }])).toBe('WEBVTT\n\n1\n00:00:00.350 --> 00:00:01.200\nTap Sell.\n');
  });
});
