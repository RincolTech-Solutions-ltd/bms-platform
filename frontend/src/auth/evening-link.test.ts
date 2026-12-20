// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EVENING_REPORT_PATH, eveningLinkPending, eveningLinkToken, forgetEveningLink, keepEveningLink, linkSettled, peekEveningLink } from './evening-link';
import { openMainAddress } from './session';

// The evening message's link (issue #1307, ADR-204): its token is kept for this tab only, taken out of the address, and the end
// of a sign-in opens the Evening report while it waits.

const TOKEN = 'A'.repeat(21) + '_' + 'b'.repeat(20) + '-';

afterEach(() => {
  forgetEveningLink();
  window.history.replaceState(null, '', '/');
});

describe('the evening link', () => {
  it('reads only a 43 character token after #link=', () => {
    expect(eveningLinkToken(`#link=${TOKEN}`)).toBe(TOKEN);
    expect(eveningLinkToken(`#x=1&link=${TOKEN}`)).toBe(TOKEN);
    expect(eveningLinkToken('#link=short')).toBeNull();
    expect(eveningLinkToken(`#link=${TOKEN}x`)).toBeNull();
    expect(eveningLinkToken('')).toBeNull();
  });

  it('keeps the token for the tab and takes it out of the address', () => {
    window.history.replaceState(null, '', `${EVENING_REPORT_PATH}#link=${TOKEN}`);
    keepEveningLink();
    expect(peekEveningLink()).toBe(TOKEN);
    expect(window.sessionStorage.getItem('bms.evening-link')).toBe(TOKEN);
    expect(window.localStorage.length).toBe(0);
    expect(window.location.hash).toBe('');
    expect(window.location.pathname).toBe(EVENING_REPORT_PATH);
    forgetEveningLink();
    expect(eveningLinkPending()).toBe(false);
  });

  it('keeps nothing from another page', () => {
    window.history.replaceState(null, '', `/staff/retail/sales#link=${TOKEN}`);
    keepEveningLink();
    expect(eveningLinkPending()).toBe(false);
    expect(window.location.hash).toBe(`#link=${TOKEN}`);
  });

  it('ends a sign-in on the Evening report while a link waits, else on the main address', async () => {
    const navigate = vi.fn(() => Promise.resolve());
    await openMainAddress(navigate);
    expect(navigate).toHaveBeenLastCalledWith({ to: '/staff' });
    window.history.replaceState(null, '', `${EVENING_REPORT_PATH}#link=${TOKEN}`);
    keepEveningLink();
    await openMainAddress(navigate);
    expect(navigate).toHaveBeenLastCalledWith({ to: EVENING_REPORT_PATH });
  });

  it('is settled only by a definite answer, never by a blip (issue #1313)', () => {
    for (const status of [403, 404, 410]) expect(linkSettled({ status })).toBe(true);
    for (const status of [0, 401, 429, 500, 502, 503]) expect(linkSettled({ status })).toBe(false);
    expect(linkSettled(new TypeError('Failed to fetch'))).toBe(false);
    expect(linkSettled(null)).toBe(false);
  });
});
