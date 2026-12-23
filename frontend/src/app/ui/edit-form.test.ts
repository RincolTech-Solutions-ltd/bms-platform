import { describe, expect, it, vi } from 'vitest';
import { ChangedByOther, NeedsNewCode, clashWords, keepMine, saveOver, theirWords } from './edit-form';

// Issue #1436: what a save does when the record changed while its form was open. The forms themselves are in the edit-forms tests.

interface Row { version: number; name: string; photo?: string }
const stale = () => Object.assign(new Error('stale'), { code: 'version_conflict' });
const opened: Row = { version: 3, name: 'Test A' };
const over = (server: Row, patch: object = {}) => {
  const send = vi.fn(async (version: number) => {
    if (version !== server.version) throw stale();
    return 'saved';
  });
  return { send, read: async () => ({ ...server }), fields: (r: Row) => [r.name], ...patch };
};

describe('saving over a record as the form opened on it', () => {
  it('saves over the version it opened on, never the newest', async () => {
    const o = over(opened);
    expect(await saveOver(opened, o)).toBe('saved');
    expect(o.send.mock.calls).toEqual([[3]]);
  });

  it('a change outside the form: once more over the newest version', async () => {
    const o = over({ version: 5, name: 'Test A', photo: 'new' });
    expect(await saveOver(opened, o)).toBe('saved');
    expect(o.send.mock.calls).toEqual([[3], [5]]);
  });

  it('a change to what the form shows: refused with the newest record, sent once', async () => {
    const o = over({ version: 5, name: 'Test B' });
    const error = await saveOver(opened, o).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ChangedByOther);
    expect((error as ChangedByOther<Row>).now).toEqual({ version: 5, name: 'Test B' });
    expect(o.send).toHaveBeenCalledTimes(1);
  });

  it('the newest record cannot be read, or Cancel tapped meanwhile: never sent again', async () => {
    const newer = { version: 5, name: 'Test A' };
    for (const [patch, wanted] of [[{ read: async () => Promise.reject(new Error('offline')) }, true], [{}, false]] as const) {
      const o = over(newer, patch);
      expect(await saveOver(opened, o, () => wanted).catch((e: unknown) => e)).toBeInstanceOf(ChangedByOther);
      expect(o.send).toHaveBeenCalledTimes(1);
    }
  });

  it('a one-time code: never sent twice, and nobody is said to have changed anything', async () => {
    const o = over({ version: 5, name: 'Test A' }, { again: false });
    const error = await saveOver(opened, o).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NeedsNewCode);
    expect((error as NeedsNewCode<Row>).now.version).toBe(5);
    expect(o.send).toHaveBeenCalledTimes(1);
  });

  it('any other failure is the caller\'s, and a record with no version is never sent', async () => {
    const down = over(opened, { send: vi.fn(async () => Promise.reject(new Error('network'))) });
    await expect(saveOver(opened, down)).rejects.toThrow('network');
    const none = over(opened);
    await expect(saveOver({ name: 'Test A' } as Partial<Row> as Row, none)).rejects.toThrow(/no version/);
    expect(none.send).not.toHaveBeenCalled();
  });
});

describe('use their changes and keep mine', () => {
  const before = { name: 'A', phone: '1', place: 'x', list: [1] };

  it('keeps what only this person changed, takes the newest of the rest, and names what both changed', () => {
    const mine = { name: 'B', phone: '1', place: 'y', list: [1] };
    const now = { name: 'A', phone: '2', place: 'z', list: [1, 2] };
    expect(keepMine(before, mine, now)).toEqual({ draft: { name: 'B', phone: '2', place: 'z', list: [1, 2] }, clashes: ['place'] });
  });

  it('the same change by both, or a save whose answer was lost, is no clash', () => {
    const mine = { ...before, name: 'B' };
    expect(keepMine(before, mine, { ...before, name: 'B' })).toEqual({ draft: mine, clashes: [] });
  });

  it('says a clash in the form\'s own words, an emptied field too', () => {
    expect(clashWords({ name: ' B ', phone: '', place: 'q', list: [3] }, ['name', 'phone', 'list'], { name: 'full name', phone: 'phone number', list: 'other guarantors' })).toBe('full name B, no phone number, other guarantors');
    expect(theirWords({ name: 'C', phone: '' }, ['name', 'phone'], { name: 'full name', phone: 'phone number' })).toBe('C for full name, nothing for phone number');
    // One chosen from a list is said as the list says it, never by its stored code.
    const choices = { status: [{ value: 'exited', label: 'Left the business' }] };
    expect(theirWords({ status: 'exited' }, ['status'], { status: 'status' }, choices)).toBe('Left the business for status');
    expect(clashWords({ status: 'exited' }, ['status'], { status: 'status' }, choices)).toBe('status Left the business');
  });
});
