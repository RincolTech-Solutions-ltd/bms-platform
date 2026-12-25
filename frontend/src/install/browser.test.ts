import { afterEach, describe, expect, it, vi } from 'vitest';
import { handheld, installWay, startsEmpty } from './browser';

// Which taps a person is shown depends on the browser in their hand (issue #1520). The user agents are the real shapes of each one.

const IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const ANDROID = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko)';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15';

function on(userAgent: string, { platform = 'Linux', touch = 5 } = {}) {
  vi.stubGlobal('navigator', { userAgent, platform, maxTouchPoints: touch });
}

afterEach(() => vi.unstubAllGlobals());

describe('the way this browser installs the app', () => {
  it.each([
    ['Safari on an iPhone', `${IOS} Version/26.0 Mobile/15E148 Safari/604.1`, 'safari'],
    ['Chrome on an iPhone', `${IOS} CriOS/143.0.0.0 Mobile/15E148 Safari/604.1`, 'ios-chrome'],
    ['Chrome on an iPhone at iOS 16.4', `${IOS.replace('18_7', '16_4')} CriOS/143.0.0.0 Mobile/15E148 Safari/604.1`, 'ios-chrome'],
    ['Chrome on an iPhone before iOS 16.4', `${IOS.replace('18_7', '16_3_1')} CriOS/120.0.0.0 Mobile/15E148 Safari/604.1`, 'open-safari'],
    ['Chrome on an iPhone that stops at iOS 15', `${IOS.replace('18_7', '15_8')} CriOS/120.0.0.0 Mobile/15E148 Safari/604.1`, 'open-safari'],
    ['Safari on that iPhone', `${IOS.replace('18_7', '15_8')} Version/15.6 Mobile/15E148 Safari/604.1`, 'safari'],
    ['Firefox on an iPhone', `${IOS} FxiOS/140.0 Mobile/15E148 Safari/605.1.15`, 'open-safari'],
    ['Edge on an iPhone', `${IOS} Version/18.0 EdgiOS/140.0 Mobile/15E148 Safari/605.1.15`, 'open-safari'],
    ['Instagram on an iPhone', `${IOS} Mobile/15E148 Instagram 390.0.0.0`, 'open-safari'],
    ['Facebook on an iPhone', `${IOS} Mobile/15E148 [FBAN/FBIOS;FBAV/500.0]`, 'open-safari'],
    ['the Google app on an iPhone', `${IOS} GSA/390.0 Mobile/15E148 Safari/604.1`, 'open-safari'],
    ['a page inside any other iPhone app', `${IOS} Mobile/15E148`, 'open-safari'],
    ['Chrome on an Android phone', `${ANDROID} Chrome/143.0.0.0 Mobile Safari/537.36`, 'android-menu'],
    ['Samsung Internet', `${ANDROID} SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36`, 'open-chrome'],
    ['Firefox on Android', 'Mozilla/5.0 (Android 14; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0', 'open-chrome'],
    ['a page inside an Android app', 'Mozilla/5.0 (Linux; Android 14; SM-A055F; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/143.0.0.0 Mobile Safari/537.36', 'open-chrome'],
  ])('%s', (_, ua, way) => {
    on(ua);
    expect(installWay(false)).toBe(way);
    expect(handheld()).toBe('phone');
  });

  it('is one tap wherever the browser gave its prompt', () => {
    on(`${ANDROID} SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36`);
    expect(installWay(true)).toBe('prompt');
    // Refused: that browser has the install in its own menu, so nobody is sent to another one.
    expect(installWay(false, true)).toBe('browser-menu');
  });

  it('knows tablets: an Android one has no Mobile in its name, an iPad calls itself a Mac with a touch screen', () => {
    on(`${ANDROID} Chrome/143.0.0.0 Safari/537.36`);
    expect(handheld()).toBe('tablet');
    on(MAC, { platform: 'MacIntel' });
    expect(handheld()).toBe('tablet');
    expect(installWay(false)).toBe('safari');
    // Chrome there names no version of iPadOS: not known, so it keeps its own steps.
    on(MAC.replace('Version/26.0', 'CriOS/143.0.0.0'), { platform: 'MacIntel' });
    expect(installWay(false)).toBe('ios-chrome');
  });

  it('is nothing on a laptop, also when its browser offers the install or it has a touch screen', () => {
    on(MAC, { platform: 'MacIntel', touch: 0 });
    expect(installWay(true)).toBeNull();
    on('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36', { platform: 'Win32', touch: 10 });
    expect(installWay(true)).toBeNull();
    // The walkthrough tests and videos: a phone's size and touch, a desktop's name.
    on('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/143.0.0.0 Safari/537.36', { platform: 'Linux x86_64' });
    expect(installWay(true)).toBeNull();
  });

  it('starts empty everywhere but in Chrome on Android, whose app shares what Chrome keeps', () => {
    expect((['prompt', 'browser-menu', 'safari', 'ios-chrome', 'android-menu', 'open-safari', 'open-chrome'] as const).filter(startsEmpty)).toEqual(['safari', 'ios-chrome', 'open-safari', 'open-chrome']);
  });
});
