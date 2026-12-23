import { describe, expect, it } from 'vitest';
import { TRAVEL, nextHeader, type HeaderState } from './list-header-state';

// Issue #1395 (ADR-216): the header of a phone's list hides on the way down and is back on the way up.

const run = (steps: [y: number, past: boolean][], from: HeaderState = { small: false, turn: 0 }) => steps.reduce((s, [y, past]) => nextHeader(s, y, past), from);

describe('nextHeader', () => {
  it('stays whole until the list has passed under it, so no gap ever shows', () => {
    expect(run([[40, false], [90, false]]).small).toBe(false);
    expect(run([[40, false], [90, false], [100, true]]).small).toBe(true);
  });

  it('comes back as soon as the person scrolls up, and at the top of the page', () => {
    expect(run([[900, true]]).small).toBe(true);
    expect(run([[900, true], [900 - TRAVEL, true]]).small).toBe(false);
    expect(run([[900, true], [0, false]]).small).toBe(false);
    // A phone that bounces past the top.
    expect(run([[900, true], [-30, false]]).small).toBe(false);
  });

  it('does not answer a thumb that only trembles', () => {
    expect(run([[900, true], [895, true], [901, true], [896, true]]).small).toBe(true);
    expect(run([[900, true], [880, true], [884, true], [879, true]]).small).toBe(false);
  });

  it('counts from where the direction last changed', () => {
    expect(run([[900, true], [2000, true], [1995, true]]).small).toBe(true);
    expect(run([[900, true], [2000, true], [1990, true]]).small).toBe(false);
  });
});
