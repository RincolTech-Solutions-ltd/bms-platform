import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Issue #1774: the made-up shop of the help videos answers the parts of a page that ask the server themselves. Before, the call went out,
// and the recorder's own refusal, "Not here.", stood in red under My stock and What my stock is worth.

describe('the made-up shop', () => {
  const fetched = vi.fn(() => Promise.reject(new Error('the made-up shop asks no server')));
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv('VITE_RETAIL_MOCK', '1');
    vi.stubGlobal('fetch', fetched);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    fetched.mockClear();
  });

  it('answers the suggested minimums, the items not selling and the leaks with nothing to say, and asks no server', async () => {
    const { sellingStockApi } = await import('./selling-stock');
    const { retailLeakage } = await import('./retail-leakage');
    expect(await sellingStockApi.suggestions('b1')).toMatchObject({ branch_id: 'b1', window_days: 30, items: [] });
    expect(await sellingStockApi.quiet('b1')).toMatchObject({ branch_id: 'b1', items: [], more: false });
    expect(await retailLeakage.report()).toMatchObject({ findings: [], write_up: { lines: [] } });
    expect(fetched).not.toHaveBeenCalled();
    // The shop itself loads beside its parts: wait for it, so nothing is still loading when the file ends.
    await (await import('./retail')).loadRetailMock();
    await vi.dynamicImportSettled();
  });
});
