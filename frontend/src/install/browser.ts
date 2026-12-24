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

/** How this phone or tablet's browser installs the app; null on a laptop or desktop. */
export function installWay(canPrompt: boolean, ua: string = agent()): InstallWay | null {
  if (handheld(ua) === null) return null;
  if (canPrompt) return 'prompt';
  if (isIosDevice()) {
    if (IN_APP.test(ua) || IOS_OTHER.test(ua) || !/Safari\//.test(ua)) return 'open-safari';
    return /CriOS/.test(ua) ? 'ios-chrome' : 'safari';
  }
  if (IN_APP.test(ua) || ANDROID_OTHER.test(ua) || !/Chrome\//.test(ua)) return 'open-chrome';
  return 'android-menu';
}

/**
 * The app would keep its own copy of everything, apart from this browser's: always on an iPhone or iPad, and wherever the person is
 * sent to another browser. Chrome's own app on Android shares what Chrome keeps, the sign-in too.
 */
export const startsEmpty = (way: InstallWay): boolean => way !== 'prompt' && way !== 'android-menu';
