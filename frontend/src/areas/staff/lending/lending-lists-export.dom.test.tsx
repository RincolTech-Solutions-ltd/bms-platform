// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import { ALL_BRANCHES } from '../../../auth/branch';
import { StaffContext } from '../context';

// The Export of Savings accounts and Investments (issue #1317, slice 3e-3, ADR-196): each carries the status and search on
// screen. The savings and investments clients are replaced; every name and figure is invented.

vi.setConfig({ testTimeout: 20000 });

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return { ...real, Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a> };
});

const { listAccounts, listInvestments } = vi.hoisted(() => ({
  listAccounts: vi.fn(async () => ({ items: [], next_cursor: null })),
  listInvestments: vi.fn(async () => ({ items: [], next_cursor: null })),
}));
vi.mock('../../../api/savings', async (original) => {
  const real = await original<typeof import('../../../api/savings')>();
  const replaced = new Proxy({}, { get: (_t, name: string) => (name === 'listAccounts' ? listAccounts : (real.savings as Record<string, unknown>)[name]) });
  return { ...real, savings: replaced };
});
vi.mock('../../../api/investments', async (original) => {
  const real = await original<typeof import('../../../api/investments')>();
  const replaced = new Proxy({}, { get: (_t, name: string) => (name === 'list' ? listInvestments : (real.investments as Record<string, unknown>)[name]) });
  return { ...real, investments: replaced };
});

const { exportsClient } = await import('../../../app/ui/ExportButton');
const { Accounts } = await import('./savings');
const { Investments } = await import('./investments');

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const me = {
  user_id: '00000000-0000-4000-8000-0000000000f3',
  full_name: 'Test Manager 02',
  kind: 'staff',
  permissions: ['lending.savings.read', 'lending.investments.read', 'lending.members.read'],
  all_branches: true,
  branches: [{ id: '00000000-0000-4000-8000-0000000000b1', code: 'BR1', name: 'Test Branch A', is_head_office: true }],
} as Me;

function screenOf(node: ReactElement) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me, branch: ALL_BRANCHES }}>{node}</StaffContext.Provider>
    </QueryClientProvider>,
  );
}

async function exported(key: string) {
  const run = { id: 'run-1', export_key: key, format: 'xlsx', status: 'queued', file_name: 'File.xlsx' };
  const create = vi.spyOn(exportsClient, 'create').mockResolvedValue(run);
  vi.spyOn(exportsClient, 'get').mockResolvedValue(run);
  fireEvent.click(await screen.findByRole('button', { name: 'Export' }));
  fireEvent.click(await screen.findByRole('button', { name: /Excel/ }));
  await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
  return create.mock.calls[0];
}

describe('the lending lists export what is on screen (issue #1317)', () => {
  it('Savings accounts sends its status', async () => {
    screenOf(<Accounts />);
    fireEvent.change(await screen.findByLabelText('Status'), { target: { value: 'dormant' } });
    const call = await exported('lending.export.savings');
    expect(call?.[0]).toBe('lending.export.savings');
    expect(call?.[2]).toMatchObject({ status: 'dormant' });
    expect(call?.[2]).not.toHaveProperty('q', expect.anything());
  });

  it('Investments sends its status', async () => {
    screenOf(<Investments />);
    fireEvent.change(await screen.findByLabelText('Status'), { target: { value: 'matured' } });
    const call = await exported('lending.export.investments');
    expect(call?.[0]).toBe('lending.export.investments');
    expect(call?.[2]).toMatchObject({ status: 'matured' });
  });
});
