// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// Review of #1486: a phone with a hand scanner reaches the Scan box without answering the browser's question about the camera.

const camera = vi.fn(() => new Promise<MediaStream>(() => undefined));
const allowed = (state: string | null) => {
  Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: camera }, configurable: true });
  Object.defineProperty(navigator, 'permissions', { value: state === null ? undefined : { query: () => Promise.resolve({ state }) }, configurable: true });
};
afterEach(() => {
  cleanup();
  camera.mockClear();
  vi.resetModules();
});
async function open(onType?: () => void) {
  const { default: CameraScanner } = await import('./camera-scan');
  render(<CameraScanner onCode={() => undefined} onClose={() => undefined} onType={onType} />);
}

describe('how a phone scans, asked before the browser asks about the camera', () => {
  it.each(['prompt', 'denied', null])('leads to the Scan box and never touches the camera, permission %s', async (state) => {
    allowed(state);
    const onType = vi.fn();
    await open(onType);
    fireEvent.click(await screen.findByRole('button', { name: 'Type the barcode or use a scanner' }));
    expect(onType).toHaveBeenCalledTimes(1);
    expect(camera).not.toHaveBeenCalled();
  });

  it('opens the camera on Use the camera, with the way to the Scan box still there', async () => {
    allowed('prompt');
    await open(() => undefined);
    fireEvent.click(await screen.findByRole('button', { name: 'Use the camera' }));
    expect(camera).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Type the barcode or use a scanner' })).toBeTruthy();
  });

  it('opens at once where the camera is allowed already, and from the Scan box\'s own camera button', async () => {
    allowed('granted');
    await open(() => undefined);
    await waitFor(() => expect(camera).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('button', { name: 'Use the camera' })).toBeNull();
    cleanup();
    allowed('prompt');
    await open();
    expect(camera).toHaveBeenCalledTimes(2);
  });
});
