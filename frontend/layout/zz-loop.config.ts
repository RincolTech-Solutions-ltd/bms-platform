import { defineConfig } from 'vitest/config';

// Temporary (#1519): only the loop of zz-loop.test.ts, on request.
export default defineConfig({ test: { environment: 'node', include: ['layout/zz-loop.test.ts'], testTimeout: 200_000, hookTimeout: 60_000 } });
