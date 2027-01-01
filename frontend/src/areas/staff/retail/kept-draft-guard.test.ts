import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { FORM_NOUNS } from './entry-nouns';

// Issue #1576: a form that keeps its draft with its Idempotency-Key (usePersistedDraft, useDayDraft) keeps an entry whose answer never came. It has to say
// so and offer a new entry, or a second real one of the same amount is answered with the first and lost. A check over the source text, so it
// asks only that the component draws one of the shared parts, and one that says what went from it more than 6 days ago (SentEarlier,
// at the top of the form, before the other one; issue #1734). It does not see where or under which condition the part is drawn, nor a form
// that keeps its key by hand (useState, useRef; issue #1595): the tests of the forms themselves say those.

const AREAS = fileURLToPath(new URL('../../', import.meta.url));

/** Components that say it in another way, or that hand the key to a part of theirs that says it: why. */
const SAYS_ITSELF: Record<string, string> = {};

const withoutComments = (source: string): string => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');

/** The top-level functions of a file that keep a draft with its key, and whether each draws a part that says an entry is unsure. */
const keepers = (file: string, source: string) => withoutComments(source).split(/^(?=(?:export )?(?:default )?(?:function|const) )/m)
  .filter((part) => /\buse(?:Persisted|Day)Draft\s*[<(]/.test(part))
  .map((part) => ({ name: `${file} ${/(?:function|const) (\w+)/.exec(part)?.[1] ?? ''}`, says: /<(ClearForm|UnsureEntry|MaybeSaved)\b[\s\S]*<SentEarlier\b|<SentEarlier\b[\s\S]*<(ClearForm|UnsureEntry|MaybeSaved)\b|\buseSentEarlier\([\s\S]*<SaleFirst\b/.test(part) }));

describe('a form that keeps its draft and key', () => {
  it('draws ClearForm, UnsureEntry or MaybeSaved, so an unsure entry is never kept in silence', () => {
    const files = (readdirSync(AREAS, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && !f.includes('.test.') && f !== 'staff/retail/idempotency.ts');
    const parts = files.flatMap((f) => keepers(f, readFileSync(join(AREAS, f), 'utf8')));
    expect(parts.length).toBeGreaterThan(35);
    expect(parts.filter((p) => !p.says).map((p) => p.name).sort()).toEqual(Object.keys(SAYS_ITSELF).sort());
  });

  it('has a word for what it saves, so its note says what was sent', () => {
    const files = (readdirSync(AREAS, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && !f.includes('.test.') && f !== 'staff/retail/idempotency.ts');
    const source = files.map((f) => withoutComments(readFileSync(join(AREAS, f), 'utf8'))).filter((text) => /\buse(?:Persisted|Day)Draft\s*[<(]/.test(text)).join('\n');
    // Every template that starts a draft's name with a word and the person or the record.
    const named = [...source.matchAll(/`([a-z][a-z_-]*):\$\{(?:me\.user_id|tenantId)/g)].map((m) => m[1]!);
    expect(new Set(named).size).toBeGreaterThan(35);
    expect([...new Set(named)].filter((n) => !(n in FORM_NOUNS)).sort()).toEqual([]);
  });

  it('is found in a hook of its own too, and a part named only in a comment does not count', () => {
    expect(keepers('a.ts', 'export function useMine() {\n  return usePersistedDraft<Draft>(name, blank);\n}\n')).toEqual([{ name: 'a.ts useMine', says: false }]);
    expect(keepers('b.tsx', 'function Form() {\n  const { key } = usePersistedDraft(name, blank); // <UnsureEntry\n  /* <ClearForm */\n  return null;\n}\n')).toEqual([{ name: 'b.tsx Form', says: false }]);
  });
});
