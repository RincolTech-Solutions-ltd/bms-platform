import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import type { Rollup } from 'vite';
import { describe, expect, it } from 'vitest';
import { DEMO_SHOP, demoShopSeed } from '../../api/retail-mock-demo-shop';
import { offlineFiles } from '../../../vite.config';
import { ARTICLES } from '../corpus';
import { files } from '../../../scripts/help-videos.mjs';
import { sceneStarts, sentences, vtt, vttTime } from './record.mjs';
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

describe('the how-to videos (FR-HLP-16, FR-HLP-17)', () => {
  it('has a script next to the articles for each video, each naming a real article, and the first three of the issue', () => {
    expect(scripts).toEqual(expect.arrayContaining(['buy-stock', 'record-a-sale', 'sell-packs-at-their-own-price']));
    for (const id of scripts) expect(ARTICLES.some((a) => a.id === id), id).toBe(true);
    expect(Object.keys(manifest).sort()).toEqual(scripts);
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
    expect('Demo Shop').not.toMatch(REAL_NAMES);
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
    expect(DEMO_SHOP.fabricated).toBe(true);
    expect(DEMO_SHOP.branches.every((b) => b.name.startsWith('Demo '))).toBe(true);
    for (const c of DEMO_SHOP.customers) expect(c.contact).toMatch(/^\+2567000000\d\d$/);
    expect(JSON.stringify(DEMO_SHOP)).not.toMatch(REAL_NAMES);
    for (const [code] of DEMO_SHOP.products) expect(DEMO_SHOP.stock[code], code).toBeDefined();
  });
});

describe('the recorder', () => {
  it('speaks and captions a scene a sentence at a time', () => {
    expect(sentences('Tap Sell. Type part of the name, then tap it.  Done!')).toEqual(['Tap Sell.', 'Type part of the name, then tap it.', 'Done!']);
    expect(sentences('If you type 90,000, the app says no.')).toEqual(['If you type 90,000, the app says no.']);
  });

  it('places each scene after the crossfade that overlaps it with the one before', () => {
    expect(sceneStarts([5, 6, 4], 0.5)).toEqual([0, 4.5, 10]);
  });

  it('writes WebVTT times and cues', () => {
    expect(vttTime(62.5)).toBe('00:01:02.500');
    expect(vtt([{ text: 'Tap Sell.', start: 0.35, end: 1.2 }])).toBe('WEBVTT\n\n1\n00:00:00.350 --> 00:00:01.200\nTap Sell.\n');
  });
});
