// Apart from install.ts, whose import takes over the browser's own offer to install: the update screen only asks this (issue #1717).

/** Absent in old browsers and in jsdom, so its absence must not stop the app loading. */
export function displayModeQuery(): MediaQueryList | null {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null;
  return window.matchMedia('(display-mode: standalone)');
}

/** Running as the installed app, opened from its icon, not in a browser tab. */
export function standalone(): boolean {
  if (typeof window === 'undefined') return false;
  return displayModeQuery()?.matches === true || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}
