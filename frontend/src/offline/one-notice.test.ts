import { describe, expect, it } from 'vitest';
import { noticeScope, opensOffline, withoutOpener } from './one-notice';

// Issue #1864, ADR-261 decision 8: one note about the internet on a page; a later note leaves out its opening words and keeps the rest.

describe('withoutOpener', () => {
  it('leaves out the words that say the phone is offline, and keeps the rest of the sentence', () => {
    expect(withoutOpener('You are offline. A reversal is kept on this phone.')).toBe('A reversal is kept on this phone.');
    expect(withoutOpener('There is no internet, and this is not saved on this phone yet.')).toBe('This is not saved on this phone yet.');
    expect(withoutOpener('No internet, so your units cannot be loaded yet. Nothing is deleted.')).toBe('Your units cannot be loaded yet. Nothing is deleted.');
    expect(withoutOpener('Saved at 2 Nov 2026 14:05, you are offline. These are the figures this phone saw last.')).toBe('Saved at 2 Nov 2026 14:05. These are the figures this phone saw last.');
  });
  it('a note that does not open so is not one of them', () => {
    expect(opensOffline('Not on this phone yet.')).toBe(false);
    expect(opensOffline('Sent when there is internet.')).toBe(false);
    expect(opensOffline('You are offline.')).toBe(false);
  });
});

describe('noticeScope', () => {
  it('the first note that came stays first, the Saved at line before every other, and the next takes its place when it goes', () => {
    const scope = noticeScope();
    const dropForm = scope.add('form');
    scope.add('part');
    expect(scope.first()).toBe('form');
    const dropLine = scope.add('saved-line', true);
    expect(scope.first()).toBe('saved-line');
    dropLine();
    dropForm();
    expect(scope.first()).toBe('part');
  });
});
