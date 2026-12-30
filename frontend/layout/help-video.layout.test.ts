import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// Issue #1773: the whole how-to video, from the words above the phone to the controls, shows between the top bar and the bottom tabs, in
// its own shape, so there are no bars beside the picture. For a video of ADR-252 and for one recorded before it.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

const BAR = 60;
for (const [kind, w, h] of [['new', 888, 2024], ['old', 824, 1800]] as const) {
  for (const [width, height, tabs] of [[320, 568, 65], [390, 664, 65], [412, 1100, 65], [1280, 720, 0]] as const) {
    describe(`a ${kind} help video at ${width}x${height}`, () => {
      it('fits what is visible, in its own shape', async () => {
        const page = await browser.newPage({ viewport: { width, height } });
        const video = page.locator('.help-video-player');
        await openLayout(page, `layout/help-video.html?w=${w}&h=${h}${tabs ? '&tabs=1' : ''}`, video);
        await settle(video);
        const box = await video.evaluate((el) => ({ w: el.clientWidth, h: el.clientHeight, all: el.getBoundingClientRect().height }));
        expect(box.all).toBeLessThanOrEqual(height - BAR - tabs);
        expect(box.w).toBeLessThanOrEqual(360);
        expect(Math.abs(box.h - (box.w * h) / w), 'its own shape').toBeLessThanOrEqual(3);
        // As large as it may be: the full width where the height allows it, otherwise nearly the full height.
        expect(box.w >= Math.min(358, width - 60) || box.all >= height - BAR - tabs - 24, JSON.stringify(box)).toBe(true);
        await page.close();
      });
    });
  }
}
