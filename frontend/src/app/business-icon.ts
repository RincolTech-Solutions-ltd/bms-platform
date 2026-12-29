import { useEffect } from 'react';
import { tenantHeaders } from '../auth/session';

// The business's own icon on the update screen and its cover (issue #1672, ADR-088 decision 13). It must be there at the first paint of a page that
// has no app yet, and with no internet, so the phone keeps it as text beside the theme: public/theme-init.js reads the same key. The storage
// belongs to the address, and an address to one business, so it can never be another's. Nothing of branding.ts is imported: the API client imports
// the update screen, and branding.ts the API client.

/** Read by public/theme-init.js too. */
export const ICON_KEY = 'bms.businessIcon';
/** The app's own icon, where the phone keeps none of the business. */
export const APP_ICON = '/icon.svg';
const PNG = 'data:image/png;base64,';
/** An icon of 192 by 192 points is a few tens of kilobytes; what is much larger is not worth the room. */
const MAX_BYTES = 200_000;

/** What the phone keeps: the icon, and the version of the logo it was drawn from. */
function kept(): { of: string; src: string } | null {
  try {
    const { of, src } = JSON.parse(window.localStorage.getItem(ICON_KEY) ?? '{}') as { of?: unknown; src?: unknown };
    return typeof of === 'string' && typeof src === 'string' && src.startsWith(PNG) ? { of, src } : null;
  } catch {
    return null;
  }
}

/** What an update screen draws. */
export const updateIcon = (): string => kept()?.src ?? APP_ICON;

/** The version asked for last: a slow answer for one before it must not bring back a logo that was changed or taken away since. */
let latest: string | null = null;

/** Keeps the icon of the business whose logo has this `version`; null: this address has no logo, so none is kept. */
export async function keepBusinessIcon(version: string | null): Promise<void> {
  latest = version;
  try {
    if (version === null) return window.localStorage.removeItem(ICON_KEY);
    if (kept()?.of === version) return;
    const answer = await fetch(`/api/v1/branding/app/icon-192.png?v=${encodeURIComponent(version)}`, { headers: tenantHeaders() });
    // Sent on to the app's own icon: the logo could not be drawn just now, so what is kept stays.
    if (!answer.ok || answer.redirected || !(answer.headers.get('Content-Type') ?? '').startsWith('image/png')) return;
    const bytes = new Uint8Array(await answer.arrayBuffer());
    if (bytes.length === 0 || bytes.length > MAX_BYTES || latest !== version) return;
    const text = Array.from(bytes, (byte) => String.fromCharCode(byte)).join('');
    window.localStorage.setItem(ICON_KEY, JSON.stringify({ of: version, src: PNG + btoa(text) }));
  } catch {
    // No network or no room: asked for again at the next opening.
  }
}

/** The same for the brand on the page: undefined while nothing is known of the business, or its branding did not come; what is kept then stays. */
export function useKeptIcon(version: string | null | undefined): void {
  useEffect(() => {
    if (version !== undefined) void keepBusinessIcon(version);
  }, [version]);
}
