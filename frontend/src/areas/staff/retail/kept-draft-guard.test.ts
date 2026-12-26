import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Issue #1576: a form that keeps its draft with its Idempotency-Key (usePersistedDraft) keeps an entry whose answer never came. It has to say
// so and offer a new entry, or a second real one of the same amount is answered with the first and lost. A check over the source text: it asks
// only that the component draws one of the shared parts, not where.

const AREAS = fileURLToPath(new URL('../../', import.meta.url));

/** Components that say it in another way, or that hand the key to a part of theirs that says it: why. */
const SAYS_ITSELF: Record<string, string> = {
  'staff/retail/add-many.tsx AddManyFields': 'the list is locked and says so, and Save sends exactly it again; an item of the same name is never a second real one',
  'staff/retail/sale.tsx SaleForm': 'the button reads Try again, and Clear this sale asks first (ADR-067 decision 5)',
};

describe('a form that keeps its draft and key', () => {
  it('draws ClearForm, UnsureEntry or MaybeSaved, so an unsure entry is never kept in silence', () => {
    const files = (readdirSync(AREAS, { recursive: true }) as string[]).filter((f) => f.endsWith('.tsx') && !f.includes('.test.'));
    const parts = files.flatMap((f) => readFileSync(join(AREAS, f), 'utf8').split(/^(?=(?:export )?(?:function|const) )/m)
      .filter((part) => /= usePersistedDraft[<(]/.test(part))
      .map((part) => ({ name: `${f} ${/(?:function|const) (\w+)/.exec(part)?.[1] ?? ''}`, says: /<(ClearForm|UnsureEntry|MaybeSaved)\b/.test(part) })));
    expect(parts.length).toBeGreaterThan(35);
    expect(parts.filter((p) => !p.says).map((p) => p.name).sort()).toEqual(Object.keys(SAYS_ITSELF).sort());
  });
});
