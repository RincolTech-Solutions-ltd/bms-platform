import { describe, expect, it } from 'vitest';
import type { DraftStore } from '../retail/idempotency';
import { mendApplication, blankApplication } from './application-state';
import { KEPT_FOR_MS, dropKept, dropKeptFor, keptKey, keptWhen, readKept, sweepKept, writeKept, type ListableStore } from './kept-form';
import { blankMember, mendMember } from './member-state';

// What an unfinished form keeps on the phone (issue #1013, ADR-137): where it is, how long, who it belongs to, and what a draft
// read back may hold. Every name and number is fabricated.

function memoryStore(): DraftStore & { all: Map<string, string> } {
  const all = new Map<string, string>();
  return { all, getItem: (k) => all.get(k) ?? null, setItem: (k, v) => void all.set(k, v), removeItem: (k) => void all.delete(k) };
}

const NOON = Date.UTC(2026, 11, 4, 9, 0);
const HOST = 'test-business.example';

describe('the key of a kept form', () => {
  it('is per business address, per person and per form', () => {
    const keys = [keptKey(HOST, 'u1', 'member'), keptKey(HOST, 'u1', 'loan'), keptKey(HOST, 'u2', 'member'), keptKey('other.example', 'u1', 'member')];
    expect(new Set(keys).size).toBe(4);
  });
});

describe('reading a kept form back', () => {
  const key = keptKey(HOST, 'u1', 'member');
  const mend = (raw: unknown) => (typeof raw === 'string' ? raw : null);

  it('gives the draft and when it was kept', () => {
    const store = memoryStore();
    writeKept(store, key, 'Test Borrower 01', NOON);
    expect(readKept(store, key, mend, NOON + 60_000)).toEqual({ at: NOON, draft: 'Test Borrower 01' });
  });

  it('keeps it for just under 24 hours and removes it from then on', () => {
    const store = memoryStore();
    writeKept(store, key, 'Test Borrower 01', NOON);
    expect(readKept(store, key, mend, NOON + KEPT_FOR_MS - 1)).not.toBeNull();
    expect(readKept(store, key, mend, NOON + KEPT_FOR_MS)).toBeNull();
    expect(store.all.has(key)).toBe(false);
  });

  it('removes what cannot be read, what is not a draft and what claims to be from the future', () => {
    const store = memoryStore();
    store.setItem(key, '{not json');
    expect(readKept(store, key, mend, NOON)).toBeNull();
    expect(store.all.has(key)).toBe(false);
    store.setItem(key, JSON.stringify({ at: NOON, draft: 42 }));
    expect(readKept(store, key, mend, NOON)).toBeNull();
    expect(store.all.has(key)).toBe(false);
    store.setItem(key, JSON.stringify({ at: NOON + 3_600_000, draft: 'Test Borrower 01' }));
    expect(readKept(store, key, mend, NOON)).toBeNull();
    expect(store.all.has(key)).toBe(false);
  });

  it('is nothing with no store, and a store that refuses is no failure', () => {
    expect(readKept(null, key, mend, NOON)).toBeNull();
    writeKept(null, key, 'x', NOON);
    const refusing: DraftStore = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('full'); }, removeItem: () => { throw new Error('blocked'); } };
    expect(readKept(refusing, key, mend, NOON)).toBeNull();
    expect(() => writeKept(refusing, key, 'x', NOON)).not.toThrow();
    expect(() => dropKept(refusing, key)).not.toThrow();
  });
});

describe('sign-out', () => {
  it('removes every kept form of that person on that business address and no one else\'s', () => {
    const store = memoryStore();
    for (const form of ['member', 'loan'] as const) {
      writeKept(store, keptKey(HOST, 'u1', form), 'mine', NOON);
      writeKept(store, keptKey(HOST, 'u2', form), 'theirs', NOON);
      writeKept(store, keptKey('other.example', 'u1', form), 'elsewhere', NOON);
    }
    dropKeptFor('u1', store, HOST);
    expect([...store.all.keys()].sort()).toEqual([
      keptKey('other.example', 'u1', 'loan'), keptKey('other.example', 'u1', 'member'), keptKey(HOST, 'u2', 'loan'), keptKey(HOST, 'u2', 'member'),
    ].sort());
  });

  it('does nothing when no one is known', () => {
    const store = memoryStore();
    writeKept(store, keptKey(HOST, 'u1', 'member'), 'mine', NOON);
    dropKeptFor(undefined, store, HOST);
    expect(store.all.size).toBe(1);
  });
});

