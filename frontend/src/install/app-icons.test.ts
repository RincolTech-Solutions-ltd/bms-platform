import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FILES, pictures } from '../../scripts/app-icons.mjs';

// The default BMS icon in every size comes from one drawing (issue #1702, ADR-066): scripts/app-icon/bms-icon.svg.

const read = (file: string) => readFileSync(join(process.cwd(), 'public', file));
const drawn = pictures(readFileSync(join(process.cwd(), 'scripts/app-icon/bms-icon.svg'), 'utf8'));

describe('the default BMS icon', () => {
  it('is the drawing as it is now: after a change, node scripts/app-icons.mjs makes the files again', () => {
    for (const { file, of, size } of FILES) if (!size) expect(read(file).toString('utf8'), file).toBe(drawn[of]);
  });

  it('holds no text, which another phone would draw in another font', () => {
    for (const picture of Object.values(drawn)) expect(picture).not.toMatch(/<text|font-family/);
  });

  it('has every PNG in its size, and see-through corners only where nobody else cuts them', () => {
    const pngs = FILES.filter((f) => f.size);
    expect(pngs).toHaveLength(6);
    for (const { file, of, size } of pngs) {
      const png = read(file);
      expect([png.readUInt32BE(16), png.readUInt32BE(20)], file).toEqual([size, size]);
      // The colour type of the header: 6 has transparency, 2 has none.
      expect(png[25], file).toBe(of === 'whole' || of === 'small' ? 6 : 2);
    }
  });

  it('keeps the maskable one inside the middle 80%, without the frame a round mask would cut', () => {
    expect(drawn.maskable).toContain('<circle cx="256" cy="256" r="200"');
    expect(200).toBeLessThan(0.4 * 512);
    expect(drawn.maskable.match(/<rect/g)).toHaveLength(1);
    expect(drawn.square.match(/<rect/g)).toHaveLength(2);
  });
});
