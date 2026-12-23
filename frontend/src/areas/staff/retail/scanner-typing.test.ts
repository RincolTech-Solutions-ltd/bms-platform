import { describe, expect, it, vi } from 'vitest';
import { scannerTyping } from './scanner-typing';

const typed = (text: string, gap: number, end = 'Enter') => {
  const starts = vi.fn();
  const hear = scannerTyping(starts);
  let at = 1000;
  for (const key of text) hear({ key, timeStamp: (at += gap) });
  return { code: hear({ key: end, timeStamp: at + gap }), starts };
};

describe('a hand scanner typing into a field', () => {
  it('is known by many characters, faster than a person, ended by Enter or Tab', () => {
    expect(typed('4006381333931', 8).code).toBe('4006381333931');
    expect(typed('TEST-LAMP', 30, 'Tab').code).toBe('TEST-LAMP');
    expect(typed('4006381333931', 8).starts).toHaveBeenCalledTimes(1);
  });

  it('is never a person: typed slowly, or a short number however fast', () => {
    expect(typed('4006381333931', 110).code).toBeNull();
    expect(typed('1200', 8).code).toBeNull();
  });

  it('starts at the first fast key, after what a person typed before it', () => {
    const hear = scannerTyping(() => undefined);
    hear({ key: '6', timeStamp: 100 });
    let at = 900;
    for (const key of '40063813') hear({ key, timeStamp: (at += 10) });
    expect(hear({ key: 'Enter', timeStamp: at + 10 })).toBe('40063813');
  });
});
