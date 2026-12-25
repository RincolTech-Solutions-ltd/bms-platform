import { isIosDevice } from './install';

// Which phone or tablet this is and which browser is open on it (issue #1520), so a person gets the taps of the browser in their
// hand and no other. Read from the browser's own name (the user agent), which is all a page is told. What a page cannot tell is
// said nowhere: Safari opened inside another app (iOS calls it a Safari view) names itself as Safari does.

/** How this browser installs BMS. */
export type InstallWay =
  /** The browser gave us its install prompt: one tap. */
  | 'prompt'
  /** Safari on an iPhone or iPad: Share, then Add to Home Screen. */
  | 'safari'
  /** Chrome on an iPhone or iPad: the same, from the Share button beside the address. */
  | 'ios-chrome'
  /** Chrome on Android before it offers its prompt: its own menu. */
  | 'android-menu'
  /** Another browser on Android that offered its prompt and was refused: its own menu still has the install. */
  | 'browser-menu'
  /** Another browser on an iPhone or iPad, or a page opened inside another app there: open it in Safari. */
  | 'open-safari'
  /** Another browser on Android, or a page opened inside another app there: open it in Chrome. */
  | 'open-chrome';

export type Handheld = 'phone' | 'tablet' | null;

// Apps that show a page in a window of their own, by the names they add to the user agent. Android's own mark for such a window
// is "; wv"; on an iPhone it is a user agent with no "Safari/" at the end.
const IN_APP = /FBAN|FBAV|FB_IAB|Instagram|WhatsApp|Snapchat|TikTok|BytedanceWebview|musical_ly|LinkedInApp|Twitter|MicroMessenger|\bLine\/|\bGSA\/|; wv\)/i;
// Browsers on iOS that are not Safari and not Chrome.
const IOS_OTHER = /FxiOS|EdgiOS|OPiOS|OPT\/|OPX\/|DuckDuckGo|Ddg\/|YaBrowser|Brave|Focus\/|Vivaldi|UCBrowser/i;
// Browsers on Android that are not Chrome though they name it.
const ANDROID_OTHER = /Firefox|SamsungBrowser|EdgA|OPR\/|OPX\/|DuckDuckGo|Ddg\/|YaBrowser|Brave|Vivaldi|UCBrowser|MiuiBrowser|HuaweiBrowser|PHX\//i;

const agent = (): string => (typeof navigator === 'undefined' ? '' : navigator.userAgent);

/** A phone or a tablet, or null on a laptop or desktop, also one with a touch screen. */
export function handheld(ua: string = agent()): Handheld {
  if (isIosDevice()) return /iPhone|iPod/.test(ua) ? 'phone' : 'tablet';
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'phone' : 'tablet';
  return null;
}

/** Before iOS 16.4 only Safari could add a page to the home screen. An iPad that calls itself a Mac names no version: not known, not old. */
function onlySafari(ua: string): boolean {
  const version = / OS (\d+)_(\d+)/.exec(ua);
  return version !== null && !/Mac OS/.test(version[0]) && Number(version[1]) * 100 + Number(version[2]) < 1604;
}

/** How this phone or tablet's browser installs the app; null on a laptop or desktop. `offered`: it gave its prompt in this visit, now spent. */
export function installWay(canPrompt: boolean, offered = false, ua: string = agent()): InstallWay | null {
  if (handheld(ua) === null) return null;
  if (canPrompt) return 'prompt';
  if (isIosDevice()) {
    if (IN_APP.test(ua) || IOS_OTHER.test(ua) || !/Safari\//.test(ua)) return 'open-safari';
    if (!/CriOS/.test(ua)) return 'safari';
    return onlySafari(ua) ? 'open-safari' : 'ios-chrome';
  }
  if (IN_APP.test(ua) || ANDROID_OTHER.test(ua) || !/Chrome\//.test(ua)) return offered ? 'browser-menu' : 'open-chrome';
  return 'android-menu';
}

/**
 * The app would keep its own copy of everything, apart from this browser's: always on an iPhone or iPad, and wherever the person is
 * sent to another browser. Chrome's own app on Android shares what Chrome keeps, the sign-in too.
 */
export const startsEmpty = (way: InstallWay): boolean => !['prompt', 'android-menu', 'browser-menu'].includes(way);
