import { vi } from 'vitest';

// The unit tests press Review and then Confirm in one go, faster than any person, so the wait of a main button that has just
// changed (issue #1506, app/ui/bar-guard.ts) is off for them. The tests of the wait itself turn it on: vi.unmock('<path>/bar-wait').
vi.mock('../app/ui/bar-wait', () => ({ BAR_WAIT: 0 }));
