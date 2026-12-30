import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OVERLAY } from '../src/help/videos/driver.mjs';

// The ring check of the help video recorder (issue #1773, ADR-252), run in a real browser on small pages of its own: a good ring passes,
// and one that is covered, cut by the screen or over its neighbour's words is refused in words. The recorder makes no video of those.

let browser: Browser;
let page: Page;

beforeAll(async () => {
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 412, height: 900 } });
});

afterAll(async () => {
  await browser?.close();
});

const BUTTON = 'position:absolute;left:40px;width:160px;height:48px;border:1px solid #333;border-radius:24px;background:#fff';

/** Rings the button #it of a page and says what is wrong with the ring, and where the ring and the button stand. */
async function ring(body: string) {
  await page.setContent(`<!doctype html><html><body style="margin:0"><main>${body}</main></body></html>`);
  await page.evaluate(`(${OVERLAY})()`);
  return page.evaluate(() => {
    const wt = (window as unknown as { __wt: { ring(els: Element[]): string[]; where(): { x: number; y: number; w: number; h: number }[] } }).__wt;
    const el = document.getElementById('it') as HTMLElement;
    const wrong = wt.ring([el]);
    const r = el.getBoundingClientRect();
    return { wrong, where: wt.where()[0], button: { x: r.x, y: r.y, w: r.width, h: r.height } };
  });
}

describe('the ring check of the help video recorder', () => {
  it('passes a ring that stands whole round its control', async () => {
    const { wrong, where, button } = await ring(`<button id="it" style="${BUTTON};top:200px">Save</button><p style="position:absolute;top:300px">Other words</p>`);
    expect(wrong).toEqual([]);
    // The ring opens a little larger than it stays, so its middle is compared.
    expect(where!.x + where!.w / 2).toBeCloseTo(button.x + button.w / 2, 0);
    expect(where!.y + where!.h / 2).toBeCloseTo(button.y + button.h / 2, 0);
    expect(where!.w).toBeGreaterThan(button.w);
    expect(where!.w).toBeLessThan(button.w + 20);
  });

  it('refuses a control that is under something else', async () => {
    const { wrong } = await ring(`<button id="it" style="${BUTTON};top:200px">Save</button><div style="position:fixed;top:220px;left:0;width:412px;height:80px;background:#eee">A bar</div>`);
    expect(wrong).toEqual([expect.stringMatching(/^"Save" is partly under A bar$/)]);
  });

  it('refuses a control that is cut off by the screen', async () => {
    const { wrong } = await ring(`<button id="it" style="${BUTTON};top:880px">Save</button>`);
    expect(wrong).toEqual(['"Save" is not whole on the screen']);
  });

  it('refuses a ring over the words of a neighbour', async () => {
    const { wrong } = await ring(`<button id="it" style="${BUTTON};top:200px">Save</button><span style="position:absolute;left:196px;top:214px">Neighbour</span>`);
    expect(wrong).toHaveLength(1);
    expect(wrong[0]).toMatch(/Neighbour|partly under/);
  });
});
