// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AdvisorSettings } from '../../../api/advisor';
import type { Me } from '../../../api/client';
import { router as appRouter } from '../../../app/router';
import { StaffContext } from '../context';

// The new notice of what the AI assistant sends (FR-AIA-01, issue #1364, ADR-209): a business that accepted an earlier one is told
// on Home and on the assistant's page, the assistant stays on, and only an administrator who ticks the box accepts it. The server
// is a mock and every text is fabricated.

const api = vi.hoisted(() => ({ settings: vi.fn(), changeSettings: vi.fn() }));
vi.mock('../../../api/advisor', async (original) => {
  const real = await original<typeof import('../../../api/advisor')>();
  return { ...real, advisor: { ...real.advisor, ...api } };
});

const { AssistantSettingsPage } = await import('./page');
const { NewNoticeLine, noticeChanged } = await import('./notice');

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const saved = (accepted: string | null, enabled = true): AdvisorSettings => ({
  enabled,
  allowed: true,
  provider_configured: true,
  daily_token_cap: 20000,
  daily_cost_cap_micro: 500000,
  cost_currency: 'USD',
  tokens_used_today: 0,
  cost_used_today_micro: 0,
  acknowledged_by: accepted ? '00000000-0000-4000-8000-00000000c001' : null,
  acknowledged_at: accepted ? '2026-11-02T07:00:00Z' : null,
  acknowledged_text_version: accepted,
  acknowledgement: { text_version: 'assistant-2-lending', text: 'Fabricated new notice.' },
  version: 7,
});

const OLD = 'advisor-1+0123456789ab';
const NEW = 'assistant-2-lending+0123456789ab';
const admin = { id: 'u1', modules: ['lending'], permissions: ['lending.advisor.configure', 'core.settings.manage'] } as unknown as Me;
const manager = { ...admin, permissions: ['lending.advisor.configure'] } as unknown as Me;

function show(ui: JSX.Element, me: Me = admin) {
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff'] }) });
  render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <StaffContext.Provider value={{ me, branch: null }}>{ui}</StaffContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>,
  );
}

describe('the new notice of the AI assistant', () => {
  it('waits only while the assistant is on under an earlier version', () => {
    expect(noticeChanged(saved(OLD))).toBe(true);
    expect(noticeChanged(saved('assistant-2-both+0123456789ab'))).toBe(true);
    expect(noticeChanged(saved(NEW))).toBe(false);
    expect(noticeChanged(saved(OLD, false))).toBe(false);
  });

  it('is told on Home to an administrator, with the way to read it, and to nobody else', async () => {
    api.settings.mockResolvedValue(saved(OLD));
    show(<NewNoticeLine me={admin} />);
    expect((await screen.findByRole('note')).textContent).toContain('The assistant is still on.');
    expect(screen.getByRole('link', { name: 'Read it' }).getAttribute('href')).toBe('/staff/assistant');
    cleanup();
    api.settings.mockClear();
    show(<NewNoticeLine me={manager} />, manager);
    expect(screen.queryByRole('note')).toBeNull();
    expect(api.settings).not.toHaveBeenCalled();
  });

  it('says nothing on Home once accepted', async () => {
    api.settings.mockResolvedValue(saved(NEW));
    show(<NewNoticeLine me={admin} />);
    await waitFor(() => expect(api.settings).toHaveBeenCalled());
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('shows the new text, says the assistant is still on, and records the version read only after the tick', async () => {
    api.settings.mockResolvedValue(saved(OLD));
    api.changeSettings.mockResolvedValue({ ...saved(NEW), version: 8 });
    show(<AssistantSettingsPage />);
    expect((await screen.findByTestId('assistant-new-notice')).textContent).toBe('Fabricated new notice.');
    expect(screen.getByRole('note').textContent).toMatch(/did not say everything that is sent\. The assistant is still on\./);
    expect(screen.getByRole('button', { name: 'Switch the assistant off' })).toBeTruthy();
    const accept = screen.getByRole('button', { name: 'Accept the new notice' });
    fireEvent.click(accept);
    expect(api.changeSettings).not.toHaveBeenCalled();
    // One brand button on the screen (rule 3).
    expect(document.querySelectorAll('.rt-primary')).toHaveLength(1);
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(accept);
    await waitFor(() => expect(api.changeSettings).toHaveBeenCalledWith(7, { enabled: true, acknowledged_text_version: 'assistant-2-lending' }));
    await waitFor(() => expect(screen.queryByTestId('assistant-new-notice')).toBeNull());
    expect(screen.getByText(/The notice was accepted on/)).toBeTruthy();
  });

  it('shows the text but no way to accept it to someone who may not switch the assistant', async () => {
    api.settings.mockResolvedValue(saved(OLD));
    show(<AssistantSettingsPage />, manager);
    await screen.findByTestId('assistant-new-notice');
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.getByRole('note').textContent).toContain('A business administrator has to read it and accept it.');
  });
});
