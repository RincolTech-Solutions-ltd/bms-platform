// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { evening } from '../../../api/evening';
import { RetailError, retail } from '../../../api/retail';
import { clashOf, retailMessage } from '../../../api/retail-errors';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';
import { EveningSettingsCard } from './evening-settings';
import { SavingsSettings } from './savings-settings';

// Issue #1735: a 409 is read by its code. Somebody else's change is read again; a server busy with other work saved nothing and changed
// nothing, so what was typed stays and the person tries again. Fabricated settings.

const BRANCH = '00000000-0000-4000-8000-0000000000a1';
const owner = { ...mockMe('admin'), is_owner: true };
const save = vi.fn();
const refusal = (code: string) => new RetailError(retailMessage({ code, detail: 'This is being changed at this moment. Try again in a moment.' }, 409), 409, code);

beforeEach(() => {
  Object.assign(retail, { savingsSettings: async () => ({ version: 4, savings_rate_bp: 5000, savings_basis: 'after' }), changeSavingsSettings: save });
  Object.assign(evening, { settings: async () => ({ version: 2, allowed: true, enabled: true, send_at: '19:00', phones: [], branch_ids: [], ai_lines: false }), changeSettings: save });
});

afterEach(() => {
  cleanup();
  save.mockReset();
});

const open = (card: ReactNode) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <StaffContext.Provider value={{ me: owner, branch: BRANCH } as never}>{card}</StaffContext.Provider>
  </QueryClientProvider>,
);

/** Changes one thing on the card and saves; `kept` says whether what was put in is still there. The first Off is Send it every evening. */
const CARDS = [
  {
    card: 'the savings settings',
    async change() {
      open(<SavingsSettings />);
      fireEvent.change(await screen.findByLabelText(/Share of profit to save/), { target: { value: '20' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save savings settings' }));
    },
    kept: () => (screen.getByLabelText(/Share of profit to save/) as HTMLInputElement).value === '20',
  },
  {
    card: 'the evening report',
    async change() {
      open(<EveningSettingsCard />);
      fireEvent.click((await screen.findAllByRole('radio', { name: 'Off' }))[0]!);
      fireEvent.click(screen.getByRole('button', { name: 'Save evening report' }));
    },
    kept: () => screen.getAllByRole('radio', { name: 'Off' })[0]?.getAttribute('aria-checked') === 'true',
  },
];

describe.each(CARDS)('$card', ({ change, kept }) => {
  it.each(['transaction_conflict', 'lock_timeout'])('says to try again and keeps what was put in when the server was busy: %s', async (code) => {
    save.mockRejectedValue(refusal(code));
    await change();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(refusal(code).message);
    expect(alert.textContent).toMatch(/try again/i);
    expect(alert.textContent).not.toContain('Someone else changed');
    expect(kept()).toBe(true);
  });

  it('says that somebody else changed it, and shows what is saved', async () => {
    save.mockRejectedValue(refusal('version_conflict'));
    await change();
    expect((await screen.findByRole('alert')).textContent).toContain('Someone else changed');
    await waitFor(() => expect(kept()).toBe(false));
  });
});

it('tells a clash by its code, whatever its status', () => {
  expect(['version_conflict', 'version_mismatch'].map((c) => clashOf(refusal(c)))).toEqual(['changed', 'changed']);
  expect(['transaction_conflict', 'lock_timeout'].map((c) => clashOf(refusal(c)))).toEqual(['busy', 'busy']);
  expect([refusal('conflict'), new RetailError('No code', 409), new Error('x'), null, undefined].map(clashOf)).toEqual([null, null, null, null, null]);
});

it('no screen reads a 409 by its status alone: ask clashOf, or name the code', () => {
  const src = join(process.cwd(), 'src');
  const files = ['areas', 'app'].flatMap((d) => (readdirSync(join(src, d), { recursive: true }) as string[]).map((f) => join(src, d, f)))
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.|test-kit/.test(f));
  expect(files.length).toBeGreaterThan(200);
  expect(files.filter((f) => /[!=]==?\s*409\b/.test(readFileSync(f, 'utf8')))).toEqual([]);
});
