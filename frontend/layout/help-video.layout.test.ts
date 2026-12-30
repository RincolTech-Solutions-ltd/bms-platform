import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// Issue #1773: the whole how-to video, from the words above the phone to the controls, shows between the top bar and the bottom tabs, in
// its own shape, so there are no bars beside the picture. It is never narrower than 240px, or its column, where its controls would go: on a
// small or sideways phone and at 400% zoom (320x180) it is taller than the screen. For a video of ADR-252 and for one recorded before it.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

const BAR = 60;
const LEAST = 240;
for (const [kind, w, h] of [['new', 888, 2024], ['old', 824, 1800]] as const) {
  for (const [width, height, tabs] of [[320, 568, 65], [360, 560, 65], [390, 664, 65], [412, 1100, 65], [844, 390, 65], [320, 180, 0], [1280, 720, 0]] as const) {
    describe(`a ${kind} help video at ${width}x${height}`, () => {
      it('fits what is visible but keeps its least width, in its own shape', async () => {
        const page = await browser.newPage({ viewport: { width, height } });
        const video = page.locator('.help-video-player');
        await openLayout(page, `layout/help-video.html?w=${w}&h=${h}${tabs ? '&tabs=1' : ''}`, video);
        await settle(video);
        const box = await video.evaluate((el) => ({
          w: el.clientWidth, h: el.clientHeight, all: el.getBoundingClientRect(), column: el.closest('figure')!.clientWidth, page: document.documentElement.scrollWidth,
        }));
        const room = height - BAR - tabs;
        expect(Math.abs(box.h - (box.w * h) / w), 'its own shape').toBeLessThanOrEqual(3);
        expect(box.all.width, 'the floor').toBeGreaterThanOrEqual(Math.min(LEAST, box.column) - 0.5);
        expect(box.all.width).toBeLessThanOrEqual(Math.min(360, box.column) + 0.5);
        expect(box.page, 'no sideways scroll').toBeLessThanOrEqual(width);
        // Wider than the floor it fits what is visible, and is as large as that allows.
        if (box.all.width > LEAST + 0.5) {
          expect(box.all.height).toBeLessThanOrEqual(room);
          expect(box.all.width >= Math.min(360, box.column) - 0.5 || box.all.height >= room - 24, JSON.stringify(box)).toBe(true);
        } else {
          expect((LEAST * h) / w, 'only where the screen has no room for the floor').toBeGreaterThan(room - 24);
        }
        await page.close();
      });
    });
  }
}
