// @vitest-environment jsdom
import { onlineManager } from '@tanstack/react-query';
import { afterEach, describe, expect, it } from 'vitest';
import { heldWhile } from './held-answer';

afterEach(() => onlineManager.setOnline(true));

describe('what a list keeps while its next answer loads (issue #1749)', () => {
  const key = (filter: object) => ['retail', 'sales', filter];
  const held = (from: object, to: object) => heldWhile(['buyer'], key(to))('last', { queryKey: key(from) });

  it('keeps the last answer when only the words of the search changed', () => {
    expect(held({ from: '2026-10-01', buyer: '' }, { from: '2026-10-01', buyer: 'Test' })).toBe('last');
    expect(held({ from: '2026-10-01', buyer: '' }, { from: '2026-10-02', buyer: 'Test' })).toBeUndefined();
  });

  it('keeps nothing with no internet, where the next answer does not come', () => {
    onlineManager.setOnline(false);
    expect(held({ from: '2026-10-01', buyer: '' }, { from: '2026-10-01', buyer: 'Test' })).toBeUndefined();
  });
});
