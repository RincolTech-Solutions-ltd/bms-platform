// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import type { TidyList } from '../../../api/naming';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';

// Tidy my names (issue #1207, ADR-186, FR-RET-130): the owner's review of duplicate categories and untidy names. Nothing is
// ticked at first; only the ticked rows are sent; a row that could not be applied says why while the others are done; the AI
// assistant checks the names left only on a tap, one batch at a time. The server is a stand-in. Every name is fabricated.

vi.setConfig({ testTimeout: 20000 });

const api = { tidy: vi.fn(), batch: vi.fn(), apply: vi.fn() };

vi.mock('../../../api/naming', async (original) => {
  const real = await original<typeof import('../../../api/naming')>();
  return {
    ...real,
    naming: {
      ...real.naming,
      tidy: (...a: unknown[]) => api.tidy(...a),
      batch: (...a: unknown[]) => api.batch(...a),
      apply: (...a: unknown[]) => api.apply(...a),
    },
  };
});

const { TidyNamesPage } = await import('./tidy-names');

afterEach(() => {
  cleanup();
  Object.values(api).forEach((f) => f.mockReset());
});

const HOTPLATES = '00000000-0000-4000-8000-0000000c1202';
const HOTPLATE = '00000000-0000-4000-8000-0000000c1201';
const FLATIRONS = '00000000-0000-4000-8000-0000000c1203';
const BULB = '00000000-0000-4000-8000-0000000p1201';

const LIST: TidyList = {
  ai_on: true,
  ai_batches: 2,
  rows: [
    { action: 'merge_category', source: 'rules', from_id: HOTPLATES, from_name: 'Hotplates', from_version: 3, into_id: HOTPLATE, into_name: 'Hotplate', items: 2, why: 'The same as Hotplate' },
    { action: 'rename_category', source: 'rules', from_id: FLATIRONS, from_name: 'FLATIRONS', from_version: 1, new_name: 'Flatirons', why: 'Capitals tidied' },
    { action: 'rename_item', source: 'rules', from_id: BULB, from_name: 'Solar Bulb 5 Wts', from_version: 2, new_name: 'Solar Bulb 5 W', why: 'Unit written the short way' },
  ],
};

function renderAs(me: Me, ui: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch: me.branches?.[0]?.id ?? '' } as never}>{ui}</StaffContext.Provider>
    </QueryClientProvider>,
  );
}

