// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RetailError, retail } from '../../../api/retail';
import { createMockRetail, mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';
import { OtherShopsSetting } from './settings';
import { STALE_TEXT } from './ui';

// #1087 review of issue #1074: a settings card that meets a 409 reads the settings again once, from its save's onError, and never
// from a render. The card here is the Stock in other shops switch on Retail settings over the real query of the settings; every
// read of the settings is counted, before and after renders that come after the conflict. Fabricated data.

beforeEach(() => {
  Object.assign(retail, createMockRetail());
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Card() {
  const read = useQuery({ queryKey: ['retail', 'capabilities'], queryFn: () => retail.capabilities() });
  return read.data ? <OtherShopsSetting read={read.data} /> : null;
}

describe('a settings card after a 409 (issue #1074)', () => {
  it('shows the stale words and reads the settings again once, however often it renders afterwards', async () => {
    const reads = vi.spyOn(retail, 'capabilities');
    vi.spyOn(retail, 'changeCapabilities').mockRejectedValue(new RetailError('Changed by someone else', 409, 'version_conflict'));
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <StaffContext.Provider value={{ me: mockMe('admin'), branch: '00000000-0000-4000-8000-0000000000a1' }}>
          <Card />
        </StaffContext.Provider>
      </QueryClientProvider>,
    );
    const box = (await screen.findByRole('checkbox', { name: /Show other shops' stock to everyone/ })) as HTMLInputElement;
    expect(reads).toHaveBeenCalledTimes(1);
    const before = box.checked;
    fireEvent.click(box);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(STALE_TEXT));
    await waitFor(() => expect(reads).toHaveBeenCalledTimes(2));
    // Renders with the stale words on screen: each toggle draws the card again, and none reads the settings again.
    for (let i = 0; i < 4; i++) fireEvent.click(box);
    expect(box.checked).toBe(!before);
    await new Promise((r) => setTimeout(r, 200));
    expect(screen.getByRole('alert').textContent).toBe(STALE_TEXT);
    expect(reads).toHaveBeenCalledTimes(2);
  });
});
