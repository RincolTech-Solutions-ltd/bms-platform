import { chromium } from 'playwright';
import { describe } from 'vitest';
import { barWaitChecks } from './bar-wait-checks';

// Two quick presses on the bar's main button (issue #1506); what is checked is in bar-wait-checks.ts.
describe('two quick presses on Disburse, in Chromium', () => barWaitChecks(chromium));
