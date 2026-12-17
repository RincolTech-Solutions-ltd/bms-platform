// Made-up product pictures for the clothes and bedding shop of the how-to videos (walkthrough suite slice 1, issue #1198): simple
// flat drawings of a garment or a piece of bedding in one colour on a plain light background, with no text, no logo and no brand.
// They are drawn in code, so nothing is copied from a real shop or a real photo. The clothes-shop seed gives its items these
// pictures (src/api/retail-mock-clothes-shop.ts), and the add an item with sizes video chooses one as a PNG (`pngOf` in the page).

/** The fill of each colour name the shop uses; an unknown colour is drawn grey. */
export const FILLS = {
  White: '#f4f4f2', Black: '#2b2d31', Red: '#d64545', Blue: '#4a7fd1', Green: '#4f9d69', Yellow: '#e8c547', Pink: '#f2a7c3',
  Grey: '#9aa0a6', Purple: '#8e6cc9', Orange: '#ec8c3a', Brown: '#8a5a3c', Navy: '#2f3f73', Cream: '#efe4c8',
};

// Each shape is drawn on a 400 x 400 square; `{f}` is the colour, `{d}` a darker line of it.
const SHAPES = {
  bodysuit: '<path d="M150 70 L120 85 L80 130 L105 160 L140 140 L140 285 Q160 320 185 330 L215 330 Q240 320 260 285 L260 140 L295 160 L320 130 L280 85 L250 70 Q200 105 150 70 Z" fill="{f}" stroke="{d}" stroke-width="6" stroke-linejoin="round"/><path d="M185 330 L190 300 L210 300 L215 330" fill="none" stroke="{d}" stroke-width="5"/><circle cx="200" cy="150" r="6" fill="{d}"/><circle cx="200" cy="185" r="6" fill="{d}"/>',
  romper: '<path d="M150 70 L115 90 L85 135 L110 160 L140 145 L135 250 L125 335 L185 335 L200 270 L215 335 L275 335 L265 250 L260 145 L290 160 L315 135 L285 90 L250 70 Q200 105 150 70 Z" fill="{f}" stroke="{d}" stroke-width="6" stroke-linejoin="round"/><circle cx="200" cy="140" r="6" fill="{d}"/><circle cx="200" cy="175" r="6" fill="{d}"/><circle cx="200" cy="210" r="6" fill="{d}"/>',
  tshirt: '<path d="M155 70 L95 95 L55 160 L105 185 L125 155 L125 335 L275 335 L275 155 L295 185 L345 160 L305 95 L245 70 Q200 110 155 70 Z" fill="{f}" stroke="{d}" stroke-width="6" stroke-linejoin="round"/>',
  shirt: '<path d="M160 65 L100 90 L60 175 L105 195 L125 160 L125 340 L275 340 L275 160 L295 195 L340 175 L300 90 L240 65 L200 110 Z" fill="{f}" stroke="{d}" stroke-width="6" stroke-linejoin="round"/><path d="M160 65 L200 110 L175 130 Z M240 65 L200 110 L225 130 Z" fill="#ffffff" stroke="{d}" stroke-width="4"/><line x1="200" y1="110" x2="200" y2="340" stroke="{d}" stroke-width="4"/><circle cx="212" cy="160" r="5" fill="{d}"/><circle cx="212" cy="210" r="5" fill="{d}"/><circle cx="212" cy="260" r="5" fill="{d}"/>',
  dress: '<path d="M165 60 L150 120 L170 165 L95 340 L305 340 L230 165 L250 120 L235 60 Q200 85 165 60 Z" fill="{f}" stroke="{d}" stroke-width="6" stroke-linejoin="round"/><path d="M170 165 Q200 180 230 165" fill="none" stroke="{d}" stroke-width="5"/>',
  sheet: '<rect x="70" y="110" width="260" height="200" rx="14" fill="{f}" stroke="{d}" stroke-width="6"/><path d="M70 150 L330 150" stroke="{d}" stroke-width="5"/><path d="M110 110 L110 310 M290 110 L290 310" stroke="{d}" stroke-width="3" stroke-dasharray="10 10"/>',
  duvet: '<rect x="60" y="90" width="280" height="230" rx="34" fill="{f}" stroke="{d}" stroke-width="6"/><path d="M60 165 Q200 185 340 165 M60 245 Q200 265 340 245" fill="none" stroke="{d}" stroke-width="5"/><path d="M153 90 L153 320 M247 90 L247 320" stroke="{d}" stroke-width="4"/>',
  pillowcase: '<path d="M80 140 Q200 110 320 140 Q335 205 320 270 Q200 300 80 270 Q65 205 80 140 Z" fill="{f}" stroke="{d}" stroke-width="6" stroke-linejoin="round"/><path d="M270 133 L270 277" stroke="{d}" stroke-width="4"/>',
  blanket: '<rect x="75" y="80" width="250" height="250" rx="40" fill="{f}" stroke="{d}" stroke-width="6"/><rect x="100" y="105" width="200" height="200" rx="26" fill="none" stroke="{d}" stroke-width="4" stroke-dasharray="12 9"/>',
};

/** A darker shade of a #rrggbb colour, for the outline. */
function darker(hex, by = 0.62) {
  const n = Number.parseInt(hex.slice(1), 16);
  const part = (shift) => Math.round(((n >> shift) & 255) * by);
  return `#${[16, 8, 0].map((s) => part(s).toString(16).padStart(2, '0')).join('')}`;
}

/** The kinds of picture there are. */
export const KINDS = Object.keys(SHAPES);

/** The SVG source of one picture: a garment or bedding `kind` in `colour`, on a plain light background, 400 x 400. */
export function pictureSvg(kind, colour = 'White') {
  const shape = SHAPES[kind];
  if (!shape) throw new Error(`no picture of ${kind}`);
  const fill = FILLS[colour] ?? FILLS.Grey;
  // A white garment gets a grey outline, so it stands out on the light background.
  const line = colour === 'White' || colour === 'Cream' ? '#8b9096' : darker(fill);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400" width="400" height="400"><rect width="400" height="400" fill="#eef1f4"/><ellipse cx="200" cy="350" rx="130" ry="14" fill="#dde2e7"/>${shape.replaceAll('{f}', fill).replaceAll('{d}', line)}</svg>`;
}

/**
 * Turns a picture into PNG bytes inside a browser page (a canvas; the browser draws the SVG), returned as base64, for a file
 * input to choose. Runs in the page through Playwright: `page.evaluate(pngOf, svg)`.
 */
export async function pngOf(svg) {
  const img = new Image();
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  await new Promise((resolve, reject) => {
    img.onload = resolve;
    img.onerror = () => reject(new Error('the picture did not draw'));
    img.src = url;
  });
  const canvas = document.createElement('canvas');
  canvas.width = 400;
  canvas.height = 400;
  canvas.getContext('2d').drawImage(img, 0, 0);
  URL.revokeObjectURL(url);
  return canvas.toDataURL('image/png').split(',')[1];
}
