// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';

// The Owner's Savings card on Retail settings (issue #1065, ADR-080 decision 7): the share of profit to save in percent and
// what it is taken from, saved through PATCH /settings under If-Match, for the Owner only. Fabricated figures.

vi.setConfig({ testTimeout: 20000 });

const settings: Record<string, unknown> = {};
const conflict = { next: false };
const client = {
  PATCH: vi.fn(async (_path: string, init: { body: Record<string, unknown>; params: { header: Record<string, string> } }) => {
    if (conflict.next) {
      conflict.next = false;
      settings.version = Number(settings.version) + 1;
      return { error: { code: 'version_conflict', detail: 'Changed by someone else' }, response: { status: 409 } };
    }
    Object.assign(settings, init.body, { version: Number(settings.version) + 1 });
    return { data: { ...settings }, response: { status: 200 } };
  }),
};

vi.mock('../../../api/client', async (original) => ({
  ...(await original<typeof import('../../../api/client')>()),
  api: new Proxy({}, { get: (_t, name: string) => (client as Record<string, unknown>)[name] }),
  fetchSettings: vi.fn(async () => ({ ...settings })),
}));

const { SavingsSettings } = await import('./savings-settings');
const { bpToPercent, exampleSuggestion, percentToBp } = await import('./savings-state');

const owner = { ...mockMe('admin'), is_owner: true };

beforeEach(() => {
  for (const k of Object.keys(settings)) delete settings[k];
  Object.assign(settings, { version: 4, savings_rate_bp: 5000, savings_basis: 'after' });
  client.PATCH.mockClear();
  conflict.next = false;
});

afterEach(() => cleanup());

function open(me: ReturnType<typeof mockMe> = owner) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me, branch: '00000000-0000-4000-8000-0000000000a1' }}>
        <SavingsSettings />
      </StaffContext.Provider>
    </QueryClientProvider>,
  );
}

const share = () => screen.getByLabelText(/Share of profit to save/) as HTMLInputElement;

describe('the share typed as a percent (#1065)', () => {
  it('takes 0 to 100, whole or with one decimal, as basis points', () => {
    expect(percentToBp('50')).toBe(5000);
    expect(percentToBp('12.5')).toBe(1250);
    expect(percentToBp(' 0 ')).toBe(0);
    expect(percentToBp('100')).toBe(10000);
    expect(percentToBp('12,5')).toBe(1250);
    expect(percentToBp('12.55')).toBeNull();
    expect(percentToBp('101')).toBeNull();
    expect(percentToBp('-5')).toBeNull();
    expect(percentToBp('')).toBeNull();
    expect(bpToPercent(1250)).toBe('12.5');
    expect(bpToPercent(5000)).toBe('50');
  });

  it('works the example out as the server does', () => {
    expect(exampleSuggestion(100000, 30000, 5000, 'after')).toBe(35000);
    expect(exampleSuggestion(100000, 30000, 5000, 'before')).toBe(50000);
    expect(exampleSuggestion(20000, 30000, 5000, 'after')).toBe(0);
  });
});

describe('the Savings card on Retail settings (#1065)', () => {
  it('is not shown to an administrator who is not the owner, nor to a seller', () => {
    open(mockMe('admin'));
    expect(screen.queryByRole('form', { name: 'Savings' })).toBeNull();
    cleanup();
    open(mockMe('sales'));
    expect(screen.queryByRole('form', { name: 'Savings' })).toBeNull();
  });

  it('shows the saved share and basis, today\'s rule by default, with no save bar until something changes', async () => {
    open();
    await screen.findByRole('form', { name: 'Savings' });
    expect(share().value).toBe('50');
    expect(screen.getByRole('radio', { name: "Profit after the day's expenses" }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByTestId('savings-example').textContent).toBe(
      'For example, on a day with profit UGX 100,000 and expenses UGX 30,000, the suggestion is 50% of profit after expenses: UGX 35,000.',
    );
    expect(screen.queryByRole('button', { name: 'Save savings settings' })).toBeNull();
  });

  it('saves a new share and basis with the version it read, and the example follows before saving', async () => {
    open();
    await screen.findByRole('form', { name: 'Savings' });
    fireEvent.change(share(), { target: { value: '30' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Profit before expenses' }));
    expect(screen.getByTestId('savings-example').textContent).toContain('30% of profit before expenses: UGX 30,000.');
    expect(screen.getByTestId('savings-settings-bar')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save savings settings' }));
    await waitFor(() => expect(client.PATCH).toHaveBeenCalledTimes(1));
    expect(client.PATCH).toHaveBeenCalledWith('/api/v1/settings', {
      params: { header: { 'If-Match': '"4"' } },
      body: { savings_rate_bp: 3000, savings_basis: 'before' },
    });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save savings settings' })).toBeNull());
    expect(share().value).toBe('30');
  });

  it('sends nothing for a share above 100 or with two decimals, and says why under the field', async () => {
    open();
    await screen.findByRole('form', { name: 'Savings' });
    fireEvent.change(share(), { target: { value: '12.55' } });
    fireEvent.blur(share());
    expect(await screen.findByText(/Enter a share from 0 to 100/)).toBeTruthy();
    const save = screen.getByRole('button', { name: 'Save savings settings' });
    expect(save.getAttribute('data-not-ready')).toBe('true');
    fireEvent.click(save);
    fireEvent.change(share(), { target: { value: '101' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save savings settings' }));
    expect(client.PATCH).not.toHaveBeenCalled();
  });

  it('a save over someone else\'s change says so in plain words and shows the saved values again', async () => {
    open();
    await screen.findByRole('form', { name: 'Savings' });
    conflict.next = true;
    fireEvent.change(share(), { target: { value: '20' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save savings settings' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Someone else changed the settings/);
    await waitFor(() => expect(share().value).toBe('50'));
  });

  it('writes no dash in what it says', async () => {
    const { container } = open();
    await screen.findByRole('form', { name: 'Savings' });
    expect(container.textContent).not.toMatch(/[\u2013\u2014]/);
  });
});
