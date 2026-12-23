import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

it('readiness.ts imports nothing, so the API client, the updater and the screens can never form a circle through it (issue #1433)', () => {
  expect(readFileSync(fileURLToPath(new URL('./readiness.ts', import.meta.url)), 'utf8')).not.toMatch(/^\s*(import|export .* from)\b|\bimport\(/m);
});
