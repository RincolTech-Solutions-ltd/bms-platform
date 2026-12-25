// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COVER_KEY, COVER_LIMIT_MS, coverStays, liftCover } from './update-cover';

// Issue #1519: the cover is over the new page from its first paint until its figures are there, never for good, never on an ordinary opening.

const INIT = readFileSync(join(process.cwd(), 'public/theme-init.js'), 'utf8');
const root = document.documentElement;
const covered = () => root.hasAttribute('data-updating');
const scrollTo = vi.fn();
const firstPaint = () => window.eval(INIT) as unknown;

beforeEach(() => {
  vi.useFakeTimers();
  sessionStorage.clear();
  root.removeAttribute('data-updating');
  document.body.innerHTML = '<div id="root"><h1>Home</h1></div>';
  vi.stubGlobal('scrollTo', scrollTo.mockReset());
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the cover over the change to a new version', () => {
  it('is not there on an ordinary opening', () => {
    firstPaint();
    expect(covered()).toBe(false);
  });

  it('is there from the first paint after an update, and goes once the figures are, at the same place', () => {
    vi.stubGlobal('scrollY', 340);
    coverStays();
    vi.stubGlobal('scrollY', 0);
    firstPaint();
    expect(covered()).toBe(true);
    let settled = false;
    liftCover(() => settled);
    vi.advanceTimersByTime(500);
    expect(covered()).toBe(true);
    settled = true;
    vi.advanceTimersByTime(100);
    expect(scrollTo).toHaveBeenCalledWith(0, 340);
    vi.advanceTimersByTime(200);
    expect(covered()).toBe(false);
    expect(sessionStorage.getItem(COVER_KEY)).toBeNull();
  });

  it('goes after two seconds on a slow link, and at once at a touch', () => {
    coverStays();
    firstPaint();
    liftCover(() => false);
    vi.advanceTimersByTime(COVER_LIMIT_MS + 250);
    expect(covered()).toBe(false);
    coverStays();
    firstPaint();
    liftCover(() => false);
    document.dispatchEvent(new Event('pointerdown'));
    vi.advanceTimersByTime(200);
    expect(covered()).toBe(false);
  });

  it('goes by itself when the app never starts, and is never drawn for an old mark', () => {
    coverStays();
    firstPaint();
    vi.advanceTimersByTime(8_000);
    expect(covered()).toBe(false);
    vi.advanceTimersByTime(60_000);
    firstPaint();
    expect(covered()).toBe(false);
  });
});
