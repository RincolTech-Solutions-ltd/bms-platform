import { chromium, devices, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// Issue #1784: on a phone one play button covers the poster, and the tap shows the video full screen, in a real browser. The video has no
// file here, so it does not play; that the sound starts once is video.dom.test.tsx's.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

const PATH = 'layout/help-video.html?w=888&h=2024&tabs=1';

describe('play on a phone (issue #1784)', () => {
  for (const theme of ['light', 'dark']) {
    it(`one button over the whole poster, and full screen by its tap, ${theme}`, async () => {
      const page = await browser.newPage({ ...devices['Pixel 7'], viewport: { width: 390, height: 664 } });
      // Never answered, so the player stands still in full screen.
      await page.route('**/help-videos/**', () => undefined);
      const button = page.getByRole('button', { name: 'Play the video: How to record a sale' });
      await openLayout(page, `${PATH}&theme=${theme}`, button);
      await settle(button);
      const [over, video, circle] = await Promise.all([button.boundingBox(), page.locator('video').boundingBox(), button.locator('span').boundingBox()]);
      expect(over).toEqual(video);
      expect(Math.min(circle!.width, circle!.height)).toBeGreaterThanOrEqual(48);
      await button.tap();
      await page.waitForFunction(() => document.fullscreenElement?.tagName === 'VIDEO');
      const full = await page.locator('video').evaluate((el: HTMLVideoElement) => ({ w: el.clientWidth, h: el.clientHeight, controls: el.controls, inner: [innerWidth, innerHeight] }));
      expect([full.w, full.h]).toEqual(full.inner);
      expect(full.controls).toBe(true);
      await page.evaluate(() => document.exitFullscreen());
      await button.waitFor();
      expect(await button.evaluate((el) => el === document.activeElement)).toBe(true);
      await page.close();
    });
  }

  it('no button on a laptop, nor in a narrow window of one', async () => {
    for (const width of [390, 1280]) {
      const page = await browser.newPage({ viewport: { width, height: 720 } });
      await openLayout(page, PATH, page.locator('video[controls]'));
      expect(await page.getByRole('button').count()).toBe(0);
      await page.close();
    }
  });
});
