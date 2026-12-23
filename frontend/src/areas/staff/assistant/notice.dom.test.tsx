// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AdvisorSettings } from '../../../api/advisor';
import type { Me } from '../../../api/client';
import { router as appRouter } from '../../../app/router';
import { StaffContext } from '../context';

// The new notice of what the AI assistant sends (FR-AIA-01, issue #1364, ADR-210): a business that accepted an earlier one is told
// on Home and on the assistant's page, the assistant stays on, and only an administrator who ticks the box accepts it. The server
// is a mock and every text is fabricated.

const api = vi.hoisted(() => ({ settings: vi.fn(), changeSettings: vi.fn() }));
vi.mock('../../../api/advisor', async (original) => {
  const real = await original<typeof import('../../../api/advisor')>();
  return { ...real, advisor: { ...real.advisor, ...api } };
});

const ask = vi.hoisted(() => ({ status: vi.fn() }));
vi.mock('../../../api/ask-business', async (original) => {
  const real = await original<typeof import('../../../api/ask-business')>();
  return { ...real, askBusiness: { ...real.askBusiness, ...ask } };
});

const { AssistantSettingsPage } = await import('./page');
const { NewNoticeLine, noticeChanged } = await import('./notice');
const { AskBusiness } = await import('../insights/ask-business');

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
  acknowledgement: { text_version: 'assistant-3-lending', short_text: 'Fabricated short part.', text: 'Fabricated full list.' },
  version: 7,
});

const OLD = 'advisor-1+0123456789ab';
const NEW = 'assistant-3-lending+0123456789ab';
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

describe('the use of the AI assistant today', () => {
  it('is the questions of a lender who is offered them, and the tokens of anybody else', async () => {
    api.settings.mockResolvedValue(saved(NEW));
    ask.status.mockResolvedValue({ on: true, left: 31, used: 9, examples: [], covers: null });
    show(<AssistantSettingsPage />);
    expect(await screen.findByText('Questions to Ask your business today: 9 used, 31 left.')).toBeTruthy();
    expect(screen.queryByText(/Used today/)).toBeNull();
    cleanup();
    ask.status.mockResolvedValue({ on: false, reason: 'off', left: 0, used: 0, examples: [], covers: null });
    show(<AssistantSettingsPage />);
    expect(await screen.findByText(/Used today: 0 tokens/)).toBeTruthy();
    await waitFor(() => expect(ask.status).toHaveBeenCalledTimes(2));
    expect(screen.queryByText(/Questions to Ask/)).toBeNull();
  });
});

describe('the new notice of the AI assistant', () => {
  it('waits only while the assistant is on under an earlier version', () => {
    expect(noticeChanged(saved(OLD))).toBe(true);
    expect(noticeChanged(saved('assistant-3-both+0123456789ab'))).toBe(true);
    expect(noticeChanged(saved(NEW))).toBe(false);
    expect(noticeChanged(saved(OLD, false))).toBe(false);
    // The platform took the add-on away: nothing is sent, and accepting would be refused.
    expect(noticeChanged({ ...saved(OLD), allowed: false })).toBe(false);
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

  it('leads an offered lender to the notice, in place of a box that would refuse, and says nothing to who switched it off', async () => {
    const waits = { on: false, reason: 'off', text: 'Not switched on.', notice: true, left: 0, used: 0, examples: [], covers: null };
    // On under the notice of before, and never switched on: the same line.
    for (const before of [saved(OLD), saved(null, false)]) {
      api.settings.mockResolvedValue(before);
      ask.status.mockResolvedValue(waits);
      show(<><NewNoticeLine me={admin} /><AskBusiness place="home" /></>);
      expect((await screen.findByRole('note')).textContent).toContain('You can now ask your business a question.');
      expect(screen.getAllByRole('note')).toHaveLength(1);
      expect(screen.getByRole('link', { name: 'Read it' }).getAttribute('href')).toBe('/staff/assistant');
      expect(screen.queryByRole('textbox')).toBeNull();
      expect(screen.queryByText('Not switched on.')).toBeNull();
      cleanup();
    }
    api.settings.mockResolvedValue(saved(OLD, false));
    ask.status.mockResolvedValue({ ...waits, notice: false });
    show(<NewNoticeLine me={admin} />);
    await waitFor(() => expect(ask.status).toHaveBeenCalledTimes(3));
    expect(screen.queryByRole('note')).toBeNull();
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
    // The short part is always there; the full list is under a native disclosure, closed, that opens (issue #1364).
    const short = await screen.findByText('Fabricated short part.');
    expect(short.closest('details')).toBeNull();
    const control = screen.getByText('See everything that is sent');
    const full = screen.getByText('Fabricated full list.').closest('details') as HTMLDetailsElement;
    expect(control.tagName).toBe('SUMMARY');
    expect(control.parentElement).toBe(full);
    expect(full.open).toBe(false);
    fireEvent.click(control);
    expect(full.open).toBe(true);
    expect(screen.getByRole('note').textContent).toMatch(/did not say everything that is sent\. The assistant is still on\./);
    expect(screen.getByRole('button', { name: 'Switch the assistant off' })).toBeTruthy();
    const accept = screen.getByRole('button', { name: 'Accept the new notice' });
    fireEvent.click(accept);
    expect(api.changeSettings).not.toHaveBeenCalled();
    // One brand button on the screen (rule 3).
    expect(document.querySelectorAll('.rt-primary')).toHaveLength(1);
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(accept);
    await waitFor(() => expect(api.changeSettings).toHaveBeenCalledWith(7, { enabled: true, acknowledged_text_version: 'assistant-3-lending' }));
    expect(await screen.findByText(/The notice was accepted on/)).toBeTruthy();
    expect(screen.queryByRole('form', { name: 'Accept the new notice' })).toBeNull();
    // The notice stays readable after it is accepted.
    expect(screen.getByText('Fabricated short part.')).toBeTruthy();
  });

  it('claims nothing is on and offers no acceptance once the platform took the add-on away', async () => {
    api.settings.mockResolvedValue({ ...saved(OLD), allowed: false });
    show(<AssistantSettingsPage />);
    expect(await screen.findByText(/An earlier notice was accepted on/)).toBeTruthy();
    expect(screen.getByText(/The assistant sends nothing/)).toBeTruthy();
    expect(screen.queryByText(/still on/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Accept the new notice' })).toBeNull();
  });

  it('says the modules changed, not that the notice is new, when only they did', async () => {
    api.settings.mockResolvedValue(saved('assistant-3-both+0123456789ab'));
    show(<AssistantSettingsPage />);
    const note = await screen.findByRole('note');
    expect(note.textContent).toContain('for the parts of BMS your business uses now');
    expect(note.textContent).not.toContain('This notice is new');
  });

  it('shows the text but no way to accept it to someone who may not switch the assistant', async () => {
    api.settings.mockResolvedValue(saved(OLD));
    show(<AssistantSettingsPage />, manager);
    await screen.findByText('Fabricated short part.');
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.getByRole('note').textContent).toContain('A business administrator has to read it and accept it.');
  });
});
