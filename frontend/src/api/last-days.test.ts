import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { reportChoices } from '../app/ui/ReportHead';
import { quickChoices } from '../app/ui/DaysSheet';
import { presetRange } from '../areas/staff/insights/format';
import { lastDays } from './retail';

// Issue #1438: "Last 7 days" is today and the six days before it, on every page, as the server's defaults, the exports and the PDF
// have it (end.minusDays(29) for 30). Pages opened a day too early when each took daysBefore(today, 7) for itself.

const SRC = fileURLToPath(new URL('..', import.meta.url));
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });

describe('the last days', () => {
  const today = '2026-03-03';

  it('count today and the days before it, over a month end', () => {
    expect(lastDays(7, today)).toEqual({ from: '2026-02-25', to: today });
    expect(lastDays(30, today)).toEqual({ from: '2026-02-02', to: today });
    expect(lastDays(1, today)).toEqual({ from: today, to: today });
  });

  it('are the same in every chooser', () => {
    for (const choices of [reportChoices(today), quickChoices(today)]) expect(choices.find((c) => c.label === 'Last 7 days')).toMatchObject(lastDays(7, today));
    expect(reportChoices(today).find((c) => c.label === 'Last 30 days')).toMatchObject(lastDays(30, today));
    expect(presetRange('7d', today)).toEqual(lastDays(7, today));
    expect(presetRange('30d', today)).toEqual(lastDays(30, today));
  });

  it('are never counted by hand from 7, 30, 60 or 90 days ago', () => {
    const byHand = files(SRC).filter((path) => /daysBefore\((?:[^()]|\([^()]*\))*, (?:7|30|60|90)\)/.test(readFileSync(path, 'utf8'))).map((path) => relative(SRC, path));
    expect(byHand).toEqual([]);
  });
});