describe('Tidy my names (FR-RET-130)', () => {
  it('lists the merges and renames with nothing ticked, and sends only the ticked ones', async () => {
    api.tidy.mockResolvedValue(LIST);
    api.apply.mockResolvedValue([{ action: 'merge_category', from_id: HOTPLATES, done: true }]);
    renderAs(mockMe('admin'), <TidyNamesPage />);
    const merge = await screen.findByRole('checkbox', { name: /Move its 2 items from Hotplates to Hotplate, and switch Hotplates off/ });
    const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[];
    expect(boxes).toHaveLength(3);
    expect(boxes.every((b) => !b.checked)).toBe(true);
    expect(screen.getByRole('checkbox', { name: /Rename Solar Bulb 5 Wts to Solar Bulb 5 W/ })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Apply the ticked ones' }));
    expect(await screen.findByText('Tick at least one change to apply.')).toBeTruthy();
    expect(api.apply).not.toHaveBeenCalled();
    // The busy button holds a press for a moment (two presses in one task send once).
    await new Promise((r) => setTimeout(r, 50));

    fireEvent.click(merge);
    fireEvent.click(screen.getByRole('button', { name: 'Apply the ticked ones (1)' }));
    await waitFor(() => expect(api.apply).toHaveBeenCalledTimes(1));
    expect(api.apply).toHaveBeenCalledWith([{ action: 'merge_category', from_id: HOTPLATES, from_version: 3, into_id: HOTPLATE }]);
  });

  it('says which rows were not applied, and why, while the others are done', async () => {
    api.tidy.mockResolvedValue(LIST);
    api.apply.mockResolvedValue([
      { action: 'rename_category', from_id: FLATIRONS, done: true },
      { action: 'rename_item', from_id: BULB, done: false, problem: 'It was changed since the list was made. Check the list again.' },
    ]);
    renderAs(mockMe('admin'), <TidyNamesPage />);
    await screen.findAllByRole('checkbox');
    fireEvent.click(screen.getByRole('button', { name: 'Tick all renames' }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply the ticked ones (2)' }));
    const problems = await screen.findByTestId('tidy-problems');
    expect(problems.textContent).toContain('Solar Bulb 5 Wts: It was changed since the list was made.');
  });

  it('never ticks a merge with Tick all renames: a merge is ticked on its own', async () => {
    api.tidy.mockResolvedValue(LIST);
    renderAs(mockMe('admin'), <TidyNamesPage />);
    await screen.findAllByRole('checkbox');
    fireEvent.click(screen.getByRole('button', { name: 'Tick all renames' }));
    expect((screen.getByRole('checkbox', { name: /Move its 2 items/ }) as HTMLInputElement).checked).toBe(false);
    expect((screen.getByRole('checkbox', { name: /Rename FLATIRONS to Flatirons/ }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText(/Tick each merge on its own/)).toBeTruthy();
  });

  it('checks with the AI assistant only on a tap, one paid batch a tap, the checked ones read back free, and marks its rows', async () => {
    api.tidy.mockResolvedValue(LIST);
    const paid = new Set<number>();
    api.batch.mockImplementation(async (batch: number) => ({
      batch,
      ai_batches: 2,
      ai_status: paid.has(batch) ? 'cached' : (paid.add(batch), 'answered'),
      rows: batch === 0
        ? [{ action: 'merge_category', source: 'ai', from_id: '00000000-0000-4000-8000-0000000c1204', from_name: 'Panda Blender', from_version: 1, into_id: '00000000-0000-4000-8000-0000000c1205', into_name: 'Blenders', items: 1, why: 'Suggested by the AI assistant' }]
        : [],
    }));
    renderAs(mockMe('admin'), <TidyNamesPage />);
    await screen.findAllByRole('checkbox');
    expect(api.batch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Check with the AI assistant' }));
    expect(await screen.findByText('Checked 1 of 2 groups of names.')).toBeTruthy();
    expect(api.batch).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Carry on checking' }));
    expect(await screen.findByText('Checked 2 of 2 groups of names.')).toBeTruthy();
    expect(api.batch.mock.calls.map((c) => c[0])).toEqual([0, 0, 1]);
    expect(screen.getByText(/Suggested by the AI assistant\. AI suggestion/)).toBeTruthy();
    expect(screen.getAllByRole('checkbox')).toHaveLength(4);
  });

  it('stops checking and says so when a daily cap is used, keeping the free suggestions', async () => {
    api.tidy.mockResolvedValue(LIST);
    api.batch.mockResolvedValue({ batch: 0, ai_batches: 2, ai_status: 'daily_cap', rows: [] });
    renderAs(mockMe('admin'), <TidyNamesPage />);
    await screen.findAllByRole('checkbox');
    fireEvent.click(screen.getByRole('button', { name: 'Check with the AI assistant' }));
    expect(await screen.findByText(/Today's limit for the AI assistant is used/)).toBeTruthy();
    expect(api.batch).toHaveBeenCalledTimes(1);
    expect(screen.getAllByRole('checkbox')).toHaveLength(3);
  });

  it('skips a batch whose names could not be sent and goes on, saying so, never that the limit is used', async () => {
    api.tidy.mockResolvedValue(LIST);
    api.batch.mockImplementation(async (batch: number) => (batch === 0
      ? { batch, ai_batches: 2, ai_status: 'refused', rows: [] }
      : { batch, ai_batches: 2, ai_status: 'answered', rows: [] }));
    renderAs(mockMe('admin'), <TidyNamesPage />);
    await screen.findAllByRole('checkbox');
    fireEvent.click(screen.getByRole('button', { name: 'Check with the AI assistant' }));
    expect(await screen.findByText(/One group of names was not sent to the AI assistant/)).toBeTruthy();
    expect(api.batch.mock.calls.map((c) => c[0])).toEqual([0, 1]);
    expect(screen.getByText('Checked 2 of 2 groups of names.')).toBeTruthy();
    expect(screen.queryByText(/limit/)).toBeNull();
  });

  it('is the owner\'s: a seller does not get the page', () => {
    renderAs(mockMe('sales'), <TidyNamesPage />);
    expect(screen.queryByRole('button', { name: /Apply/ })).toBeNull();
    expect(api.tidy).not.toHaveBeenCalled();
  });
});
