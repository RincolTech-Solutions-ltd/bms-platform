import { expect, it } from 'vitest';
import { scriptName } from '../../vite.config';

// Issue #1747: a content blocker that refuses one shared file by its name keeps every screen that needs it from opening.
it.each(['analytics-ui', 'retail-analytics', 'Tracker', 'ad', 'top-ads', 'BannerRow', 'metrics', 'pixel-2'])('%s, which a blocker could refuse, is called part', (name) => {
  expect(scriptName(name)).toBe('part');
});
it.each(['home', 'route', 'loading', 'add-item', 'advances', 'EmptyState', 'statements', 'index'])('%s keeps its name', (name) => {
  expect(scriptName(name)).toBe(name);
});
