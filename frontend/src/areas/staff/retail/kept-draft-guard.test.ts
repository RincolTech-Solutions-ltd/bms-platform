import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Issue #1576: a form that keeps its draft with its Idempotency-Key (usePersistedDraft) keeps an entry whose answer never came. It has to say
// so and offer a new entry, or a second real one of the same amount is answered with the first and lost. A check over the source text, so it
// asks only that the component draws one of the shared parts. It does not see where or under which condition the part is drawn, nor a form
// that keeps its key by hand (useState, useRef; issue #1595): the tests of the forms themselves say those.

const AREAS = fileURLToPath(new URL('../../', import.meta.url));

/** Components that say it in another way, or that hand the key to a part of theirs that says it: why. */
const SAYS_ITSELF: Record<string, string> = {
  'staff/retail/add-many.tsx AddManyFields': 'the list is locked and says so, and Save sends exactly it again; an item of the same name is never a second real one',
  'staff/retail/sale.tsx SaleForm': 'the button reads Try again, and Clear this sale asks first (ADR-067 decision 5)',
};

const withoutComments = (source: string): string => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');

/** The top-level functions of a file that keep a draft with its key, and whether each draws a part that says an entry is unsure. */
const keepers = (file: string, source: string) => withoutComments(source).split(/^(?=(?:export )?(?:default )?(?:function|const) )/m)
  .filter((part) => /\busePersistedDraft\s*[<(]/.test(part))
  .map((part) => ({ name: `${file} ${/(?:function|const) (\w+)/.exec(part)?.[1] ?? ''}`, says: /<(ClearForm|UnsureEntry|MaybeSaved)\b/.test(part) }));

describe('a form that keeps its draft and key', () => {
  it('draws ClearForm, UnsureEntry or MaybeSaved, so an unsure entry is never kept in silence', () => {
    const files = (readdirSync(AREAS, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && !f.includes('.test.') && f !== 'staff/retail/idempotency.ts');
    const parts = files.flatMap((f) => keepers(f, readFileSync(join(AREAS, f), 'utf8')));
    expect(parts.length).toBeGreaterThan(35);
    expect(parts.filter((p) => !p.says).map((p) => p.name).sort()).toEqual(Object.keys(SAYS_ITSELF).sort());
  });

  it('is found in a hook of its own too, and a part named only in a comment does not count', () => {
    expect(keepers('a.ts', 'export function useMine() {\n  return usePersistedDraft<Draft>(name, blank);\n}\n')).toEqual([{ name: 'a.ts useMine', says: false }]);
    expect(keepers('b.tsx', 'function Form() {\n  const { key } = usePersistedDraft(name, blank); // <UnsureEntry\n  /* <ClearForm */\n  return null;\n}\n')).toEqual([{ name: 'b.tsx Form', says: false }]);
  });
});