// JUSTIFICATION-A3: tests for the new sweep of review must-fix 2 of #1016; no sweep test exists yet.
describe('the sweep of old drafts', () => {
  const listable = () => {
    const store = memoryStore();
    // defineProperty, not Object.assign: assign would read the getter once and copy a length of 0.
    return Object.defineProperties(store, {
      length: { get: () => store.all.size },
      key: { value: (i: number) => [...store.all.keys()][i] ?? null },
    }) as ListableStore & { all: Map<string, string> };
  };

  it('removes every kept form older than 24 hours, of anyone, and keeps the rest and what is not a kept form', () => {
    const store = listable();
    writeKept(store, keptKey(HOST, 'u1', 'member'), { fullName: 'Test Borrower 01' }, NOON - KEPT_FOR_MS - 1000);
    writeKept(store, keptKey(HOST, 'u2', 'loan'), { amount: '1' }, NOON - KEPT_FOR_MS - 1000);
    writeKept(store, keptKey(HOST, 'u2', 'member'), { fullName: 'Test Borrower 02' }, NOON - 60_000);
    store.setItem(keptKey(HOST, 'u3', 'member'), '{not json');
    store.setItem('bms-other-key', 'stays');
    expect(sweepKept(store, NOON)).toBe(3);
    expect([...store.all.keys()].sort()).toEqual([keptKey(HOST, 'u2', 'member'), 'bms-other-key'].sort());
  });

  it('is no failure with no store or one that refuses', () => {
    expect(sweepKept(null, NOON)).toBe(0);
    const refusing = { length: 1, key: () => { throw new Error('blocked'); }, getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
    expect(() => sweepKept(refusing, NOON)).not.toThrow();
  });
});

describe('when it was kept, in words', () => {
  const kampala = 'Africa/Kampala';
  it('is the time on the same business day', () => {
    expect(keptWhen(Date.UTC(2026, 11, 4, 11, 32), new Date(Date.UTC(2026, 11, 4, 15, 0)), kampala)).toBe('14:32');
  });
  it('says yesterday on the next business day, by the business\'s clock and not the phone\'s', () => {
    expect(keptWhen(Date.UTC(2026, 11, 4, 11, 32), new Date(Date.UTC(2026, 11, 5, 6, 0)), kampala)).toBe('yesterday at 14:32');
    // 22:30 UTC is 01:30 the next day in Kampala: the same business day as 05:00 UTC the day after.
    expect(keptWhen(Date.UTC(2026, 11, 4, 22, 30), new Date(Date.UTC(2026, 11, 5, 5, 0)), kampala)).toBe('01:30');
  });
});

describe('a member draft read back', () => {
  it('keeps the strings, blanks the rest, and never carries the tick that a shared phone is someone else', () => {
    const typed = { ...blankMember('b1'), fullName: 'Test Borrower 01', phone: '0700000001', confirmedNotDuplicate: true };
    expect(mendMember(JSON.parse(JSON.stringify(typed)))).toEqual({ ...typed, confirmedNotDuplicate: false });
    expect(mendMember({ fullName: 7, phone: ['x'] })).toEqual(blankMember());
  });
  it('is nothing when what was kept is not an object', () => {
    expect(mendMember('text')).toBeNull();
    expect(mendMember(null)).toBeNull();
  });
});

describe('a loan application draft read back', () => {
  it('keeps the draft with its guarantors, pledges and chosen member', () => {
    const typed = {
      draft: {
        ...blankApplication('m1'), productId: 'p1', amount: '500,000',
        guarantors: [{ memberId: 'm2', name: 'Test Guarantor 01', no: 'M000202', amount: '500,000', relationship: 'sister' }],
        pledges: [{ collateralId: 'c1', label: 'Land title: Test plot', value: 3_000_000, amount: '500,000' }],
      },
      chosen: { id: 'm1', name: 'Test Borrower 01', no: 'M000201' },
    };
    expect(mendApplication(JSON.parse(JSON.stringify(typed)))).toEqual(typed);
  });
  it('drops entries that are not whole and is nothing when it is not a draft', () => {
    const mended = mendApplication({ draft: { guarantors: [{ name: 'no id' }, 3], pledges: 'x' }, chosen: { name: 'no id' } });
    expect(mended).toEqual({ draft: blankApplication(), chosen: null });
    expect(mendApplication({ chosen: null })).toBeNull();
    expect(mendApplication(5)).toBeNull();
  });
});
