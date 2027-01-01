import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Issue #1152 (ADR-195), review of ab6b754 item 3: every screen Where money is leaking and Explain this link to is a registered
// route, so no tap goes nowhere. The links are read from the server's own code, so a new rule with a new link is checked too.

const LEAKAGE = new URL('../../../../../backend/src/main/java/com/rincoltech/bms/retail/leakage/internal/', import.meta.url);
const ROUTER = new URL('../../../app/router.tsx', import.meta.url);

function read(url: URL): string {
  const path = fileURLToPath(url);
  if (!existsSync(path)) throw new Error(`Not found: ${path}. Run the tests from a full checkout of the repository, or fix the path here if the file moved.`);
  return readFileSync(path, 'utf8');
}

function serverLinks(): string[] {
  const dir = fileURLToPath(LEAKAGE);
  const links = new Set<string>();
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.java'))) {
    for (const m of read(new URL(file, LEAKAGE)).matchAll(/"(\/staff\/[a-z0-9/-]+)"/g)) if (m[1]) links.add(m[1]);
  }
  return [...links].sort();
}

describe('the links of Where money is leaking and Explain this', () => {
  it('finds the links in the server code', () => {
    expect(serverLinks()).toContain('/staff/retail/expenses-report');
  });

  it('each one is a registered retail route', () => {
    const router = read(ROUTER);
    const missing = serverLinks().filter((l) => {
      const path = l.replace(/^\/staff\/retail/, '');
      // Issue #1889: an old address that leads to a view of another page still opens it.
      return !router.includes(`retailScreen('${path}'`) && !router.includes(`movedTo('${path}'`);
    });
    expect(missing).toEqual([]);
  });
});
