// Issue #1702 (ADR-066): every size of the default BMS icon, from the one drawing scripts/app-icon/bms-icon.svg. Change the drawing, then:
//
//   node scripts/app-icons.mjs
//
// It writes public/icon.svg and public/icons/*. CHROME=<path> uses that browser instead of the one Playwright has.
// app-icons.test.ts fails when the drawing was changed and this was not run.

import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const SOURCE = new URL('./app-icon/bms-icon.svg', import.meta.url);
const PUBLIC = new URL('../public/', import.meta.url);

/** The corners of an icon that nobody else rounds, as a phone rounds them. */
const CORNER = 115;

/** The drawing's parts by their id, as text. */
function parts(source) {
  const part = (id) => {
    const found = new RegExp(`<(rect|g) id="${id}"([^>]*?)(/>|>[\\s\\S]*?</\\1>(?=\\s*(<!--|</svg>|<rect id|<g id)))`).exec(source);
    if (!found) throw new Error(`${SOURCE.pathname} has no part "${id}"`);
    return found[0].replace(` id="${id}"`, '').replace(' display="none"', '');
  };
  return { ground: part('ground'), frame: part('frame'), badge: part('badge'), small: part('small') };
}

/** The pictures the files are made of. */
export function pictures(source = readFileSync(SOURCE, 'utf8')) {
  const { ground, frame, badge, small } = parts(source);
  const round = ground.replace('/>', ` rx="${CORNER}"/>`);
  const svg = (...drawn) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">${drawn.join('')}</svg>\n`;
  return {
    /** The whole icon with its own round corners, for a place that shows it as it is. */
    whole: svg(round, frame, badge),
    /** The same to the very edge: an iPhone cuts the corners itself and draws what is see-through black. */
    square: svg(ground, frame, badge),
    /** For the mask of an Android launcher, which may be a circle: without the frame, which it would cut, the circle in the middle 80%. */
    maskable: svg(ground, badge),
    small: svg(round, small),
  };
}

/** Each file of public/ with its picture; `size` in points for a PNG. */
export const FILES = [
  { file: 'icon.svg', of: 'whole' },
  { file: 'icons/icon-maskable.svg', of: 'maskable' },
  { file: 'icons/icon-32.png', of: 'small', size: 32 },
  { file: 'icons/icon-192.png', of: 'whole', size: 192 },
  { file: 'icons/icon-512.png', of: 'whole', size: 512 },
  { file: 'icons/icon-maskable-192.png', of: 'maskable', size: 192 },
  { file: 'icons/icon-maskable-512.png', of: 'maskable', size: 512 },
  { file: 'icons/apple-touch-icon.png', of: 'square', size: 180 },
];

async function write() {
  const { chromium } = await import('playwright');
  const drawn = pictures();
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
  const page = await browser.newPage();
  for (const { file, of, size } of FILES) {
    if (size) {
      await page.setViewportSize({ width: size, height: size });
      await page.setContent(`<style>html,body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${drawn[of]}`);
      await page.screenshot({ path: new URL(file, PUBLIC).pathname, omitBackground: true });
    } else writeFileSync(new URL(file, PUBLIC), drawn[of]);
    console.log(file);
  }
  await browser.close();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await write();
