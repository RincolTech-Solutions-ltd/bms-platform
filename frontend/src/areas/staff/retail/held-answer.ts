import { hashKey, onlineManager } from '@tanstack/react-query';

/** A query's key with the fields named left out of its filters. */
const without = (key: readonly unknown[], fields: readonly string[]) =>
  key.map((part) => (part !== null && typeof part === 'object' && !Array.isArray(part) ? Object.fromEntries(Object.entries(part).filter(([name]) => !fields.includes(name))) : part));

/**
 * What a list of sales may keep on show while its next answer loads (issue #1749, ADR-039 decision 11): the last answer, only where
 * nothing but `fields` changed (the words typed in the search box). Other days, another shop or another way of paying never show the
 * last one's figures as their own, and neither does a phone with no internet, where the next answer does not come.
 */
export const heldWhile = (fields: readonly string[], queryKey: readonly unknown[]) =>
  <T,>(last: T | undefined, asked: { queryKey: readonly unknown[] } | undefined): T | undefined =>
    (asked && onlineManager.isOnline() && hashKey(without(asked.queryKey, fields)) === hashKey(without(queryKey, fields)) ? last : undefined);
