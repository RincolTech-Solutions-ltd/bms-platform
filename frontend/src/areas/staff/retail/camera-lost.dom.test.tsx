// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mockMe } from '../../../api/retail-mock';
import { setUnsavedWork } from '../../../app/unsaved-work';
import { StaffContext } from '../context';
import CameraScanner from './camera-scan';
import { ScanBar } from './scan';

// The camera's file, or the reader it asks for on an iPhone, that this page can open no more (issue #1747): the page has to load again, at a tap only.

vi.mock('../../../app/screen-files', async (original) => {
  const real = await original<typeof import('../../../app/screen-files')>();
  return { ...real, openScreen: () => Promise.reject(new real.ScreenFileLost(false, null, () => Promise.reject(), undefined, false, 'part', true)) };
});

const reload = vi.fn();
beforeEach(() => {
  vi.stubGlobal('location', { ...window.location, reload });
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }));
  const track = { stop: vi.fn() };
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [track] }) } });
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  setUnsavedWork('sale', false);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  reload.mockReset();
});

const theBar = () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <StaffContext.Provider value={{ me: mockMe('admin') } as never}>
        <ScanBar id="sale" onFound={() => undefined} />
      </StaffContext.Provider>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Scan with the camera' }));
};

it.each([
  ['the camera itself', theBar],
  ['the reader inside it', () => void render(<CameraScanner onCode={() => undefined} onClose={() => undefined} />)],
])('%s: says that the page must load again and offers it; over a sale on the page the first tap says what that costs', async (_words, open) => {
  setUnsavedWork('sale', true);
  open();
  expect((await screen.findByRole('alert')).textContent).toBe('The camera did not load. Load the page again, or type the barcode.Load the page again');
  expect(screen.getByRole('button', { name: /^Close/ })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Load the page again' }));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Anything you have not saved may be lost.'));
  expect(reload).not.toHaveBeenCalled();
  await new Promise((done) => setTimeout(done, 1_100));
  fireEvent.click(screen.getByRole('button', { name: 'Load the page again' }));
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(1), { timeout: 10_000 });
}, 20_000);
