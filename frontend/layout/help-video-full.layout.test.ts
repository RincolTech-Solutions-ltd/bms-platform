import { chromium, devices, type Browser, type Page, type Route } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// Issue #1784: on a phone one play button covers the poster, and the tap shows the video full screen, in a real browser. The file is a short
// silence, one that never comes, or a real 404.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

const PATH = 'layout/help-video.html?w=888&h=2024&tabs=1';

const NAME = 'Play the video: How to record a sale';
const phone = () => browser.newPage({ ...devices['Pixel 7'], viewport: { width: 390, height: 664 } });

/** Twenty seconds of silence as a WAV file, which every build of Chromium can play. */
function silence(): Buffer {
  const data = 8000 * 20;
  const wav = Buffer.alloc(44 + data, 128);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + data, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(8000, 28);
  wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(data, 40);
  return wav;
}

const serve = (route: Route) => route.fulfill({ contentType: 'audio/wav', body: silence() });
const playing = (page: Page) => page.waitForFunction(() => {
  const el = document.querySelector('video') as HTMLVideoElement;
  return !el.paused && el.currentTime > 0;
});

describe('play on a phone (issue #1784)', () => {
  for (const theme of ['light', 'dark']) {
    it(`one button over the whole poster, and full screen by its tap, ${theme}`, async () => {
      const page = await phone();
      // Never answered, so the player stands still in full screen.
      await page.route('**/help-videos/**', () => undefined);
      const button = page.getByRole('button', { name: NAME });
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

  const failures: [string, (route: Route) => Promise<void>, number][] = [
    ['is not there', (route) => route.fulfill({ status: 404, body: 'Not found' }), 0],
    ['is cut off', (route) => route.abort(), 0],
    ['is refused late', async (route) => {
      await new Promise((done) => setTimeout(done, 1000));
      await route.fulfill({ status: 404, body: 'Not found' });
    }, 0],
    ['fails before full screen has begun', (route) => route.fulfill({ status: 404, body: 'Not found' }), 800],
  ];
  for (const [what, answer, slow] of failures) {
    it(`a file that ${what} brings the person back with a message, and the next tap plays`, async () => {
      const page = await phone();
      let file = answer;
      await page.route('**/help-videos/*.mp4*', (route) => file(route));
      await page.addInitScript((wait) => {
        const real = HTMLVideoElement.prototype.requestFullscreen;
        HTMLVideoElement.prototype.requestFullscreen = async function (options) {
          await new Promise((done) => setTimeout(done, wait));
          return real.call(this, options);
        };
      }, slow);
      const button = page.getByRole('button', { name: NAME });
      await openLayout(page, PATH, button);
      await button.tap();
      await page.getByRole('alert').waitFor();
      // Later too: full screen that begins after the failure is left again.
      await page.waitForTimeout(slow + 500);
      expect(await page.evaluate(() => document.fullscreenElement)).toBeNull();
      expect(await page.getByRole('alert').textContent()).toBe('The video did not load. Check your internet and tap Play again, or read what it says below.');
      expect(await button.isVisible()).toBe(true);
      file = serve;
      await button.tap();
      await playing(page);
      await page.waitForFunction(() => document.fullscreenElement?.tagName === 'VIDEO');
      expect(await page.getByRole('alert').count()).toBe(0);
      await page.close();
    });
  }

  it('a file that is not there on a laptop says so, and Play tries again in the page', async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    let there = false;
    await page.route('**/help-videos/*.mp4*', (route) => (there ? serve(route) : route.fulfill({ status: 404, body: 'Not found' })));
    await openLayout(page, PATH, page.locator('video[controls]'));
    await page.locator('video').evaluate((el: HTMLVideoElement) => void el.play().catch(() => undefined));
    await page.getByRole('alert').waitFor();
    there = true;
    await page.getByRole('button', { name: NAME }).click();
    await playing(page);
    expect(await page.locator('video[controls]').count()).toBe(1);
    expect(await page.evaluate(() => document.fullscreenElement)).toBeNull();
    expect(await page.getByRole('alert').count()).toBe(0);
    await page.close();
  });

  it('a video playing in the page of a tablet keeps its controls when the screen becomes a narrow one', async () => {
    const page = await browser.newPage({ ...devices['Pixel 7'], viewport: { width: 962, height: 528 } });
    await page.route('**/help-videos/*.mp4*', serve);
    await openLayout(page, PATH, page.locator('video[controls]'));
    await page.locator('video').evaluate((el: HTMLVideoElement) => el.play());
    await page.setViewportSize({ width: 601, height: 880 });
    await playing(page);
    expect(await page.locator('video[controls]').count()).toBe(1);
    expect(await page.getByRole('button', { name: NAME }).count()).toBe(0);
    await page.close();
  });

  it('no button on a laptop, nor in a narrow window of one', async () => {
    for (const width of [390, 1280]) {
      const page = await browser.newPage({ viewport: { width, height: 720 } });
      await openLayout(page, PATH, page.locator('video[controls]'));
      expect(await page.getByRole('button').count()).toBe(0);
      await page.close();
    }
  });
});
