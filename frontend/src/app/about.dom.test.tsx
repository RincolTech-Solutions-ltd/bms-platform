// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import pkg from '../../package.json';
import { AboutApp, VersionNote, buildNumber, clientBuildFields, copyrightLine, semver, versionLine } from './about';
import { brandOf } from './branding';
import { showsFooter } from './router';
import { Footer, Shell } from './shell';
import { sendFeedback } from '../api/feedback';

// FR-TEN-13 (issue #1097, ADR-161): the app says which version and build it is, and the footer names its maker with this year.
// "Version 0.1.0 (build 412)" with the build number of the web image's Deploy run, "(dev build)" without it; the sha tag as a
// smaller second line; the copyright sign only. Every build number and sha here is invented.

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('the version line (FR-TEN-13)', () => {
  it('is the package version and the build number when the build passes one', () => {
    vi.stubEnv('VITE_BMS_BUILD_NUMBER', '412');
    expect(versionLine()).toBe(`Version ${pkg.version} (build 412)`);
    expect(versionLine()).toBe('Version 0.1.0 (build 412)');
  });

  it('says dev build without the build env, never an empty or broken line', () => {
    vi.stubEnv('VITE_BMS_BUILD_NUMBER', '');
    expect(versionLine()).toBe('Version 0.1.0 (dev build)');
    vi.stubEnv('VITE_BMS_BUILD_NUMBER', 'not-a-number');
    expect(versionLine()).toBe('Version 0.1.0 (dev build)');
    expect(buildNumber(undefined)).toBe('');
    expect(buildNumber('0')).toBe('');
  });

  it('never shows a SNAPSHOT or any pre-release part, only MAJOR.MINOR.PATCH', () => {
    expect(pkg.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(semver('0.1.0-SNAPSHOT')).toBe('0.1.0');
    expect(versionLine(semver('0.1.0-SNAPSHOT'), '')).not.toContain('SNAPSHOT');
  });

  it('the About row shows the version line, and the sha tag under it only when the build has one', () => {
    vi.stubEnv('VITE_BMS_BUILD_NUMBER', '412');
    vi.stubEnv('VITE_BMS_BUILD', 'sha-abc1234');
    render(<AboutApp />);
    const about = screen.getByRole('region', { name: 'About this app' });
    expect(within(about).getByRole('heading', { name: 'About' })).toBeTruthy();
    expect(within(about).getByText('Version 0.1.0 (build 412)')).toBeTruthy();
    expect(within(about).getByText('sha-abc1234').className).toBe('about-app-sha');
    cleanup();
    vi.stubEnv('VITE_BMS_BUILD_NUMBER', '');
    vi.stubEnv('VITE_BMS_BUILD', '');
    render(<AboutApp />);
    expect(screen.getByTestId('about-app').textContent).toBe('AboutVersion 0.1.0 (dev build)');
  });

  it('the sign-in note is the version line in small quiet text', () => {
    vi.stubEnv('VITE_BMS_BUILD_NUMBER', '9');
    render(<VersionNote />);
    const note = screen.getByTestId('version-note');
    expect(note.textContent).toBe('Version 0.1.0 (build 9)');
    expect(note.className).toBe('version-note');
  });

  it('has no dash in any of its words', () => {
    vi.stubEnv('VITE_BMS_BUILD_NUMBER', '412');
    for (const words of [versionLine(), copyrightLine(new Date(2026, 11, 14))]) expect(words).not.toMatch(/[\u2013\u2014]/);
  });
});

describe('the copyright line in the footer (FR-TEN-13)', () => {
  it('takes the year from the date at run time, so it never goes stale', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2031, 2, 1, 9, 0));
    render(<Footer />);
    expect(screen.getByText('© 2031 Rincol Tech Solutions Ltd. All rights reserved.')).toBeTruthy();
    vi.setSystemTime(new Date(2026, 11, 14, 9, 0));
    expect(copyrightLine()).toBe('© 2026 Rincol Tech Solutions Ltd. All rights reserved.');
  });

  it('keeps Powered by and the logo, and uses the copyright sign only: no registered or trade mark', () => {
    const { container } = render(<Footer />);
    const footer = container.querySelector('footer.app-footer') as HTMLElement;
    expect(footer.textContent).toContain('Powered by');
    expect(within(footer).getByRole('link', { name: 'Rincol Tech (opens the Rincol Tech website)' })).toBeTruthy();
    expect(footer.textContent).toContain('©');
    expect(footer.textContent).not.toMatch(/[\u00ae\u2122]/);
  });

  it('names Rincol Tech Solutions Ltd on a business branded host too', () => {
    render(
      <Shell brand={brandOf({ display_name: 'Test Trading Co' }, null)}>
        <main>content</main>
      </Shell>,
    );
    expect(screen.getByText(/Rincol Tech Solutions Ltd\. All rights reserved\./)).toBeTruthy();
  });

  it('shows on More, the settings pages and sign-in, and not on Sell or the other working screens', () => {
    for (const path of ['/sign-in', '/staff/more', '/staff/setup', '/staff/retail/settings']) expect(showsFooter(path), path).toBe(true);
    for (const path of ['/staff/retail/sale', '/staff/retail/stock', '/staff']) expect(showsFooter(path), path).toBe(false);
    const { container } = render(
      <Shell footer={showsFooter('/staff/retail/sale')}>
        <main>Sell</main>
      </Shell>,
    );
    expect(container.querySelector('footer')).toBeNull();
    expect(container.textContent).not.toContain('©');
  });
});

describe('the feedback payload (FR-FBK-01)', () => {
  it('carries the version, the build number and the sha tag', async () => {
    vi.stubEnv('VITE_BMS_BUILD_NUMBER', '412');
    vi.stubEnv('VITE_BMS_BUILD', 'sha-abc1234');
    expect(clientBuildFields()).toEqual({ client_version: '0.1.0', client_build_number: '412', client_sha: 'sha-abc1234' });
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: 'f-1' }), { status: 201 }));
    vi.stubGlobal('fetch', fetchMock);
    await sendFeedback({ kind: 'problem', message: 'Test problem: the till froze.' });
    const form = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as FormData;
    expect(form.get('client_version')).toBe('0.1.0');
    expect(form.get('client_build_number')).toBe('412');
    expect(form.get('client_sha')).toBe('sha-abc1234');
  });

  it('leaves out an empty build number and sha in a dev build, and still sends the version', async () => {
    vi.stubEnv('VITE_BMS_BUILD_NUMBER', '');
    vi.stubEnv('VITE_BMS_BUILD', '');
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: 'f-2' }), { status: 201 }));
    vi.stubGlobal('fetch', fetchMock);
    await sendFeedback({ kind: 'idea', message: 'Test idea.' });
    const form = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as FormData;
    expect(form.get('client_version')).toBe('0.1.0');
    expect(form.has('client_build_number')).toBe(false);
    expect(form.has('client_sha')).toBe(false);
  });
});
