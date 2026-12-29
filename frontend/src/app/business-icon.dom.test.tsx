// @vitest-environment jsdom
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { brandOf, iconToKeep, NO_BRAND, PLATFORM_BRAND, type ShellBrand } from './branding';
import { APP_ICON, ICON_KEY, updateIcon, useKeptIcon } from './business-icon';

// Issue #1672: the phone keeps the business's own icon, so that the update screen has it before the app is there and with no internet. Every name
// is invented.

const PNG = [0x89, 0x50, 0x4e, 0x47];
const KEPT = `data:image/png;base64,${btoa(String.fromCharCode(...PNG))}`;
const logo = (version: string) => brandOf({ display_name: 'Test Trading Co', theme_primary: '#0D5C75', logo_url: `/logo?v=${version}` }, null);
const asked = vi.fn();
let answer: () => Response;

function Page({ brand }: { brand: ShellBrand }) {
  useKeptIcon(iconToKeep(brand));
  return null;
}
const open = async (brand: ShellBrand) => {
  render(<Page brand={brand} />);
  await new Promise((r) => setTimeout(r, 20));
  cleanup();
};
const image = (bytes: number[] | Uint8Array = PNG) => new Response(new Uint8Array(bytes), { headers: { 'Content-Type': 'image/png' } });

beforeEach(() => {
  localStorage.clear();
  asked.mockReset();
  answer = image;
  vi.stubGlobal('fetch', async (path: string) => {
    asked(path);
    return answer();
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('is kept once for each logo, and there at once from then on', async () => {
  expect(updateIcon()).toBe(APP_ICON);
  render(<Page brand={logo('1')} />);
  await waitFor(() => expect(updateIcon()).toBe(KEPT));
  expect(asked.mock.calls).toEqual([[`/api/v1/branding/app/icon-192.png?v=${encodeURIComponent('/logo?v=1|#0D5C75')}`]]);
  cleanup();
  await open(logo('1'));
  expect(asked).toHaveBeenCalledTimes(1);
  answer = () => image([1, 2, 3]);
  await open(logo('2'));
  expect(asked).toHaveBeenCalledTimes(2);
  expect(updateIcon()).toBe(`data:image/png;base64,${btoa(String.fromCharCode(1, 2, 3))}`);
});

it('stays while the business is not known, and goes where there is no logo', async () => {
  await open(logo('1'));
  await open(NO_BRAND);
  expect(updateIcon()).toBe(KEPT);
  await open(brandOf({ display_name: 'Test Trading Co' }, null));
  expect(updateIcon()).toBe(APP_ICON);
  await open(logo('1'));
  await open(PLATFORM_BRAND);
  expect(updateIcon()).toBe(APP_ICON);
});

it('a slow answer brings back no logo that was taken away or changed meanwhile', async () => {
  let come = (_: Response) => {};
  vi.stubGlobal('fetch', (path: string) => (path.includes('v%3D1') ? new Promise<Response>((done) => (come = done)) : Promise.resolve(image([1, 2, 3]))));
  await open(logo('1'));
  await open(brandOf({ display_name: 'Test Trading Co' }, null));
  come(image());
  await new Promise((r) => setTimeout(r, 20));
  expect(updateIcon()).toBe(APP_ICON);
  await open(logo('1'));
  await open(logo('2'));
  come(image());
  await new Promise((r) => setTimeout(r, 20));
  expect(updateIcon()).toBe(`data:image/png;base64,${btoa(String.fromCharCode(1, 2, 3))}`);
});

it.each([
  ['no network', () => { throw new TypeError('Load failed'); }],
  ['a refusal', () => new Response('', { status: 500 })],
  ["the app's own icon in its place", () => Object.defineProperty(image(), 'redirected', { value: true })],
  ['a page in its place', () => new Response('<html>', { headers: { 'Content-Type': 'text/html' } })],
  ['an empty answer', () => image([])],
  ['one too big to keep', () => image(new Uint8Array(200_001))],
])('%s changes nothing', async (_, instead) => {
  await open(logo('1'));
  answer = instead;
  await open(logo('2'));
  expect(asked).toHaveBeenCalledTimes(2);
  expect(updateIcon()).toBe(KEPT);
});

it('what is not such an icon is not drawn', () => {
  for (const wrong of ['', '{', 'null', '7', '{"of":"1"}', '{"of":"1","src":"https://elsewhere.example/x.png"}', '{"src":"data:image/png;base64,AAAA"}']) {
    localStorage.setItem(ICON_KEY, wrong);
    expect(updateIcon()).toBe(APP_ICON);
  }
});
