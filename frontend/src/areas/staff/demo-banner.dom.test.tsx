// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DemoSignInHint } from '../auth/sign-in';
import { DemoBanner } from './top-bar';

// The demo business (issue #1106, ADR-163, FR-DEMO-04): a quiet banner on every staff screen and the shared login on the
// sign-in page, on the demo business's host only. The login and password here are fabricated.

const DEMO = { display_name: 'Demo Shop', modules: ['retail'], demo_business: true, demo: { email: 'demo@example.com', password: 'Fabricated-Demo-Pass-2026' } };
const SHOP = { display_name: 'Test Shop', modules: ['retail'], demo_business: false };

function withBranding(branding: object, ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['app-config'], { tenantHostPattern: '{slug}.localhost', platformHost: 'platform.localhost' });
  client.setQueryData(['branding'], branding);
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

beforeEach(() => vi.stubEnv('VITE_DEV_TENANT', 'demo'));
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe('the demo business (#1106)', () => {
  it('shows one quiet line under the bar, neutral and never red', () => {
    withBranding(DEMO, <DemoBanner />);
    const banner = screen.getByRole('note');
    expect(banner.textContent).toBe('Demo shop. Anything you do is cleared every night.');
    expect(banner.className).toBe('demo-banner');
    expect(banner.className).not.toMatch(/alert|danger|error|warning/);
  });

  it('shows nothing on any other business', () => {
    withBranding(SHOP, <DemoBanner />);
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('shows the shared login on the sign-in page and fills it in', () => {
    const use = vi.fn();
    withBranding(DEMO, <DemoSignInHint onUse={use} />);
    expect(screen.getByText('demo@example.com')).toBeTruthy();
    expect(screen.getByText('Fabricated-Demo-Pass-2026')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Use the demo login' }));
    expect(use).toHaveBeenCalledWith('demo@example.com', 'Fabricated-Demo-Pass-2026');
  });

  it('shows no login on another business, nor without the app query client', () => {
    withBranding(SHOP, <DemoSignInHint onUse={() => undefined} />);
    expect(screen.queryByRole('note')).toBeNull();
    cleanup();
    render(<DemoSignInHint onUse={() => undefined} />);
    expect(screen.queryByRole('note')).toBeNull();
  });
});
